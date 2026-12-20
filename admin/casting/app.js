const $ = (s) => document.querySelector(s);
const tr = (x) =>
  typeof x === "string" && Object.hasOwn(state.translations || {}, x)
    ? state.translations[x]
    : String(x ?? "");
const rawEsc = (x) =>
  String(x ?? "").replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        c
      ],
  );
const esc = (x) => rawEsc(tr(x));
const short = (x, n = 85) => {
  const s = Array.isArray(x) ? x.map(tr).join(" · ") : tr(x || "");
  return s.length > n ? s.slice(0, n - 1) + "…" : s;
};
const safeUrl = (url) => {
  if (
    typeof url === "string" &&
    /^\/api\/casting-admin\?action=media&id=[a-f0-9]{64}$/.test(url)
  )
    return url;
  try {
    const u = new URL(url);
    return u.protocol === "https:" ||
      (u.protocol === "http:" && u.hostname === "127.0.0.1")
      ? u.href
      : "#";
  } catch {
    return "#";
  }
};
const iconPaths = {
  grid: "M3 3h7v7H3z M14 3h7v7h-7z M3 14h7v7H3z M14 14h7v7h-7z",
  check:
    "M9 11l3 3 8-8 M20 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h10",
  film: "M3 4h18v16H3z M7 4v16 M17 4v16 M3 9h4 M3 15h4 M17 9h4 M17 15h4",
  radio:
    "M8 5a8 8 0 0 0 0 14 M16 5a8 8 0 0 1 0 14 M10 8a4.5 4.5 0 0 0 0 8 M14 8a4.5 4.5 0 0 1 0 8 M12 11v2",
  archive: "M3 3h18v5H3z M5 8v12h14V8 M10 12h4",
  search: "M20 20l-5-5 M17 10a7 7 0 1 1-14 0 7 7 0 0 1 14 0",
  shield: "M12 2l8 3v6c0 6-8 11-8 11S4 17 4 11V5z M8 11l3 3 5-6",
  clock: "M12 7v5l3 2 M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0",
  arrow: "M4 12h16 M14 6l6 6-6 6",
};
const icon = (name) =>
  `<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="${iconPaths[name] || iconPaths.film}"/></svg>`;
document
  .querySelectorAll("[data-icon]")
  .forEach((x) => (x.innerHTML = icon(x.dataset.icon)));
const titles = {
  overview: ["YOUR WORKSPACE", "Your next good decision"],
  pending: ["YOUR APPROVAL QUEUE", "Needs action now"],
  checks: ["BEFORE SUBMISSION", "Check recipient or booking"],
  handled: ["YOUR RECORDED ACTIONS", "Handled · waiting for an update"],
  live: ["LATEST VERIFICATION", "Live productions"],
  draft: ["IN PREPARATION", "Drafts & research"],
  all: ["THE FULL PICTURE", "All productions"],
  archive: ["EVERYTHING IS KEPT", "Archive & past listings"],
};
const typeNames = {
  research_review: "Brief review",
  contact_email: "Contact the source",
  publish_role: "Role & publication",
  talent_message: "Talent message",
  talent_invitation: "Talent invitation",
  candidate_status: "Candidate status",
  customer_selection: "Talent selection",
  customer_email: "Client email",
  followup_email: "Follow-up",
  close_role: "Closure",
  internal_note: "Internal review",
};
const statusNames = {
  pending: "Awaiting your review",
  approved: "Approved · awaiting execution",
  changes_requested: "Changes requested",
  rejected: "Rejected",
  running: "In progress",
  sent: "Delivery documented",
  completed: "Execution documented",
  failed: "Execution failed",
  delivery_unknown: "Delivery uncertain · do not resend",
};
const stageNames = {
  live: "Verified live",
  draft: "Hidden draft",
  research: "Research",
  unknown: "Status needs checking",
  archived: "Archived in admin",
};
let state = { productions: [], requests: [] },
  view =
    new URLSearchParams(location.search).get("view") === "pending"
      ? "pending"
      : "overview",
  limit = 18,
  selectedId = null,
  selectedRequestId = null,
  tab = "overview",
  edit = false,
  historyEvents = [],
  busy = false;
const instructionDrafts = new Map();
const decisionDrafts = new Map();
const talentSelectionDrafts = new Map();
const instructionKey = () =>
  selectedId + ":" + (selectedRequestId || "production");
const requestsFor = (p) =>
  state.requests.filter((x) => x.productionId === p.id);
const pendingFor = (p) => requestsFor(p).filter((x) => x.status === "pending");
const needsAttention = (p) =>
  state.reviewActivity?.[p.id]?.needsAttention ?? Boolean(pendingFor(p).length);
function reviewStatusPanel(p) {
  const activity = state.reviewActivity?.[p.id],
    fresh = needsAttention(p);
  if (!activity?.handledAt && !fresh) return "";
  return `<section class="review-status ${fresh ? "needs-attention" : "is-handled"}" aria-label="Review activity"><div><strong>${fresh ? "New activity" : "Your action is recorded"}</strong><small>${fresh ? "New activity may be informational. Marking it reviewed does not approve or send anything." : `Waiting for the next update${activity?.handledAt ? " · " + dateLabel(activity.handledAt) : ""}`}</small></div>${fresh ? `<button class="button outline" data-mark-reviewed ${edit ? 'disabled title="Save your email edits first"' : ""}>Mark as reviewed</button>` : ""}</section>`;
}

// A real client reply awaiting a matching review takes priority over an earlier sent-email report.
function matchesClientReply(p,r) {
  const reply = p.clientCorrespondenceEvidence?.reply;
  return Boolean(reply?.id && reply.received_at &&
    ["followup_email","customer_email","customer_selection","internal_note"].includes(r.type) &&
    (r.payload?.clientReplyReceivedAt === reply.received_at ||
     r.payload?.correspondenceEvidence?.reply?.id === reply.id));
}
function clientReplyAction(request) {
  return request.type === "internal_note"
    ? "Urgent · client replied — review message"
    : "Urgent · client replied — response needs approval";
}
const findProduction = () => state.productions.find((x) => x.id === selectedId);
const findRequest = () =>
  state.requests.find((x) => x.id === selectedRequestId);
function selfcastRoleUrl(role) {
  try {
    const u = new URL(role.url);
    const m = u.pathname.match(
      /^\/admin\/([^/]+)\/production\/([^/]+)\/role\/([^/]+)\/\d+\/?$/,
    );
    if (
      u.origin !== "https://producer.selfcast.com" ||
      u.username ||
      u.password ||
      u.search ||
      u.hash ||
      !m ||
      m[3] !== role.id ||
      (role.accountId && m[1] !== role.accountId) ||
      (role.productionId && m[2] !== role.productionId)
    )
      return null;
    return u.href;
  } catch {
    return null;
  }
}
function displayProductionName(p) {
  const names = [
    ...new Set((p.roles || []).map((r) => r.productionName).filter(Boolean)),
  ];
  return names.length === 1 ? names[0] : tr(p.title);
}
function displayProducer(p) {
  return [
    ...new Set((p.roles || []).map((r) => r.producerName).filter(Boolean)),
  ].join(" · ");
}
function matchingRoleCover(p) {
  return (
    (p.roles || []).find((r) => {
      try {
        const u = new URL(r.coverUrl);
        return (
          u.origin === "https://d3tzh5dccjm7tb.cloudfront.net" &&
          u.pathname.startsWith("/role/" + r.id + "/") &&
          !u.search &&
          !u.hash
        );
      } catch {
        return false;
      }
    })?.coverUrl || p.coverUrl
  );
}
function roleAccess(p) {
  const roles = (p.roles || []).filter(selfcastRoleUrl);
  if (!roles.length) return "";
  const links = roles
    .map(
      (role) =>
        `<div class="role-access-item"><div class="role-access-names">${role.producerName ? `<small>Producer · ${rawEsc(role.producerName)}</small>` : ""}<strong>${rawEsc(role.roleName || role.title || "Selfcast role")}</strong>${role.productionName ? `<span>Production · ${rawEsc(role.productionName)}</span>` : ""}</div><a class="button dark" data-selfcast-role="${rawEsc(role.id)}" href="${rawEsc(selfcastRoleUrl(role))}" target="_blank" rel="noopener noreferrer">Open role in Selfcast ↗</a></div>`,
    )
    .join("");
  return `<section class="role-access" aria-label="Roles in Selfcast">${roles.length > 2 ? `<details><summary>Open ${roles.length} roles in Selfcast</summary>${links}</details>` : links}<p>Opens in a new tab · Selfcast login required</p></section>`;
}
const dateLabel = (date, time) => {
  if (!date) return "Deadline to be confirmed";
  const d = new Date(date.includes("T") ? date : date + "T12:00:00+01:00");
  if (Number.isNaN(+d)) return date;
  const today = new Intl.DateTimeFormat("sv-SE", {
    timeZone: "Europe/Copenhagen",
  }).format(new Date());
  const day = new Intl.DateTimeFormat("sv-SE", {
    timeZone: "Europe/Copenhagen",
  }).format(d);
  const label =
    day === today
      ? "Today"
      : new Intl.DateTimeFormat("en-GB", {
          day: "numeric",
          month: "short",
          timeZone: "Europe/Copenhagen",
        }).format(d);
  return (
    label +
    (time
      ? " · " + time
      : date.includes("T")
        ? " · " +
          new Intl.DateTimeFormat("en-GB", {
            hour: "2-digit",
            minute: "2-digit",
            timeZone: "Europe/Copenhagen",
          }).format(d)
        : "")
  );
};
// The server's activity marker records what the owner saw. It is not a decision.
// Build a read-only projection of one current action and its own date per card.
const localClock = new Intl.DateTimeFormat("sv-SE", {
  timeZone: "Europe/Copenhagen",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hourCycle: "h23",
});
const localStamp = (d) => {
  const values = Object.fromEntries(
    localClock.formatToParts(d).map(({ type, value }) => [type, value]),
  );
  return (
    values.year +
    "-" +
    values.month +
    "-" +
    values.day +
    "T" +
    values.hour +
    ":" +
    values.minute +
    ":" +
    values.second
  );
};
function queueDate(value, kind, now, time) {
  if (typeof value !== "string") return null;
  let key, label;
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    const d = new Date(value + "T12:00:00Z");
    if (isNaN(+d) || d.toISOString().slice(0, 10) !== value) return null;
    const clock = /^([01]\d|2[0-3]):[0-5]\d$/.test(time) ? time : null;
    // Date-only cutoffs are still open on that calendar day. Never display an invented time.
    key = value + "T" + (clock ? clock + ":59" : "23:59:59");
    label = dateLabel(value, clock);
  } else {
    if (
      !/^\d{4}-\d\d-\d\dT.*(Z|[+-]\d\d:\d\d)$/i.test(value) ||
      !Number.isFinite(Date.parse(value))
    )
      return null;
    key = localStamp(new Date(value));
    label = dateLabel(value);
  }
  return {
    kind,
    label: kind + " · " + label,
    key,
    past: key < now,
    today: key.slice(0, 10) === now.slice(0, 10),
  };
}
const noDate = {
  key: "9999",
  label: "No confirmed deadline",
  kind: "No confirmed deadline",
};
const earliest = (dates) =>
  dates.filter(Boolean).sort((a, b) => a.key.localeCompare(b.key))[0];

