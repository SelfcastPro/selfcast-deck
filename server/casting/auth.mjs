import {
  randomBytes,
  scryptSync,
  timingSafeEqual,
  createHmac,
  createHash,
} from "node:crypto";
export const COOKIE = "casting_session";
export function hashPassword(password, salt = randomBytes(16).toString("hex")) {
  return `${salt}:${scryptSync(password, salt, 64).toString("hex")}`;
}
export function verifyPassword(password, encoded) {
  try {
    const [salt, digest] = encoded.split(":");
    const expected = Buffer.from(digest, "hex");
    const supplied = scryptSync(password, salt, 64);
    return (
      supplied.length === expected.length && timingSafeEqual(supplied, expected)
    );
  } catch {
    return false;
  }
}
export function safeEqual(a, b) {
  const x = createHash("sha256")
    .update(String(a || ""))
    .digest();
  const y = createHash("sha256")
    .update(String(b || ""))
    .digest();
  return Boolean(a && b) && timingSafeEqual(x, y);
}
export function authConfigured(env = process.env) {
  return Boolean(
    env.CASTING_ADMIN_EMAIL &&
    (env.CASTING_ADMIN_PASSWORD_HASH ||
      (env.CASTING_RECOVERY_SETUP_TOKEN_HASH || env.CASTING_SETUP_TOKEN_HASH)?.length === 64) &&
    env.CASTING_SESSION_SECRET?.length >= 32,
  );
}
export function issueSession(email, env = process.env) {
  if (!authConfigured(env)) throw new Error("Adminlogin er ikke konfigureret.");
  const payload = Buffer.from(
    JSON.stringify({
      email,
      expires: Date.now() + 7 * 86400000,
      nonce: randomBytes(12).toString("hex"),
    }),
  ).toString("base64url");
  return `${payload}.${createHmac("sha256", env.CASTING_SESSION_SECRET).update(payload).digest("base64url")}`;
}
export function identity(req, env = process.env) {
  if (
    safeEqual(
      req.headers?.authorization,
      `Bearer ${env.CASTING_WORKER_TOKEN || ""}`,
    ) &&
    env.CASTING_WORKER_TOKEN?.length >= 32
  )
    return { role: "worker", name: "Codex" };
  if (!authConfigured(env)) return null;
  const cookie = (req.headers?.cookie || "")
    .split(";")
    .map((s) => s.trim())
    .find((s) => s.startsWith(COOKIE + "="))
    ?.slice(COOKIE.length + 1);
  if (!cookie) return null;
  try {
    const [payload, mac] = cookie.split(".");
    const expected = createHmac("sha256", env.CASTING_SESSION_SECRET)
      .update(payload)
      .digest("base64url");
    if (!safeEqual(mac, expected)) return null;
    const session = JSON.parse(Buffer.from(payload, "base64url").toString());
    return session.expires > Date.now() &&
      session.email === env.CASTING_ADMIN_EMAIL
      ? { role: "admin", name: session.email }
      : null;
  } catch {
    return null;
  }
}
export function sameOrigin(req, env = process.env) {
  if (!req.headers?.origin) return false;
  try {
    const origin = new URL(req.headers.origin);
    const expected = env.CASTING_ORIGIN || `https://${req.headers.host}`;
    return origin.origin === new URL(expected).origin;
  } catch {
    return false;
  }
}
