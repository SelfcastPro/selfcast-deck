import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { createServer } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createStore } from "./store.mjs";
import { createHandler } from "./handler.mjs";
import { hashPassword, issueSession } from "./auth.mjs";
import { createHash } from "node:crypto";
let store, server, origin, env, folder;
beforeEach(async () => {
  folder = mkdtempSync(join(tmpdir(), "casting-http-"));
  store = await createStore({ filename: join(folder, "db.sqlite") });
  env = {
    CASTING_ADMIN_EMAIL: "maria@example.test",
    CASTING_ADMIN_PASSWORD_HASH: hashPassword("test-password"),
    CASTING_SESSION_SECRET: "test-session-secret-with-more-than-32-characters",
    CASTING_WORKER_TOKEN: "test-worker-secret-with-more-than-32-characters",
  };
  server = createServer(
    createHandler({ storeProvider: async () => store, env }),
  );
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  origin = "http://127.0.0.1:" + server.address().port;
  env.CASTING_ORIGIN = origin;
});
describe("One-time personal owner setup", () => {
  const setupToken = "one-time-owner-link-with-independent-strong-entropy";
  const password = "owner-selected-password-123";
  const enableSetup = () => {
    delete env.CASTING_ADMIN_PASSWORD_HASH;
    env.CASTING_SETUP_TOKEN_HASH = createHash("sha256")
      .update(setupToken)
      .digest("hex");
    env.CASTING_SETUP_EXPIRES_AT = new Date(Date.now() + 3600000).toISOString();
  };
  const packet = () => ({
    email: env.CASTING_ADMIN_EMAIL,
    password,
    setupToken,
  });
  it("rejects invalid keys, worker credentials and cross-origin attempts", async () => {
    enableSetup();
    expect((await get("initialize")).status).toBe(405);
    expect(
      (await post("initialize", { ...packet(), setupToken: "wrong" })).status,
    ).toBe(401);
    expect(
      (
        await post("initialize", packet(), {
          Authorization: "Bearer " + env.CASTING_WORKER_TOKEN,
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await post("initialize", packet(), {
          Origin: "https://other.example.test",
        })
      ).status,
    ).toBe(403);
    expect((await store.read()).personalAdmin).toBeUndefined();
  });
  it("checks expiry, the exact owner email and password length", async () => {
    enableSetup();
    expect(
      (await post("initialize", { ...packet(), email: "other@example.test" }))
        .status,
    ).toBe(400);
    expect(
      (await post("initialize", { ...packet(), password: "short" })).status,
    ).toBe(400);
    env.CASTING_SETUP_EXPIRES_AT = new Date(Date.now() - 1000).toISOString();
    expect((await post("initialize", packet())).status).toBe(410);
    expect((await store.read()).personalAdmin).toBeUndefined();
  });
  it("initializes once under simultaneous requests and never leaks auth material", async () => {
    enableSetup();
    const responses = await Promise.all([
      post("initialize", packet()),
      post("initialize", packet()),
    ]);
    expect(responses.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(
      responses.find((r) => r.status === 200).headers.get("set-cookie"),
    ).toContain("HttpOnly");
    const snapshot = await store.read();
    expect(snapshot.personalAdmin.passwordHash).not.toContain(password);
    expect(
      (await store.history("*auth")).filter(
        (e) => e.kind === "admin_initialized",
      ),
    ).toHaveLength(1);
    const response = await get("state", {
      Authorization: "Bearer " + env.CASTING_WORKER_TOKEN,
    });
    const output = JSON.stringify(await response.json());
    for (const secret of [
      "personalAdmin",
      "passwordHash",
      password,
      setupToken,
      snapshot.personalAdmin.passwordHash,
    ])
      expect(output).not.toContain(secret);
  });
  it("keeps the owner's login after database reopening and link expiry; import cannot reset it", async () => {
    enableSetup();
    expect((await post("initialize", packet())).status).toBe(200);
    await post(
      "ingest",
      {
        productions: [],
        personalAdmin: {
          email: "attacker",
          passwordHash: hashPassword("attacker"),
        },
      },
      { Authorization: "Bearer " + env.CASTING_WORKER_TOKEN },
    );
    expect(
      (
        await post("initialize", {
          ...packet(),
          password: "different-password-123",
        })
      ).status,
    ).toBe(409);
    await store.close();
    store = await createStore({ filename: join(folder, "db.sqlite") });
    env.CASTING_SETUP_EXPIRES_AT = new Date(Date.now() - 1000).toISOString();
    expect(
      (
        await post("login", {
          email: env.CASTING_ADMIN_EMAIL,
          password: "different-password-123",
        })
      ).status,
    ).toBe(401);
    expect(
      (await post("login", { email: env.CASTING_ADMIN_EMAIL, password }))
        .status,
    ).toBe(200);
  });
  it("accepts the new one-time recovery verifier without reviving the earlier link", async () => {
    enableSetup();
    const recoveryToken = "synthetic-new-owner-only-recovery-token";
    env.CASTING_RECOVERY_SETUP_TOKEN_HASH = createHash("sha256").update(recoveryToken).digest("hex");
    env.CASTING_RECOVERY_SETUP_EXPIRES_AT = new Date(Date.now() + 3600000).toISOString();
    env.CASTING_SETUP_EXPIRES_AT = new Date(Date.now() - 1000).toISOString();
    expect((await post("initialize", packet())).status).toBe(401);
    expect((await post("initialize", { ...packet(), setupToken: recoveryToken }, {
      Authorization: "Bearer " + env.CASTING_WORKER_TOKEN,
    })).status).toBe(403);
    expect((await post("initialize", { ...packet(), setupToken: recoveryToken })).status).toBe(200);
    expect((await post("initialize", { ...packet(), setupToken: recoveryToken, password: "replacement-password-123" })).status).toBe(409);
  });
  it("expires the recovery link without falling back to an old setup link", async () => {
    enableSetup();
    const recoveryToken = "synthetic-expired-owner-only-recovery-token";
    env.CASTING_RECOVERY_SETUP_TOKEN_HASH = createHash("sha256").update(recoveryToken).digest("hex");
    env.CASTING_RECOVERY_SETUP_EXPIRES_AT = new Date(Date.now() - 1000).toISOString();
    expect((await post("initialize", packet())).status).toBe(401);
    expect((await post("initialize", { ...packet(), setupToken: recoveryToken })).status).toBe(410);
    expect((await store.read()).personalAdmin).toBeUndefined();
  });
  it("cannot replace an existing environment-configured password", async () => {
    env.CASTING_SETUP_TOKEN_HASH = createHash("sha256")
      .update(setupToken)
      .digest("hex");
    env.CASTING_SETUP_EXPIRES_AT = new Date(Date.now() + 3600000).toISOString();
    expect((await post("initialize", packet())).status).toBe(401);
    expect(
      (
        await post("login", {
          email: env.CASTING_ADMIN_EMAIL,
          password: "test-password",
        })
      ).status,
    ).toBe(200);
  });
});
afterEach(async () => {
  server.closeAllConnections();
  await new Promise((r) => server.close(r));
  await store.close();
  rmSync(folder, { recursive: true, force: true });
});
const get = (action, headers = {}) =>
  fetch(origin + "/api/casting-admin?action=" + action, { headers });
const post = (action, body, headers = {}) =>
  fetch(origin + "/api/casting-admin?action=" + action, {
    method: "POST",
    headers: { Origin: origin, "Content-Type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
describe("Private admin API", () => {
  it("requires real server authentication rather than the old UI cookie", async () => {
    expect((await get("state")).status).toBe(401);
    expect((await get("state", { Cookie: "sc_auth=ok" })).status).toBe(401);
  });
  it("logs in with an HttpOnly session and rejects tampering", async () => {
    const response = await post("login", {
      email: env.CASTING_ADMIN_EMAIL,
      password: "test-password",
    });
    expect(response.status).toBe(200);
    const cookie = response.headers.get("set-cookie");
    expect(cookie).toContain("HttpOnly");
    expect(cookie).toContain("SameSite=Strict");
    expect((await get("state", { Cookie: cookie.split(";")[0] })).status).toBe(
      200,
    );
    expect(
      (await get("state", { Cookie: cookie.split(";")[0] + "tamper" })).status,
    ).toBe(401);
  });
  it("rejects cross-origin approval attempts", async () => {
    const cookie =
      "casting_session=" + issueSession(env.CASTING_ADMIN_EMAIL, env);
    expect(
      (
        await post(
          "decision",
          {},
          { Cookie: cookie, Origin: "https://other.example.test" },
        )
      ).status,
    ).toBe(403);
  });
  it("keeps worker permission separate from the human decision route", async () => {
    const token = { Authorization: "Bearer " + env.CASTING_WORKER_TOKEN };
    expect((await get("state", token)).status).toBe(200);
    expect((await post("decision", {}, token)).status).toBe(403);
  });
  it("saves selections only through a personal same-origin session", async () => {
    const token = { Authorization: "Bearer " + env.CASTING_WORKER_TOKEN };
    const cookie = {
      Cookie: "casting_session=" + issueSession(env.CASTING_ADMIN_EMAIL, env),
    };
    await post(
      "ingest",
      {
        productions: [
          {
            id: "P1",
            title: "Test",
            stage: "draft",
            candidates: [{ talentId: "T1", name: "Test" }],
          },
        ],
      },
      token,
    );
    const state = await (await get("state", token)).json();
    const body = {
      productionId: "P1",
      talentIds: ["T1"],
      expectedVersion: 0,
      expectedCandidateHash: state.selectionCandidateHashes.P1,
    };
    expect((await post("selection", body, token)).status).toBe(403);
    expect((await get("selection", cookie)).status).toBe(405);
    expect(
      (
        await post("selection", body, {
          ...cookie,
          Origin: "https://other.example.test",
        })
      ).status,
    ).toBe(403);
    expect((await post("selection", body, cookie)).status).toBe(200);
    expect(
      (await (await get("state", token)).json()).productions[0]
        .workspaceSelection.talentIds,
    ).toEqual(["T1"]);
    expect(
      (await post("selection", { ...body, talentIds: [] }, cookie)).status,
    ).toBe(409);
  });
  it("records a personal action only against the seen snapshot and reopens attention on Codex updates", async () => {
    const token = { Authorization: "Bearer " + env.CASTING_WORKER_TOKEN },
      cookie = {
        Cookie: "casting_session=" + issueSession(env.CASTING_ADMIN_EMAIL, env),
      };
    await post(
      "ingest",
      { productions: [{ id: "P1", title: "Casting", stage: "draft" }] },
      token,
    );
    await post(
      "submit",
      {
        id: "R1",
        productionId: "P1",
        title: "Review",
        type: "internal_note",
        payload: { body: "First" },
      },
      token,
    );
    let state = await (await get("state", token)).json();
    const first = state.reviewActivity.P1.activityHash;
    expect(state.reviewActivity.P1.needsAttention).toBe(true);
    const saved = await post(
      "instruction",
      {
        productionId: "P1",
        body: "Please prepare the next step",
        reviewActivityHash: first,
      },
      cookie,
    );
    expect((await saved.json()).reviewActivity.P1.needsAttention).toBe(false);
    state = await (await get("state", token)).json();
    expect(state.requests[0].status).toBe("pending");
    const stale = state.reviewActivity.P1.activityHash;
    await post(
      "submit",
      {
        id: "R2",
        productionId: "P1",
        title: "New review",
        type: "internal_note",
        payload: { body: "New" },
      },
      token,
    );
    // A personal note against old content is saved but cannot hide newer Codex work.
    await post(
      "instruction",
      {
        productionId: "P1",
        body: "An old-view note",
        reviewActivityHash: stale,
      },
      cookie,
    );
    state = await (await get("state", token)).json();
    expect(state.reviewActivity.P1.needsAttention).toBe(true);
    expect(
      (
        await post(
          "review",
          { productionId: "P1", expectedActivityHash: stale },
          cookie,
        )
      ).status,
    ).toBe(409);
    expect(
      (
        await post(
          "review",
          {
            productionId: "P1",
            expectedActivityHash: state.reviewActivity.P1.activityHash,
          },
          token,
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await post(
          "review",
          {
            productionId: "P1",
            expectedActivityHash: state.reviewActivity.P1.activityHash,
          },
          cookie,
        )
      ).status,
    ).toBe(200);
    expect(
      (await (await get("state", token)).json()).reviewActivity.P1
        .needsAttention,
    ).toBe(false);
  });
  it("persists rate limiting and never exposes the failure data", async () => {
    for (let i = 0; i < 5; i++)
      expect(
        (
          await post("login", {
            email: env.CASTING_ADMIN_EMAIL,
            password: "wrong",
          })
        ).status,
      ).toBe(401);
    expect(
      (
        await post("login", {
          email: env.CASTING_ADMIN_EMAIL,
          password: "test-password",
        })
      ).status,
    ).toBe(429);
    const response = await get("state", {
      Authorization: "Bearer " + env.CASTING_WORKER_TOKEN,
    });
    expect(JSON.stringify(await response.json())).not.toContain("authFailures");
  });
  it("fails closed when the hosted environment is not configured", async () => {
    delete env.CASTING_SESSION_SECRET;
    expect((await get("state")).status).toBe(503);
  });
  it("protects stored talent photos with the same login", async () => {
    expect((await get("media&id=" + "a".repeat(64))).status).toBe(401);
    const response = await get("media&id=" + "a".repeat(64), {
      Authorization: "Bearer " + env.CASTING_WORKER_TOKEN,
    });
    expect(response.status).toBe(404);
  });
  it("serves email previews only to authenticated users and rejects stale revisions", async () => {
    const token = { Authorization: "Bearer " + env.CASTING_WORKER_TOKEN };
    const model = {
      version: 1,
      title: "Test project",
      opening: "Hi client",
      closing: "Best, Selfcast",
      talents: [
        {
          talentId: "T1",
          name: "Test person",
          location: "Berlin",
          bio: "Test experience",
          profileUrl: "https://producer.selfcast.com/talent/T1",
          extraFields: [],
        },
      ],
    };
    await post(
      "ingest",
      { productions: [{ id: "P1", title: "Test", stage: "draft" }] },
      token,
    );
    const created = await post(
      "submit",
      {
        id: "M1",
        productionId: "P1",
        type: "customer_email",
        title: "Client email",
        payload: { emailPresentation: model },
      },
      token,
    );
    expect(created.status).toBe(200);
    expect((await get("email_preview&id=M1&revision=1")).status).toBe(401);
    expect((await get("email_preview&id=M1&revision=9", token)).status).toBe(
      409,
    );
    const response = await get("email_preview&id=M1&revision=1", token);
    expect(response.status).toBe(200);
    expect(response.headers.get("content-security-policy")).toContain(
      "script-src 'none'",
    );
    expect(response.headers.get("x-frame-options")).toBe("SAMEORIGIN");
    const html = await response.text();
    expect(html).toContain("/admin/casting/selfcast-logo.png");
    expect(html).toContain("View profile");
    expect(html).not.toContain("Requested videos and photos");
  });
});