// Only parse complete, fixed calendar dates, never estimates, flexible windows or ranges.
function fixedDay(raw) {
  const text = String(raw || "")
    .trim()
    .replace(/^Shoot:\s*/i, "");
  if (/^\d{4}-\d\d-\d\d$/.test(text)) return text;
  const m = text.match(
    /^(?:(?:Mon|Tues|Wednes|Thurs|Fri|Satur|Sun)day,\s*)?(\d{1,2})\.?\s+([a-z]+)\s+(\d{4})(?:, \d\d?:\d\d[–-]\d\d?:\d\d\.?)?$/i,
  );
  if (!m) return null;
  const months =
    "january|januar february|februar march|marts april may|maj june|juni july|juli august september october|oktober november december".split(
      " ",
    );
  const month =
    months.findIndex((x) => x.split("|").includes(m[2].toLowerCase())) + 1;
  return month
    ? m[3] + "-" + String(month).padStart(2, "0") + "-" + m[1].padStart(2, "0")
    : null;
}
function actionDates(p, now) {
  const t = p.timing || {};
  const decision = queueDate(
    t.customerDecisionAt ||
      t.customerDecisionDate ||
      fixedDay(t.customerDecisionRaw),
    "Client decision",
    now,
    t.customerDecisionTime,
  );
  const application = /portal|expiry|estimated|unverified|unconfirmed/i.test(
    t.deadlineKind,
  )
    ? null
    : queueDate(
        t.applicationDate || fixedDay(t.applicationDeadline),
        "Apply by",
        now,
        t.applicationTime,
      );
  const platform = queueDate(t.platformApplicationAt, "Selfcast cutoff", now);
  const shoots =
    t.flexible ||
    t.shootFlexible ||
    t.shootWindow ||
    /ugc|flexible|tentative|estimated|window/i.test(t.shootRaw)
      ? []
      : [
          t.shootDate ||
            t.shootAt ||
            (t.shootStart && (!t.shootEnd || t.shootEnd === t.shootStart)
              ? t.shootStart
              : fixedDay(t.shootRaw)),
          ...(Array.isArray(t.shootEvidence)
            ? t.shootEvidence.map(fixedDay)
            : []),
        ]
          .map((x) => queueDate(x, "Shoot", now))
          .filter(Boolean);
  return {
    decision,
    application,
    platform,
    shoot: earliest(shoots.filter((x) => !x.past)),
    finished: shoots.length > 0 && shoots.every((x) => x.past),
  };
}
function compareActions(a, b) {
  return (
    a.rank - b.rank ||
    a.date.key.localeCompare(b.date.key) ||
    String(b.request?.updatedAt || "").localeCompare(
      String(a.request?.updatedAt || ""),
    )
  );
}
const stopNotice =
  /\b(?:do not (?:send|contact)|on hold|owner stop|do not proceed|send blocked)\b|^hold\b/i;
const waitingNotice =
  /\b(?:already sent|awaiting (?:a |client )?(?:response|reply)|information only|no action required|delivery receipt)\b/i;
function nextAction(p, now = localStamp(new Date())) {
  const progress = state.progress?.[p.id] || {};
  const requests = requestsFor(p);
  const mail = requests.filter((r) =>
    ["customer_email", "followup_email"].includes(r.type),
  );
  const sent = mail.filter((r) => ["sent", "completed"].includes(r.status));
  const uncertain = mail.some((r) =>
    ["delivery_unknown", "running"].includes(r.status),
  );
  const delivered =
    progress.clientContact === "reported_sent" || sent.length > 0;
  const lastSent = [
    progress.reportedAt,
    ...sent.map((r) => r.execution?.completedAt || r.updatedAt),
  ]
    .filter(Boolean)
    .sort()
    .at(-1);
  const holdPacket = requests.some(
    (r) =>
      r.status === "pending" &&
      (stopNotice.test(r.title) || r.payload?.ownerHold),
  );
  const stopped =
    p.doNotContact ||
    p.ownerHold ||
    progress.ownerHold ||
    stopNotice.test(p.nextAction) ||
    stopNotice.test(p.publicationStatus);
  const waiting = (label) => ({
    rank: 4,
    group: "handled",
    label,
    date: noDate,
  });
  if (p.stage === "archived" || p.historicalSource)
    return waiting("View history");
  if (stopped) return waiting("On hold · review history");
  if (uncertain) return waiting("Check delivery status · do not resend");
  if (!needsAttention(p))
    return waiting(
      delivered
        ? "Awaiting client selection · booking unconfirmed"
        : state.reviewActivity?.[p.id]?.handledAt
          ? "Action recorded · waiting for the next update"
          : "No pending decision",
    );
  const dates = actionDates(p, now);
  const choices = [];
  let reason = "Update only · no decision needed";
  for (const r of requests) {
    if (r.status !== "pending") continue;
    const x = r.payload || {};
    const reply = matchesClientReply(p, r);
    const reviewedAt = state.reviewActivity?.[p.id]?.handledAt;
    if (
      reviewedAt &&
      Date.parse(r.updatedAt || r.createdAt) <= Date.parse(reviewedAt)
    ) {
      reason = "Previously reviewed · no new decision";
      continue;
    }
    const followup =
      r.type === "followup_email" &&
      (!delivered ||
        (lastSent && Date.parse(r.createdAt) > Date.parse(lastSent)) ||
        x.followupAuthorised === true);
    if (
      (delivered || holdPacket || waitingNotice.test(p.nextAction)) &&
      !reply &&
      !followup
    ) {
      reason = holdPacket ? "On hold · review history" : "Awaiting a reply";
      continue;
    }
    if (
      stopNotice.test(r.title) ||
      x.ownerHold ||
      x.onHold ||
      waitingNotice.test(r.title)
    ) {
      reason = "On hold or awaiting reply";
      continue;
    }
    const dueKind = /meeting/i.test(x.dueLabel)
      ? "Meeting"
      : /decision/i.test(x.dueLabel)
        ? "Client decision"
        : /application/i.test(x.dueLabel)
          ? "Apply by"
          : "Review by";
    const due = /portal|expiry|estimate|tentative/i.test(x.dueLabel)
      ? null
      : queueDate(r.dueAt, dueKind, now);
    const expired = queueDate(r.expiresAt, "Expires", now)?.past;
    const submission = [
      "customer_email",
      "customer_selection",
      "followup_email",
      "close_role",
    ].includes(r.type);
    const independent = reply || followup || r.type === "close_role";
    const apply =
      !submission && !reply && earliest([dates.application, dates.platform]);
    const upcomingCutoff = earliest(
      [dates.application, dates.platform].filter((d) => d && !d.past),
    );
    const decision = !independent && dates.decision;
    if (
      expired ||
      due?.past ||
      decision?.past ||
      apply?.past ||
      (!independent && dates.finished)
    ) {
      reason = "Past deadline · check history";
      continue;
    }
    const zero = [
      p.applicantCount,
      p.screening?.applicantCount,
      x.applicantCount,
    ].includes(0);
    if (
      !reply &&
      zero &&
      ["customer_email", "customer_selection"].includes(r.type)
    ) {
      reason = "No applicants · no selection to send";
      continue;
    }
    const blockers = [
      ...(r.blockers || []),
      ...(Array.isArray(x.readinessBlockers) ? x.readinessBlockers : []),
    ].filter(Boolean);
    if (
      blockers.some(
        (b) => stopNotice.test(b) || /expired|do not contact/i.test(b),
      )
    ) {
      reason = "On hold or expired · review history";
      continue;
    }
    const check =
      /recipient|submission route|booking (?:need|status)|still (?:casting|needed)|verify (?:the )?route/i;
    const isCheck = blockers.length
      ? blockers.every((b) => check.test(b))
      : x.requiresRouteCheck ||
        x.requiresBookingCheck ||
        (["research_review", "internal_note"].includes(r.type) &&
          check.test(r.title));
    if (
      !isCheck &&
      (r.blockers?.length ||
        (!["research_review", "internal_note"].includes(r.type) &&
          (x.doNotSend || blockers.length)))
    ) {
      reason = "Blocked · review requirements";
      continue;
    }
    if (r.type === "internal_note" && !reply && !isCheck && !x.requiresDecision)
      continue;
    const date =
      earliest([
        due,
        reply && !dates.decision?.past && dates.decision,
        decision,
        apply,
        !independent && dates.shoot,
        !independent && upcomingCutoff,
      ]) || noDate;
    const label = isCheck
      ? x.requiresBookingCheck || /booking/i.test(r.title + blockers.join(" "))
        ? "Check booking need and submission route"
        : "Verify recipient and submission route"
      : reply
        ? clientReplyAction(r)
        : (typeNames[r.type] || "Review") + " · " + tr(r.title);
    choices.push({
      request: r,
      label: reply && isCheck ? "Client reply · " + label : label,
      date,
      group: isCheck ? "checks" : "pending",
      rank: reply ? 0 : isCheck ? 2 : 1,
    });
  }
  return (
    choices.sort(compareActions)[0] ||
    waiting(
      delivered ? "Awaiting client selection · booking unconfirmed" : reason,
    )
  );
}
const tone = (p) =>
  Math.abs([...p.id].reduce((a, c) => a + c.charCodeAt(0), 0)) % 6;
