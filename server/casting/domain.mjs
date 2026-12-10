import { createHash, randomUUID } from "node:crypto";

export class Problem extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}
const fail = (code, message, status = 400) => {
  throw new Problem(status, code, message);
};
export const ACTIONS = [
  "research_review",
  "contact_email",
  "publish_role",
  "talent_message",
  "talent_invitation",
  "candidate_status",
  "customer_selection",
  "customer_email",
  "followup_email",
  "close_role",
  "internal_note",
];
export const EXTERNAL = new Set(
  ACTIONS.filter((x) => !["research_review", "internal_note"].includes(x)),
);
const stable = (x) =>
  Array.isArray(x)
    ? x.map(stable)
    : x && typeof x === "object"
      ? Object.fromEntries(
          Object.keys(x)
            .sort()
            .map((k) => [k, stable(x[k])]),
        )
      : x;
export const fingerprint = (x) =>
  createHash("sha256")
    .update(JSON.stringify(stable(x)))
    .digest("hex");
const validId = (s) =>
  typeof s === "string" &&
  /^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,150}$/.test(s) &&
  !["__proto__", "constructor", "prototype"].includes(s);
const event = (actor, kind, productionId, payload) => ({
  at: new Date().toISOString(),
  actor: actor.name,
  kind,
  productionId,
  payload,
});
const own = (o, k) => Object.hasOwn(o, k);
const item = (state, id) =>
  own(state.requests, id)
    ? state.requests[id]
    : fail("not_found", "Sagen findes ikke.", 404);

export function ingest(state, body, actor) {
  if (actor.role !== "worker")
    fail("forbidden", "Kun den tilsluttede arbejdskø kan importere.", 403);
  if (!Array.isArray(body.productions) || body.productions.length > 100)
    fail("invalid_import", "Forvent højst 100 produktioner pr. import.");
  const events = [];
  if (body.media) {
    if (!Array.isArray(body.media) || body.media.length > 20)
      fail("invalid_media", "For mange billeder i én import.");
    state.media ||= {};
    for (const m of body.media) {
      if (
        !/^[a-f0-9]{64}$/.test(m.id) ||
        !["image/jpeg", "image/png", "image/webp"].includes(m.contentType) ||
        typeof m.base64 !== "string" ||
        m.base64.length > 1400000 ||
        !/^[a-zA-Z0-9+/=]+$/.test(m.base64)
      )
        fail("invalid_media", "Ugyldigt beskyttet billede.");
      const bytes = Buffer.from(m.base64, "base64");
      if (createHash("sha256").update(bytes).digest("hex") !== m.id)
        fail("invalid_media", "Billedets indhold matcher ikke dets id.");
      state.media[m.id] = { contentType: m.contentType, base64: m.base64 };
    }
  }
  for (const p of body.productions) {
    if (
      !validId(p.id) ||
      typeof p.title !== "string" ||
      !p.title.trim() ||
      p.title.length > 300
    )
      fail(
        "invalid_production",
        "Produktionen mangler et stabilt id og en titel.",
      );
    if (!["research", "draft", "live", "archived", "unknown"].includes(p.stage))
      fail("invalid_stage", "Ukendt produktionsstatus.");
    if (
      p.stage === "live" &&
      (!p.liveEvidence?.verifiedAt || !p.liveEvidence?.source)
    )
      fail(
        "live_evidence_required",
        "Live kræver en konkret kilde og verificeringstid.",
      );
    const prior = own(state.productions, p.id) ? state.productions[p.id] : null;
    if (prior?.doNotContact && p.doNotContact !== true)
      fail(
        "protected_contact_flag",
        "En kontakt ikke-markering må ikke fjernes ved import.",
        409,
      );
    // Unknown imported state must not overwrite an established live/archive state.
    const next = {
      ...p,
      stage:
        prior &&
        ["live", "archived"].includes(prior.stage) &&
        ["unknown", "research"].includes(p.stage)
          ? prior.stage
          : p.stage,
      importedAt: new Date().toISOString(),
    };
    if (next.stage === "live" && !next.liveEvidence && prior?.liveEvidence)
      next.liveEvidence = prior.liveEvidence;
    if (prior?.internalArchive) {
      next.stage = "archived";
      next.internalArchive = prior.internalArchive;
    }
    if (
      fingerprint({ ...prior, importedAt: null }) !==
      fingerprint({ ...next, importedAt: null })
    ) {
      state.productions[p.id] = next;
      events.push(
        event(actor, "production_imported", p.id, {
          source: p.sourceLabel || "research",
          stage: next.stage,
          snapshot: next,
        }),
      );
    }
  }
  state.sync = {
    at: new Date().toISOString(),
    actor: actor.name,
    label: body.sourceLabel || "Codex",
    coverage: body.coverage || null,
  };
  return { result: { imported: events.length }, events };
}

