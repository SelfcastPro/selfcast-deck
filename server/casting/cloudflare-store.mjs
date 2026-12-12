import { randomUUID, createHmac } from "node:crypto";
import { delta } from "../../cloudflare/d1-store.mjs";
// Domain separation keeps the existing private session key out of the store.
// A limited Codex worker token cannot derive this server-only key.
export function configuredStoreToken(env) {
  if (env.CASTING_STORE_TOKEN) return env.CASTING_STORE_TOKEN;
  if (env.CASTING_STORE_KEY_MODE === "session-hmac-v1" &&
      typeof env.CASTING_SESSION_SECRET === "string" && env.CASTING_SESSION_SECRET.length >= 32)
    return createHmac("sha256", env.CASTING_SESSION_SECRET)
      .update("selfcast-casting-admin/store/v1").digest("hex");
  return undefined;
}
const HOST = "selfcast-casting-admin-store.odd-bird-f25a.workers.dev";
export function createCloudflareStore({ url, token, fetcher = fetch } = {}) {
  let target;
  try { target = new URL(url); }
  catch { throw Object.assign(new Error("Casting Admin store is not configured."), {
    status: 503, code: "cloudflare_store_not_configured",
  }); }
  if (target.protocol !== "https:" || target.hostname !== HOST ||
      target.username || target.password || target.port ||
      target.search || target.hash || target.pathname !== "/" ||
      typeof token !== "string" || token.length < 32)
    throw Object.assign(new Error("Casting Admin store is not configured."), {
      status: 503, code: "cloudflare_store_not_configured",
    });
  async function call(path, body) {
    const response = await fetcher(new URL(path, target), {
      method: body === undefined ? "GET" : "POST",
      redirect: "error", cache: "no-store",
      headers: { Authorization: "Bearer " + token,
        ...(body === undefined ? {} : { "Content-Type": "application/json" }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(20000),
    });
    const data = await response.json();
    if (!response.ok) throw Object.assign(new Error(
      "Casting Admin storage is temporarily unavailable; no execution is confirmed.",
    ), { status: response.status, code: data.code || "cloudflare_store_error" });
    return data;
  }
  return {
    kind: "cloudflare-d1",
    read: () => call("/v1/state"),
    async getMedia(id) {
      try { return await call("/v1/media?id=" + encodeURIComponent(id)); }
      catch (e) { if (e.status === 404) return null; throw e; }
    },
    async transact(fn) {
      for (let attempt = 0; attempt < 5; attempt++) {
        const before = await this.read(), after = structuredClone(before);
        const { result, events = [] } = fn(after);
        for (const e of events) e.id ||= randomUUID();
        const update = { ...delta(before, after, events), mutationId: randomUUID() };
        try {
          await call("/v1/commit", update);
          return result;
        } catch (e) {
          // A definite CAS rejection is safe to retry. Network failures are not.
          if (e.status !== 409 || e.code !== "stale_store_version") throw e;
        }
      }
      throw Object.assign(new Error("The case changed. Refresh and retry."), {
        status: 409, code: "stale_store_version",
      });
    },
    async history(id, before = "9999") {
      const q = new URLSearchParams({ id, before });
      return (await call("/v1/history?" + q)).events;
    },
    async close() {},
  };
}
