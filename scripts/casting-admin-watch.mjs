// Optional local bridge: active Codex chats continue writing their existing
// registers, and this process imports changed snapshots into Maria's inbox.
import { statSync, existsSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { spawn } from "node:child_process";
const workspace = process.argv[2] || process.env.CASTING_WORKSPACE_ROOT;
if (!workspace)
  throw new Error("Pass the local Selfcast Platform workspace path.");
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const files = [
  "outputs/casting-research-europe-20261209/casting-register-komplet-20261210.json",
  "outputs/casting-research-europe-20261209/kontaktmails-alle-castingfund-20261210.json",
  "outputs/casting-research-europe-20261209/screening-research-handoff-20261210.json",
  "outputs/casting-followup-20261209/role-registry.json",
  "outputs/casting-followup-20261209/screening/role-visual-register.json",
  "outputs/casting-followup-20261209/screening/first-delivery-20261210/board-data.json",
  "outputs/casting-followup-20261209/screening/first-delivery-20261210/talent-messages.json",
  "outputs/casting-followup-20261209/screening/first-delivery-20261210/proposed-actions.json",
  "output/europe-casting-drafts-20261209/role-drafts.json",
  "output/europe-casting-drafts-20261210/role-drafts.json",
];
let last = "",
  running = false,
  child;
function signature() {
  return files
    .map((f) => {
      const p = resolve(workspace, f);
      if (!existsSync(p)) return f + ":missing";
      const s = statSync(p);
      return `${f}:${s.mtimeMs}:${s.size}`;
    })
    .join("|");
}
function tick() {
  if (running) return;
  const next = signature();
  if (next === last) return;
  running = true;
  child = spawn(
    process.execPath,
    [resolve(root, "scripts/casting-admin-import.mjs"), workspace],
    { cwd: root, env: process.env, stdio: ["ignore", "pipe", "pipe"] },
  );
  let error = "";
  child.stdout.on("data", (d) => process.stdout.write(d));
  child.stderr.on("data", (d) => {
    error += d;
  });
  child.on("close", (code) => {
    running = false;
    if (code === 0) last = next;
    else
      console.error(
        "Local import did not complete; prior data kept. Retrying on next check.",
        error.slice(-400),
      );
  });
}
tick();
const timer = setInterval(tick, 30000);
function stop() {
  clearInterval(timer);
  child?.kill();
  process.exit(0);
}
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
console.log(
  "Local Codex register bridge running; checks for changes every 30 seconds. No external actions are executed.",
);