function saveRequest(state, body, actor) {
  const { productionId, type, payload, title } = body;
  if (!own(state.productions, productionId))
    fail("production_missing", "Produktionen findes ikke.");
  if (!ACTIONS.includes(type)) fail("invalid_action", "Ukendt handling.");
  if (
    typeof title !== "string" ||
    !title.trim() ||
    title.length > 300 ||
    !payload ||
    typeof payload !== "object" ||
    Array.isArray(payload)
  )
    fail("invalid_payload", "Den konkrete beslutningspakke mangler.");
  if (JSON.stringify(payload).length > 400000)
    fail("payload_too_large", "Beslutningspakken er for stor.");
  if (body.dueAt && !Number.isFinite(Date.parse(body.dueAt)))
    fail("invalid_date", "Fristen er ikke en gyldig dato.");
  if (body.expiresAt && !Number.isFinite(Date.parse(body.expiresAt)))
    fail("invalid_date", "Udløbstidspunkt er ikke en gyldig dato.");
  const id = body.id || randomUUID();
  if (!validId(id)) fail("invalid_id", "Ugyldigt sags-id.");
  const previous = own(state.requests, id) ? state.requests[id] : null;
  if (
    previous &&
    (previous.productionId !== productionId || previous.type !== type)
  )
    fail(
      "identity_conflict",
      "Et sags-id kan ikke genbruges til en anden handling.",
      409,
    );
  const contentHash = fingerprint({
    productionId,
    type,
    title,
    payload,
    dueAt: body.dueAt || null,
    expiresAt: body.expiresAt || null,
  });
  if (
    actor.role === "worker" &&
    previous?.editedByAdmin &&
    previous.sourceHash === contentHash
  )
    return { result: previous, events: [] };
  if (previous?.contentHash === contentHash)
    return { result: previous, events: [] };
  if (
    previous &&
    ["running", "sent", "completed", "delivery_unknown"].includes(
      previous.status,
    )
  )
    fail(
      "already_executed",
      "Opret en ny sag til en ny handling; historikken må ikke overskrives.",
      409,
    );
  const next = {
    id,
    productionId,
    type,
    title,
    payload,
    contentHash,
    sourceHash:
      actor.role === "admin"
        ? previous?.sourceHash || previous?.contentHash
        : contentHash,
    editedByAdmin: actor.role === "admin",
    revision: (previous?.revision || 0) + 1,
    status: "pending",
    createdAt: previous?.createdAt || new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    dueAt: body.dueAt || null,
    expiresAt: body.expiresAt || null,
    approval: null,
  };
  state.requests[id] = next;
  return {
    result: next,
    events: [
      event(
        actor,
        previous ? "request_revised" : "request_submitted",
        productionId,
        { id, revision: next.revision, type, contentHash, snapshot: next },
      ),
    ],
  };
}
export function submit(state, body, actor) {
  if (actor.role !== "worker")
    fail("forbidden", "Kun Codex-køen kan aflevere beslutningspakker.", 403);
  return saveRequest(state, body, actor);
}
export function revise(state, body, actor) {
  if (actor.role !== "admin")
    fail("forbidden", "Redigering kræver personligt login.", 403);
  const previous = item(state, body.id);
  if (
    previous.revision !== body.expectedRevision ||
    previous.contentHash !== body.expectedHash
  )
    fail("stale_revision", "Sagen er ændret. Genåbn den før redigering.", 409);
  if (
    !["pending", "approved", "rejected", "changes_requested"].includes(
      previous.status,
    )
  )
    fail(
      "already_executed",
      "Sagen er under udførelse og må ikke redigeres.",
      409,
    );
  return saveRequest(state, { ...previous, payload: body.payload }, actor);
}
export function archive(state, body, actor) {
  if (actor.role !== "admin")
    fail("forbidden", "Arkivering kræver personligt login.", 403);
  if (!own(state.productions, body.id))
    fail("not_found", "Produktionen findes ikke.", 404);
  const p = state.productions[body.id];
  if (p.importedAt !== body.expectedImportedAt)
    fail("stale_revision", "Produktionen er opdateret. Genåbn den først.", 409);
  if (body.restore) {
    if (!p.internalArchive)
      fail("not_archived", "Produktionen er ikke arkiveret i admin.", 409);
    p.stage = p.internalArchive.previousStage || "unknown";
    delete p.internalArchive;
  } else {
    if (p.stage === "archived")
      fail("already_archived", "Produktionen er allerede i arkiv.", 409);
    p.internalArchive = {
      at: new Date().toISOString(),
      actor: actor.name,
      previousStage: p.stage,
    };
    p.stage = "archived";
  }
  return {
    result: p,
    events: [
      event(
        actor,
        body.restore ? "restored_in_admin" : "archived_in_admin",
        p.id,
        { platformChanged: false },
      ),
    ],
  };
}

