import { createD1Store } from "./d1-store.mjs";
const MAX_BODY_BYTES = 3_000_000;
const encoder = new TextEncoder();
const reply = (status, data) => new Response(JSON.stringify(data), {
  status, headers: { "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store, private", "X-Content-Type-Options": "nosniff" },
});
async function authorized(request, secret) {
  if (typeof secret !== "string" || secret.length < 32) return false;
  const supplied = (request.headers.get("Authorization") || "").replace(/^Bearer /, "");
  if (!supplied || supplied.length > 1024) return false;
  const hashes = await Promise.all([secret, supplied].map(s =>
    crypto.subtle.digest("SHA-256", encoder.encode(s))));
  const a = new Uint8Array(hashes[0]), b = new Uint8Array(hashes[1]);
  let different = 0;
  for (let i = 0; i < a.length; i++) different |= a[i] ^ b[i];
  return different === 0;
}
async function rawBody(request) {
  if (!request.headers.get("content-type")?.startsWith("application/json"))
    throw Object.assign(new Error("expected_json"), { status: 415 });
  const reader = request.body?.getReader();
  if (!reader) throw Object.assign(new Error("missing_body"), { status: 400 });
  const chunks = [];
  let size = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_BODY_BYTES) {
      await reader.cancel();
      throw Object.assign(new Error("body_too_large"), { status: 413 });
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(size);
  let at = 0;
  for (const c of chunks) { bytes.set(c, at); at += c.length; }
  return new TextDecoder().decode(bytes);
}
async function body(request) { return JSON.parse(await rawBody(request)); }
export default {
  async fetch(request, env) {
    // Missing secret/binding means no database operations and no public data.
    if (!env.CASTING_DB || typeof env.CASTING_STORE_SECRET !== "string" ||
        env.CASTING_STORE_SECRET.length < 32)
      return reply(503, { code: "store_not_configured" });
    if (!await authorized(request, env.CASTING_STORE_SECRET))
      return reply(401, { code: "unauthorized" });
    const url = new URL(request.url), store = createD1Store(env.CASTING_DB);
    try {
      if (request.method === "POST" && url.pathname === "/v1/rebuild") {
        // Off by default. Only the exact reviewed package is accepted, and only
        // while every workspace table is empty. No reset or overwrite route.
        if (!/^[a-f0-9]{64}$/.test(env.CASTING_REBUILD_SHA256 || ""))
          return reply(404, { code: "route_not_found" });
        const raw = await rawBody(request);
        const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode(raw)));
        const hash = [...digest].map(n => n.toString(16).padStart(2, "0")).join("");
        if (hash !== env.CASTING_REBUILD_SHA256)
          return reply(409, { code: "unreviewed_rebuild_package" });
        return reply(200, { ...await store.importRebuild(JSON.parse(raw)), sha256: hash });
      }
      if (request.method === "GET" && url.pathname === "/v1/state")
        return reply(200, await store.read());
      if (request.method === "GET" && url.pathname === "/v1/media") {
        const media = await store.getMedia(url.searchParams.get("id"));
        return reply(media ? 200 : 404, media || { code: "media_not_found" });
      }
      if (request.method === "GET" && url.pathname === "/v1/history")
        return reply(200, { events: await store.history(url.searchParams.get("id"),
          url.searchParams.get("before") || "9999") });
      if (request.method === "POST" && url.pathname === "/v1/commit")
        return reply(200, await store.commit(await body(request)));
      return reply(404, { code: "route_not_found" });
    } catch (e) {
      const status = e.status || (e instanceof SyntaxError ? 400 : 500);
      // Do not log request bodies, passwords, private records, or secrets.
      return reply(status, { code: e.code || (status === 500 ? "store_error" : "invalid_request") });
    }
  },
};