function artwork(p) {
  const colors = [
    ["#edddd0", "#a5745e", "#f7eee2"],
    ["#e9eee2", "#7d9679", "#f8f6df"],
    ["#e5e9ef", "#647c92", "#f5eee4"],
    ["#eee4ef", "#9c7e9f", "#fcf1e7"],
    ["#f5e9c9", "#ad9653", "#f9f4e3"],
    ["#e6edef", "#799598", "#f6efdb"],
  ][tone(p)];
  const beauty = /beauty|skincare|ug[c]|domma|glow|kosmetik|dove/i.test(
    p.title,
  );
  return `<svg viewBox="0 0 300 170" aria-hidden="true"><ellipse cx="156" cy="148" rx="103" ry="10" fill="${colors[1]}" opacity=".15"/><circle cx="221" cy="44" r="34" fill="${colors[2]}" opacity=".5"/><path d="M30 147C44 77 69 37 108 22" fill="none" stroke="${colors[1]}" opacity=".25"/>${beauty ? `<rect x="120" y="53" width="57" height="88" rx="12" fill="${colors[2]}"/><rect x="132" y="35" width="34" height="24" rx="5" fill="${colors[1]}"/><rect x="133" y="75" width="31" height="43" rx="1" fill="${colors[0]}"/><path d="M144 89h10m-14 7h18m-14 7h10" stroke="${colors[1]}"/><rect x="190" y="82" width="33" height="60" rx="6" fill="${colors[1]}" opacity=".6"/><path d="M197 111h19m-14 6h9" stroke="${colors[2]}"/>` : `<rect x="85" y="67" width="121" height="76" rx="11" fill="${colors[1]}"/><rect x="95" y="42" width="112" height="28" rx="3" transform="rotate(-10 95 42)" fill="${colors[2]}"/><path d="m112 39 15 24m14-30 15 24m14-29 15 24" stroke="${colors[1]}" stroke-width="10"/><path d="M101 92h73m-73 14h45" stroke="${colors[2]}" stroke-width="2" opacity=".5"/><path d="m149 118 16 8-16 8z" fill="${colors[2]}"/>`}<circle cx="65" cy="130" r="11" fill="${colors[2]}"/><path d="m58 129 5 5 9-10" fill="none" stroke="${colors[1]}" stroke-width="2"/></svg>`;
}
function cover(p, thumb = false) {
  const source = matchingRoleCover(p);
  const url = source ? safeUrl(source) : null;
  return `<div class="${thumb ? "dialog-thumb" : "cover"} cover-tone-${tone(p)}">${url && url !== "#" ? `<img src="${esc(url)}" alt="${rawEsc(displayProductionName(p))}" loading="lazy" referrerpolicy="no-referrer">` : ""}<div class="cover-illustration" ${url && url !== "#" ? "hidden" : ""}>${artwork(p)}</div>${thumb ? "" : `<span class="cover-badge ${p.stage === "live" ? "live" : ""}">${p.stage === "live" ? '<span class="green-dot"></span>' : ""}${esc(stageNames[p.stage] || p.stage)}</span><div class="cover-bottom"></div><span class="country-label">${esc(short(p.countries || "Europe", 30))}</span>`}</div>`;
}
document.addEventListener(
  "error",
  (e) => {
    if (
      e.target instanceof HTMLImageElement &&
      e.target.parentElement?.querySelector(".cover-illustration")
    ) {
      e.target.hidden = true;
      e.target.parentElement.querySelector(".cover-illustration").hidden =
        false;
    }
  },
  true,
);
async function api(action, body) {
  if (
    body &&
    ["instruction", "selection", "revise", "decision", "archive"].includes(
      action,
    )
  ) {
    const productionId =
      action === "archive"
        ? body.id
        : body.productionId ||
          state.requests.find((r) => r.id === body.id)?.productionId;
    if (state.reviewActivity?.[productionId])
      body = {
        ...body,
        reviewActivityHash: state.reviewActivity[productionId].activityHash,
      };
  }
  const r = await fetch(
    "/api/casting-admin?action=" + encodeURIComponent(action),
    {
      cache: "no-store",
      credentials: "same-origin",
      ...(body
        ? {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(body),
          }
        : {}),
    },
  );
  const data = await r.json();
  if (!r.ok) {
    const e = new Error(data.error || "Something went wrong.");
    e.status = r.status;
    e.code = data.code;
    throw e;
  }
  if (data.reviewActivity && action !== "state") {
    const updates = Object.fromEntries(
      Object.entries(data.reviewActivity).map(([id, activity]) => [
        id,
        activity.needsAttention
          ? {
              ...activity,
              activityHash: state.reviewActivity?.[id]?.activityHash,
            }
          : activity,
      ]),
    );
    // New attention may refer to content not loaded while an email is being edited.
    // Only a state refresh can adopt that newer snapshot's review hash.
    state.reviewActivity = { ...state.reviewActivity, ...updates };
    const production = findProduction(),
      panel = document.querySelector(".review-status");
    if (production && panel) panel.outerHTML = reviewStatusPanel(production);
  }
  return data;
}
function toast(message, error = false) {
  const el = $("#toast");
  el.textContent = tr(message);
  el.classList.toggle("error", error);
  el.classList.add("show");
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => el.classList.remove("show"), 5000);
}
async function refresh() {
  try {
    const next = await api("state");
    state = next;
    $("#login-view").hidden = true;
    $("#app").hidden = false;
    render();
    if (selectedId && $("#production-dialog").open) renderDialog();
  } catch (e) {
    if (e.status === 401 || e.code === "setup_required") {
      $("#app").hidden = true;
      $("#login-view").hidden = false;
      $("#login-error").textContent =
        e.code === "setup_required" ? e.message : "";
    } else toast(e.message, true);
  }
}
function setView(next) {
  view = next;
  limit = 18;
  $("#search").value = "";
  render();
  $(".sidebar").classList.remove("open");
}
const searchText = (value) =>
  String(value ?? "")
    .toLocaleLowerCase("en-GB")
    .normalize("NFKD")
    .replace(/\p{Diacritic}/gu, "")
    .replace(/æ/g, "ae")
    .replace(/ø/g, "o");