export function approvalBlockers(request, production) {
  const p = request.payload,
    blocks = [];
  if (request.expiresAt && Date.parse(request.expiresAt) < Date.now())
    blocks.push(
      "Denne beslutningspakke er udløbet. Bed om en opdateret version.",
    );
  if (EXTERNAL.has(request.type)) {
    if (Array.isArray(p.readinessBlockers))
      blocks.push(
        ...p.readinessBlockers.filter((x) => typeof x === "string" && x.trim()),
      );
    if (production.doNotContact)
      blocks.push("Produktionen er markeret kontakt ikke.");
    if (request.type.endsWith("email") || request.type === "talent_message") {
      if (
        !Array.isArray(p.recipients) ||
        !p.recipients.length ||
        p.recipients.some((x) => typeof x !== "string" || !x.trim())
      )
        blocks.push("De konkrete modtagere mangler.");
      if (
        !p.body?.trim() ||
        (request.type.endsWith("email") && !p.subject?.trim())
      )
        blocks.push("Den præcise besked og emnelinje mangler.");
    }
    if (
      request.type.endsWith("email") &&
      Array.isArray(p.recipients) &&
      p.recipients.some(
        (x) => typeof x !== "string" || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(x),
      )
    )
      blocks.push("Mailpakken kræver de konkrete, gyldige mailadresser.");
    if (
      [
        "publish_role",
        "talent_message",
        "talent_invitation",
        "candidate_status",
        "customer_selection",
        "customer_email",
        "close_role",
      ].includes(request.type)
    ) {
      if (
        !p.accountId ||
        !Array.isArray(p.roleIds) ||
        !p.roleIds.length ||
        !p.accountOwnershipVerified
      )
        blocks.push(
          "Verificeret Selfcast-konto og konkrete rolle-id’er mangler.",
        );
    }
    if (
      [
        "talent_message",
        "talent_invitation",
        "candidate_status",
        "customer_selection",
        "customer_email",
      ].includes(request.type) &&
      (!Array.isArray(p.talentIds) || !p.talentIds.length)
    )
      blocks.push("De konkrete talent-id’er mangler.");
    if (
      ["talent_invitation", "candidate_status"].includes(request.type) &&
      (!p.notificationText?.trim() || !p.notificationChannelVerifiedAt)
    )
      blocks.push(
        "Den automatisk udløste meddelelse og sendevej er ikke verificeret.",
      );
    if (request.type === "customer_email") {
      if (
        !p.customerShareLink ||
        !p.shareLinkVerifiedAt ||
        !p.customerContactVerifiedAt
      )
        blocks.push(
          "Kontrolleret kundekontakt og fungerende kundelink mangler.",
        );
      if (!Array.isArray(p.selection) || !p.selection.length)
        blocks.push("Det endelige talentudvalg mangler.");
      else {
        const selected = new Set(p.selection.map((c) => c.talentId));
        if (
          p.selection.some(
            (c) =>
              !c.profile_url || !String(p.body || "").includes(c.profile_url),
          )
        )
          blocks.push(
            "Mailen skal indeholde de faktiske profillinks til hele det valgte udvalg.",
          );
        if (
          (production.candidates || []).some(
            (c) =>
              !selected.has(c.talentId) &&
              String(p.body || "").includes(c.profile_url),
          )
        )
          blocks.push(
            "Mailteksten indeholder en profil, som ikke længere er i det valgte udvalg. Ret teksten før godkendelse.",
          );
        if (
          selected.size !== p.talentIds?.length ||
          [...selected].some((id) => !p.talentIds.includes(id))
        )
          blocks.push(
            "Talent-id’erne skal svare præcist til det viste udvalg.",
          );
      }
      try {
        const url = new URL(p.customerShareLink);
        if (
          url.protocol !== "https:" ||
          url.hostname !== "producer.selfcast.com" ||
          !/^\/production\/[^/]+\/role\/[^/]+$/.test(url.pathname)
        )
          blocks.push(
            "Kundelinket må ikke være et adminlink eller et ukendt delingssted.",
          );
      } catch {
        blocks.push("Et gyldigt, kontrolleret kundelink mangler.");
      }
    }
    if (request.type === "close_role" && !p.decisionBasis?.trim())
      blocks.push("Det faktiske beslutningsgrundlag mangler.");
  }
  return blocks;
}

