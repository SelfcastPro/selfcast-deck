import { randomBytes } from "node:crypto";
import { mkdirSync, writeFileSync, existsSync } from "node:fs";
import { resolve } from "node:path";
import { hashPassword } from "../server/casting/auth.mjs";
const env = resolve(".env.casting.local");
if (existsSync(env)) {
  console.log("Local configuration already exists; preserved.");
  process.exit(0);
}
mkdirSync(".data", { recursive: true, mode: 0o700 });
const password = randomBytes(15).toString("base64url");
const config = {
  CASTING_ADMIN_EMAIL: "maria@local.selfcast",
  CASTING_ADMIN_PASSWORD_HASH: hashPassword(password),
  CASTING_SESSION_SECRET: randomBytes(48).toString("hex"),
  CASTING_WORKER_TOKEN: randomBytes(48).toString("hex"),
  CASTING_SQLITE_PATH: resolve(".data/casting-admin.sqlite"),
  CASTING_ORIGIN: "http://127.0.0.1:4317",
  CASTING_ALLOW_EXECUTION: "false",
};
writeFileSync(
  env,
  Object.entries(config)
    .map(([k, v]) => `${k}=${v}`)
    .join("\n") + "\n",
  { mode: 0o600 },
);
writeFileSync(
  ".data/local-access.json",
  JSON.stringify({ email: config.CASTING_ADMIN_EMAIL, password }, null, 2),
  { mode: 0o600 },
);
console.log(
  "Local private database and development login configured. Access details are in ignored .data/local-access.json. No hosted credentials changed.",
);