function searchEntries(p) {
  const entries = [];
  const add = (label, value) => {
    if (typeof value === "string" || typeof value === "number") {
      const original = String(value);
      if (original.trim())
        entries.push({
          label,
          text: original,
          folded: searchText(original + " " + tr(original)),
        });
    } else if (Array.isArray(value)) value.forEach((v) => add(label, v));
    else if (value && typeof value === "object")
      Object.entries(value)
        .filter(
          ([key]) =>
            !/image|photo|portrait|html|attachment|hash|token|password/i.test(
              key,
            ),
        )
        .forEach(([, v]) => add(label, v));
  };
  [
    [
      "Production",
      [p.id, p.title, p.brand, p.brands, p.client, p.product, p.kind, p.stage],
    ],
    ["Brief", [p.brief, p.requirements, p.openIssues, p.nextAction]],
    ["Location", [p.countries, p.location]],
    ["Fee & dates", [p.fee, p.timing]],
    ["Contact", p.contact],
    ["Role", p.roles],
    ["Source", p.sources],
    ["Talent", p.candidates],
    [
      "Draft",
      requestsFor(p).map((r) => [
        r.id,
        r.title,
        r.type,
        r.payload,
        r.decision?.note,
      ]),
    ],
    [
      "Note",
      (state.instructions || [])
        .filter((n) => n.productionId === p.id)
        .map((n) => [n.body, n.reply]),
    ],
  ].forEach(([label, value]) => add(label, value));
  return entries;
}
function matchingEntry(p, query) {
  const terms = searchText(query).trim().split(/\s+/).filter(Boolean);
  const entries = searchEntries(p);
  if (
    !terms.every((term) => entries.some((entry) => entry.folded.includes(term)))
  )
    return null;
  return entries.find((entry) =>
    terms.some((term) => entry.folded.includes(term)),
  );
}
function render() {
  const now = localStamp(new Date());
  const actions = new Map(state.productions.map(p => [p.id, nextAction(p, now)]));
  const pending = state.productions.filter(p => actions.get(p.id).group === "pending");
  const checks = [...actions.values()].filter(a => a.group === "checks").length;
  $("#check-count").textContent = checks;
  $("#app").classList.toggle("no-new-approval", !pending.length);
  $("#nav-count").textContent = pending.length;
  $("#stat-pending").textContent = pending.length;
  $("#stat-live").textContent = state.productions.filter(
    (x) => x.stage === "live",
  ).length;
  $("#stat-all").textContent = state.productions.length;
  $("#today").textContent = new Intl.DateTimeFormat("en-GB", {
    weekday: "short",
    day: "numeric",
    month: "long",
    timeZone: "Europe/Copenhagen",
  }).format(new Date());
  $("#hero-description").textContent = pending.length
    ? "Open a casting to review the next decision. Recipient and booking checks are listed separately."
    : "No approvals due. Check the recipient and booking list for outstanding questions.";
  $("#sync-label").textContent = state.sync
    ? `Latest handoff ${dateLabel(state.sync.at)}. New items are refreshed regularly.`
    : "No Codex handoff yet.";
  document
    .querySelectorAll("[data-view]")
    .forEach((x) => x.classList.toggle("active", x.dataset.view === view));
  const query = $("#search").value.trim();
  const [kicker, title] = query
    ? ["SEARCHING ALL PRODUCTIONS", "Search results"]
    : titles[view] || titles.overview;
  $("#clear-search").hidden = !query;
  $("#section-kicker").textContent = kicker;
  $("#section-title").textContent = title;
  const matches = new Map();
  let list = state.productions.filter((p) => {
    if (query) {
      const entry = matchingEntry(p, query);
      if (entry) matches.set(p.id, entry);
      return Boolean(entry);
    }
    return ["pending", "checks", "handled"].includes(view)
      ? actions.get(p.id).group === view && p.stage !== "archived" && !p.historicalSource
        : view === "live"
          ? p.stage === "live"
          : view === "draft"
            ? ["draft", "research", "unknown"].includes(p.stage)
            : view === "archive"
              ? p.stage === "archived" || p.historicalSource
              : view === "all"
                ? true
                : p.stage !== "archived" && !p.historicalSource;
  });
  const sort = $("#sort").value;
  list.sort((a, b) =>
    sort === "title"
      ? tr(a.title).localeCompare(tr(b.title), "en-GB")
      : sort === "deadline"
        ? actions.get(a.id).date.key.localeCompare(actions.get(b.id).date.key)
        : compareActions(actions.get(a.id), actions.get(b.id)) ||
          tr(a.title).localeCompare(tr(b.title), "en-GB"),
  );
  $("#result-count").textContent =
    list.length +
    (query ? " matches · including archived productions" : " productions");
  $("#load-more").hidden = list.length <= limit;
  $("#production-grid").innerHTML = list
    .slice(0, limit)
    .map((p) => {
      const item = actions.get(p.id), action = item.label, due = item.date,
        attention = item.group === "pending",
        handled = Boolean(state.reviewActivity?.[p.id]?.handledAt) && item.group === "handled";
      return `<button class="production-card ${attention ? "has-new-action" : handled ? "is-handled" : ""}" data-open="${esc(p.id)}" aria-label="${rawEsc([displayProductionName(p),action,due.label].join(" · "))}">${cover(p)}<div class="card-body"><div class="card-type">${esc(short(p.kind || "Casting", 35))} · ${esc(p.id)}</div><h3>${rawEsc(displayProductionName(p))}</h3>${displayProducer(p) ? `<p class="card-producer">${rawEsc(displayProducer(p))}</p>` : ""}${query ? `<p class="search-match"><strong>${esc(matches.get(p.id).label)}:</strong> ${rawEsc(short(matches.get(p.id).text, 150))}</p>` : ""}<div class="next-action ${attention ? "has-request" : ""}">${icon(attention ? "check" : "arrow")}<span>${esc(short(action, 88))}</span></div></div><div class="card-footer"><span class="deadline ${due.today ? "urgent" : ""}" title="${esc(due.kind)}">${icon("clock")}${esc(due.label)}</span><span>${attention ? `<span class="review-badge is-new">${item.rank === 0 ? "Client reply" : "New from Codex"}</span>` : p.recovery && !item.request ? `<span class="review-badge is-handled">Recovered</span>` : handled ? `<span class="review-badge is-handled">Handled · waiting</span>` : ""}<span class="card-arrow">↗</span></span></div></button>`;
    })
    .join("");
  $("#empty").hidden = Boolean(list.length);
  $("#empty").innerHTML = query
    ? `<strong>No matches for “${rawEsc(query)}”.</strong>Try a brand, production, person or a word from the brief.`
    : view === "pending"
      ? "<strong>You are up to date.</strong>New review packets will appear in this queue."
      : "<strong>Nothing here yet.</strong>Try another filter or search. The history is preserved.";
  $("#notice").hidden = !state.recovery && state.environment !== "local";
  $("#notice").textContent = state.recovery
    ? `Workspace recovered from ${dateLabel(state.recovery.capturedAt)}. Later changes need checking. Earlier tasks and notes are in History; they have not been reactivated.`
    : "Local workspace · Your decisions are saved locally. External sending and Selfcast changes are not connected.";
  $("#coverage").textContent =
    tr(
      state.sync?.coverage ||
        "This workspace contains imported, documented productions. The full platform history is not connected yet.",
    ) +
    " · Live status reflects the displayed verification time. A passed deadline does not confirm closure.";
}
function openProduction(id) {
  selectedId = id;
  const item = nextAction(findProduction());
  tab = item.request && (view === "pending" || view === "checks" || item.rank === 0 || item.request.type === "customer_selection")
    ? item.request.type === "customer_selection" && findProduction().candidates?.length ? "talents" : "decision"
    : "overview";
  edit = false;
  historyEvents = [];
  selectedRequestId = item.request?.id || pendingFor(findProduction())[0]?.id || requestsFor(findProduction())[0]?.id || null;
  renderDialog();
  $("#production-dialog").showModal();
}
function instructionPanel(p) {
  const context = findRequest();
  const notes = (state.instructions || [])
    .filter((n) => n.productionId === p.id)
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  const reported = state.progress?.[p.id]?.clientContact === "reported_sent";
  return `<section class="white-panel codex-panel"><p class="panel-label">MESSAGE CODEX</p><h3>Message Codex about this case</h3>${context ? `<div class="instruction-context"><strong>${esc(context.title)}</strong><small>${rawEsc((context.payload.recipients || []).join(", "))}</small><button class="text-button" data-review-context>Review this draft ↗</button></div>` : `<div class="instruction-context"><strong>${esc(p.title)}</strong><small>General instruction for this production</small></div>`}<p class="body-text">Record a client update or give Codex instructions for this production. Messages stay with the case and are available to connected Codex workers at their next review.</p>${reported ? '<div class="workflow-state"><span>Client email reported sent</span><strong>In progress · booking unconfirmed</strong><small>Waiting for the client’s selection or your next update.</small></div>' : ""}<div class="instruction-list">${notes.map((n) => `<article class="instruction"><strong>${rawEsc(n.reportedBy || n.actor)}</strong>${n.contextTitle ? `<small>${esc(n.contextTitle)} · revision ${n.contextRevision}</small>` : ""}<small>${rawEsc(dateLabel(n.createdAt))} · ${n.status === "new" ? "Waiting for Codex" : "Read by Codex"}</small><p class="body-text">${rawEsc(n.body)}</p>${n.reply ? `<div class="codex-reply"><strong>Codex</strong><p class="body-text">${rawEsc(n.reply)}</p></div>` : ""}</article>`).join("")}</div><label class="body-text" for="codex-message">Your message</label><textarea class="approval-note" id="codex-message" maxlength="5000" rows="3" placeholder="For example: Please prepare this message to Sara for my approval.">${rawEsc(instructionDrafts.get(instructionKey()) || "")}</textarea>${!context || !["talent_message", "talent_invitation", "candidate_status"].includes(context.type) ? `<label class="reported-option"><input id="client-email-reported" type="checkbox"> Production update: I have already sent the client email</label>` : ""}<button class="button primary" data-save-instruction>Send instruction to Codex ↗</button><p class="dialog-sub">Your instruction is saved on this case. Sending to a talent is a separate action that requires the exact message to be approved.</p></section>`;
}
function castingSelectionIds(p) {
  const draft = talentSelectionDrafts.get(p.id);
  if (draft) return new Set(draft.ids);
  if (p.workspaceSelection) return new Set(p.workspaceSelection.talentIds);
  const packets = requestsFor(p);
  const selected = packets.find(r => r.id === selectedRequestId);
  const suggested =
    (selected?.type === "customer_selection" &&
      (selected.payload.talentIds || selected.payload.selection) && selected) ||
    packets.find((r) => r.type === "customer_email") ||
    packets.find(
      (r) =>
        ["customer_selection", "research_review", "internal_note"].includes(
          r.type,
        ) &&
        (r.payload.talentIds || r.payload.selection),
    );
  const ids =
    suggested?.payload.talentIds ||
    suggested?.payload.selection?.map((c) => c.talentId) ||
    [];
  return new Set(
    ids
      .map(
        (id) =>
          (p.candidates || []).find(
            (c) => c.talentId === id || c.localTalentId === id,
          )?.talentId,
      )
      .filter(Boolean),
  );
}
function changeCastingSelection(p, ids) {
  const old = talentSelectionDrafts.get(p.id);
  talentSelectionDrafts.set(p.id, {
    ids: new Set(ids),
    expectedVersion: old?.expectedVersion ?? p.workspaceSelection?.version ?? 0,
    expectedCandidateHash:
      old?.expectedCandidateHash || state.selectionCandidateHashes?.[p.id],
  });
}
function talentSelectionPanel(p) {
  const candidates = p.candidates || [],
    ids = castingSelectionIds(p),
    dirty = talentSelectionDrafts.has(p.id);
  const count = candidates.filter((c) => ids.has(c.talentId)).length;
  const missing = [...ids].filter(
    (id) => !candidates.some((c) => c.talentId === id),
  );
  return `<section class="talent-selection-toolbar" aria-label="Casting talent selection"><div><span class="panel-label">TALENT SELECTION</span><h3>${count} of ${candidates.length} selected</h3><p>${dirty ? "Unsaved changes" : p.workspaceSelection ? "Your saved selection" : "Suggested selection · save your choice"}</p></div><div class="selection-actions"><button class="button dark" data-save-talent-selection>Save selection</button><button class="button outline" data-select-all-talents>Select all</button><button class="button outline" data-clear-talents>Clear selection</button><button class="text-button" data-reset-talents>Reset to saved</button></div><p class="selection-help">Choose talents on their photo cards and save your selection for Codex. Messages and changes to the live Selfcast role are reviewed separately.</p>${missing.length ? `<p class="blocker">${missing.length} previously selected talents are missing from the current list. Clear the selection and choose from the current cards.</p>` : ""}</section>`;
}
function talentSelectionShortcut(p) {
  if (!(p.candidates || []).length) return "";
  return `<div class="selection-shortcut"><div><strong>Choose talents for this casting</strong><small>Use the same photo cards for every casting.</small></div><button class="button dark" data-tab="talents">Choose talents · ${castingSelectionIds(p).size}</button></div>`;
}
function clientEmailFrame(r) {
  return `<iframe class="client-email-frame" title="Client email preview" sandbox="allow-same-origin allow-popups allow-popups-to-escape-sandbox" src="/api/casting-admin?action=email_preview&amp;id=${encodeURIComponent(r.id)}&amp;revision=${r.revision}" loading="eager"></iframe>`;
}
function castingFieldRow(field = {}) {
  return `<div class="casting-field-row"><input class="approval-note" data-field-label maxlength="60" aria-label="Casting field name" placeholder="Field, e.g. Height" value="${rawEsc(field.label || "")}"><input class="approval-note" data-field-value maxlength="200" aria-label="Casting field value" placeholder="Value" value="${rawEsc(field.value || "")}"></div>`;
}
function emailPresentationEditor(r, candidates) {
  const model = r.payload.emailPresentation;
  return `<label class="body-text">Client name<input class="approval-note" id="email-recipient-name" maxlength="150" value="${rawEsc(model.recipientName || "")}" placeholder="Client’s name for the greeting"></label><label class="body-text">Client role link<input class="approval-note" id="email-role-link" type="url" value="${rawEsc(model.roleUrl || r.payload.customerShareLink || "")}" placeholder="https://producer.selfcast.com/production/…/role/…"></label><label class="body-text">Opening message<textarea class="approval-note" id="email-opening" rows="4">${rawEsc(model.opening)}</textarea></label>${candidates
    .map((c) => {
      const current = model.talents.find((t) => t.talentId === c.talentId);
      const fields = current?.extraFields || [];
      return `<details class="email-talent-editor" ${current ? "open" : ""}><summary>${rawEsc(c.name)}</summary><label class="body-text">Client introduction<textarea class="approval-note" rows="3" data-email-bio="${rawEsc(c.talentId)}">${rawEsc(current?.bio || state.profileIntros?.[c.talentId]?.body || "")}</textarea></label><p class="panel-label">OPTIONAL CASTING DETAILS</p><div data-casting-fields="${rawEsc(c.talentId)}">${(fields.length ? fields : [{}]).map(castingFieldRow).join("")}</div><button class="text-button" data-add-casting-field="${rawEsc(c.talentId)}">+ Add casting detail</button></details>`;
    })
    .join(
      "",
    )}<label class="body-text">Closing message<textarea class="approval-note" id="email-closing" rows="7">${rawEsc(model.closing)}</textarea></label>`;
}
function presentationFromEditor(r, selection) {
  const model = r.payload.emailPresentation;
  if (!model) return null;
  return {
    ...model,
    recipientName: $("#email-recipient-name").value.trim(),
    roleUrl: $("#email-role-link").value.trim() || null,
    opening: $("#email-opening").value,
    closing: $("#email-closing").value,
    talents: selection.map((c) => {
      const previous = model.talents.find((t) => t.talentId === c.talentId);
      const container = document.querySelector(
        `[data-casting-fields="${c.talentId}"]`,
      );
      const extraFields = [
        ...(container?.querySelectorAll(".casting-field-row") || []),
      ]
        .map((row) => ({
          label: row.querySelector("[data-field-label]").value.trim(),
          value: row.querySelector("[data-field-value]").value.trim(),
        }))
        .filter((f) => f.label && f.value);
      return {
        ...(previous || {
          talentId: c.talentId,
          name: c.name,
          location: tr(c.location || ""),
          profileUrl: c.profile_url,
          imageId: c.imageUrl?.match(/id=([a-f0-9]{64})$/)?.[1] || null,
          hasRequestedMaterial: c.hasRequestedMaterial === true,
          requestedMaterialUrl:
            c.hasRequestedMaterial === true ? c.candidate_material_url : null,
          materialVerifiedAt: c.materialVerifiedAt || null,
          materialClientAccessVerifiedAt:
            c.materialClientAccessVerifiedAt || null,
        }),
        bio:
          document.querySelector(`[data-email-bio="${c.talentId}"]`)?.value ||
          previous?.bio ||
          "",
        extraFields,
      };
    }),
  };
}
function clientPreview(p) {
  const packet = requestsFor(p).find((x) => x.type === "customer_email");
  if (p.workspaceSelection && !p.workspaceSelection.talentIds.length)
    return `<section class="empty"><strong>No talents selected.</strong><button class="button dark" data-tab="talents">Choose talents</button></section>`;
  if (packet?.payload.emailHtml && packet?.payload.emailPresentation)
    return `${packet.payload.selectionTextReviewRequired ? '<div class="blocker">The selection changed. Review the email wording before approval.</div>' : ""}<div class="preview-toolbar"><div><strong>Client email preview</strong><p>This is the prepared HTML email with embedded portraits. Profile and requested-material links are separate. Client access still needs checking before delivery.</p></div><button class="button outline" data-edit-selection>Edit email &amp; details</button><button class="button dark" data-tab="talents">Choose talents</button></div>${clientEmailFrame(packet)}<p class="dialog-sub">Private preview · Sending is a separate approved action. Availability and booking are confirmed separately.</p>`;
  const selected = p.workspaceSelection
    ? new Set(p.workspaceSelection.talentIds)
    : new Set(packet?.payload.talentIds || []);
  const candidates = (p.candidates || []).filter((c) =>
    selected.has(c.talentId),
  );
  if (!candidates.length)
    return `<section class="empty"><strong>No client selection prepared yet.</strong><button class="button dark" data-tab="talents">Choose talents</button></section>`;
  return `<div class="preview-toolbar"><div><strong>Private client preview</strong><p>Review the proposed selection. Sharing permission and the client’s access to profile/media links must be confirmed before delivery.</p></div>${packet ? '<button class="button outline" data-edit-selection>Edit email</button>' : ""}<button class="button dark" data-tab="talents">Choose talents</button></div><section class="client-presentation"><header class="presentation-head"><div class="presentation-brand"><img src="selfcast-logo.svg" alt="Selfcast" class="official-logo"/></div><span class="eyebrow">TALENT SELECTION</span><h2>${esc(p.title)}</h2><p>A selection prepared for your production.</p></header><div class="presentation-grid">${candidates
    .map((c) => {
      const intro = state.profileIntros?.[c.talentId];
      const body = intro?.profileUrl === c.profile_url ? intro.body : "";
      return `<article class="presentation-talent"><div class="presentation-image">${c.imageUrl ? `<img src="${rawEsc(safeUrl(c.imageUrl))}" alt="${rawEsc(c.name)}" loading="lazy">` : `<span class="portrait-placeholder">${rawEsc(c.name)}</span>`}</div><div class="presentation-copy"><span class="eyebrow">${esc(c.location || "")}</span><h3>${rawEsc(c.name)}</h3>${body ? `<p>${rawEsc(body)}</p>` : ""}<a class="presentation-link" href="${rawEsc(safeUrl(c.profile_url))}" target="_blank" rel="noopener noreferrer">View full profile &amp; media <span>↗</span></a>${c.hasRequestedMaterial === true && c.candidate_material_url && safeUrl(c.candidate_material_url) !== "#" ? `<a class="presentation-link" href="${rawEsc(safeUrl(c.candidate_material_url))}" target="_blank" rel="noopener noreferrer">Requested videos and photos <span>↗</span></a>` : ""}</div></article>`;
    })
    .join(
      "",
    )}</div><footer>SELFCAST · CASTING MADE EASY</footer></section><p class="dialog-sub">Private preview only. No public presentation link has been created. Availability and booking are confirmed separately.</p>`;
}
function recoveredHistory(payload) {
  const notes = payload?.instructions || [];
  const tasks = payload?.requests || [];
  return `<details class="history-snapshot"><summary>View earlier tasks and notes</summary><p class="body-text">Saved copy: ${esc(dateLabel(payload?.capturedAt))}. These records are historical and do not authorise a new action.</p>${notes.map(n => `<h4>Internal note · ${esc(dateLabel(n.createdAt))}</h4><div class="body-text">${rawEsc(n.body || "")}</div>${n.reply ? `<p class="body-text">Codex: ${rawEsc(n.reply)}</p>` : ""}`).join("")}${tasks.map(r => `<h4>${rawEsc(r.title || r.id)}</h4><p class="body-text">Earlier status: ${rawEsc(r.status || "unknown")} · Revision ${rawEsc(r.revision || "")}</p>${r.decision?.note ? `<div class="body-text">${rawEsc(r.decision.note)}</div>` : ""}${r.payload?.subject ? `<p class="body-text">${rawEsc(r.payload.subject)}</p>` : ""}${r.payload?.body ? `<div class="body-text">${rawEsc(r.payload.body)}</div>` : ""}`).join("")}</details>`;
}
function renderDialog() {
  const p = findProduction();
  if (!p) return;
  const current = nextAction(p);
  const requests = requestsFor(p),
    r = findRequest(),
    candidates = p.candidates || [],
    contact = p.contact || {};
  let content = "";
  if (tab === "overview") {
    content = `<div class="detail-layout"><div><section class="white-panel"><p class="panel-label">PRODUCTION</p><h3>${esc(p.kind || "Casting brief")}</h3><div class="body-text">${esc(p.brief || p.requirements || "Review the documented sources and open questions.")}</div></section><section class="white-panel"><p class="panel-label">BRIEF & DATES</p><dl class="facts"><dt>Fee</dt><dd>${esc(p.fee || "Not stated")}</dd><dt>Location</dt><dd>${esc(p.location || "To be confirmed")}</dd><dt>Application deadline</dt><dd>${esc(p.timing?.applicationRaw || "Not verified")}</dd><dt>Platform application deadline</dt><dd>${esc(p.timing?.platformApplicationRaw || "Not separately documented")}</dd><dt>Client decision deadline</dt><dd>${esc(p.timing?.customerDecisionRaw || "No explicit deadline stated")}</dd><dt>Shoot</dt><dd>${esc(p.timing?.shootRaw || "Not stated")}</dd><dt>Portal expiry</dt><dd>${esc(p.timing?.portalExpiry || "Not stated")} · not a confirmed application deadline</dd></dl></section>${p.openIssues?.length ? `<section class="white-panel"><p class="panel-label">OPEN QUESTIONS</p><div class="body-text">${esc(p.openIssues.map(tr).join("\n\n"))}</div></section>` : ""}</div><aside class="white-panel sidebar-facts"><div class="side-fact"><small>STATUS</small><strong>${esc(stageNames[p.stage])}<br>${esc(p.liveEvidence?.verifiedAt ? dateLabel(p.liveEvidence.verifiedAt) : "No recent live verification")}</strong></div><div class="side-fact"><small>CONTACT</small><strong>${esc(contact.person || "Responsible contact to be confirmed")}<br>${esc(contact.email || "No public email")}</strong><p class="body-text">${esc(contact.typeLabel || "")}</p></div><div class="side-fact"><small>YOUR NEXT ACTION</small><strong>${esc(current.label)}</strong></div><div class="side-fact"><small>SOURCES</small>${(p.sources || []).map((s) => `<a class="source-link" href="${esc(safeUrl(s.url))}" target="_blank" rel="noopener noreferrer">${esc(s.label || "Open source")} ↗</a>`).join("")}${(p.roles || []).map((x) => `<a class="source-link" href="${esc(safeUrl(x.url))}" target="_blank" rel="noopener noreferrer">${esc(x.title || "Role on Selfcast")} ↗</a>`).join("")}</div>${p.doNotContact ? '<div class="blocker">Existing partnership · Do not contact.</div>' : ""}</aside></div>`;
  } else if (tab === "talents") {
    content = candidates.length
      ? `${talentSelectionPanel(p)}<p class="body-text">Internal screening notes. Use Client preview to review the presentation intended for the client. A suggestion does not confirm an application, client selection or booking.</p><div class="candidate-grid">${candidates
          .map(
            (c) =>
              `<article class="candidate ${castingSelectionIds(p).has(c.talentId) ? "is-selected" : ""}"><label class="candidate-select"><input type="checkbox" data-casting-talent-id="${rawEsc(c.talentId || "")}" ${castingSelectionIds(p).has(c.talentId) ? "checked" : ""} ${!c.talentId ? "disabled" : ""}><span>${castingSelectionIds(p).has(c.talentId) ? "Selected" : "Include in selection"}</span></label>${
                c.imageUrl
                  ? `<img class="candidate-photo" src="${esc(safeUrl(c.imageUrl))}" alt="${esc(c.name)}" loading="lazy">`
                  : `<div class="avatar-initials">${esc(
                      c.name
                        ?.split(" ")
                        .map((x) => x[0])
                        .slice(0, 2)
                        .join(""),
                    )}</div>`
              }<h3>${esc(c.name)}</h3><small>${esc(c.location || "")} · ${esc(c.status || "Status unknown")}</small><p>${esc(c.match || "")}</p><p><strong>Material:</strong> ${esc(c.material || "Not verified")}</p><p><strong>Availability:</strong> ${esc(c.availability || "Not verified")}</p><p><strong>To confirm:</strong> ${esc(c.gaps || "See role brief")}</p><a class="profile-link" href="${esc(safeUrl(c.profile_url))}" target="_blank" rel="noopener noreferrer">Open full profile ↗</a></article>`,
          )
          .join(
            "",
          )}</div><div class="selection-save-footer"><span>${castingSelectionIds(p).size} selected</span><button class="button dark" data-save-talent-selection>Save selection</button></div>`
      : '<section class="empty"><strong>No screening packet yet.</strong>Profiles and material will appear here after the screening handoff.</section>';
  } else if (tab === "codex") {
    content = instructionPanel(p);
  } else if (tab === "presentation") {
    content = clientPreview(p);
  } else if (tab === "history") {
    content = historyEvents.length
      ? `<div class="timeline">${historyEvents.map((e) => `<article class="timeline-event"><strong>${esc({ review_recorded: "Review activity recorded", talent_selection_saved: "Talent selection saved", approval_invalidated_by_selection: "Approval needs review after a talent selection change", production_imported: "Production imported", request_submitted: "Review packet submitted", request_revised: "New revision submitted", decision_approve: "Approval saved", decision_reject: "Rejected", decision_changes: "Changes requested", execution_sent: "Delivery documented", execution_completed: "Execution documented", archived_in_admin: "Archived in admin", restored_in_admin: "Restored from archive", recovery_snapshot: "Earlier tasks and notes recovered" }[e.kind] || e.kind)}</strong><time>${esc(dateLabel(e.at))} · ${esc(e.actor)}</time>${e.payload?.note ? `<div class="body-text">${esc(e.payload.note)}</div>` : ""}${e.kind === "recovery_snapshot" ? recoveredHistory(e.payload) : ""}${e.kind === "production_imported" && e.payload?.snapshot ? `<details class="history-snapshot"><summary>View the brief at this point</summary><h4>${esc(e.payload.snapshot.title)}</h4><div class="body-text">${esc(e.payload.snapshot.brief || "")}</div><p class="body-text">Fee: ${esc(e.payload.snapshot.fee || "Not stated")}<br>Shoot: ${esc(e.payload.snapshot.timing?.shootRaw || "Not stated")}<br>Deadline: ${esc(e.payload.snapshot.timing?.applicationRaw || "Not stated")}</p></details>` : ""}<small>${e.payload?.revision ? "Revision " + esc(e.payload.revision) : ""} ${e.payload?.id ? esc(e.payload.id) : ""}</small></article>`).join("")}</div>${(p.priorApprovals || []).length ? `<section class="white-panel"><p class="panel-label">PREVIOUS AUTHORISATIONS FROM THE WORK REGISTER</p>${p.priorApprovals.map((a) => `<h3>${esc(a.description)}</h3><p class="body-text">${esc(a.scope)}<br>${rawEsc(a.humanMessage)}</p><small>${esc(dateLabel(a.at))} · ${esc(a.sourceFile)}</small>`).join("")}</section>` : ""}${historyEvents.length === 100 ? '<button class="button outline" data-more-history>Show earlier events</button>' : ""}`
      : '<p class="body-text">Loading saved history…</p>';
  } else {
    content = r
      ? `<section class="white-panel"><p class="panel-label">${esc(typeNames[r.type] || r.type)} · REVISION ${r.revision}</p><h3>${esc(r.title)}</h3>${talentSelectionShortcut(p)}<dl class="facts"><dt>Sender</dt><dd>${esc(r.payload.sender || "Selfcast · confirm the sender before execution")}</dd><dt>Recipients</dt><dd>${esc((r.payload.recipients || []).join(", ") || "Specific recipient missing")}</dd><dt>Account / roles</dt><dd>${esc(r.payload.accountId || "Not specified")}<br>${esc((r.payload.roleIds || []).join(", "))}</dd></dl>${edit ? `<label class="body-text">Recipients (one per line)<textarea class="approval-note" id="edit-recipients">${esc((r.payload.recipients || []).join("\n"))}</textarea></label><label class="body-text">Subject<input class="approval-note" id="edit-subject" value="${rawEsc(r.payload.subject || "")}"></label>${r.type === "customer_email" && r.payload.emailPresentation ? emailPresentationEditor(r, candidates) : `<label class="body-text">Message<textarea class="approval-note" rows="12" id="edit-body">${rawEsc(r.payload.body || "")}</textarea></label>`}<button class="button primary" data-save-edit>Save as a new revision</button>` : `${r.payload.emailHtml ? clientEmailFrame(r) : ""}${r.payload.subject ? `<h3 class="mail-subject">${rawEsc(r.payload.subject)}</h3>` : ""}<div class="body-text">${r.payload.body ? rawEsc(r.payload.body) : esc(r.payload.recommendation || r.payload.summary || "Review the specific action and prerequisites.")}</div>${r.payload.selection?.length ? `<h3>Talents in this draft</h3>${r.payload.selection.map((c) => `<p class="body-text"><a class="profile-link" href="${rawEsc(safeUrl(c.profile_url))}" target="_blank" rel="noopener noreferrer">${rawEsc(c.name || c.talentId || c)} ↗</a></p>`).join("")}` : ""}${r.payload.effect ? `<div class="blocker">${esc(r.payload.effect)}</div>` : ""}<button class="button outline" data-edit>Edit draft</button>`}</section>`
      : '<section class="empty"><strong>No review packet yet.</strong>Codex can submit the recipient, content and action for this production.</section>';
  }
  const picker =
    ["decision", "codex"].includes(tab) && requests.length
      ? `<select id="action-picker" class="action-picker" aria-label="Choose review packet">${tab === "codex" ? `<option value="" ${!selectedRequestId ? "selected" : ""}>Production overall</option>` : ""}${requests.map((x) => `<option value="${esc(x.id)}" ${x.id === selectedRequestId ? "selected" : ""}>${esc(x.title)} · ${esc(statusNames[x.status] || x.status)}</option>`).join("")}</select>`
      : "";
  const decision = r
    ? `<section class="approval-box"><p class="panel-label">YOUR DECISION · REVISION ${r.revision}</p><h3>${esc(r.title)}</h3>${r.status === "pending" ? `${r.blockers?.length ? `<div class="blocker"><ul>${r.blockers.map((x) => `<li>${esc(x)}</li>`).join("")}</ul></div>` : ""}<p>${r.type === "research_review" || r.type === "internal_note" ? "Approval applies to the internal review shown." : "You are approving this specific action and the content of this revision."} ${state.executionConnected ? "Execution is recorded separately." : "Approval is saved in the queue. External execution is not connected."}</p><label class="note-label" for="decision-note">Your note</label><textarea id="decision-note" class="approval-note" placeholder="Write a note for Codex about this draft…" aria-describedby="note-help">${rawEsc(decisionDrafts.get(instructionKey()) || "")}</textarea><div class="note-actions"><button class="button dark" data-save-instruction data-instruction-source="decision">Send note to Codex ↗</button><button class="button outline" data-tab="codex">View notes</button></div><p id="note-help">Send your note to Codex now, or attach it to a decision below.</p><div class="decision-actions"><strong>Record a decision</strong><div class="approval-buttons"><button class="button primary" data-decision="approve" ${r.blockers?.length || edit ? "disabled" : ""}>Approve ${icon("check")}</button><button class="button outline" data-decision="changes">Request changes</button><button class="button subtle" data-decision="reject">Reject this packet</button></div></div>` : `<div class="saved-status">${esc(statusNames[r.status] || r.status)}${r.decision?.at ? `<br><small>${esc(dateLabel(r.decision.at))} · ${esc(r.decision.actor)}</small>` : ""}${r.decision?.note ? `<p>${esc(r.decision.note)}</p>` : ""}</div>`}</section>`
    : "";
  $("#dialog-content").innerHTML =
    `<header class="dialog-head">${cover(p, true)}<div><span class="eyebrow">${esc(p.id)} · ${esc(short(p.countries, 35))}</span><h2 id="dialog-title">${rawEsc(displayProductionName(p))}</h2><span class="dialog-sub">${esc(stageNames[p.stage])} · ${esc(current.date.label)}</span></div><button class="dialog-close" data-close aria-label="Close dialog">×</button></header><div class="dialog-navigation"><nav class="dialog-tabs" aria-label="Production details">${[
      ["overview", "Overview"],
      ["presentation", "Client preview"],
      [
        "talents",
        `Talent${candidates.length ? " · " + candidates.length : ""}`,
      ],
      ["decision", `Approval${requests.length ? " · " + requests.length : ""}`],
      ["codex", "Message Codex"],
      ["history", "History"],
    ]
      .map(
        ([key, title]) =>
          `<button data-tab="${key}" class="${key === tab ? "active" : ""} ${key === "decision" && current.group === "pending" ? "has-new-action" : ""}">${esc(title)}</button>`,
      )
      .join(
        "",
      )}</nav>${roleAccess(p)}</div><div class="dialog-body">${reviewStatusPanel(p)}${picker}${content}${tab === "decision" || (tab === "overview" && r) ? decision : ""}${tab === "overview" ? `<button class="text-button source-link" data-archive>${p.stage === "archived" ? "Restore from admin archive" : "Move to admin archive"}</button><p class="dialog-sub">Archiving in this workspace does not change or close the role on Selfcast.</p>` : ""}</div>`;
}
document.addEventListener("click", async (e) => {
  const p = findProduction();
  if (e.target.closest("[data-mark-reviewed]")) {
    if (busy || edit) return;
    busy = true;
    try {
      await api("review", {
        productionId: p.id,
        expectedActivityHash: state.reviewActivity?.[p.id]?.activityHash,
      });
      await refresh();
      toast("Review recorded. Draft approvals are unchanged.");
    } catch (error) {
      if (error.code === "stale_activity") await refresh();
      toast(error.message, true);
    } finally {
      busy = false;
    }
    return;
  }
  if (e.target.closest("[data-select-all-talents]")) {
    changeCastingSelection(
      p,
      (p.candidates || []).map((c) => c.talentId).filter(Boolean),
    );
    renderDialog();
    return;
  }
  if (e.target.closest("[data-clear-talents]")) {
    changeCastingSelection(p, []);
    renderDialog();
    return;
  }
  if (e.target.closest("[data-reset-talents]")) {
    if (busy) return;
    busy = true;
    try {
      await refresh();
      talentSelectionDrafts.delete(p.id);
      renderDialog();
    } catch (error) {
      toast(error.message, true);
    } finally {
      busy = false;
    }
    return;
  }
  if (e.target.closest("[data-save-talent-selection]")) {
    if (busy) return;
    const id = p.id,
      draft = talentSelectionDrafts.get(id) || {
        ids: castingSelectionIds(p),
        expectedVersion: p.workspaceSelection?.version || 0,
        expectedCandidateHash: state.selectionCandidateHashes?.[id],
      };
    const ids = [...draft.ids];
    busy = true;
    try {
      const saved = await api("selection", {
        productionId: id,
        talentIds: ids,
        expectedVersion: draft.expectedVersion,
        expectedCandidateHash: draft.expectedCandidateHash,
      });
      const current = talentSelectionDrafts.get(id);
      if (
        !current ||
        JSON.stringify([...current.ids].sort()) ===
          JSON.stringify([...ids].sort())
      )
        talentSelectionDrafts.delete(id);
      if (current && talentSelectionDrafts.has(id))
        current.expectedVersion = saved.result.selection.version;
      await refresh();
      toast(
        saved.result?.emailDraftsUpdated?.length
          ? "Selection saved. Review the updated client email wording before approval."
          : "Selection saved for Codex.",
      );
    } catch (error) {
      toast(error.message, true);
    } finally {
      busy = false;
    }
    return;
  }

  const addField = e.target.closest("[data-add-casting-field]");
  if (addField) {
    const box = document.querySelector(
      `[data-casting-fields="${addField.dataset.addCastingField}"]`,
    );
    if (box.querySelectorAll(".casting-field-row").length >= 10)
      return toast("Use up to ten casting details per talent.", true);
    box.insertAdjacentHTML("beforeend", castingFieldRow());
    return;
  }
  if (e.target.closest("[data-review-context]")) {
    tab = "decision";
    edit = false;
    renderDialog();
    return;
  }
  if (e.target.closest("[data-save-instruction]")) {
    if (busy) return;
    const fromDecision =
      e.target.closest("[data-save-instruction]").dataset.instructionSource ===
      "decision";
    const drafts = fromDecision ? decisionDrafts : instructionDrafts;
    const body = $(
      fromDecision ? "#decision-note" : "#codex-message",
    ).value.trim();
    const draftKey = instructionKey();
    if (!body) return toast("Write a message for Codex first.", true);
    busy = true;
    try {
      const saved = await api("instruction", {
        productionId: selectedId,
        contextRequestId: selectedRequestId,
        contextExpectedRevision: findRequest()?.revision,
        contextExpectedHash: findRequest()?.contentHash,
        body,
        clientEmailReportedSent:
          !fromDecision && ($("#client-email-reported")?.checked || false),
      });
      if ((drafts.get(draftKey) || "").trim() === body) drafts.delete(draftKey);
      if (edit) {
        // Refreshing the dialog here would discard an unsaved email revision.
        // Merge only the saved note; keep the draft and its revision snapshot intact.
        const note = saved.result;
        render();
        if (note?.id)
          state.instructions = [
            ...(state.instructions || []).filter((n) => n.id !== note.id),
            note,
          ];
        if (
          fromDecision &&
          instructionKey() === draftKey &&
          $("#decision-note")?.value.trim() === body
        )
          $("#decision-note").value = "";
      } else {
        if (fromDecision && instructionKey() === draftKey) tab = "codex";
        await refresh();
      }
      toast("Note saved on this case for Codex.");
    } catch (error) {
      toast(error.message, true);
    } finally {
      busy = false;
    }
    return;
  }
  if (e.target.closest("[data-edit-selection]")) {
    const packet = requestsFor(findProduction()).find(
      (x) => x.type === "customer_email",
    );
    if (!packet) return;
    selectedRequestId = packet.id;
    tab = "decision";
    edit = true;
    renderDialog();
    return;
  }
  const viewBtn = e.target.closest("[data-view]");
  if (viewBtn) {
    setView(viewBtn.dataset.view);
    return;
  }
  const open = e.target.closest("[data-open]");
  if (open) {
    openProduction(open.dataset.open);
    return;
  }
  if (e.target.closest("[data-close]")) {
    $("#production-dialog").close();
    selectedId = null;
    return;
  }
  const tabBtn = e.target.closest("[data-tab]");
  if (tabBtn) {
    tab = tabBtn.dataset.tab;
    if (tab === "presentation")
      selectedRequestId =
        requestsFor(findProduction()).find((r) => r.type === "customer_email")
          ?.id || selectedRequestId;
    edit = false;
    if (tab === "history") {
      historyEvents = [];
      renderDialog();
      try {
        historyEvents = (await historyRequest(selectedId)).events;
      } catch (error) {
        toast(error.message, true);
      }
    }
    renderDialog();
    return;
  }
  if (e.target.closest("[data-more-history]")) {
    try {
      const last = historyEvents.at(-1);
      const before = last ? last.at + "|" + last.id : null;
      const data = await historyRequest(selectedId, before);
      historyEvents.push(...data.events);
      renderDialog();
    } catch (error) {
      toast(error.message, true);
    }
    return;
  }
  if (e.target.closest("[data-edit]")) {
    tab = "decision";
    edit = true;
    renderDialog();
    return;
  }
  if (e.target.closest("[data-save-edit]")) {
    if (busy) return;
    busy = true;
    const r = findRequest();
    const selectionTypes = ["customer_email", "customer_selection"].includes(
      r.type,
    );
    const selectedIds = selectionTypes
      ? findProduction().workspaceSelection?.talentIds ||
        r.payload.talentIds ||
        []
      : null;
    const selection = selectionTypes
      ? (findProduction().candidates || []).filter((c) =>
          selectedIds.includes(c.talentId),
        )
      : null;
    try {
      await api("revise", {
        id: r.id,
        expectedRevision: r.revision,
        expectedHash: r.contentHash,
        payload: {
          ...r.payload,
          ...(selectionTypes
            ? {
                selection,
                talentIds: selectedIds,
                selectionTextReviewRequired: false,
              }
            : {}),
          recipients: $("#edit-recipients")
            .value.split("\n")
            .map((s) => s.trim())
            .filter(Boolean),
          subject: $("#edit-subject").value,
          body: $("#edit-body")?.value || r.payload.body,
          ...(r.payload.emailPresentation
            ? {
                emailPresentation: presentationFromEditor(r, selection),
                customerShareLink: $("#email-role-link").value.trim(),
                shareLinkVerifiedAt:
                  $("#email-role-link").value.trim() ===
                  r.payload.customerShareLink
                    ? r.payload.shareLinkVerifiedAt
                    : null,
              }
            : {}),
        },
      });
      edit = false;
      await refresh();
      toast(
        "New revision saved. Previous approvals do not apply to this version.",
      );
    } catch (error) {
      toast(error.message, true);
    } finally {
      busy = false;
    }
    return;
  }
  const decision = e.target.closest("[data-decision]");
  if (decision) {
    if (busy) return;
    const r = findRequest();
    if (
      decision.dataset.decision === "approve" &&
      r?.payload?.body &&
      tab !== "decision"
    ) {
      tab = "decision";
      renderDialog();
      toast("Read the exact content here before approving.");
      return;
    }
    busy = true;
    try {
      await api("decision", {
        id: r.id,
        expectedRevision: r.revision,
        expectedHash: r.contentHash,
        decision: decision.dataset.decision,
        note: $("#decision-note")?.value || "",
      });
      await refresh();
      toast("Your decision has been saved.");
    } catch (error) {
      toast(error.message, true);
    } finally {
      busy = false;
    }
    return;
  }
  if (e.target.closest("[data-archive]")) {
    const p = findProduction();
    if (
      !confirm(
        p.stage === "archived"
          ? "Restore this production to the workspace?"
          : "Move to the admin archive? This does not change the role on Selfcast.",
      )
    )
      return;
    try {
      await api("archive", {
        id: p.id,
        expectedImportedAt: p.importedAt,
        restore: p.stage === "archived",
      });
      await refresh();
      toast("Admin archive updated. No platform role was changed.");
    } catch (error) {
      toast(error.message, true);
    }
    return;
  }
});
// Dedicated query builder keeps history parameters distinct from the action name.
async function historyRequest(id, before) {
  const params = new URLSearchParams({
    action: "history",
    id,
    ...(before ? { before } : {}),
  });
  const r = await fetch("/api/casting-admin?" + params, { cache: "no-store" });
  const d = await r.json();
  if (!r.ok) throw new Error(d.error);
  return d;
}
$("#production-dialog").addEventListener("click", (e) => {
  if (e.target === $("#production-dialog")) {
    $("#production-dialog").close();
    selectedId = null;
  }
});
$("#production-dialog").addEventListener("close", () => {
  selectedId = null;
});
document.addEventListener("input", (e) => {
  if (e.target.id === "codex-message")
    instructionDrafts.set(instructionKey(), e.target.value);
  if (e.target.id === "decision-note")
    decisionDrafts.set(instructionKey(), e.target.value);
});
document.addEventListener("change", (e) => {
  if (e.target.matches("[data-casting-talent-id]")) {
    const p = findProduction(),
      ids = castingSelectionIds(p),
      id = e.target.dataset.castingTalentId;
    if (e.target.checked) ids.add(id);
    else ids.delete(id);
    changeCastingSelection(p, ids);
    renderDialog();
    return;
  }

  if (e.target.id === "action-picker") {
    selectedRequestId = e.target.value || null;
    edit = false;
    renderDialog();
  }
  if (e.target.id === "sort") render();
});
$("#clear-search").addEventListener("click", () => {
  $("#search").value = "";
  limit = 18;
  render();
  $("#search").focus();
});
$("#find-casting").addEventListener("click", () => {
  $("#search").scrollIntoView({ block: "center" });
  $("#search").focus();
});
$("#search").addEventListener("input", () => {
  limit = 18;
  render();
});
$("#load-more").addEventListener("click", () => {
  limit += 18;
  render();
});
$("#start-review").addEventListener("click", () => {
  setView("pending");
  $(".production-area").scrollIntoView({
    behavior: matchMedia("(prefers-reduced-motion: reduce)").matches
      ? "instant"
      : "smooth",
  });
});
$("#refresh").addEventListener("click", () =>
  refresh().then(() => toast("Workspace refreshed.")),
);
$("#mobile-nav").addEventListener("click", () =>
  $(".sidebar").classList.toggle("open"),
);
$("#logout").addEventListener("click", async () => {
  try {
    await api("logout", {});
    await refresh();
  } catch (e) {
    toast(e.message, true);
  }
});
let setupToken = new URLSearchParams(location.hash.slice(1)).get("setup") || "";
if (setupToken)
  history.replaceState(null, "", location.pathname + location.search);
