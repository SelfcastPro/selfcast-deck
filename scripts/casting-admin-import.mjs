import { readFileSync, existsSync } from "node:fs";
import { resolve, basename } from "node:path";
import { createHash } from "node:crypto";
const workspace = process.argv[2];
if (!workspace)
  throw new Error(
    "Pass the Selfcast Platform workspace path. Real data stays in the private database, never in the code repository.",
  );
const root = resolve(workspace),
  research = resolve(root, "outputs/casting-research-europe-20261209");
const read = (path, fallback = null) =>
  existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : fallback;
if (existsSync(".env.casting.local"))
  for (const line of readFileSync(".env.casting.local", "utf8").split("\n")) {
    const m = line.match(/^([A-Z_]+)=(.*)$/);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2];
  }
const origin = process.env.CASTING_ADMIN_URL || process.env.CASTING_ORIGIN;
if (!origin || !process.env.CASTING_WORKER_TOKEN)
  throw new Error(
    "Configure the private admin endpoint and worker credential.",
  );
if (
  !origin.startsWith("https://") &&
  !/^http:\/\/127\.0\.0\.1:\d+$/.test(origin)
)
  throw new Error("Hosted imports require HTTPS.");
const call = async (action, body) => {
  const response = await fetch(`${origin}/api/casting-admin?action=${action}`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${process.env.CASTING_WORKER_TOKEN}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
  });
  const d = await response.json();
  if (!response.ok) throw new Error(d.error);
  return d;
};
const records = read(
  resolve(research, "casting-register-komplet-20261210.json"),
  { records: [] },
).records;
const contacts = read(
  resolve(research, "kontaktmails-alle-castingfund-20261210.json"),
  { records: [] },
);
const byContact = new Map(contacts.records.map((x) => [x.id, x]));
const timing = read(
  resolve(research, "screening-research-handoff-20261210.json"),
  { records: [] },
);
const byTime = new Map(timing.records.map((x) => [x.id, x]));
const registry = read(
  resolve(root, "outputs/casting-followup-20261209/role-registry.json"),
  { roles: [] },
);
const drafts = [
  "output/europe-casting-drafts-20261209/role-drafts.json",
  "output/europe-casting-drafts-20261210/role-drafts.json",
  "output/airline-commercial/usd-role-drafts.json",
  "output/british-voiceover/role-drafts.json",
  "output/chocolate-commercial/role-drafts.json",
].flatMap((f) => {
  const d = read(resolve(root, f), []);
  return Array.isArray(d) ? d : d.records || d.roles || [];
});
const boardDir = resolve(
  root,
  "outputs/casting-followup-20261209/screening/first-delivery-20261210",
);
const board = read(resolve(boardDir, "board-data.json"), {
  productions: [],
  candidates: [],
});
const roleVisuals = read(
  resolve(
    root,
    "outputs/casting-followup-20261209/screening/role-visual-register.json",
  ),
  { records: [] },
);
const visualByRole = new Map(roleVisuals.records.map((r) => [r.roleId, r]));
function platformRole(role) {
  const v = visualByRole.get(role.role_id) || {};
  return {
    id: role.role_id,
    url: v.roleUrl || role.role_url,
    title: role.title,
    accountId: role.producer_account_id_observed,
    productionId: role.production_id,
    liveVerifiedAt: role.last_live_review_at || null,
    productionName: v.productionName || role.production_title || null,
    producerName: v.producerName || role.producer_account_name_verified || null,
    roleName: v.roleName || role.current_ui_title || role.title,
    identityObservedAt: v.verifiedAt || v.identityObservedAt || null,
    ...(v.coverUrl
      ? {
          coverUrl: v.coverUrl,
          coverVerifiedAt: v.coverVerifiedAt || v.verifiedAt,
          coverSource: v.coverSource || v.source,
        }
      : {}),
  };
}
const messages = read(resolve(boardDir, "talent-messages.json"), []);
const statusActions = read(resolve(boardDir, "proposed-actions.json"), []);
const roleToGroup = new Map(),
  productionIds = new Set(),
  productions = [];
