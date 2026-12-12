import { createHash } from "node:crypto";
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { splitState } from "../cloudflare/d1-store.mjs";

const hash = (x) => createHash("sha256").update(x).digest("hex");
const protectedMedia = /action=media(?:&|&amp;)id=([a-f0-9]{64})/g;
function keyed(items, name) {
  if (!Array.isArray(items)) throw new Error(`Missing snapshot ${name}.`);
  const entries = items.map((x) => {
    if (!x.id || typeof x.id !== "string") throw new Error(`Invalid ${name} ID.`);
    return [x.id, structuredClone(x)];
  });
  if (new Set(entries.map(([id]) => id)).size !== entries.length)
    throw new Error(`Duplicate ${name} IDs.`);
  return Object.fromEntries(entries);
}

// A deliberate restart, NOT an authoritative Neon export. Historical tasks are
// retained in per-case history, never reactivated or treated as fresh approvals.
export function rebuild(snapshot, availableMedia, { sourceSha256, rebuiltAt } = {}) {
  if (!/^[a-f0-9]{64}$/.test(sourceSha256 || "") ||
      !Number.isFinite(Date.parse(rebuiltAt)) ||
      !Number.isFinite(Date.parse(snapshot.serverTime)) ||
      !Number.isSafeInteger(snapshot.version)) throw new Error("Missing recovery provenance.");
  const productions = keyed(snapshot.productions, "productions");
  const priorRequests = keyed(snapshot.requests, "requests");
  const priorInstructions = keyed(snapshot.instructions || [], "instructions");
  for (const x of [...Object.values(priorRequests), ...Object.values(priorInstructions)])
    if (!productions[x.productionId]) throw new Error("Historical item has no production.");
  const references = new Set([...JSON.stringify(snapshot).matchAll(protectedMedia)].map(x => x[1]));
  const media = {};
  for (const id of references) {
    const m = availableMedia[id];
    if (!m || !["image/jpeg", "image/png", "image/webp"].includes(m.contentType) ||
        typeof m.base64 !== "string" || m.base64.length > 1_400_000 ||
        hash(Buffer.from(m.base64, "base64")) !== id)
      throw new Error("A referenced image is missing or does not match its saved hash.");
    media[id] = { contentType: m.contentType, base64: m.base64 };
  }
  const recovery = {
    kind: "casting-rebuild-v1", sourceSha256, capturedAt: snapshot.serverTime,
    sourceVersion: snapshot.version, rebuiltAt,
    authoritativeExport: false, completeHistory: false,
    historicalRequests: Object.keys(priorRequests).length,
    historicalInstructions: Object.keys(priorInstructions).length,
    personalLoginMustBeSetUp: true, externalExecutionMustRemainDisabled: true,
    notice: "Rebuilt from a saved copy. Later changes are not confirmed. Previous tasks and notes are in History and have not been reactivated.",
  };
  const state = {
    version: 0, productions, requests: {}, instructions: {}, progress: {},
    translations: structuredClone(snapshot.translations || {}),
    profileIntros: structuredClone(snapshot.profileIntros || {}),
    authFailures: {}, reviewMarkers: {}, sync: null, media, recovery,
  };
  const events = [];
  for (const p of Object.values(productions)) {
    p.recovery = { capturedAt: recovery.capturedAt, laterChangesConfirmed: false };
    const requests = Object.values(priorRequests).filter(r => r.productionId === p.id);
    const instructions = Object.values(priorInstructions).filter(r => r.productionId === p.id);
    const progress = snapshot.progress?.[p.id] || null;
    if (requests.length || instructions.length || progress) events.push({
      id: hash(sourceSha256 + "\0" + p.id), production_id: p.id,
      at: rebuiltAt, actor: "Selfcast local rebuild", kind: "recovery_snapshot",
      payload: JSON.stringify({ capturedAt: recovery.capturedAt, requests, instructions,
        progress, note: recovery.notice }),
    });
  }
  events.push({ id: hash(sourceSha256 + "\0*recovery"), production_id: "*recovery",
    at: rebuiltAt, actor: "Selfcast local rebuild", kind: "workspace_rebuilt",
    payload: JSON.stringify(recovery) });
  // Enforce Cloudflare's prepared row-size bounds before producing a package.
  splitState(state);
  for (const e of events)
    if (Buffer.byteLength(e.payload) > 1_800_000) throw new Error("Recovery history row is too large.");
  return { kind: "casting-rebuild-package-v1", state, events };
}

