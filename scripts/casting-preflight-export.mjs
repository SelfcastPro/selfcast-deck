import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { splitState } from "../cloudflare/d1-store.mjs";
export function preflight(raw) {
  const input = JSON.parse(raw);
  if (input.kind !== "casting-canonical-export-v1" ||
      input.workspace?.id !== "selfcast" ||
      !Number.isSafeInteger(input.workspace.version) ||
      typeof input.workspace.data !== "string" ||
      !Array.isArray(input.events) ||
      !Number.isFinite(Date.parse(input.exportedAt)))
    throw new Error("A full authoritative Casting Admin database export is required. API-view snapshots are incomplete.");
  const state = JSON.parse(input.workspace.data);
  if (Array.isArray(state.productions) || Array.isArray(state.requests) ||
      !state.productions || !state.requests ||
      typeof state.personalAdmin?.passwordHash !== "string")
    throw new Error("The canonical private login and keyed production/request records are missing.");
  const parts = splitState({ ...state, version: input.workspace.version });
  const media = Object.entries(state.media || {});
  for (const [id, m] of media) {
    if (!["image/jpeg", "image/png", "image/webp"].includes(m.contentType) ||
        typeof m.base64 !== "string" || m.base64.length > 1_400_000 ||
        createHash("sha256").update(Buffer.from(m.base64, "base64")).digest("hex") !== id)
      throw new Error("Media completeness/hash validation failed.");
  }
  const ids = new Set();
  for (const e of input.events) {
    if (!e.id || ids.has(e.id) || !e.production_id || !e.at ||
        !e.actor || !e.kind || typeof e.payload !== "string")
      throw new Error("Audit events are incomplete or duplicated.");
    JSON.parse(e.payload);
    ids.add(e.id);
  }
  return {
    kind: "casting-migration-preflight-v1",
    sha256: createHash("sha256").update(raw).digest("hex"),
    exportedAt: input.exportedAt,
    version: input.workspace.version,
    productions: Object.keys(state.productions).length,
    requests: Object.keys(state.requests).length,
    instructions: Object.keys(state.instructions || {}).length,
    media: media.length, events: input.events.length,
    normalized_records: parts.records.length,
    private_login_present: true,
    package_bytes: Buffer.byteLength(raw),
    latest_source_version_must_be_rechecked_before_switching: true,
    private_data_transfer_approved_by_this_check: false,
  };
}
if (process.argv[1]?.endsWith("preflight-export.mjs")) {
  if (!process.argv[2]) throw new Error("Pass a PRIVATE canonical export path. This command never uploads data.");
  console.log(JSON.stringify(preflight(readFileSync(process.argv[2], "utf8")), null, 2));
}