function showLoginMode() {
  $("#login-title").textContent = setupToken
    ? "Set up your personal access"
    : "Open your workspace";
  $("#login-description").textContent = setupToken
    ? "Use your Selfcast email address and choose a password with at least 12 characters. The setup link can only be used once."
    : "Your personal workspace is ready.";
  $("#confirm-password-label").hidden = !setupToken;
  $("#login-form [name=confirmation]").required = Boolean(setupToken);
  $("#login-form [name=password]").autocomplete = setupToken
    ? "new-password"
    : "current-password";
  $("#login-form button").innerHTML =
    `${setupToken ? "Create access" : "Log in"} <span aria-hidden="true">↗</span>`;
}
showLoginMode();
$("#login-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const button = e.target.querySelector("button");
  button.disabled = true;
  $("#login-error").textContent = "";
  try {
    const f = new FormData(e.target);
    if (setupToken && f.get("password") !== f.get("confirmation"))
      throw new Error("The passwords must match.");
    await api(setupToken ? "initialize" : "login", {
      email: f.get("email"),
      password: f.get("password"),
      ...(setupToken ? { setupToken } : {}),
    });
    setupToken = "";
    showLoginMode();
    e.target.reset();
    await refresh();
  } catch (error) {
    if (error.code === "already_initialized") {
      setupToken = "";
      showLoginMode();
    }
    $("#login-error").textContent = error.message;
  } finally {
    button.disabled = false;
  }
});
setInterval(() => {
  if (!document.hidden && !busy && !edit && !$("#production-dialog").open)
    refresh();
}, 45000);
refresh();