export function importRebuildIntoEmptyLocalDatabase(db, pkg) {
  if (pkg.kind !== "casting-rebuild-package-v1") throw new Error("Wrong package kind.");
  const tables = ["casting_head", "casting_records", "casting_media", "casting_events", "casting_commit_guard"];
  db.exec("BEGIN IMMEDIATE");
  try {
    for (const t of tables)
      if (db.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get().n)
        throw new Error("Refusing to overwrite an existing workspace.");
    const parts = splitState(pkg.state);
    for (const r of parts.records)
      db.prepare("INSERT INTO casting_records VALUES (?,?,?)").run(r.bucket, r.id, r.data);
    for (const [id, m] of Object.entries(pkg.state.media))
      db.prepare("INSERT INTO casting_media VALUES (?,?,?)").run(id, m.contentType, m.base64);
    for (const e of pkg.events)
      db.prepare("INSERT INTO casting_events VALUES (?,?,?,?,?,?)")
        .run(e.id, e.production_id, e.at, e.actor, e.kind, e.payload);
    db.prepare("INSERT INTO casting_head VALUES ('selfcast',0,'local-rebuild',?)").run(parts.metadata);
    db.exec("COMMIT");
  } catch (e) { db.exec("ROLLBACK"); throw e; }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [snapshotPath, mediaPath, outDir] = process.argv.slice(2);
  if (!outDir) throw new Error("Usage: node rebuild-from-snapshot.mjs SNAPSHOT MEDIA_MAP OUTPUT_DIR");
  const raw = readFileSync(snapshotPath, "utf8");
  const pkg = rebuild(JSON.parse(raw), JSON.parse(readFileSync(mediaPath, "utf8")), {
    sourceSha256: hash(raw), rebuiltAt: new Date().toISOString(),
  });
  mkdirSync(outDir, { recursive: true, mode: 0o700 });
  const packageRaw = JSON.stringify(pkg);
  writeFileSync(resolve(outDir, "private-rebuild-package.json"), packageRaw, { mode: 0o600, flag: "wx" });
  const dbPath = resolve(outDir, "private-rebuilt-preview.sqlite");
  // Exclusive file creation prevents an accidental rerun from replacing data.
  writeFileSync(dbPath, "", { mode: 0o600, flag: "wx" });
  const db = new DatabaseSync(dbPath);
  db.exec(readFileSync(new URL("../cloudflare/schema.sql", import.meta.url), "utf8"));
  importRebuildIntoEmptyLocalDatabase(db, pkg);
  if (db.prepare("PRAGMA integrity_check").get().integrity_check !== "ok")
    throw new Error("Local rebuild integrity check failed.");
  db.close();
  const review = {
    kind: pkg.kind, packageSha256: hash(packageRaw), packageBytes: Buffer.byteLength(packageRaw),
    capturedAt: pkg.state.recovery.capturedAt, sourceVersion: pkg.state.recovery.sourceVersion,
    productions: Object.keys(pkg.state.productions).length,
    candidates: Object.values(pkg.state.productions).reduce((n, p) => n + (p.candidates?.length || 0), 0),
    protectedImages: Object.keys(pkg.state.media).length,
    archivedRequests: pkg.state.recovery.historicalRequests,
    archivedInstructions: pkg.state.recovery.historicalInstructions,
    recoveryEvents: pkg.events.length, activeRequests: 0, activeInstructions: 0,
    fullHistoryRecovered: false, loginRecovered: false,
    uploaded: false, deployed: false, sourceDatabaseModified: false,
    sourceFile: resolve(snapshotPath), previewDatabase: dbPath,
  };
  writeFileSync(resolve(outDir, "rebuild-review.json"), JSON.stringify(review, null, 2) + "\n", { mode: 0o600 });
  console.log(JSON.stringify(review, null, 2));
}
