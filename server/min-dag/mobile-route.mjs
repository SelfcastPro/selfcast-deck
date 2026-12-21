// Optional SelfcastPro adapter, intended for server/min-dag/. Not mounted here.
// api/min-dag.js: export { default } from "../server/min-dag/mobile-route.mjs";
import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from "node:crypto";
import { Buffer } from "node:buffer";
import { validateSnapshot } from "./min-dag.mjs";

const PROJECT = "prj_vCVlrPIBdno1GSt1k7EBvRYFsxDw";
const HOST = "selfcastpro.com";
const ORIGIN = "https://" + HOST;
const SLOT = "sealedMorningV1";
const LIMIT = 32 * 1024, FRAME = 64 * 1024;
const KNOWN_KEYS = new Set([
  SLOT, "version", "personalAdmin", "authFailures", "media", "productions", "requests",
  "instructions", "progress", "reviewMarkers", "recovery", "sync", "translations", "profileIntros",
]);
const validKey = s => typeof s === "string" && /^[a-zA-Z0-9_-]{1,48}$/.test(s) &&
  !Object.hasOwn(Object.prototype, s) && s !== "prototype";
const fields = (obj, keys) => obj && Object.getPrototypeOf(obj) === Object.prototype &&
  Object.keys(obj).length === keys.length && keys.every(k => Object.hasOwn(obj, k));
const date = s => typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s) &&
  Number.isFinite(Date.parse(s)) && new Date(s).toISOString().slice(0, 10) === s;
const version = v => Number.isSafeInteger(v) && v > 0 && v < Number.MAX_SAFE_INTEGER;

class Failure extends Error {
  constructor(status, code) { super(code); this.status = status; }
}
function check(ok, status = 400, code = "invalid_request") {
  if (!ok) throw new Failure(status, code);
}
function configured(ok) { check(ok, 503, "disabled"); }
function allow(ok) { check(ok, 403, "denied"); }
function current(ok) { check(ok, 409, "refresh_required"); }

async function loadCasting() {
  const { identity, authConfigured, COOKIE } = await import("../casting/auth.mjs");
  const { deploymentEnv } = await import("../casting/deployment.mjs");
  const { getStore } = await import("../casting/store.mjs");
  return { identity, authConfigured, COOKIE, deploymentEnv, getStore };
}

function configuration(raw, casting) {
  configured(raw.VERCEL === "1" && raw.NODE_ENV === "production" &&
    raw.VERCEL_PROJECT_ID === PROJECT && raw.VERCEL_ENV === "production" &&
    (raw.VERCEL_TARGET_ENV === undefined || raw.VERCEL_TARGET_ENV === "production"));
  const env = casting.deploymentEnv(raw);
  const email = env.CASTING_ADMIN_EMAIL;
  configured(casting.authConfigured(env) && typeof email === "string" &&
    /^[^\s,;@]+@[^\s,;@]+$/.test(email) &&
    (env.CASTING_ORIGIN === undefined || env.CASTING_ORIGIN === ORIGIN) &&
    (env.MIN_DAG_OWNER_EMAIL === undefined || env.MIN_DAG_OWNER_EMAIL === email) &&
    !env.CASTING_ADMIN_EMAILS && !env.CASTING_ADMINS && !env.CASTING_USERS &&
    env.CASTING_STORE_KEY_MODE === "session-hmac-v1" &&
    typeof env.CASTING_SESSION_SECRET === "string" &&
    env.CASTING_SESSION_SECRET !== env.CASTING_WORKER_TOKEN &&
    env.CASTING_SESSION_SECRET !== env.CASTING_STORE_TOKEN &&
    !(env.CASTING_STORE_TOKEN && env.CASTING_STORE_TOKEN === env.CASTING_WORKER_TOKEN));
  return env;
}

function authorize(req, env, casting) {
  const h = req.headers;
  allow(h.host === HOST && (h["x-forwarded-host"] === undefined || h["x-forwarded-host"] === HOST) &&
    (h["x-forwarded-proto"] === undefined || h["x-forwarded-proto"] === "https"));
  const actor = casting.identity(req, env);
  check(actor, 401, "login_required");
  if (actor.role === "worker") {
    allow(req.method === "POST" && h.cookie === undefined && h.origin === undefined &&
      h.referer === undefined && !Object.keys(h).some(k => k.startsWith("sec-fetch-")) &&
      typeof h.authorization === "string" && h.authorization.startsWith("Bearer "));
    return "worker";
  }
  allow(actor.role === "admin" && actor.name === env.CASTING_ADMIN_EMAIL &&
    h.authorization === undefined &&
    (h.origin === ORIGIN || (req.method === "GET" && h.origin === undefined)) &&
    (h["sec-fetch-site"] === undefined || h["sec-fetch-site"] === "same-origin"));
  const cookies = h.cookie.split(";").map(s => s.trim()).filter(s => s.startsWith(casting.COOKIE + "="));
  allow(cookies.length === 1);
  return req.method === "GET" ? "read" : "decide";
}

