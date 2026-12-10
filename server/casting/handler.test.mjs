import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { createServer } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createStore } from "./store.mjs";
import { createHandler } from "./handler.mjs";
import { hashPassword, issueSession } from "./auth.mjs";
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
});
