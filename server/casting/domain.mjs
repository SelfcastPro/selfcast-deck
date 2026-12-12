import { createHash, randomUUID } from "node:crypto";
import { composeClientMail, clientMailBlockers } from "./client-mail.mjs";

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
    : fail("not_found", "Packet not found.", 404);

export function ingest(state, body, actor) {
  if (actor.role !== "worker")
    fail("forbidden", "Only the connected worker queue can import.", 403);
  if (!Array.isArray(body.productions) || body.productions.length > 100)
    fail("invalid_import", "Import at most 100 productions per batch.");
  const events = [];
  if (body.media) {
    if (!Array.isArray(body.media) || body.media.length > 20)
      fail("invalid_media", "Too many images in one import.");
    state.media ||= {};
    for (const m of body.media) {
      if (
        !/^[a-f0-9]{64}$/.test(m.id) ||
        !["image/jpeg", "image/png", "image/webp"].includes(m.contentType) ||
        typeof m.base64 !== "string" ||
        m.base64.length > 1400000 ||
        !/^[a-zA-Z0-9+/=]+$/.test(m.base64)
      )
        fail("invalid_media", "Invalid protected image.");
      const bytes = Buffer.from(m.base64, "base64");
      if (createHash("sha256").update(bytes).digest("hex") !== m.id)
        fail("invalid_media", "Image content does not match its ID.");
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
      fail("invalid_production", "Production requires a stable ID and title.");
    if (!["research", "draft", "live", "archived", "unknown"].includes(p.stage))
      fail("invalid_stage", "Unknown production status.");
    if (
      p.stage === "live" &&
      (!p.liveEvidence?.verifiedAt || !p.liveEvidence?.source)
    )
      fail(
        "live_evidence_required",
        "Live status requires a specific source and verification time.",
      );
    const prior = own(state.productions, p.id) ? state.productions[p.id] : null;
    if (
      body.expectedProductionHashes?.[p.id] &&
      fingerprint(prior) !== body.expectedProductionHashes[p.id]
    )
      fail(
        "stale_production",
        "This production changed during preparation. Read it again before importing.",
        409,
      );
    if (prior?.doNotContact && p.doNotContact !== true)
      fail(
        "protected_contact_flag",
        "A do-not-contact flag cannot be removed by import.",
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
    delete next.workspaceSelection;
    if (prior?.workspaceSelection)
      next.workspaceSelection = prior.workspaceSelection;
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
    fail("production_missing", "Production not found.");
  if (!ACTIONS.includes(type)) fail("invalid_action", "Unknown action.");
  if (
    typeof title !== "string" ||
    !title.trim() ||
    title.length > 300 ||
    !payload ||
    typeof payload !== "object" ||
    Array.isArray(payload)
  )
    fail("invalid_payload", "The specific review packet is missing.");
  if (type === "customer_email" && payload.emailPresentation) {
    try {
      const email = composeClientMail(payload.emailPresentation);
      payload.body = email.text;
      payload.emailHtml = email.html;
      payload.emailAttachments = email.attachments;
    } catch {
      fail(
        "invalid_presentation",
        "Complete the client email presentation before saving.",
      );
    }
  }
  if (JSON.stringify(payload).length > 400000)
    fail("payload_too_large", "The review packet is too large.");
  if (body.dueAt && !Number.isFinite(Date.parse(body.dueAt)))
    fail("invalid_date", "The deadline is not a valid date.");
  if (body.expiresAt && !Number.isFinite(Date.parse(body.expiresAt)))
    fail("invalid_date", "The expiry time is not a valid date.");
  const id = body.id || randomUUID();
  if (!validId(id)) fail("invalid_id", "Invalid packet ID.");
  const previous = own(state.requests, id) ? state.requests[id] : null;
  if (
    body.expectedRevision !== undefined &&
    (previous?.revision !== body.expectedRevision ||
      previous?.contentHash !== body.expectedHash)
  )
    fail(
      "stale_revision",
      "This packet has changed. Load the latest revision first.",
      409,
    );
  if (
    previous &&
    (previous.productionId !== productionId || previous.type !== type)
  )
    fail(
      "identity_conflict",
      "A packet ID cannot be reused for a different action.",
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
      "Create a new packet for a new action; history cannot be overwritten.",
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
    fail("forbidden", "Only the Codex queue can submit review packets.", 403);
  return saveRequest(state, body, actor);
}
export function revise(state, body, actor) {
  if (actor.role !== "admin")
    fail("forbidden", "Editing requires a personal login.", 403);
  const previous = item(state, body.id);
  if (
    previous.revision !== body.expectedRevision ||
    previous.contentHash !== body.expectedHash
  )
    fail(
      "stale_revision",
      "The packet has changed. Reopen it before editing.",
      409,
    );
  if (
    !["pending", "approved", "rejected", "changes_requested"].includes(
      previous.status,
    )
  )
    fail(
      "already_executed",
      "The packet is being executed and cannot be edited.",
      409,
    );
  return saveRequest(state, { ...previous, payload: body.payload }, actor);
}
const SELECTION_ACTIONS = new Set([
  "talent_message",
  "talent_invitation",
  "candidate_status",
  "customer_selection",
  "customer_email",
]);
export const selectionCandidateHash = (p) =>
  fingerprint(
    (p.candidates || [])
      .map((c) => ({
        talentId: c.talentId,
        name: c.name,
        profileUrl: c.profile_url,
      }))
      .sort((a, b) =>
        String(a.talentId || "").localeCompare(String(b.talentId || "")),
      ),
  );
function canonicalTalentId(production, id) {
  return (
    (production.candidates || []).find(
      (c) => c.talentId === id || c.localTalentId === id,
    )?.talentId || id
  );
}
function selectionMatches(request, production) {
  if (!production.workspaceSelection || !SELECTION_ACTIONS.has(request.type))
    return true;
  if (!Array.isArray(request.payload.talentIds)) return false;
  const selected = new Set(production.workspaceSelection.talentIds);
  const ids = [
    ...new Set(
      (request.payload.talentIds || []).map((id) =>
        canonicalTalentId(production, id),
      ),
    ),
  ];
  return (
    ids.length > 0 &&
    ids.every((id) => selected.has(id)) &&
    (!["customer_email", "customer_selection"].includes(request.type) ||
      ids.length === selected.size)
  );
}
export function saveTalentSelection(state, body, actor) {
  if (actor.role !== "admin")
    fail(
      "forbidden",
      "Saving a talent selection requires your personal login.",
      403,
    );
  const p = own(state.productions, body.productionId)
    ? state.productions[body.productionId]
    : null;
  if (!p) fail("not_found", "Production not found.", 404);
  if (
    body.expectedVersion !== (p.workspaceSelection?.version || 0) ||
    body.expectedCandidateHash !== selectionCandidateHash(p)
  )
    fail(
      "stale_selection",
      "The talent list or saved selection changed. Reset to the saved selection and review again.",
      409,
    );
  const known = new Set((p.candidates || []).map((c) => c.talentId));
  if (
    !Array.isArray(body.talentIds) ||
    body.talentIds.length > 1000 ||
    new Set(body.talentIds).size !== body.talentIds.length ||
    body.talentIds.some((id) => !validId(id) || !known.has(id))
  )
    fail("invalid_selection", "Choose only talents shown on this casting.");
  const related = Object.values(state.requests).filter(
    (r) => r.productionId === p.id,
  );
  if (
    related.some((r) => r.status === "running" && SELECTION_ACTIONS.has(r.type))
  )
    fail(
      "action_running",
      "An action for this casting is already running. Wait for its result before changing the selection.",
      409,
    );
  const ids = (p.candidates || [])
    .filter((c) => body.talentIds.includes(c.talentId))
    .map((c) => c.talentId);
  const unchanged =
    p.workspaceSelection &&
    fingerprint([...ids].sort()) ===
      fingerprint([...p.workspaceSelection.talentIds].sort());
  const selection = (p.workspaceSelection = unchanged
    ? p.workspaceSelection
    : {
        talentIds: ids,
        version: (p.workspaceSelection?.version || 0) + 1,
        updatedAt: new Date().toISOString(),
        updatedBy: actor.name,
      });
  const events = unchanged
    ? []
    : [
        event(actor, "talent_selection_saved", p.id, {
          ...selection,
          platformChanged: false,
        }),
      ];
  const emailDraftsUpdated = [],
    emailDraftsNeedReview = [];
  const selected = (p.candidates || []).filter((c) => ids.includes(c.talentId));
  for (const r of related) {
    if (
      r.type !== "customer_email" ||
      !["pending", "approved", "changes_requested"].includes(r.status) ||
      fingerprint([...(r.payload.talentIds || [])].sort()) ===
        fingerprint([...ids].sort())
    )
      continue;
    if (!ids.length || ids.length > 40 || !r.payload.emailPresentation) {
      emailDraftsNeedReview.push(r.id);
      continue;
    }
    const model = structuredClone(r.payload.emailPresentation);
    model.talents = selected.map((c) => {
      const old = model.talents.find(
          (x) => x.talentId === c.talentId && x.profileUrl === c.profile_url,
        ),
        intro = state.profileIntros?.[c.talentId];
      const materialUrl =
        c.hasRequestedMaterial === true ? c.candidate_material_url : null;
      return {
        talentId: c.talentId,
        name: c.name,
        location: state.translations?.[c.location] || c.location || "",
        profileUrl: c.profile_url,
        imageId: c.imageUrl?.match(/id=([a-f0-9]{64})$/)?.[1] || null,
        bio:
          old?.bio || (intro?.profileUrl === c.profile_url ? intro.body : ""),
        extraFields: old?.extraFields || [],
        hasRequestedMaterial: c.hasRequestedMaterial === true,
        requestedMaterialUrl: materialUrl,
        materialVerifiedAt: c.materialVerifiedAt || null,
        materialClientAccessVerifiedAt:
          c.materialClientAccessVerifiedAt ||
          (old?.requestedMaterialUrl === materialUrl
            ? old?.materialClientAccessVerifiedAt
            : null) ||
          null,
      };
    });
    try {
      composeClientMail(model);
    } catch {
      emailDraftsNeedReview.push(r.id);
      continue;
    }
    const changed = revise(
      state,
      {
        id: r.id,
        expectedRevision: r.revision,
        expectedHash: r.contentHash,
        payload: {
          ...r.payload,
          talentIds: ids,
          selection: selected,
          emailPresentation: model,
          selectionTextReviewRequired: true,
        },
      },
      actor,
    );
    events.push(...changed.events);
    emailDraftsUpdated.push(r.id);
  }
  for (const r of Object.values(state.requests).filter(
    (r) => r.productionId === p.id,
  )) {
    if (r.status === "approved" && !selectionMatches(r, p)) {
      r.status = "pending";
      r.approval = null;
      r.updatedAt = selection.updatedAt;
      events.push(
        event(actor, "approval_invalidated_by_selection", p.id, {
          id: r.id,
          revision: r.revision,
        }),
      );
    }
  }
  return {
    result: { selection, emailDraftsUpdated, emailDraftsNeedReview },
    events,
  };
}
export function archive(state, body, actor) {
  if (actor.role !== "admin")
    fail("forbidden", "Archiving requires a personal login.", 403);
  if (!own(state.productions, body.id))
    fail("not_found", "Production not found.", 404);
  const p = state.productions[body.id];
  if (p.importedAt !== body.expectedImportedAt)
    fail("stale_revision", "The production has changed. Reopen it first.", 409);
  if (body.restore) {
    if (!p.internalArchive)
      fail("not_archived", "The production is not archived in admin.", 409);
    p.stage = p.internalArchive.previousStage || "unknown";
    delete p.internalArchive;
  } else {
    if (p.stage === "archived")
      fail("already_archived", "The production is already archived.", 409);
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

export function approvalBlockers(request, production, progress) {
  const p = request.payload,
    blocks = [];
  if (request.expiresAt && Date.parse(request.expiresAt) < Date.now())
    blocks.push("This review packet has expired. Request an updated version.");
  if (
    request.type === "customer_email" &&
    progress?.clientContact === "reported_sent"
  )
    blocks.push(
      "A client email is already reported sent. Review the correspondence before preparing further client contact.",
    );
  if (!selectionMatches(request, production))
    blocks.push(
      "This draft does not match your saved casting selection. Review the Talent tab before approving.",
    );
  if (request.payload.selectionTextReviewRequired)
    blocks.push("Review the email wording after the talent selection changed.");
  if (EXTERNAL.has(request.type)) {
    if (Array.isArray(p.readinessBlockers))
      blocks.push(
        ...p.readinessBlockers.filter((x) => typeof x === "string" && x.trim()),
      );
    if (production.doNotContact)
      blocks.push("The production is marked do not contact.");
    if (request.type.endsWith("email") || request.type === "talent_message") {
      if (
        !Array.isArray(p.recipients) ||
        !p.recipients.length ||
        p.recipients.some((x) => typeof x !== "string" || !x.trim())
      )
        blocks.push("The specific recipients are missing.");
      if (
        !p.body?.trim() ||
        (request.type.endsWith("email") && !p.subject?.trim())
      )
        blocks.push("The exact message and subject line are missing.");
    }
    if (
      request.type.endsWith("email") &&
      Array.isArray(p.recipients) &&
      p.recipients.some(
        (x) => typeof x !== "string" || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(x),
      )
    )
      blocks.push("The email packet requires specific, valid email addresses.");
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
          "A verified Selfcast account and specific role IDs are missing.",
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
      blocks.push("The specific talent IDs are missing.");
    if (
      ["talent_invitation", "candidate_status"].includes(request.type) &&
      (!p.notificationText?.trim() || !p.notificationChannelVerifiedAt)
    )
      blocks.push(
        "The automatically triggered message and sending route are not verified.",
      );
    if (request.type === "customer_email") {
      blocks.push(...clientMailBlockers(p, production));
      if (
        !p.customerShareLink ||
        !p.shareLinkVerifiedAt ||
        !p.customerContactVerifiedAt
      )
        blocks.push(
          "A verified client contact and working client link are missing.",
        );
      if (!Array.isArray(p.selection) || !p.selection.length)
        blocks.push("The final talent selection is missing.");
      else {
        const selected = new Set(p.selection.map((c) => c.talentId));
        if (
          p.selection.some(
            (c) =>
              !c.profile_url || !String(p.body || "").includes(c.profile_url),
          )
        )
          blocks.push(
            "The email must contain the actual profile links for the entire selection.",
          );
        if (
          (production.candidates || []).some(
            (c) =>
              !selected.has(c.talentId) &&
              String(p.body || "").includes(c.profile_url),
          )
        )
          blocks.push(
            "The email contains a profile no longer included in the selection. Update it before approval.",
          );
        if (
          selected.size !== p.talentIds?.length ||
          [...selected].some((id) => !p.talentIds.includes(id))
        )
          blocks.push("Talent IDs must match the displayed selection exactly.");
      }
      try {
        const url = new URL(p.customerShareLink);
        if (
          url.protocol !== "https:" ||
          url.hostname !== "producer.selfcast.com" ||
          !/^\/production\/[^/]+\/role\/[^/]+$/.test(url.pathname)
        )
          blocks.push(
            "The client link cannot be an admin link or an unknown sharing destination.",
          );
      } catch {
        blocks.push("A valid, verified client link is missing.");
      }
    }
    if (request.type === "close_role" && !p.decisionBasis?.trim())
      blocks.push("The actual basis for the decision is missing.");
  }
  return blocks;
}

export function decide(state, body, actor) {
  if (actor.role !== "admin")
    fail("forbidden", "Approval requires Maria’s personal login.", 403);
  const request = item(state, body.id);
  if (
    request.revision !== body.expectedRevision ||
    request.contentHash !== body.expectedHash
  )
    fail(
      "stale_revision",
      "The packet has changed. Open the latest version before deciding.",
      409,
    );
  if (request.status !== "pending")
    fail(
      "already_decided",
      "The packet already has a decision or is being executed.",
      409,
    );
  if (!["approve", "reject", "changes"].includes(body.decision))
    fail("invalid_decision", "Unknown decision.");
  const blockers = approvalBlockers(
    request,
    state.productions[request.productionId],
    state.progress?.[request.productionId],
  );
  if (body.decision === "approve" && blockers.length)
    fail("approval_blocked", blockers.join(" "), 422);
  const note = String(body.note || "")
    .trim()
    .slice(0, 5000);
  if (body.decision === "changes" && !note)
    fail("note_required", "Briefly describe the requested changes.");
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
    fail("forbidden", "Only the execution queue can record receipts.", 403);
  const r = item(state, body.id);
  if (body.revision !== r.revision || body.contentHash !== r.contentHash)
    fail(
      "stale_revision",
      "Execution does not match the approved revision.",
      409,
    );
  if (body.operation === "claim") {
    if (EXTERNAL.has(r.type) && !executionEnabled)
      fail(
        "execution_not_connected",
        "External execution is not connected. Approval has been saved.",
        503,
      );
    if (r.status !== "approved" || r.approval?.contentHash !== r.contentHash)
      fail(
        "not_approved",
        "This revision is not approved or has already been claimed.",
        409,
      );
    const blocks = approvalBlockers(
      r,
      state.productions[r.productionId],
      state.progress?.[r.productionId],
    );
    if (blocks.length) fail("approval_blocked", blocks.join(" "), 422);
    r.status = "running";
    r.execution = {
      claimId: randomUUID(),
      idempotencyKey: `${r.id}:${r.revision}`,
      claimedAt: new Date().toISOString(),
    };
  } else {
    if (!r.execution || body.claimId !== r.execution.claimId)
      fail(
        "invalid_claim",
        "The receipt does not belong to this execution.",
        409,
      );
    if (["sent", "completed", "delivery_unknown"].includes(r.status)) {
      if (r.execution.receiptId === body.receiptId && r.status === body.outcome)
        return { result: r, events: [] };
      fail(
        "receipt_conflict",
        "An existing receipt cannot be overwritten.",
        409,
      );
    }
    if (r.status !== "running")
      fail("not_running", "The action is not being executed.", 409);
    if (
      !["sent", "completed", "failed", "delivery_unknown"].includes(
        body.outcome,
      )
    )
      fail("invalid_outcome", "Invalid outcome status.");
    if (
      ["sent", "completed"].includes(body.outcome) &&
      !String(body.receiptId || "").trim()
    )
      fail("receipt_required", "Actual execution requires a receipt.");
    if (
      EXTERNAL.has(r.type) &&
      body.outcome === "completed" &&
      r.type.endsWith("email")
    )
      fail(
        "invalid_outcome",
        "Email delivery requires sent status and the channel receipt.",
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

// A personal review marker acknowledges a precise snapshot, never an approval.
export function reviewActivityHash(state, productionId) {
  const { importedAt, workspaceSelection, internalArchive, ...production } =
    state.productions[productionId];
  const requests = Object.values(state.requests).filter(
    (r) => r.productionId === productionId,
  );
  const sources = new Set();
  const collect = (value) => {
    if (
      typeof value === "string" &&
      Object.hasOwn(state.translations || {}, value)
    )
      sources.add(value);
    else if (value && typeof value === "object")
      for (const item of Object.values(value)) collect(item);
  };
  collect(production);
  collect(requests);
  const translations = Object.fromEntries(
    [...sources].sort().map((source) => [source, state.translations[source]]),
  );
  const introductions = Object.fromEntries(
    (production.candidates || []).map((c) => [
      c.talentId,
      state.profileIntros?.[c.talentId] || null,
    ]),
  );
  return fingerprint({
    production,
    translations,
    introductions,
    requests: Object.values(state.requests)
      .filter((r) => r.productionId === productionId)
      .map((r) => ({
        id: r.id,
        revision: r.revision,
        contentHash: r.contentHash,
        status: r.status,
      }))
      .sort((a, b) => a.id.localeCompare(b.id)),
    messages: Object.values(state.instructions || {})
      .filter((n) => n.productionId === productionId)
      .sort((a, b) => a.id.localeCompare(b.id)),
    progress: state.progress?.[productionId] || null,
  });
}
export function reviewActivity(state, productionId) {
  const hash = reviewActivityHash(state, productionId),
    marker = state.reviewMarkers?.[productionId];
  const hasPending = Object.values(state.requests).some(
    (r) => r.productionId === productionId && r.status === "pending",
  );
  return {
    activityHash: hash,
    needsAttention: marker ? marker.activityHash !== hash : hasPending || Boolean(state.productions[productionId].recovery),
    handledAt: marker?.at || null,
  };
}
export function markReviewed(state, body, actor) {
  if (actor.role !== "admin")
    fail(
      "forbidden",
      "Recording your review requires your personal login.",
      403,
    );
  if (!own(state.productions, body.productionId))
    fail("not_found", "Production not found.", 404);
  const hash = reviewActivityHash(state, body.productionId);
  if (body.expectedActivityHash !== hash)
    fail(
      "stale_activity",
      "There is a new update on this casting. Refresh and review it first.",
      409,
    );
  const marker = {
    activityHash: hash,
    at: new Date().toISOString(),
    actor: actor.name,
  };
  state.reviewMarkers ||= {};
  state.reviewMarkers[body.productionId] = marker;
  return {
    result: marker,
    events: [event(actor, "review_recorded", body.productionId, marker)],
  };
}

export function view(state, storeKind) {
  const productions = Object.values(state.productions);
  const requests = Object.values(state.requests).map((r) => ({
    ...r,
    blockers: approvalBlockers(
      r,
      state.productions[r.productionId],
      state.progress?.[r.productionId],
    ),
  }));
  return {
    version: state.version,
    productions,
    requests,
    sync: state.sync,
    recovery: state.recovery || null,
    translations: state.translations || {},
    profileIntros: state.profileIntros || {},
    instructions: Object.values(state.instructions || {}),
    progress: state.progress || {},
    reviewActivity: Object.fromEntries(
      productions.map((p) => [p.id, reviewActivity(state, p.id)]),
    ),
    selectionCandidateHashes: Object.fromEntries(
      productions.map((p) => [p.id, selectionCandidateHash(p)]),
    ),
    serverTime: new Date().toISOString(),
    storage: storeKind,
    executionConnected: process.env.CASTING_ALLOW_EXECUTION === "true",
  };
}

// Private display translations never change source records or approved outbound text.
export function prepare(state, body, actor) {
  if (actor.role !== "worker")
    fail("forbidden", "Only the Codex queue can prepare translations.", 403);
  const entries = body.translations || [];
  const intros = body.profileIntros || [];
  if (
    !Array.isArray(entries) ||
    entries.length > 1500 ||
    !Array.isArray(intros) ||
    intros.length > 100
  )
    fail("invalid_translation", "Preparation batch is too large.");
  const anchors = (s) =>
    s.match(/https?:\/\/[^\s<>\[\]]+|[\w.+-]+@[\w.-]+\.[a-zA-Z]{2,}|\d+/g) ||
    [];
  const known = new Set();
  const scan = (x) => {
    if (typeof x === "string") known.add(x);
    else if (Array.isArray(x)) x.forEach(scan);
    else if (x && typeof x === "object") Object.values(x).forEach(scan);
  };
  scan(state.productions);
  scan(state.requests);
  scan(state.sync);
  const candidates = Object.values(state.productions).flatMap(
    (p) => p.candidates || [],
  );
  const changes = [],
    profileChanges = [];
  state.translations ||= {};
  state.profileIntros ||= {};
  for (const { source, english } of entries) {
    if (
      typeof source !== "string" ||
      typeof english !== "string" ||
      !source.trim() ||
      !english.trim() ||
      source.length > 10000 ||
      english.length > 12000 ||
      !known.has(source) ||
      JSON.stringify(anchors(source)) !== JSON.stringify(anchors(english))
    )
      fail(
        "invalid_translation",
        "A translation must match current source text and preserve numbers, email addresses and URLs.",
      );
    if (["__proto__", "constructor", "prototype"].includes(source))
      fail("invalid_translation", "Invalid source text.");
    if (state.translations[source] !== english) {
      state.translations[source] = english;
      changes.push({ source, english });
    }
  }
  for (const intro of intros) {
    const c = candidates.find((c) => c.talentId === intro.talentId);
    if (
      !c ||
      c.profile_url !== intro.profileUrl ||
      typeof intro.body !== "string" ||
      !intro.body.trim() ||
      intro.body.length > 1200
    )
      fail(
        "invalid_profile",
        "A client introduction requires an existing candidate and matching profile URL.",
      );
    const next = { body: intro.body, profileUrl: intro.profileUrl };
    if (
      fingerprint(state.profileIntros[c.talentId] || null) !== fingerprint(next)
    ) {
      state.profileIntros[c.talentId] = next;
      profileChanges.push({ talentId: c.talentId, ...next });
    }
  }
  return {
    result: {
      translated: changes.length,
      introductions: profileChanges.length,
    },
    events:
      changes.length || profileChanges.length
        ? [
            event(actor, "english_prepared", "*workspace", {
              translations: changes,
              profileIntros: profileChanges,
            }),
          ]
        : [],
  };
}

export function instruction(state, body, actor) {
  if (!["admin", "worker"].includes(actor.role))
    fail("forbidden", "Workspace access required.", 403);
  if (!own(state.productions, body.productionId))
    fail("not_found", "Production not found.", 404);
  state.instructions ||= {};
  if (body.operation === "acknowledge") {
    if (actor.role !== "worker")
      fail("forbidden", "Only Codex can acknowledge an instruction.", 403);
    const note = state.instructions[body.id];
    if (!note || note.productionId !== body.productionId)
      fail("not_found", "Instruction not found.", 404);
    if (note.status !== "new")
      fail(
        "already_acknowledged",
        "This instruction has already been acknowledged.",
        409,
      );
    if (
      typeof body.reply !== "string" ||
      !body.reply.trim() ||
      body.reply.length > 5000
    )
      fail("reply_required", "Write a concrete response.");
    note.status = "acknowledged";
    note.reply = body.reply.trim();
    note.acknowledgedAt = new Date().toISOString();
    note.acknowledgedBy = actor.name;
    return {
      result: note,
      events: [
        event(actor, "instruction_acknowledged", body.productionId, {
          ...note,
        }),
      ],
    };
  }
  const text = String(body.body || "").trim();
  if (!text || text.length > 5000)
    fail("invalid_instruction", "Write a message of 1–5000 characters.");
  if (actor.role === "worker" && body.source !== "user_chat")
    fail(
      "source_required",
      "Worker notes must identify their source as the user chat.",
    );
  const id = body.id || randomUUID();
  if (!validId(id)) fail("invalid_id", "Invalid instruction ID.");
  if (own(state.instructions, id)) {
    const prior = state.instructions[id];
    if (prior.productionId === body.productionId && prior.body === text)
      return { result: prior, events: [] };
    fail("identity_conflict", "An instruction ID cannot be reused.", 409);
  }
  const note = {
    id,
    productionId: body.productionId,
    body: text,
    status: "new",
    createdAt: new Date().toISOString(),
    actor: actor.name,
    source: actor.role === "admin" ? "admin_workspace" : "user_chat",
    reportedBy: actor.role === "worker" ? "Maria via Codex chat" : actor.name,
  };
  if (body.clientEmailReportedSent === true) {
    note.clientEmailReportedSent = true;
    state.progress ||= {};
    state.progress[body.productionId] = {
      ...(state.progress[body.productionId] || {}),
      clientContact: "reported_sent",
      booking: state.progress[body.productionId]?.booking || "unconfirmed",
      nextStep: "Awaiting client selection",
      reportedAt: note.createdAt,
      reportedBy: note.reportedBy,
    };
  }
  if (body.contextRequestId) {
    const context = state.requests[body.contextRequestId];
    if (!context || context.productionId !== body.productionId)
      fail(
        "invalid_context",
        "The selected draft must belong to this production.",
      );
    if (
      context.revision !== body.contextExpectedRevision ||
      context.contentHash !== body.contextExpectedHash
    )
      fail(
        "stale_context",
        "This draft changed while you were writing. Reopen it before attaching your instruction.",
        409,
      );
    note.contextRequestId = context.id;
    note.contextRevision = context.revision;
    note.contextTitle = context.title;
    note.contextContentHash = context.contentHash;
  }
  state.instructions[id] = note;
  // A note or a reported email must never archive a production, book talent or execute an action.
  return {
    result: note,
    events: [event(actor, "instruction_added", body.productionId, { ...note })],
  };
}