// Parallel Casting work may add unrelated metadata. Review new authentication
// fields before enabling this route with any expanded login model.
const loginField = /admin|account|credential|owner|password|identity|identities|member|user|login|session|auth|permission|principal|staff|access|(?:^|_)roles?$/i;

// The existing login uses the environment hash first, otherwise the single
// personalAdmin. Never accept two different accounts or alternate hashes.
function personalAccount(state, env) {
  const hash = value => typeof value === "string" && /^[a-f0-9]{32}:[a-f0-9]{128}$/i.test(value);
  const account = state.personalAdmin;
  configured(Object.keys(state).every(k => KNOWN_KEYS.has(k) || !loginField.test(k)));
  if (account == null) {
    configured(hash(env.CASTING_ADMIN_PASSWORD_HASH));
    return { email: env.CASTING_ADMIN_EMAIL.toLowerCase(), createdAt: "env-owner-v1" };
  }
  configured(fields(account, ["email", "passwordHash", "createdAt"]) &&
    account.email === env.CASTING_ADMIN_EMAIL.toLowerCase() &&
    hash(account.passwordHash) &&
    typeof account.createdAt === "string" && Number.isFinite(Date.parse(account.createdAt)) &&
    (!env.CASTING_ADMIN_PASSWORD_HASH || env.CASTING_ADMIN_PASSWORD_HASH === account.passwordHash));
  return account;
}

// Cloudflare receives fixed-size authenticated ciphertext. Its internal
// metadata and global counter remain shared with the Casting Admin store.
function vault(env, account) {
  const context = Buffer.from(JSON.stringify([SLOT, PROJECT, ORIGIN, account.email, account.createdAt]));
  const key = hkdfSync("sha256", env.CASTING_SESSION_SECRET, "selfcastpro/min-dag/v1", context, 32);
  return {
    seal(data) {
      const payload = Buffer.from(JSON.stringify(data));
      configured(payload.length <= FRAME - 4);
      const frame = Buffer.alloc(FRAME);
      frame.writeUInt32BE(payload.length);
      payload.copy(frame, 4);
      const iv = randomBytes(12);
      const cipher = createCipheriv("aes-256-gcm", key, iv);
      cipher.setAAD(context);
      return Buffer.concat([iv, cipher.update(frame), cipher.final(), cipher.getAuthTag()]).toString("base64");
    },
    open(encoded) {
      configured(typeof encoded === "string" && encoded.length === Math.ceil((FRAME + 28) / 3) * 4);
      const bytes = Buffer.from(encoded, "base64");
      configured(bytes.length === FRAME + 28 && bytes.toString("base64") === encoded);
      const decipher = createDecipheriv("aes-256-gcm", key, bytes.subarray(0, 12));
      decipher.setAAD(context);
      decipher.setAuthTag(bytes.subarray(-16));
      const frame = Buffer.concat([decipher.update(bytes.subarray(12, -16)), decipher.final()]);
      const length = frame.readUInt32BE();
      configured(length > 0 && length <= FRAME - 4);
      return JSON.parse(frame.subarray(4, length + 4).toString("utf8"));
    },
  };
}

async function parseBody(req) {
  const h = req.headers;
  check(/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(h["content-type"] || "") &&
    h["content-encoding"] === undefined, 415, "json_required");
  const size = n => check(Number.isSafeInteger(n) && n >= 0 && n <= LIMIT, 413, "too_large");
  if (h["content-length"] !== undefined) size(Number(h["content-length"]));
  try {
    let raw = req.body;
    if (raw === undefined) {
      const chunks = [];
      let total = 0;
      for await (const chunk of req) {
        const part = Buffer.from(chunk);
        size(total += part.length);
        chunks.push(part);
      }
      raw = Buffer.concat(chunks);
    }
    if (Buffer.isBuffer(raw)) {
      size(raw.length);
      raw = new TextDecoder("utf-8", { fatal: true }).decode(raw);
    }
    if (typeof raw !== "string") raw = JSON.stringify(raw);
    size(Buffer.byteLength(raw));
    return JSON.parse(raw);
  } catch (e) {
    if (e instanceof Failure) throw e;
    throw new Failure(400, "invalid_request");
  }
}

