export const MAPS = [
  "productions", "requests", "instructions", "progress",
  "translations", "profileIntros", "authFailures",
];
const MAX_ROW_BYTES = 1_800_000;
const MAX_CHANGES = 400;
const SAFE_ID = /^[a-f0-9]{64}$/;
const encoder = new TextEncoder();
function problem(status, code) {
  return Object.assign(new Error(code), { status, code });
}
function json(value) {
  const text = JSON.stringify(value);
  if (typeof text !== "string" || encoder.encode(text).length > MAX_ROW_BYTES)
    throw problem(413, "record_too_large");
  return text;
}
function key(value) {
  if (typeof value !== "string" || !value || value.length > 300)
    throw problem(400, "invalid_record_key");
  return value;
}
async function validateMedia(m) {
  if (!SAFE_ID.test(m.id || "") ||
      !["image/jpeg", "image/png", "image/webp"].includes(m.contentType) ||
      typeof m.base64 !== "string" || m.base64.length > 1_400_000 ||
      !/^[a-zA-Z0-9+/=]+$/.test(m.base64)) throw problem(400, "invalid_media");
  const bytes = Uint8Array.from(atob(m.base64), c => c.charCodeAt(0));
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  if ([...digest].map(n => n.toString(16).padStart(2, "0")).join("") !== m.id)
    throw problem(400, "media_hash_mismatch");
}
export function splitState(state) {
  const metadata = { ...state };
  delete metadata.version;
  delete metadata.media;
  const records = [];
  for (const bucket of MAPS) {
    delete metadata[bucket];
    for (const [id, value] of Object.entries(state[bucket] || {}))
      records.push({ bucket, id: key(id), data: json(value) });
  }
  return { metadata: json(metadata), records };
}
export function delta(before, after, events = []) {
  const old = splitState(before), next = splitState(after);
  const previous = new Map(old.records.map(r => [r.bucket + "\0" + r.id, r.data]));
  const current = new Set(next.records.map(r => r.bucket + "\0" + r.id));
  const remove = old.records.filter(r => !current.has(r.bucket + "\0" + r.id))
    .map(({ bucket, id }) => ({ bucket, id }));
  const upsert = next.records.filter(r => previous.get(r.bucket + "\0" + r.id) !== r.data);
  const media = Object.entries(after.media || {})
    .filter(([, m]) => typeof m.base64 === "string")
    .map(([id, m]) => ({ id, ...m }));
  const removeMedia = Object.keys(before.media || {})
    .filter(id => !Object.hasOwn(after.media || {}, id));
  return { expectedVersion: before.version, metadata: next.metadata,
    upsert, remove, media, removeMedia, events };
}
export function createD1Store(db) {
  const stmt = (sql, args = []) => db.prepare(sql).bind(...args);
  const gate = "EXISTS (SELECT 1 FROM casting_head WHERE id='selfcast' AND mutation_id=?)";
  return {
    kind: "cloudflare-d1",
    async importRebuild(pkg) {
      const state = pkg?.state;
      if (pkg?.kind !== "casting-rebuild-package-v1" || !state || state.version !== 0 ||
          state.recovery?.kind !== "casting-rebuild-v1" || state.personalAdmin ||
          Object.keys(state.requests || {}).length || Object.keys(state.instructions || {}).length ||
          Object.keys(state.progress || {}).length || !Array.isArray(pkg.events))
        throw problem(400, "invalid_rebuild");
      const parts = splitState(state), media = Object.entries(state.media || {});
      const statements = [stmt(
        "INSERT INTO casting_commit_guard(id,expected,actual) VALUES ('rebuild',0," +
        "(SELECT COUNT(*) FROM casting_head)+(SELECT COUNT(*) FROM casting_records)+" +
        "(SELECT COUNT(*) FROM casting_media)+(SELECT COUNT(*) FROM casting_events)+" +
        "(SELECT COUNT(*) FROM casting_commit_guard))",
      )];
      for (const r of parts.records)
        statements.push(stmt("INSERT INTO casting_records VALUES (?,?,?)", [r.bucket, r.id, r.data]));
      for (const [id, m] of media) {
        await validateMedia({ id, ...m });
        statements.push(stmt("INSERT INTO casting_media VALUES (?,?,?)", [id, m.contentType, m.base64]));
      }
      for (const e of pkg.events) {
        if (typeof e.payload !== "string") throw problem(400, "invalid_recovery_event");
        json(JSON.parse(e.payload));
        statements.push(stmt("INSERT INTO casting_events VALUES (?,?,?,?,?,?)", [
          key(e.id), key(e.production_id), key(e.at), key(e.actor), key(e.kind), e.payload,
        ]));
      }
      statements.push(stmt("INSERT INTO casting_head VALUES ('selfcast',0,'rebuild',?)", [parts.metadata]));
      try { await db.batch(statements); }
      catch (e) {
        if (/casting_version_match|casting_commit_guard.id/.test(String(e.message)))
          throw problem(409, "workspace_not_empty");
        throw e;
      }
      return { imported: true, records: parts.records.length, media: media.length, events: pkg.events.length };
    },
    async read() {
      // One consistent batch. Portrait bytes are deliberately excluded.
      const [head, records, media] = await db.batch([
        stmt("SELECT version,metadata FROM casting_head WHERE id='selfcast'"),
        stmt("SELECT bucket,id,data FROM casting_records"),
        stmt("SELECT id,content_type FROM casting_media"),
      ]);
      const h = head.results[0];
      if (!h) throw problem(503, "canonical_import_required");
      const state = { ...JSON.parse(h.metadata), version: h.version };
      for (const bucket of MAPS) state[bucket] = Object.create(null);
      for (const r of records.results) {
        if (!MAPS.includes(r.bucket)) throw problem(500, "unknown_record_bucket");
        Object.defineProperty(state[r.bucket], r.id, {
          value: JSON.parse(r.data), enumerable: true, writable: true, configurable: true,
        });
      }
      state.media = Object.create(null);
      for (const m of media.results)
        state.media[m.id] = { contentType: m.content_type };
      return state;
    },
    async getMedia(id) {
      if (!SAFE_ID.test(id || "")) return null;
      const result = await stmt(
        "SELECT content_type,base64 FROM casting_media WHERE id=?", [id],
      ).all();
      const m = result.results[0];
      return m ? { contentType: m.content_type, base64: m.base64 } : null;
    },
    async commit(input) {
      const { expectedVersion, mutationId, metadata, upsert = [], remove = [],
        media = [], removeMedia = [], events = [] } = input;
      if (!Number.isSafeInteger(expectedVersion) || expectedVersion < 0 ||
          !/^[a-f0-9-]{36}$/.test(mutationId || "") ||
          [...upsert, ...remove, ...media, ...removeMedia, ...events].length > MAX_CHANGES)
        throw problem(400, "invalid_commit");
      if (typeof metadata !== "string") throw problem(400, "invalid_metadata");
      json(JSON.parse(metadata));
      const statements = [stmt(
        "INSERT INTO casting_commit_guard(id,expected,actual) " +
        "VALUES (?,?,COALESCE((SELECT version FROM casting_head WHERE id='selfcast'),-1))",
        [mutationId, expectedVersion],
      ), stmt(
        "UPDATE casting_head SET metadata=?,version=version+1,mutation_id=? " +
        "WHERE id='selfcast' AND version=?",
        [metadata, mutationId, expectedVersion],
      )];
      for (const r of upsert) {
        if (!MAPS.includes(r.bucket)) throw problem(400, "invalid_bucket");
        json(JSON.parse(r.data));
        statements.push(stmt(
          "INSERT INTO casting_records (bucket,id,data) SELECT ?,?,? WHERE " + gate +
          " ON CONFLICT(bucket,id) DO UPDATE SET data=excluded.data",
          [r.bucket, key(r.id), r.data, mutationId],
        ));
      }
      for (const r of remove) {
        if (!MAPS.includes(r.bucket)) throw problem(400, "invalid_bucket");
        statements.push(stmt("DELETE FROM casting_records WHERE bucket=? AND id=? AND " + gate,
          [r.bucket, key(r.id), mutationId]));
      }
      for (const m of media) {
        await validateMedia(m);
        statements.push(stmt(
          "INSERT INTO casting_media (id,content_type,base64) SELECT ?,?,? WHERE " + gate +
          " ON CONFLICT(id) DO UPDATE SET content_type=excluded.content_type,base64=excluded.base64",
          [m.id, m.contentType, m.base64, mutationId],
        ));
      }
      for (const id of removeMedia) {
        if (!SAFE_ID.test(id || "")) throw problem(400, "invalid_media");
        statements.push(stmt("DELETE FROM casting_media WHERE id=? AND " + gate, [id, mutationId]));
      }
      for (const e of events) statements.push(stmt(
        "INSERT INTO casting_events (id,production_id,at,actor,kind,payload) " +
        "SELECT ?,?,?,?,?,? WHERE " + gate,
        [key(e.id), key(e.productionId || "*"), key(e.at), key(e.actor),
          key(e.kind), json(e.payload || {}), mutationId],
      ));
      // batch() commits the CAS, records, media and audit events atomically.
      let result;
      try { result = await db.batch(statements); }
      catch (e) {
        if (String(e.message).includes("casting_version_match"))
          throw problem(409, "stale_store_version");
        if (String(e.message).includes("casting_commit_guard.id"))
          throw problem(409, "commit_id_reused");
        throw e;
      }
      if (result[1].meta.changes !== 1) throw problem(500, "commit_invariant_failed");
      return { version: expectedVersion + 1 };
    },
    async history(id, before = "9999", limit = 100) {
      const [at, cursorId = "~"] = before.split("|");
      const result = await stmt(
        "SELECT id,production_id,at,actor,kind,payload FROM casting_events " +
        "WHERE production_id=? AND (at<? OR (at=? AND id<?)) " +
        "ORDER BY at DESC,id DESC LIMIT ?",
        [key(id), at, at, cursorId, Math.max(1, Math.min(100, Number(limit) || 100))],
      ).all();
      return result.results.map(e => ({
        ...e, productionId: e.production_id, payload: JSON.parse(e.payload),
      }));
    },
  };
}
