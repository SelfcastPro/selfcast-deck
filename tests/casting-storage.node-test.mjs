import { deploymentEnv } from "../server/casting/deployment.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { createHash, randomUUID } from "node:crypto";
import { createD1Store, delta, splitState } from "../cloudflare/d1-store.mjs";
import worker from "../cloudflare/worker.mjs";
import { createCloudflareStore, configuredStoreToken } from "../server/casting/cloudflare-store.mjs";
import { createHandler } from "../server/casting/handler.mjs";
import { hashPassword } from "../server/casting/auth.mjs";
import { preflight } from "../scripts/casting-preflight-export.mjs";
const secret = "synthetic-store-secret-for-local-tests-only";
const workerUrl = "https://selfcast-casting-admin-store.odd-bird-f25a.workers.dev";
const portrait = Buffer.from("synthetic portrait bytes");
const imageId = createHash("sha256").update(portrait).digest("hex");
function fixture(seed = true) {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec(readFileSync(new URL("../cloudflare/schema.sql", import.meta.url), "utf8"));
  const statements = [];
  function prepare(sql) {
    return { bind(...args) {
      return { sql, args, async all() {
        statements.push(sql);
        return { results: sqlite.prepare(sql).all(...args), success: true };
      }};
    }};
  }
  const db = { prepare, async batch(batch) {
    sqlite.exec("BEGIN IMMEDIATE");
    try {
      const result = batch.map(({ sql, args }) => {
        statements.push(sql);
        if (/^\s*SELECT\b/i.test(sql))
          return { results: sqlite.prepare(sql).all(...args), meta: { changes: 0 }, success: true };
        const out = sqlite.prepare(sql).run(...args);
        return { results: [], meta: { changes: out.changes }, success: true };
      });
      sqlite.exec("COMMIT");
      return result;
    } catch (e) { sqlite.exec("ROLLBACK"); throw e; }
  }};
  const state = {
    version: 7, sync: { at: "2026-12-12T00:00:00Z" },
    personalAdmin: { email: "synthetic@example.invalid", passwordHash: "synthetic-test-hash" },
    productions: { P1: { id: "P1", title: "Synthetic casting" } },
    requests: { R1: { id: "R1", revision: 3, status: "pending" } },
    instructions: {}, progress: {}, translations: {}, profileIntros: {}, authFailures: {},
    media: { [imageId]: { contentType: "image/jpeg", base64: portrait.toString("base64") } },
  };
  if (seed) {
    const parts = splitState(state);
    sqlite.prepare("INSERT INTO casting_head VALUES ('selfcast',7,'initial',?)").run(parts.metadata);
    for (const r of parts.records)
      sqlite.prepare("INSERT INTO casting_records VALUES (?,?,?)").run(r.bucket, r.id, r.data);
    sqlite.prepare("INSERT INTO casting_media VALUES (?,?,?)")
      .run(imageId, "image/jpeg", portrait.toString("base64"));
  }
  const env = { CASTING_DB: db, CASTING_STORE_SECRET: secret };
  const remote = createCloudflareStore({
    url: workerUrl, token: secret,
    fetcher: (url, options) => worker.fetch(new Request(url, options), env),
  });
  return { db, sqlite, statements, state, env, remote, direct: createD1Store(db) };
}
function rebuildPackage(f) {
  const state = structuredClone(f.state);
  delete state.personalAdmin;
  state.version = 0;
  state.requests = {}; state.instructions = {}; state.progress = {};
  state.recovery = { kind: "casting-rebuild-v1", authoritativeExport: false };
  return { kind: "casting-rebuild-package-v1", state, events: [{
    id: "synthetic-recovery", production_id: "P1", at: "2026-12-12T00:00:00Z",
    actor: "Selfcast local rebuild", kind: "recovery_snapshot", payload: "{}",
  }] };
}
test("hosted import accepts only the enabled exact package and cannot overwrite a workspace", async () => {
  const f = fixture(false), raw = JSON.stringify(rebuildPackage(f));
  const request = () => new Request(workerUrl + "/v1/rebuild", {
    method: "POST", headers: { Authorization: "Bearer " + secret, "Content-Type": "application/json" }, body: raw,
  });
  assert.equal((await worker.fetch(request(), f.env)).status, 404);
  f.env.CASTING_REBUILD_SHA256 = "a".repeat(64);
  assert.equal((await worker.fetch(request(), f.env)).status, 409);
  assert.equal(f.statements.length, 0);
  f.env.CASTING_REBUILD_SHA256 = createHash("sha256").update(raw).digest("hex");
  assert.equal((await worker.fetch(request(), f.env)).status, 200);
  const loaded = await f.direct.read();
  assert.equal(loaded.productions.P1.title, "Synthetic casting");
  assert.deepEqual(Object.keys(loaded.requests), []);
  assert.equal(loaded.personalAdmin, undefined);
  assert.equal((await worker.fetch(request(), f.env)).status, 409);
  assert.equal(f.sqlite.prepare("SELECT COUNT(*) AS n FROM casting_events").get().n, 1);
});
test("one-time import rolls back all records if a recovery event fails", async () => {
  const f = fixture(false), pkg = rebuildPackage(f);
  pkg.events.push({ ...pkg.events[0] });
  await assert.rejects(f.direct.importRebuild(pkg));
  for (const table of ["casting_head", "casting_records", "casting_media", "casting_events", "casting_commit_guard"])
    assert.equal(f.sqlite.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n, 0);
});
test("unimported database fails closed rather than reporting an empty queue", async () => {
  const f = fixture(false);
  await assert.rejects(f.remote.read(), e => e.status === 503 && e.code === "canonical_import_required");
});
test("anonymous and incorrectly authenticated requests do not touch the database", async () => {
  const f = fixture(), before = f.statements.length;
  for (const token of ["", "wrong-token"]) {
    const response = await worker.fetch(new Request(workerUrl + "/v1/state", {
      headers: { Authorization: "Bearer " + token },
    }), f.env);
    assert.equal(response.status, 401);
  }
  assert.equal(f.statements.length, before);
  assert.equal((await worker.fetch(new Request(workerUrl), {
    CASTING_DB: f.db,
  })).status, 503);
});
test("state reads retain approvals but exclude portrait bytes", async () => {
  const f = fixture(), state = await f.remote.read();
  assert.equal(state.requests.R1.revision, 3);
  assert.equal(state.personalAdmin.passwordHash, "synthetic-test-hash");
  assert.equal(state.media[imageId].base64, undefined);
  assert.equal(JSON.stringify(state).includes(portrait.toString("base64")), false);
  const mediaQueries = f.statements.filter(s => /FROM casting_media/.test(s));
  assert.deepEqual(mediaQueries, ["SELECT id,content_type FROM casting_media"]);
});
test("one portrait retrieval performs one indexed media read, without loading the queue", async () => {
  const f = fixture(), before = f.statements.length;
  const media = await f.remote.getMedia(imageId);
  assert.equal(media.base64, portrait.toString("base64"));
  assert.deepEqual(f.statements.slice(before), [
    "SELECT content_type,base64 FROM casting_media WHERE id=?",
  ]);
  assert.equal(await f.remote.getMedia("a".repeat(64)), null);
});
test("two simultaneous edits preserve both changes and both audit events", async () => {
  const f = fixture();
  await Promise.all(["a", "b"].map(name => f.remote.transact(state => {
    state.instructions[name] = { message: name };
    return { result: name, events: [{
      productionId: "P1", at: "2026-12-12T00:00:00Z", actor: "synthetic",
      kind: "instruction", payload: { name },
    }] };
  })));
  const state = await f.remote.read();
  assert.deepEqual(Object.keys(state.instructions).sort(), ["a", "b"]);
  assert.equal(state.version, 9);
  assert.equal((await f.remote.history("P1")).length, 2);
});
test("stale commits and replayed commit IDs cannot alter records, images or events", async () => {
  const f = fixture(), before = await f.direct.read(), after = structuredClone(before);
  after.requests.R1.status = "reviewed";
  const update = { ...delta(before, after), mutationId: randomUUID() };
  await f.direct.commit(update);
  const replay = structuredClone(update);
  replay.upsert[0].data = JSON.stringify({ id: "R1", status: "unapproved-overwrite" });
  await assert.rejects(f.direct.commit(replay), e => e.status === 409);
  replay.mutationId = randomUUID();
  await assert.rejects(f.direct.commit(replay), e => e.code === "stale_store_version");
  const state = await f.direct.read();
  assert.equal(state.requests.R1.status, "reviewed");
  assert.equal(state.version, 8);
});
test("a failed audit insert rolls back the state change in the same SQL batch", async () => {
  const f = fixture(), before = await f.direct.read(), after = structuredClone(before);
  after.requests.R1.status = "reviewed";
  const event = { id: "duplicate", productionId: "P1", at: "now",
    actor: "synthetic", kind: "synthetic", payload: {} };
  const update = { ...delta(before, after, [event, event]), mutationId: randomUUID() };
  await assert.rejects(f.direct.commit(update), /UNIQUE constraint/);
  const state = await f.direct.read();
  assert.equal(state.version, 7);
  assert.equal(state.requests.R1.status, "pending");
  assert.equal(f.sqlite.prepare("SELECT COUNT(*) AS n FROM casting_events").get().n, 0);
  assert.equal(f.sqlite.prepare("SELECT COUNT(*) AS n FROM casting_commit_guard").get().n, 0);
});
test("image hash mismatches and oversized records are rejected before writes", async () => {
  const f = fixture(), before = await f.direct.read(), after = structuredClone(before);
  after.media[imageId] = { contentType: "image/jpeg", base64: Buffer.from("changed").toString("base64") };
  await assert.rejects(f.direct.commit({
    ...delta(before, after), mutationId: randomUUID(),
  }), e => e.code === "media_hash_mismatch");
  after.productions.big = { text: "x".repeat(1_800_001) };
  assert.throws(() => delta(before, after), e => e.code === "record_too_large");
  assert.equal((await f.direct.read()).version, 7);
});
test("the adapter cannot target another Worker or follow a configured foreign host", () => {
  assert.throws(() => createCloudflareStore({
    url: "https://other-app.odd-bird-f25a.workers.dev", token: secret,
  }), e => e.status === 503);
  assert.throws(() => createCloudflareStore({ token: secret }), e => e.status === 503);
});
async function http(f, action, { method = "GET", data, workerAuth = true, env = {} } = {}) {
  const credentials = {
    CASTING_ADMIN_EMAIL: "synthetic@example.invalid",
    CASTING_SETUP_TOKEN_HASH: "f".repeat(64),
    CASTING_SESSION_SECRET: "synthetic-existing-session-secret-unchanged",
    CASTING_WORKER_TOKEN: "synthetic-limited-codex-key-unchanged",
    CASTING_ORIGIN: "https://selfcastpro.example.invalid",
    ...env,
  };
  const headers = {};
  const res = {
    statusCode: 0, headers,
    setHeader(name, value) { headers[name.toLowerCase()] = value; },
    end(value) { this.body = value; },
  };
  await createHandler({ storeProvider: async () => f.remote, env: credentials })({
    method, url: "/api/casting-admin?action=" + action,
    headers: {
      ...(workerAuth ? { authorization: "Bearer " + credentials.CASTING_WORKER_TOKEN } : {}),
      origin: credentials.CASTING_ORIGIN, "content-type": "application/json",
    },
    ...(data === undefined ? {} : { body: data }),
  }, res);
  return res;
}
test("the existing authenticated media route uses one portrait read", async () => {
  const f = fixture();
  const response = await http(f, "media&id=" + imageId);
  assert.equal(response.statusCode, 200);
  assert.deepEqual(response.body, portrait);
  assert.deepEqual(f.statements, [
    "SELECT content_type,base64 FROM casting_media WHERE id=?",
  ]);
});
test("the existing personal login works against D1 without changing its password algorithm", async () => {
  const f = fixture();
  const meta = JSON.parse(f.sqlite.prepare("SELECT metadata FROM casting_head").get().metadata);
  meta.personalAdmin.passwordHash = hashPassword("synthetic-owner-password");
  f.sqlite.prepare("UPDATE casting_head SET metadata=?").run(JSON.stringify(meta));
  const response = await http(f, "login", {
    method: "POST", workerAuth: false,
    data: { email: "synthetic@example.invalid", password: "synthetic-owner-password" },
  });
  assert.equal(response.statusCode, 200);
  assert.match(response.headers["set-cookie"], /HttpOnly/);
  const state = await f.remote.read();
  assert.equal(state.personalAdmin.passwordHash, meta.personalAdmin.passwordHash);
});
test("the restricted Codex credential remains unable to approve requests", async () => {
  const f = fixture();
  const response = await http(f, "decision", { method: "POST", data: {
    id: "R1", revision: 3, decision: "approve",
  }});
  assert.equal(response.statusCode, 403);
  assert.equal((await f.remote.read()).requests.R1.status, "pending");
});
test("migration review rejects an API-view snapshot with missing private state", () => {
  assert.throws(() => preflight(JSON.stringify({
    version: 7, productions: [], requests: [], viewer: { role: "admin" },
  })), /full authoritative/);
});
test("canonical migration preflight counts and hashes data without returning private content", () => {
  const f = fixture();
  const raw = JSON.stringify({
    kind: "casting-canonical-export-v1", exportedAt: "2026-12-12T00:00:00Z",
    workspace: { id: "selfcast", version: 7, data: JSON.stringify(f.state) },
    events: [],
  });
  const manifest = preflight(raw);
  assert.equal(manifest.productions, 1);
  assert.equal(manifest.requests, 1);
  assert.equal(manifest.media, 1);
  assert.equal(manifest.sha256, createHash("sha256").update(raw).digest("hex"));
  assert.equal(JSON.stringify(manifest).includes("synthetic-test-hash"), false);
  assert.equal(manifest.private_data_transfer_approved_by_this_check, false);
});