function morning(data) {
  const snapshot = validateSnapshot(data);
  check(snapshot.day && snapshot.items.every(item => validKey(item.id) && validKey(item.revision)));
  return snapshot;
}
function validDecision({ status, reviewOn, revision }) {
  return validKey(revision) && ["now", "later", "waiting", "done", null].includes(status) &&
    (reviewOn === null || (["later", "waiting"].includes(status) && date(reviewOn)));
}
function command(action, body) {
  if (action === "worker") {
    if (body?.action === "preflight") {
      check(fields(body, ["action"]));
      return { action: "preflight" };
    }
    action = "publish";
  }
  allow(body?.action === action);
  if (action === "publish") {
    check(fields(body, ["action", "snapshot"]));
    try { return { action, snapshot: morning(body.snapshot) }; }
    catch { throw new Failure(400, "invalid_snapshot"); }
  }
  check(fields(body, ["action", "id", "status", "reviewOn", "revision", "version"]) &&
    validKey(body.id) && version(body.version) && validDecision(body));
  return body;
}

function existing(state, box) {
  if (!Object.hasOwn(state, SLOT)) return null;
  try {
    const saved = box.open(state[SLOT]);
    configured(fields(saved, ["snapshot", "decisions", "version"]) && version(saved.version));
    const snapshot = morning(saved.snapshot);
    const decisions = Object.create(null);
    configured(saved.decisions && Object.getPrototypeOf(saved.decisions) === Object.prototype);
    for (const [id, entry] of Object.entries(saved.decisions)) {
      const { revision, status, reviewOn = null, at } = entry;
      configured((fields(entry, ["status", "revision", "reviewOn", "at"]) ||
        fields(entry, ["status", "revision", "at"])) && status !== null &&
        validDecision({ status, revision, reviewOn }) && typeof at === "string" &&
        new Date(at).toISOString() === at &&
        snapshot.items.some(item => item.id === id && item.revision === revision));
      decisions[id] = entry;
    }
    return { snapshot, decisions, version: saved.version };
  } catch {
    // Never overwrite unreadable state, even on a new publish.
    throw new Failure(503, "unavailable");
  }
}

function change(state, env, input) {
  const box = vault(env, personalAccount(state, env));
  const previous = existing(state, box);
  const nextVersion = (previous?.version ?? 0) + 1;
  configured(version(nextVersion));
  if (input.action === "publish") {
    const { snapshot } = input;
    current(!previous || (snapshot.day >= previous.snapshot.day &&
      Date.parse(snapshot.asOf) > Date.parse(previous.snapshot.asOf)));
    const decisions = Object.create(null);
    for (const item of snapshot.items) {
      const prior = previous?.decisions[item.id];
      if (prior?.revision === item.revision) decisions[item.id] = prior;
    }
    state[SLOT] = box.seal({ snapshot, decisions, version: nextVersion });
    return { result: { ok: true }, events: [] };
  }
  const { id, status, reviewOn, revision } = input;
  current(previous && previous.version === input.version &&
    previous.snapshot.items.some(item => item.id === id && item.revision === revision));
  if (status === null) delete previous.decisions[id];
  else previous.decisions[id] = { status, revision, ...(reviewOn ? { reviewOn } : {}), at: new Date().toISOString() };
  previous.version = nextVersion;
  state[SLOT] = box.seal(previous);
  return { result: previous, events: [] };
}

export function createMobileRoute({ env, load = loadCasting } = {}) {
  return async function minDag(req, res) {
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    res.setHeader("Cache-Control", "no-store, private");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Cross-Origin-Resource-Policy", "same-origin");
    res.setHeader("Content-Security-Policy", "default-src 'none'; frame-ancestors 'none'");
    const reply = (status, data) => {
      res.statusCode = status;
      res.end(JSON.stringify(data));
    };
    try {
      check(req.url === "/api/min-dag", 404, "not_found");
      if (!["GET", "POST"].includes(req.method)) {
        res.setHeader("Allow", "GET, POST");
        throw new Failure(405, "method_not_allowed");
      }
      const casting = await load();
      const config = configuration(env ?? process.env, casting);
      const action = authorize(req, config, casting);
      const input = action === "read" ? null : command(action, await parseBody(req));
      const store = await casting.getStore();
      configured(store.kind === "cloudflare-d1");
      if (action === "read" || input.action === "preflight") {
        const state = await store.read();
        const data = existing(state, vault(config, personalAccount(state, config)));
        // Same result whether or not a valid sealed summary already exists.
        if (action === "worker") return reply(200, { ok: true });
        check(data, 404, "no_snapshot");
        return reply(200, data);
      }
      const result = await store.transact(state => change(state, config, input));
      return reply(200, action === "worker" ? { ok: true } : result);
    } catch (e) {
      if (e instanceof Failure) return reply(e.status, { code: e.message });
      if (e?.code === "stale_store_version") return reply(409, { code: "refresh_required" });
      return reply(503, { code: "unavailable" });
    }
  };
}

export default createMobileRoute();
