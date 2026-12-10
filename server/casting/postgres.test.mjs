import { describe, it, expect } from "vitest";
import { createStore } from "./store.mjs";
import { ingest, submit, decide } from "./domain.mjs";
const url = process.env.CASTING_TEST_DATABASE_URL;
describe.skipIf(!url)("Real PostgreSQL persistence and row locking", () => {
  it("persists across pools and serializes simultaneous decisions", async () => {
    if (!new URL(url).pathname.endsWith("/casting_admin_test"))
      throw new Error("Use an isolated database named casting_admin_test.");
    const worker = { role: "worker", name: "test-worker" },
      admin = { role: "admin", name: "test-admin" };
    const id = "pg-" + Date.now();
    let store = await createStore({ connectionString: url });
    try {
      await store.transact((s) =>
        ingest(
          s,
          {
            productions: [
              { id, title: "Postgres integration fixture", stage: "draft" },
            ],
          },
          worker,
        ),
      );
      const req = await store.transact((s) =>
        submit(
          s,
          {
            id: id + "-approval",
            productionId: id,
            type: "internal_note",
            title: "Exact approval fixture",
            payload: { body: "Reviewed content" },
          },
          worker,
        ),
      );
      await store.close();
      store = await createStore({ connectionString: url });
      expect((await store.read()).productions[id].title).toBe(
        "Postgres integration fixture",
      );
      const body = {
        id: req.id,
        expectedRevision: req.revision,
        expectedHash: req.contentHash,
        decision: "approve",
      };
      const results = await Promise.allSettled([
        store.transact((s) => decide(s, body, admin)),
        store.transact((s) => decide(s, body, admin)),
      ]);
      expect(results.filter((x) => x.status === "fulfilled")).toHaveLength(1);
      expect(results.filter((x) => x.status === "rejected")).toHaveLength(1);
      expect(
        (await store.history(id)).filter((e) => e.kind === "decision_approve"),
      ).toHaveLength(1);
    } finally {
      await store.close();
    }
  }, 20000);
});