test("server store key uses domain separation and cannot be derived from a limited worker token", () => {
  const env = { CASTING_STORE_KEY_MODE: "session-hmac-v1", CASTING_SESSION_SECRET: "synthetic-session-secret-over-32-characters" };
  const first = configuredStoreToken(env);
  assert.match(first, /^[a-f0-9]{64}$/);
  assert.notEqual(first, env.CASTING_SESSION_SECRET);
  assert.equal(first, configuredStoreToken(env));
  assert.notEqual(first, configuredStoreToken({ ...env, CASTING_SESSION_SECRET: "another-synthetic-session-secret-over-32-characters" }));
  assert.equal(configuredStoreToken({ CASTING_STORE_KEY_MODE: "session-hmac-v1", CASTING_WORKER_TOKEN: env.CASTING_SESSION_SECRET }), undefined);
  assert.equal(configuredStoreToken({ ...env, CASTING_STORE_TOKEN: "explicit-private-token" }), "explicit-private-token");
});


test("deployment configuration applies only to SelfcastPro production and leaves the input untouched", () => {
  const env = { VERCEL_PROJECT_ID: "prj_vCVlrPIBdno1GSt1k7EBvRYFsxDw", VERCEL_ENV: "production", CASTING_ADMIN_EMAIL: "synthetic@example.invalid" };
  const resolved = deploymentEnv(env);
  assert.equal(resolved.CASTING_STORE_URL, workerUrl);
  assert.equal(resolved.CASTING_STORE_KEY_MODE, "session-hmac-v1");
  assert.match(resolved.CASTING_RECOVERY_SETUP_TOKEN_HASH, /^[a-f0-9]{64}$/);
  assert.equal(resolved.CASTING_ALLOW_EXECUTION, "false");
  assert.equal(env.CASTING_STORE_URL, undefined);
  assert.equal(resolved.CASTING_ADMIN_EMAIL, env.CASTING_ADMIN_EMAIL);
});
test("other Vercel projects and preview builds receive no Casting Admin overrides", () => {
  for (const env of [
    { VERCEL_PROJECT_ID: "another-project", VERCEL_ENV: "production" },
    { VERCEL_PROJECT_ID: "prj_vCVlrPIBdno1GSt1k7EBvRYFsxDw", VERCEL_ENV: "preview" },
    {},
  ]) {
    assert.equal(deploymentEnv(env), env);
    assert.equal(deploymentEnv(env).CASTING_STORE_URL, undefined);
    assert.equal(deploymentEnv(env).CASTING_RECOVERY_SETUP_TOKEN_HASH, undefined);
  }
});
