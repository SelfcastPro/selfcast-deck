import { describe, it, expect } from "vitest";
import {
  ingest,
  submit,
  revise,
  markReviewed,
  reviewActivity,
  reviewActivityHash,
  instruction,
  prepare,
} from "./domain.mjs";
const admin = { role: "admin", name: "Maria" },
  worker = { role: "worker", name: "Codex" };
function fixture() {
  const s = { productions: {}, requests: {} };
  ingest(
    s,
    { productions: [{ id: "P1", title: "Casting", stage: "draft" }] },
    worker,
  );
  submit(
    s,
    {
      id: "R1",
      productionId: "P1",
      title: "Review",
      type: "internal_note",
      payload: { body: "First draft" },
    },
    worker,
  );
  return s;
}
const mark = (s) =>
  markReviewed(
    s,
    { productionId: "P1", expectedActivityHash: reviewActivityHash(s, "P1") },
    admin,
  );
describe("Personal review activity", () => {
  it("turns the current snapshot neutral without approving or closing it", () => {
    const s = fixture();
    expect(reviewActivity(s, "P1").needsAttention).toBe(true);
    mark(s);
    expect(reviewActivity(s, "P1").needsAttention).toBe(false);
    expect(s.requests.R1.status).toBe("pending");
    expect(s.productions.P1.stage).toBe("draft");
  });
  it("turns red for a new worker revision, then stays neutral through an unchanged import", () => {
    const s = fixture();
    mark(s);
    const p = structuredClone(s.productions.P1);
    ingest(s, { productions: [p] }, worker);
    expect(reviewActivity(s, "P1").needsAttention).toBe(false);
    submit(
      s,
      {
        id: "R1",
        productionId: "P1",
        title: "Review",
        type: "internal_note",
        payload: { body: "New actual draft" },
        expectedRevision: 1,
        expectedHash: s.requests.R1.contentHash,
      },
      worker,
    );
    expect(reviewActivity(s, "P1").needsAttention).toBe(true);
  });
  it("keeps new candidate evidence and Codex replies visible after an earlier review", () => {
    const s = fixture();
    const n = instruction(
      s,
      { productionId: "P1", body: "Please review the dates" },
      admin,
    );
    mark(s);
    instruction(
      s,
      {
        operation: "acknowledge",
        productionId: "P1",
        id: n.result.id,
        reply: "A new date needs your review",
      },
      worker,
    );
    expect(reviewActivity(s, "P1").needsAttention).toBe(true);
    mark(s);
    ingest(
      s,
      {
        productions: [
          {
            ...s.productions.P1,
            candidates: [{ talentId: "T1", name: "New suggestion" }],
          },
        ],
      },
      worker,
    );
    expect(reviewActivity(s, "P1").needsAttention).toBe(true);
  });
  it("rejects a stale review and workers cannot mark work as handled", () => {
    const s = fixture();
    const hash = reviewActivityHash(s, "P1");
    revise(
      s,
      {
        id: "R1",
        expectedRevision: 1,
        expectedHash: s.requests.R1.contentHash,
        payload: { body: "Updated" },
      },
      admin,
    );
    expect(() =>
      markReviewed(
        s,
        { productionId: "P1", expectedActivityHash: hash },
        admin,
      ),
    ).toThrow(/new update/);
    expect(() =>
      markReviewed(
        s,
        {
          productionId: "P1",
          expectedActivityHash: reviewActivityHash(s, "P1"),
        },
        worker,
      ),
    ).toThrow(/personal login/);
    expect(s.reviewMarkers).toBeUndefined();
  });
});

describe("Prepared content review activity", () => {
  it("reactivates relevant translations and introductions without flagging unrelated castings", () => {
    const s = fixture();
    ingest(
      s,
      {
        productions: [
          {
            ...s.productions.P1,
            candidates: [
              {
                talentId: "T1",
                profile_url: "https://producer.selfcast.com/talent/T1",
              },
            ],
          },
          {
            id: "P2",
            title: "Other casting",
            stage: "draft",
            candidates: [
              {
                talentId: "T2",
                profile_url: "https://producer.selfcast.com/talent/T2",
              },
            ],
          },
        ],
      },
      worker,
    );
    mark(s);
    const loadedHash = reviewActivityHash(s, "P1");
    prepare(
      s,
      { translations: [{ source: "Casting", english: "Casting in English" }] },
      worker,
    );
    expect(reviewActivity(s, "P1").needsAttention).toBe(true);
    expect(() =>
      markReviewed(
        s,
        { productionId: "P1", expectedActivityHash: loadedHash },
        admin,
      ),
    ).toThrow(/new update/);
    mark(s);
    prepare(
      s,
      {
        translations: [{ source: "Other casting", english: "Another casting" }],
        profileIntros: [
          {
            talentId: "T2",
            profileUrl: "https://producer.selfcast.com/talent/T2",
            body: "A relevant introduction.",
          },
        ],
      },
      worker,
    );
    expect(reviewActivity(s, "P1").needsAttention).toBe(false);
    prepare(
      s,
      {
        profileIntros: [
          {
            talentId: "T1",
            profileUrl: "https://producer.selfcast.com/talent/T1",
            body: "Updated talent introduction.",
          },
        ],
      },
      worker,
    );
    expect(reviewActivity(s, "P1").needsAttention).toBe(true);
  });
});


describe("Recovered workspace review", () => {
  it("requires reviewing a recovered case without reactivating historical tasks", () => {
    const s = fixture();
    s.requests = {};
    s.productions.P1.recovery = { capturedAt: "2026-12-10T19:29:10Z" };
    expect(reviewActivity(s, "P1").needsAttention).toBe(true);
    mark(s);
    expect(reviewActivity(s, "P1").needsAttention).toBe(false);
    expect(Object.keys(s.requests)).toHaveLength(0);
  });
});
