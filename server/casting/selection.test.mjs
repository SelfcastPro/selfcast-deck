import { beforeEach, afterEach, describe, it, expect } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createStore } from "./store.mjs";
import {
  ingest,
  submit,
  revise,
  saveTalentSelection,
  selectionCandidateHash,
  approvalBlockers,
  view,
} from "./domain.mjs";
const admin = { role: "admin", name: "Maria" },
  worker = { role: "worker", name: "Codex" };
const candidates = ["T1", "T2"].map((id) => ({
  talentId: id,
  localTalentId: "SC-" + id,
  name: "Person " + id,
  profile_url: "https://producer.selfcast.com/talent/" + id,
  imageUrl: "/api/casting-admin?action=media&id=" + "a".repeat(64),
}));
const project = { id: "P1", title: "Casting", stage: "draft", candidates };
let store, folder;
const tx = (fn) => store.transact(fn);
async function save(ids, actor = admin, overrides = {}) {
  const s = await store.read();
  return tx((state) =>
    saveTalentSelection(
      state,
      {
        productionId: "P1",
        talentIds: ids,
        expectedVersion: s.productions.P1.workspaceSelection?.version || 0,
        expectedCandidateHash: selectionCandidateHash(s.productions.P1),
        ...overrides,
      },
      actor,
    ),
  );
}
async function email() {
  return tx((s) =>
    submit(
      s,
      {
        id: "E1",
        productionId: "P1",
        type: "customer_email",
        title: "Client selection",
        payload: {
          talentIds: ["T1"],
          emailPresentation: {
            version: 1,
            title: "Casting",
            opening: "Our first choice.",
            closing: "Selfcast",
            talents: [
              {
                talentId: "T1",
                name: "Person T1",
                profileUrl: candidates[0].profile_url,
                bio: "Verified bio.",
                extraFields: [],
              },
            ],
          },
        },
      },
      worker,
    ),
  );
}
beforeEach(async () => {
  folder = mkdtempSync(join(tmpdir(), "casting-selection-"));
  store = await createStore({ filename: join(folder, "db.sqlite") });
  await tx((s) => ingest(s, { productions: [project] }, worker));
});
afterEach(async () => {
  await store.close();
  rmSync(folder, { recursive: true, force: true });
});
describe("Personal casting selections", () => {
  it("persists an explicit empty choice and worker imports cannot forge or remove it", async () => {
    await save([]);
    await tx((s) =>
      ingest(
        s,
        {
          productions: [
            {
              ...project,
              workspaceSelection: { talentIds: ["T2"], version: 99 },
            },
          ],
        },
        worker,
      ),
    );
    await store.close();
    store = await createStore({ filename: join(folder, "db.sqlite") });
    const s = await store.read();
    expect(s.productions.P1.workspaceSelection).toMatchObject({
      talentIds: [],
      version: 1,
      updatedBy: "Maria",
    });
    expect(s.requests).toEqual({});
    expect(view(s, "sqlite").selectionCandidateHashes.P1).toBe(
      selectionCandidateHash(s.productions.P1),
    );
    expect(
      (await store.history("P1")).filter(
        (e) => e.kind === "talent_selection_saved",
      ),
    ).toHaveLength(1);
  });
  it("rejects workers, invalid choices and stale concurrent edits", async () => {
    await expect(save(["T1"], worker)).rejects.toMatchObject({ status: 403 });
    for (const ids of [["unknown"], ["T1", "T1"]])
      await expect(save(ids)).rejects.toMatchObject({
        code: "invalid_selection",
      });
    await save(["T1"]);
    await expect(
      save(["T2"], admin, { expectedVersion: 0 }),
    ).rejects.toMatchObject({ code: "stale_selection" });
    await expect(
      save(["T2"], admin, { expectedCandidateHash: "old" }),
    ).rejects.toMatchObject({ code: "stale_selection" });
    expect(
      (await store.read()).productions.P1.workspaceSelection.talentIds,
    ).toEqual(["T1"]);
  });
  it("does not accept an imported personal selection on a new production", async () => {
    await tx((s) =>
      ingest(
        s,
        {
          productions: [
            {
              ...project,
              id: "P2",
              workspaceSelection: { talentIds: ["T1"], version: 5 },
            },
          ],
        },
        worker,
      ),
    );
    expect(
      (await store.read()).productions.P2.workspaceSelection,
    ).toBeUndefined();
  });
  it("rebuilds the canonical client email as a pending revision and requires wording review", async () => {
    await email();
    await tx((s) => {
      s.requests.E1.status = "approved";
      s.requests.E1.approval = { contentHash: s.requests.E1.contentHash };
      return { result: true, events: [] };
    });
    const result = await save(["T2"]),
      s = await store.read(),
      r = s.requests.E1;
    expect(result.emailDraftsUpdated).toEqual(["E1"]);
    expect(r).toMatchObject({ revision: 2, status: "pending", approval: null });
    expect(r.payload.talentIds).toEqual(["T2"]);
    expect(r.payload.body).toContain("Person T2");
    expect(r.payload.body).not.toContain("Person T1");
    expect(r.payload.emailPresentation.talents[0].bio).toBe("");
    expect(approvalBlockers(r, s.productions.P1).join(" ")).toContain(
      "Review the email wording",
    );
    await tx((state) =>
      revise(
        state,
        {
          id: r.id,
          expectedRevision: r.revision,
          expectedHash: r.contentHash,
          payload: { ...r.payload, selectionTextReviewRequired: false },
        },
        admin,
      ),
    );
    expect(
      (await store.read()).requests.E1.payload.selectionTextReviewRequired,
    ).toBe(false);
  });
  it("keeps sent mail intact while saving a new private selection", async () => {
    await email();
    await tx((s) => {
      s.requests.E1.status = "sent";
      return { result: true, events: [] };
    });
    await save(["T2"]);
    const s = await store.read();
    expect(s.requests.E1).toMatchObject({
      status: "sent",
      revision: 1,
      payload: { talentIds: ["T1"] },
    });
    expect(
      approvalBlockers(s.requests.E1, s.productions.P1).join(" "),
    ).toContain("saved casting selection");
  });
  it("invalidates an excluded talent approval and recognises local talent aliases", async () => {
    await tx((s) => {
      for (const id of ["T1", "T2"])
        s.requests[id] = {
          id,
          productionId: "P1",
          type: "talent_invitation",
          status: "approved",
          revision: 1,
          approval: { contentHash: id },
          payload: { talentIds: ["SC-" + id] },
        };
      return { result: true, events: [] };
    });
    await save(["T1"]);
    const s = await store.read();
    expect(s.requests.T1.status).toBe("approved");
    expect(s.requests.T2).toMatchObject({ status: "pending", approval: null });
    expect(
      approvalBlockers(s.requests.T2, s.productions.P1).join(" "),
    ).toContain("saved casting selection");
  });
  it("does not change selections while a selected action is running", async () => {
    await email();
    await tx((s) => {
      s.requests.E1.status = "running";
      return { result: true, events: [] };
    });
    await expect(save(["T2"])).rejects.toMatchObject({
      code: "action_running",
    });
    expect(
      (await store.read()).productions.P1.workspaceSelection,
    ).toBeUndefined();
  });
  it("saves empty selection without producing an empty outgoing email", async () => {
    await email();
    const result = await save([]),
      s = await store.read();
    expect(result.emailDraftsNeedReview).toEqual(["E1"]);
    expect(s.requests.E1.revision).toBe(1);
    expect(
      approvalBlockers(s.requests.E1, s.productions.P1).join(" "),
    ).toContain("saved casting selection");
  });
});
