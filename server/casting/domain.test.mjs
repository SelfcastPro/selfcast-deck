import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createStore } from "./store.mjs";
import {
  ingest,
  submit,
  revise,
  archive,
  decide,
  executeTransition,
  approvalBlockers,
  view,
  fingerprint,
  prepare,
  instruction,
} from "./domain.mjs";
const worker = { role: "worker", name: "Codex" },
  admin = { role: "admin", name: "maria@example.test" };
const project = { id: "P1", title: "Test production", stage: "draft" };
const packet = {
  id: "R1",
  productionId: "P1",
  type: "internal_note",
  title: "Internal review",
  payload: { body: "The exact review." },
};
let store, folder, path;
const tx = (fn) => store.transact(fn);
async function setup() {
  await tx((s) => ingest(s, { productions: [project] }, worker));
  return await tx((s) => submit(s, packet, worker));
}
const decision = (r) => ({
  id: r.id,
  expectedRevision: r.revision,
  expectedHash: r.contentHash,
  decision: "approve",
});
describe("Casting approval lifecycle", () => {
  beforeEach(async () => {
    folder = mkdtempSync(join(tmpdir(), "casting-test-"));
    path = join(folder, "db.sqlite");
    store = await createStore({ filename: path });
  });
  afterEach(async () => {
    await store.close();
    rmSync(folder, { recursive: true, force: true });
  });
  it("keeps private English display preparation separate from approved outbound content", async () => {
    const r = await setup();
    await tx((s) => decide(s, decision(r), admin));
    await tx((s) =>
      prepare(
        s,
        {
          translations: [
            {
              source: "Test production",
              english: "Test production in English",
            },
            { source: "The exact review.", english: "English display text." },
          ],
        },
        worker,
      ),
    );
    const state = await store.read();
    expect(view(state, "sqlite").translations["Test production"]).toBe(
      "Test production in English",
    );
    expect(state.productions.P1.title).toBe("Test production");
    expect(state.requests.R1.payload.body).toBe("The exact review.");
    expect(state.requests.R1.approval.contentHash).toBe(r.contentHash);
    await expect(
      tx((s) =>
        prepare(
          s,
          {
            translations: [
              { source: "The exact review.", english: "Changed to 500 EUR" },
            ],
          },
          worker,
        ),
      ),
    ).rejects.toMatchObject({ code: "invalid_translation" });
    await expect(
      tx((s) => prepare(s, { translations: [] }, admin)),
    ).rejects.toMatchObject({ status: 403 });
  });
  it("rejects a stale worker translation revision after Maria edits the message", async () => {
    const r = await setup();
    await tx((s) =>
      revise(s, { ...decision(r), payload: { body: "Maria’s edit" } }, admin),
    );
    await expect(
      tx((s) =>
        submit(
          s,
          {
            ...packet,
            expectedRevision: r.revision,
            expectedHash: r.contentHash,
            payload: { body: "English revision" },
          },
          worker,
        ),
      ),
    ).rejects.toMatchObject({ code: "stale_revision" });
    expect((await store.read()).requests.R1.payload.body).toBe("Maria’s edit");
  });
  it("persists a client-email report as an instruction while keeping the production active and booking unconfirmed", async () => {
    await setup();
    const n = await tx((s) =>
      instruction(
        s,
        {
          productionId: "P1",
          body: "I have already emailed the client.",
          clientEmailReportedSent: true,
        },
        admin,
      ),
    );
    await tx((s) =>
      instruction(
        s,
        {
          operation: "acknowledge",
          productionId: "P1",
          id: n.id,
          reply: "Keep it active and await the client’s choice.",
        },
        worker,
      ),
    );
    await tx((s) => ingest(s, { productions: [project] }, worker));
    await store.close();
    store = await createStore({ filename: path });
    const state = await store.read();
    expect(state.productions.P1.stage).toBe("draft");
    expect(state.progress.P1).toMatchObject({
      clientContact: "reported_sent",
      booking: "unconfirmed",
    });
    expect(state.instructions[n.id]).toMatchObject({
      status: "acknowledged",
      source: "admin_workspace",
    });
    expect(state.requests.R1.status).toBe("pending");
    const clientRequest = { ...state.requests.R1, type: "customer_email" };
    expect(
      approvalBlockers(
        clientRequest,
        state.productions.P1,
        state.progress.P1,
      ).join(" "),
    ).toContain("already reported sent");
    await expect(
      tx((s) =>
        instruction(
          s,
          {
            operation: "acknowledge",
            productionId: "P1",
            id: n.id,
            reply: "again",
          },
          worker,
        ),
      ),
    ).rejects.toMatchObject({ status: 409 });
  });
  it("does not infer delivery from the wording of a note and attributes imported chat instructions", async () => {
    await setup();
    await tx((s) =>
      instruction(
        s,
        { productionId: "P1", body: "Do not send an email" },
        admin,
      ),
    );
    expect((await store.read()).progress).toBeUndefined();
    await expect(
      tx((s) =>
        instruction(s, { productionId: "P1", body: "A worker note" }, worker),
      ),
    ).rejects.toMatchObject({ code: "source_required" });
    const n = await tx((s) =>
      instruction(
        s,
        {
          id: "chat-note-1",
          productionId: "P1",
          body: "Maria reports a client update",
          source: "user_chat",
        },
        worker,
      ),
    );
    expect(n.reportedBy).toBe("Maria via Codex chat");
    expect(n.actor).toBe("Codex");
  });
  it("binds an instruction to the draft Maria actually saw and rejects a different case or stale version", async () => {
    const r = await setup();
    const context = {
      productionId: "P1",
      body: "Prepare this exact draft",
      contextRequestId: r.id,
      contextExpectedRevision: r.revision,
      contextExpectedHash: r.contentHash,
    };
    const n = await tx((s) => instruction(s, context, admin));
    expect(n.contextContentHash).toBe(r.contentHash);
    await tx((s) =>
      revise(
        s,
        { ...decision(r), payload: { body: "A changed draft" } },
        admin,
      ),
    );
    await expect(
      tx((s) => instruction(s, context, admin)),
    ).rejects.toMatchObject({ code: "stale_context" });
    await tx((s) =>
      ingest(
        s,
        { productions: [{ id: "P2", title: "Other case", stage: "draft" }] },
        worker,
      ),
    );
    await expect(
      tx((s) => instruction(s, { ...context, productionId: "P2" }, admin)),
    ).rejects.toMatchObject({ code: "invalid_context" });
  });
  it("persists imported productions and history after reopening the database", async () => {
    await setup();
    await store.close();
    store = await createStore({ filename: path });
    expect((await store.read()).productions.P1.title).toBe(project.title);
    expect((await store.history("P1")).length).toBe(2);
  });
  it("rejects a portrait/brief refresh prepared against an older production snapshot", async () => {
    await setup();
    const old = (await store.read()).productions.P1;
    await tx((s) =>
      ingest(
        s,
        { productions: [{ ...project, title: "A newer brief" }] },
        worker,
      ),
    );
    await expect(
      tx((s) =>
        ingest(
          s,
          {
            productions: [{ ...old, title: "Stale refresh" }],
            expectedProductionHashes: { P1: fingerprint(old) },
          },
          worker,
        ),
      ),
    ).rejects.toMatchObject({ code: "stale_production" });
    expect((await store.read()).productions.P1.title).toBe("A newer brief");
  });
  it("never lets the worker approve its own request", async () => {
    const r = await setup();
    await expect(
      tx((s) => decide(s, decision(r), worker)),
    ).rejects.toMatchObject({ status: 403 });
    expect((await store.read()).requests.R1.status).toBe("pending");
  });
  it("invalidates an approval when the exact content changes", async () => {
    let r = await setup();
    await tx((s) => decide(s, decision(r), admin));
    r = await tx((s) =>
      submit(s, { ...packet, payload: { body: "Changed message." } }, worker),
    );
    expect(r.revision).toBe(2);
    expect(r.status).toBe("pending");
    expect(r.approval).toBeNull();
    await expect(
      tx((s) => decide(s, { ...decision(r), expectedRevision: 1 }, admin)),
    ).rejects.toMatchObject({ status: 409 });
  });
  it("makes identical imports of a request idempotent and preserves its approval", async () => {
    const r = await setup();
    await tx((s) => decide(s, decision(r), admin));
    const same = await tx((s) => submit(s, packet, worker));
    expect(same.revision).toBe(1);
    expect(same.status).toBe("approved");
  });
  it("rejects stale changes and two competing approval decisions", async () => {
    const r = await setup();
    const results = await Promise.allSettled([
      tx((s) => decide(s, decision(r), admin)),
      tx((s) => decide(s, decision(r), admin)),
    ]);
    expect(results.filter((x) => x.status === "fulfilled")).toHaveLength(1);
    expect(results.filter((x) => x.status === "rejected")).toHaveLength(1);
  });
  it("lets Maria edit a message as a new pending revision", async () => {
    const r = await setup();
    await tx((s) => decide(s, decision(r), admin));
    const next = await tx((s) =>
      revise(
        s,
        {
          id: r.id,
          expectedRevision: r.revision,
          expectedHash: r.contentHash,
          payload: { body: "Maria’s exact edit." },
        },
        admin,
      ),
    );
    expect(next.revision).toBe(2);
    expect(next.status).toBe("pending");
    expect(next.payload.body).toContain("Maria");
  });
  it("does not overwrite Maria’s edits when an unchanged source is reimported", async () => {
    const r = await setup();
    const edited = await tx((s) =>
      revise(
        s,
        {
          id: r.id,
          expectedRevision: r.revision,
          expectedHash: r.contentHash,
          payload: { body: "Maria’s final text." },
        },
        admin,
      ),
    );
    await tx((s) => decide(s, decision(edited), admin));
    const replay = await tx((s) => submit(s, packet, worker));
    expect(replay.payload.body).toBe("Maria’s final text.");
    expect(replay.status).toBe("approved");
    expect(replay.revision).toBe(2);
  });
  it("requires exact recipients, body, role and account for a talent message", () => {
    const r = { ...packet, type: "talent_message", payload: {} };
    expect(approvalBlockers(r, project).length).toBeGreaterThanOrEqual(3);
  });
  it("blocks customer emails until recipient, selection and customer link are verified", () => {
    const r = {
      ...packet,
      type: "customer_email",
      payload: {
        recipients: ["person@example.test"],
        subject: "Casting",
        body: "Exact body",
        accountId: "A",
        accountOwnershipVerified: true,
        roleIds: ["role"],
        talentIds: ["talent"],
      },
    };
    expect(approvalBlockers(r, project).join(" ")).toContain("client link");
    expect(approvalBlockers(r, project).join(" ")).toContain(
      "talent selection",
    );
  });
  it("preserves contact-not flags and rolls back an invalid import", async () => {
    await tx((s) =>
      ingest(s, { productions: [{ ...project, doNotContact: true }] }, worker),
    );
    await expect(
      tx((s) =>
        ingest(
          s,
          {
            productions: [
              { ...project, title: "Changed", doNotContact: false },
            ],
          },
          worker,
        ),
      ),
    ).rejects.toMatchObject({ status: 409 });
    expect((await store.read()).productions.P1.title).toBe(project.title);
  });
  it("archives locally with reversible history and no change of platform roles", async () => {
    await setup();
    const before = (await store.read()).productions.P1;
    await tx((s) =>
      archive(s, { id: "P1", expectedImportedAt: before.importedAt }, admin),
    );
    expect((await store.read()).productions.P1.stage).toBe("archived");
    await tx((s) =>
      archive(
        s,
        { id: "P1", expectedImportedAt: before.importedAt, restore: true },
        admin,
      ),
    );
    expect((await store.read()).productions.P1.stage).toBe("draft");
    expect(
      (await store.history("P1")).some(
        (e) => e.payload.platformChanged === false,
      ),
    ).toBe(true);
  });
  it("claims a concrete approval only once and requires a real receipt", async () => {
    const r = await setup();
    await tx((s) => decide(s, decision(r), admin));
    const claim = {
      id: r.id,
      revision: r.revision,
      contentHash: r.contentHash,
      operation: "claim",
    };
    const running = await tx((s) => executeTransition(s, claim, worker));
    await expect(
      tx((s) => executeTransition(s, claim, worker)),
    ).rejects.toMatchObject({ status: 409 });
    const receipt = {
      ...claim,
      operation: "receipt",
      claimId: running.execution.claimId,
      outcome: "completed",
    };
    await expect(
      tx((s) => executeTransition(s, receipt, worker)),
    ).rejects.toMatchObject({ code: "receipt_required" });
    const done = await tx((s) =>
      executeTransition(s, { ...receipt, receiptId: "real-receipt" }, worker),
    );
    expect(done.status).toBe("completed");
    expect(
      (
        await tx((s) =>
          executeTransition(
            s,
            { ...receipt, receiptId: "real-receipt" },
            worker,
          ),
        )
      ).status,
    ).toBe("completed");
  });
  it("never turns an uncertain delivery into permission to retry", async () => {
    const r = await setup();
    await tx((s) => decide(s, decision(r), admin));
    const claim = {
      id: r.id,
      revision: r.revision,
      contentHash: r.contentHash,
      operation: "claim",
    };
    const running = await tx((s) => executeTransition(s, claim, worker));
    await tx((s) =>
      executeTransition(
        s,
        {
          ...claim,
          operation: "receipt",
          claimId: running.execution.claimId,
          outcome: "delivery_unknown",
        },
        worker,
      ),
    );
    await expect(
      tx((s) => executeTransition(s, claim, worker)),
    ).rejects.toMatchObject({ status: 409 });
  });
  it("does not expose authentication failure records or image bytes in the workspace view", async () => {
    const data = await store.read();
    data.authFailures = { secret: "x" };
    data.media = { sensitive: "base64" };
    const result = view(data, store.kind);
    expect(result.authFailures).toBeUndefined();
    expect(result.media).toBeUndefined();
  });
  it("checks that a changed customer selection matches the exact email", () => {
    const a = {
        talentId: "A",
        name: "A",
        profile_url: "https://producer.selfcast.com/talent/A",
      },
      b = {
        talentId: "B",
        name: "B",
        profile_url: "https://producer.selfcast.com/talent/B",
      };
    const r = {
      ...packet,
      type: "customer_email",
      payload: {
        recipients: ["person@example.test"],
        subject: "Casting",
        body: a.profile_url,
        accountId: "own-account",
        accountOwnershipVerified: true,
        roleIds: ["role"],
        talentIds: ["A"],
        selection: [a],
        customerShareLink:
          "https://producer.selfcast.com/production/prod/role/role",
        shareLinkVerifiedAt: new Date().toISOString(),
        customerContactVerifiedAt: new Date().toISOString(),
      },
    };
    expect(approvalBlockers(r, { ...project, candidates: [a, b] })).toEqual([]);
    r.payload.body += " " + b.profile_url;
    expect(
      approvalBlockers(r, { ...project, candidates: [a, b] }).join(" "),
    ).toContain("no longer");
    r.payload.customerShareLink =
      "https://producer.selfcast.com/admin/production/prod/role/role";
    expect(approvalBlockers(r, project).join(" ")).toContain("admin link");
  });
  it("keeps external execution disabled even after a valid human approval", async () => {
    await setup();
    const r = await tx((s) =>
      submit(
        s,
        {
          ...packet,
          id: "mail",
          type: "contact_email",
          payload: {
            recipients: ["person@example.test"],
            subject: "Exact subject",
            body: "Exact body",
          },
        },
        worker,
      ),
    );
    await tx((s) => decide(s, decision(r), admin));
    await expect(
      tx((s) =>
        executeTransition(
          s,
          {
            id: r.id,
            revision: r.revision,
            contentHash: r.contentHash,
            operation: "claim",
          },
          worker,
          false,
        ),
      ),
    ).rejects.toMatchObject({ code: "execution_not_connected" });
  });
  it("paginates complete history even when events have the same timestamp", async () => {
    await setup();
    const at = new Date().toISOString();
    await tx(() => ({
      result: true,
      events: Array.from({ length: 121 }, (_, i) => ({
        id: String(i).padStart(6, "0"),
        productionId: "P1",
        at,
        actor: "test",
        kind: "fixture",
        payload: {},
      })),
    }));
    const first = await store.history("P1", "9999", 100),
      last = first.at(-1),
      second = await store.history("P1", last.at + "|" + last.id, 100);
    const fixtures = [...first, ...second].filter((x) => x.kind === "fixture");
    expect(fixtures).toHaveLength(121);
    expect(new Set(fixtures.map((x) => x.id)).size).toBe(121);
  });
});
