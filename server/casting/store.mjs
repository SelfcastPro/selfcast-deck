import { deploymentEnv } from "./deployment.mjs";
import { createCloudflareStore, configuredStoreToken } from "./cloudflare-store.mjs";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { randomUUID } from "node:crypto";

const EMPTY = () => ({ productions: {}, requests: {}, sync: null });
let singleton;
export async function createStore({ connectionString, filename } = {}) {
  if (connectionString) {
    const { Pool } = await import("pg");
    const pool = new Pool({ connectionString, max: 3 });
    await pool.query(
      `CREATE TABLE IF NOT EXISTS casting_workspace (id TEXT PRIMARY KEY, version INTEGER NOT NULL, data TEXT NOT NULL)`,
    );
    await pool.query(
      `CREATE TABLE IF NOT EXISTS casting_events (id TEXT PRIMARY KEY, production_id TEXT NOT NULL, at TEXT NOT NULL, actor TEXT NOT NULL, kind TEXT NOT NULL, payload TEXT NOT NULL)`,
    );
    await pool.query(
      `CREATE INDEX IF NOT EXISTS casting_events_production ON casting_events (production_id,at)`,
    );
    await pool.query(
      `INSERT INTO casting_workspace VALUES ('selfcast',0,$1) ON CONFLICT (id) DO NOTHING`,
      [JSON.stringify(EMPTY())],
    );
    return {
      kind: "postgres",
      async read() {
        const { rows } = await pool.query(
          `SELECT version,data FROM casting_workspace WHERE id='selfcast'`,
        );
        return { version: rows[0].version, ...JSON.parse(rows[0].data) };
      },
      async transact(fn) {
        const client = await pool.connect();
        try {
          await client.query("BEGIN");
          const { rows } = await client.query(
            `SELECT version,data FROM casting_workspace WHERE id='selfcast' FOR UPDATE`,
          );
          const state = JSON.parse(rows[0].data);
          const { result, events = [] } = fn(state);
          await client.query(
            `UPDATE casting_workspace SET data=$1,version=version+1 WHERE id='selfcast'`,
            [JSON.stringify(state)],
          );
          for (const e of events)
            await client.query(
              "INSERT INTO casting_events VALUES ($1,$2,$3,$4,$5,$6)",
              [
                e.id || randomUUID(),
                e.productionId || "*",
                e.at,
                e.actor,
                e.kind,
                JSON.stringify(e.payload || {}),
              ],
            );
          await client.query("COMMIT");
          return result;
        } catch (e) {
          await client.query("ROLLBACK");
          throw e;
        } finally {
          client.release();
        }
      },
      async history(id, before = "9999", limit = 100) {
        const [at, cursorId = "~"] = before.split("|");
        const { rows } = await pool.query(
          "SELECT * FROM casting_events WHERE production_id=$1 AND (at<$2 OR (at=$2 AND id<$3)) ORDER BY at DESC,id DESC LIMIT $4",
          [id, at, cursorId, limit],
        );
        return rows.map((e) => ({
          ...e,
          productionId: e.production_id,
          payload: JSON.parse(e.payload),
        }));
      },
      async close() {
        await pool.end();
      },
    };
  }
  if (!filename || process.env.VERCEL)
    throw Object.assign(new Error("The shared database is not connected."), {
      status: 503,
      code: "database_not_configured",
    });
  mkdirSync(dirname(filename), { recursive: true, mode: 0o700 });
  const { DatabaseSync } = await import("node:sqlite");
  const db = new DatabaseSync(filename);
  db.exec(`PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000;
    CREATE TABLE IF NOT EXISTS casting_workspace (id TEXT PRIMARY KEY, version INTEGER NOT NULL, data TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS casting_events (id TEXT PRIMARY KEY, production_id TEXT NOT NULL, at TEXT NOT NULL, actor TEXT NOT NULL, kind TEXT NOT NULL, payload TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS casting_events_production ON casting_events(production_id,at);`);
  db.prepare(
    `INSERT OR IGNORE INTO casting_workspace VALUES ('selfcast',0,?)`,
  ).run(JSON.stringify(EMPTY()));
  return {
    kind: "sqlite-local",
    async read() {
      const row = db
        .prepare(
          `SELECT version,data FROM casting_workspace WHERE id='selfcast'`,
        )
        .get();
      return { version: row.version, ...JSON.parse(row.data) };
    },
    async transact(fn) {
      db.exec("BEGIN IMMEDIATE");
      try {
        const row = db
          .prepare(`SELECT data FROM casting_workspace WHERE id='selfcast'`)
          .get();
        const state = JSON.parse(row.data);
        const { result, events = [] } = fn(state);
        db.prepare(
          `UPDATE casting_workspace SET data=?,version=version+1 WHERE id='selfcast'`,
        ).run(JSON.stringify(state));
        const insert = db.prepare(
          "INSERT INTO casting_events VALUES (?,?,?,?,?,?)",
        );
        for (const e of events)
          insert.run(
            e.id || randomUUID(),
            e.productionId || "*",
            e.at,
            e.actor,
            e.kind,
            JSON.stringify(e.payload || {}),
          );
        db.exec("COMMIT");
        return result;
      } catch (e) {
        db.exec("ROLLBACK");
        throw e;
      }
    },
    async history(id, before = "9999", limit = 100) {
      const [at, cursorId = "~"] = before.split("|");
      return db
        .prepare(
          "SELECT * FROM casting_events WHERE production_id=? AND (at<? OR (at=? AND id<?)) ORDER BY at DESC,id DESC LIMIT ?",
        )
        .all(id, at, at, cursorId, limit)
        .map((e) => ({
          ...e,
          productionId: e.production_id,
          payload: JSON.parse(e.payload),
        }));
    },
    async close() {
      db.close();
    },
  };
}
export async function getStore() {
  const env = deploymentEnv(process.env);
  if (!singleton && (env.CASTING_STORE_URL || env.CASTING_STORE_TOKEN)) {
    singleton = Promise.resolve().then(() => createCloudflareStore({
      url: env.CASTING_STORE_URL,
      token: configuredStoreToken(env),
    })).catch((e) => { singleton = null; throw e; });
  }
  if (!singleton)
    singleton = createStore({
      connectionString: env.CASTING_DATABASE_URL,
      filename: env.CASTING_SQLITE_PATH,
    }).catch((e) => {
      singleton = null;
      throw e;
    });
  return singleton;
}