export function decide(state, body, actor) {
  if (actor.role !== "admin")
    fail("forbidden", "Godkendelse kræver Marias personlige login.", 403);
  const request = item(state, body.id);
  if (
    request.revision !== body.expectedRevision ||
    request.contentHash !== body.expectedHash
  )
    fail(
      "stale_revision",
      "Sagen er ændret. Åbn den seneste version før din beslutning.",
      409,
    );
  if (request.status !== "pending")
    fail(
      "already_decided",
      "Sagen har allerede en beslutning eller er under udførelse.",
      409,
    );
  if (!["approve", "reject", "changes"].includes(body.decision))
    fail("invalid_decision", "Ukendt beslutning.");
  const blockers = approvalBlockers(
    request,
    state.productions[request.productionId],
  );
  if (body.decision === "approve" && blockers.length)
    fail("approval_blocked", blockers.join(" "), 422);
  const note = String(body.note || "")
    .trim()
    .slice(0, 5000);
  if (body.decision === "changes" && !note)
    fail("note_required", "Skriv kort, hvad der skal ændres.");
  request.status = {
    approve: "approved",
    reject: "rejected",
    changes: "changes_requested",
  }[body.decision];
  request.approval =
    body.decision === "approve"
      ? {
          actor: actor.name,
          at: new Date().toISOString(),
          revision: request.revision,
          contentHash: request.contentHash,
        }
      : null;
  request.decision = {
    actor: actor.name,
    at: new Date().toISOString(),
    decision: body.decision,
    note,
  };
  request.updatedAt = request.decision.at;
  return {
    result: request,
    events: [
      event(actor, "decision_" + body.decision, request.productionId, {
        id: request.id,
        revision: request.revision,
        contentHash: request.contentHash,
        note,
        snapshot: request,
      }),
    ],
  };
}

export function executeTransition(
  state,
  body,
  actor,
  executionEnabled = false,
) {
  if (actor.role !== "worker")
    fail("forbidden", "Kun udførelseskøen kan registrere kvitteringer.", 403);
  const r = item(state, body.id);
  if (body.revision !== r.revision || body.contentHash !== r.contentHash)
    fail(
      "stale_revision",
      "Udførelsen matcher ikke den godkendte revision.",
      409,
    );
  if (body.operation === "claim") {
    if (EXTERNAL.has(r.type) && !executionEnabled)
      fail(
        "execution_not_connected",
        "Ekstern udførelse er ikke tilsluttet. Godkendelsen er gemt.",
        503,
      );
    if (r.status !== "approved" || r.approval?.contentHash !== r.contentHash)
      fail(
        "not_approved",
        "Denne revision er ikke godkendt eller er allerede taget.",
        409,
      );
    const blocks = approvalBlockers(r, state.productions[r.productionId]);
    if (blocks.length) fail("approval_blocked", blocks.join(" "), 422);
    r.status = "running";
    r.execution = {
      claimId: randomUUID(),
      idempotencyKey: `${r.id}:${r.revision}`,
      claimedAt: new Date().toISOString(),
    };
  } else {
    if (!r.execution || body.claimId !== r.execution.claimId)
      fail("invalid_claim", "Kvitteringen tilhører ikke denne udførelse.", 409);
    if (["sent", "completed", "delivery_unknown"].includes(r.status)) {
      if (r.execution.receiptId === body.receiptId && r.status === body.outcome)
        return { result: r, events: [] };
      fail(
        "receipt_conflict",
        "En tidligere kvittering må ikke overskrives.",
        409,
      );
    }
    if (r.status !== "running")
      fail("not_running", "Handlingen er ikke under udførelse.", 409);
    if (
      !["sent", "completed", "failed", "delivery_unknown"].includes(
        body.outcome,
      )
    )
      fail("invalid_outcome", "Ugyldig udfaldsstatus.");
    if (
      ["sent", "completed"].includes(body.outcome) &&
      !String(body.receiptId || "").trim()
    )
      fail("receipt_required", "Faktisk udførelse kræver en kvittering.");
    if (
      EXTERNAL.has(r.type) &&
      body.outcome === "completed" &&
      r.type.endsWith("email")
    )
      fail(
        "invalid_outcome",
        "Mailafsendelse skal have status sendt og kanalens kvittering.",
      );
    r.status = body.outcome;
    r.execution = {
      ...r.execution,
      receiptId: body.receiptId || null,
      note: String(body.note || "").slice(0, 5000),
      completedAt: new Date().toISOString(),
    };
  }
  return {
    result: r,
    events: [
      event(actor, "execution_" + r.status, r.productionId, {
        id: r.id,
        revision: r.revision,
        execution: r.execution,
      }),
    ],
  };
}

export function view(state, storeKind) {
  const productions = Object.values(state.productions);
  const requests = Object.values(state.requests).map((r) => ({
    ...r,
    blockers: approvalBlockers(r, state.productions[r.productionId]),
  }));
  return {
    version: state.version,
    productions,
    requests,
    sync: state.sync,
    serverTime: new Date().toISOString(),
    storage: storeKind,
    executionConnected: process.env.CASTING_ALLOW_EXECUTION === "true",
  };
}
