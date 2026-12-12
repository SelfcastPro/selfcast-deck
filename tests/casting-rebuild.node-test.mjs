import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { rebuild, importRebuildIntoEmptyLocalDatabase } from "../scripts/casting-rebuild.mjs";
const bytes = Buffer.from("synthetic portrait");
const id = createHash("sha256").update(bytes).digest("hex");
const media = { [id]: { contentType: "image/jpeg", base64: bytes.toString("base64") } };
const options = { sourceSha256: "a".repeat(64), rebuiltAt: "2026-12-12T14:00:00Z" };
function snapshot() { return {
  version: 54, serverTime: "2026-12-10T19:29:10Z",
  productions: [{ id: "P1", title: "Synthetic case", candidates: [
    { photoUrl: `/api/casting-admin?action=media&id=${id}` },
  ] }],
  requests: [{ id: "R1", productionId: "P1", status: "approved", approval: { at: "2026-12-10" } }],
  instructions: [{ id: "I1", productionId: "P1", body: "Synthetic internal instruction" }],
  progress: { P1: { clientEmailReportedSent: true } },
}; }
test("restart keeps exact historical approvals and notes without creating executable tasks", () => {
  const input = snapshot(), before = JSON.stringify(input);
  const out = rebuild(input, media, options);
  assert.deepEqual(out.state.requests, {});
  assert.deepEqual(out.state.instructions, {});
  assert.deepEqual(out.state.progress, {});
  const history = JSON.parse(out.events.find(e => e.production_id === "P1").payload);
  assert.deepEqual(history.requests, input.requests);
  assert.deepEqual(history.instructions, input.instructions);
  assert.deepEqual(history.progress, input.progress.P1);
  assert.equal(out.state.personalAdmin, undefined);
  assert.equal(out.state.recovery.authoritativeExport, false);
  assert.equal(JSON.stringify(input), before);
});
test("missing portrait, changed image bytes and duplicate IDs fail before import", () => {
  assert.throws(() => rebuild(snapshot(), {}, options), /image/);
  assert.throws(() => rebuild(snapshot(), { [id]: { ...media[id], base64: "d3Jvbmc=" } }, options), /image/);
  const s = snapshot(); s.productions.push(s.productions[0]);
  assert.throws(() => rebuild(s, media, options), /Duplicate/);
});
test("normalized rebuild imports once and refuses to replace an existing workspace", () => {
  const db = new DatabaseSync(":memory:");
  db.exec(readFileSync(new URL("../cloudflare/schema.sql", import.meta.url), "utf8"));
  const pkg = rebuild(snapshot(), media, options);
  importRebuildIntoEmptyLocalDatabase(db, pkg);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM casting_media").get().n, 1);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM casting_records WHERE bucket='requests'").get().n, 0);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM casting_events").get().n, 2);
  assert.throws(() => importRebuildIntoEmptyLocalDatabase(db, pkg), /Refusing/);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM casting_events").get().n, 2);
  db.close();
});