const earlierApprovals = [];
for (const filename of [
  "maria-godkendelse-nye-rollekladder-2026-12-09.json",
  "maria-godkendelse-tidlige-briefs-20261210.json",
]) {
  const a = read(resolve(research, filename));
  if (!a) continue;
  for (const id of a.briefs_authorized || a.approved_brief_ids || [])
    earlierApprovals.push({
      id,
      at: a.recorded_at,
      sourceFile: filename,
      description:
        "Maria has approved internal preparation / a hidden role draft.",
      scope:
        a.existing_execution_scope ||
        "Hidden role draft for review. Not a client email or live publication.",
      humanMessage: a.human_message,
    });
}
const historical = new Set(["H-02", "H-04", "S-32", "L-H-01"]);
for (const r of records) {
  const c = byContact.get(r.id),
    t = byTime.get(r.id),
    roles = registry.roles.filter((x) => x.source_id === r.id),
    ds = drafts.filter((x) => x.source_id === r.id);
  const live = roles.find(
    (x) =>
      x.current_live_open_status_verified === true && x.last_live_review_at,
  );
  const hidden = ds.some(
    (x) => x.status === "created_hidden_verified" && x.hidden_verified,
  );
  const stage = live
    ? "live"
    : hidden
      ? "draft"
      : roles.length
        ? "unknown"
        : "research";
  const mapped = roles.map(platformRole);
  for (const d of ds)
    if (d.role_url && !mapped.some((x) => x.url === d.role_url))
      mapped.push({
        id: d.role_url.match(/\/role\/([^/]+)/)?.[1],
        url: d.role_url,
        title: d.name,
        accountId: d.agency_id,
        productionId: d.production_url?.split("/").at(-1),
      });
  for (const x of mapped) {
    roleToGroup.set(x.id, r.id);
    if (x.productionId) productionIds.add(x.productionId);
  }
  productions.push({
    id: r.id,
    title: r.title,
    kind:
      r.production_type === "Se originalt brief"
        ? "Casting"
        : r.production_type || "Casting",
    stage,
    countries: r.countries || [],
    location: r.location || "",
    fee: r.fee || "",
    brief: r.roles || "",
    requirements: r.roles || "",
    coverUrl:
      ds.find((x) => /^https:\/\//.test(x.cover_src || ""))?.cover_src || null,
    roles: mapped,
    liveEvidence: live
      ? { verifiedAt: live.last_live_review_at, source: live.role_url }
      : null,
    historicalSource: historical.has(r.id),
    doNotContact: r.do_not_contact === true,
    existingPartner: r.existing_partner === true,
    contact: {
      person: c?.contact_person_or_team || r.person,
      email: c?.inquiry_email || null,
      typeLabel: c?.contact_type_label || r.contact_grade,
      source: c?.email_source_url || null,
      routingOnly: c?.routing_only || false,
    },
    timing: {
      applicationRaw: r.deadline || null,
      applicationDate: t?.application_deadline.date || null,
      applicationTime: t?.application_deadline.time || null,
      deadlineKind: t?.application_deadline.kind,
      customerDecisionRaw: null,
      shootRaw: r.shoot_dates || null,
      portalExpiry: t?.portal_expiry.date || null,
    },
    openIssues: [
      ...(Array.isArray(r.missing) ? r.missing : r.missing ? [r.missing] : []),
      ...(r.blocking_reason ? [r.blocking_reason] : []),
    ],
    sources: r.source_links || [],
    sourceLabel: "Casting Discovery · 9.–10. december 2026",
    sourceVerifiedAt: t?.verification.latest_source_attempt_recorded_at || null,
    nextAction:
      roles.find((x) => x.next_internal_action)?.next_internal_action ||
      t?.priority.concrete_internal_clarification ||
      "Resolve the open questions in the brief.",
    priorApprovals: earlierApprovals.filter((x) => x.id === r.id),
    candidates: [],
  });
}
// Keep other known productions in the same archive without asserting they are live.
for (const role of registry.roles) {
  if (roleToGroup.has(role.role_id)) continue;
  const group = "production-" + role.production_id;
  let p = productions.find((x) => x.id === group);
  if (!p) {
    p = {
      id: group,
      title: role.production_title || role.title,
      kind: "Eksisterende produktion",
      stage: "unknown",
      countries: [],
      roles: [],
      brief: role.title,
      fee: "Se original produktion",
      sourceLabel: "Eksisterende lokalt rolleregister",
      sources: [{ url: v.roleUrl || role.role_url, label: "Role on Selfcast" }],
      candidates: [],
      openIssues: [],
      nextAction:
        role.next_internal_action || "Kontrollér seneste status i Selfcast.",
    };
    productions.push(p);
  }
  p.roles.push(platformRole(role));
  roleToGroup.set(role.role_id, group);
  if (role.current_live_open_status_verified && role.last_live_review_at) {
    p.stage = "live";
    p.liveEvidence = {
      verifiedAt: role.last_live_review_at,
      source: role.role_url,
    };
  }
}
for (const partner of contacts.existing_partner_excluded_from_new_leads || [])
  productions.push({
    id: partner.id,
    title: partner.organization,
    kind: "Eksisterende samarbejdspartner",
    stage: "unknown",
    countries: ["Sverige"],
    doNotContact: true,
    existingPartner: true,
    brief: partner.note,
    contact: {
      person: partner.person,
      email: partner.email,
      typeLabel: "Eksisterende partner · kontakt ikke",
    },
    sources: [
      {
        url: partner.source_url,
        label: "Tidligere dokumenteret partnerkontakt",
      },
    ],
    roles: [],
    candidates: [],
    openIssues: [],
    nextAction: "Follow the existing partnership. No unsolicited contact.",
  });
const media = [];
for (const p of board.productions || []) {
  const group = roleToGroup.get(p.role_id),
    target = productions.find((x) => x.id === group);
  if (!target) continue;
  const keys = new Set([...(p.candidate_keys || []), ...(p.extra_keys || [])]);
  for (const c of board.candidates.filter((x) => keys.has(x.key))) {
    const candidate = {
      name: c.name,
      talentId: c.talent_uuid || c.talent_id,
      localTalentId: c.talent_id,
      profile_url: c.profile_url,
      candidate_material_url: c.candidate_material_url || null,
      hasRequestedMaterial:
        c.has_requested_material === true || c.requested_material_count > 0,
      materialVerifiedAt: c.candidate_material_url
        ? c.material_verified_at || c.observed_on || board.recorded_at
        : null,
      ...(c.portrait_evidence ? { portraitEvidence: c.portrait_evidence } : {}),
      location: c.location,
      status: c.status,
      match: c.match,
      material: c.material,
      availability: c.availability,
      interest: c.interest,
      gaps: c.gaps,
    };
    if (c.image) {
      const file = resolve(boardDir, c.image);
      if (file.startsWith(boardDir + "/") && existsSync(file)) {
        const bytes = readFileSync(file),
          id = createHash("sha256").update(bytes).digest("hex");
        if (bytes.length < 1000000) {
          media.push({
            id,
            contentType: "image/jpeg",
            base64: bytes.toString("base64"),
          });
          candidate.imageUrl = `/api/casting-admin?action=media&id=${id}`;
        }
      }
    }
    target.candidates.push(candidate);
  }
  target.openIssues = [...(target.openIssues || []), ...(p.open_issues || [])];
  if (!target.brief || /^se (kilde|original)/i.test(target.brief.trim())) {
    target.brief = [p.role_title, p.schedule].filter(Boolean).join("\n\n");
  }
  // Keep the source labels separate: a platform deadline is not a customer deadline.
  target.platformDeadlineText = p.deadline;
  target.nextAction = "Review talent material and the specific message packet.";
  const match = p.deadline?.match(
    /(\d{1,2})\.\s*december.*?kl\.\s*(\d{1,2})(?:[.:](\d{2}))?/i,
  );
  if (match) {
    const year = String(board.recorded_at || "2026").slice(0, 4);
    target.timing.platformApplicationAt = `${year}-12-${match[1].padStart(2, "0")}T${match[2].padStart(2, "0")}:${match[3] || "00"}:00+01:00`;
    target.timing.platformApplicationRaw = p.deadline;
    target.timing.platformDeadlineSource =
      "Eksisterende screeningpakke; platformens frist, ikke verificeret kundebeslutningsfrist.";
  }
}
const coverage = `${records.length} research briefs and ${registry.roles.length} known roles imported from local working registers. The full Selfcast live and historical database is not connected yet.`;
for (let i = 0; i < productions.length; i += 15)
  await call("ingest", {
    productions: productions.slice(i, i + 15),
    sourceLabel: "Casting Discovery + Role + Screening",
    coverage,
  });
for (let i = 0; i < media.length; i += 2)
  await call("ingest", {
    productions: [],
    media: media.slice(i, i + 2),
    sourceLabel: "Protected images from the existing screening packet",
    coverage,
  });
let submitted = 0;
for (const m of messages) {
  if (m.approved || m.sent) continue;
  const group = roleToGroup.get(m.role_id);
  if (!group) continue;
  const role = registry.roles.find((x) => x.role_id === m.role_id),
    candidate = (board.candidates || []).find(
      (x) => x.talent_id === m.talent_id,
    );
  const email = m.route?.match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i)?.[0];
  await call("submit", {
    id: "screening-message-" + m.id,
    productionId: group,
    type: "talent_message",
    title: `Message to ${m.recipient}`,
    payload: {
      sender: m.sender_proposal,
      recipients: [email || m.recipient],
      subject: "Material for your casting",
      body: m.body,
      accountId: role?.producer_account_id_observed,
      accountOwnershipVerified:
        role?.selfcast_account_ownership_verified === true,
      roleIds: [m.role_id],
      talentIds: [candidate?.talent_uuid || m.talent_id],
      readinessBlockers: m.prior_contact_checked
        ? []
        : [
            "Previous contact and the actual sending route must be checked before sending.",
          ],
      dueLabel: "Internal suggested response time",
      summary: m.need,
      route: m.route,
    },
  });
  submitted++;
}
for (const a of statusActions) {
  if (a.approved) continue;
  const group = roleToGroup.get(a.role_id);
  if (!group) continue;
  await call("submit", {
    id: "screening-status-" + a.id,
    productionId: group,
    type: "candidate_status",
    title: a.action,
    payload: {
      accountId: a.account_id,
      accountOwnershipVerified: true,
      roleIds: [a.role_id],
      talentIds: a.talent_ids || [],
      recommendation: a.recommendation,
      effect: a.effect,
      notificationText: a.automatic_message_text,
      notificationChannelVerifiedAt: null,
      readinessBlockers: a.preconditions || [],
    },
  });
  submitted++;
}
for (const p of board.productions || []) {
  if (p.customer_email_approved) continue;
  const group = roleToGroup.get(p.role_id);
  if (!group) continue;
  const selection = productions
    .find((x) => x.id === group)
    .candidates.filter((c) =>
      (p.candidate_keys || []).some(
        (key) =>
          board.candidates.find((x) => x.key === key)?.talent_id ===
          c.localTalentId,
      ),
    );
  await call("submit", {
    id: "screening-client-" + p.key,
    productionId: group,
    type: "customer_email",
    title: "Client selection & client email",
    payload: {
      sender: p.sender,
      recipients: p.recipient ? [p.recipient] : [],
      subject: p.subject,
      body: p.mail_draft,
      ...(p.email_presentation
        ? { emailPresentation: p.email_presentation }
        : {}),
      accountId: p.account_id,
      accountOwnershipVerified: true,
      roleIds: [p.role_id],
      talentIds: selection.map((c) => c.talentId),
      selection,
      customerShareLink: p.existing_customer_link,
      shareLinkVerifiedAt: p.customer_link_without_admin_verified
        ? board.recorded_at
        : null,
      customerContactVerifiedAt: null,
      readinessBlockers: p.open_issues || [],
    },
  });
  submitted++;
}
console.log(
  JSON.stringify({
    productions: productions.length,
    knownRoles: registry.roles.length,
    verifiedLive: productions.filter((x) => x.stage === "live").length,
    decisionPackets: submitted,
    privateImages: media.length,
    externalActions: 0,
  }),
);
