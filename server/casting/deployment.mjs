// Public deployment configuration; no plaintext keys or setup links live here.
// This repository also builds other apps, so activate only this exact project.
const PROJECT_ID = "prj_vCVlrPIBdno1GSt1k7EBvRYFsxDw";
const CONFIG = {
  "CASTING_STORE_URL": "https://selfcast-casting-admin-store.odd-bird-f25a.workers.dev",
  "CASTING_STORE_KEY_MODE": "session-hmac-v1",
  "CASTING_RECOVERY_SETUP_TOKEN_HASH": "52940a46f460b1c826d703559bb65c7372b847017ea956ff983ef5805d1403b8",
  "CASTING_RECOVERY_SETUP_EXPIRES_AT": "2026-12-13T15:12:17Z",
  "CASTING_ALLOW_EXECUTION": "false"
};
export function deploymentEnv(env) {
  if (env.VERCEL_PROJECT_ID !== PROJECT_ID || env.VERCEL_ENV !== "production")
    return env;
  return { ...env, ...CONFIG };
}
