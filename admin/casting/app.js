const $ = (s) => document.querySelector(s);
const esc = (x) =>
  String(x ?? "").replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        c
      ],
  );
const short = (x, n = 85) => {
  const s = Array.isArray(x) ? x.join(" · ") : String(x || "");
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
  overview: ["DIT ARBEJDSBORD", "Næste gode beslutning"],
  pending: ["DIN GODKENDELSESKØ", "Klar til dit blik"],
  live: ["SENEST VERIFICERET", "Liveproduktioner"],
  draft: ["UNDER FORBEREDELSE", "Kladder & research"],
  all: ["HELE OVERBLIKKET", "Alle produktioner"],
  archive: ["ALT BLIVER GEMT", "Arkiv & tidligere opslag"],
};
const typeNames = {
  research_review: "Briefgennemgang",
  contact_email: "Kontakt til afsender",
  publish_role: "Rolle & publicering",
  talent_message: "Besked til talent",
  talent_invitation: "Talentinvitation",
  candidate_status: "Kandidatstatus",
  customer_selection: "Talentudvalg",
  customer_email: "Kundemail",
  followup_email: "Opfølgning",
  close_role: "Afslutning",
  internal_note: "Intern vurdering",
};
const statusNames = {
  pending: "Afventer dit blik",
  approved: "Godkendt · afventer udførelse",
  changes_requested: "Sendt tilbage til tilretning",
  rejected: "Afvist",
  running: "Under udførelse",
  sent: "Afsendelse dokumenteret",
  completed: "Udførelse dokumenteret",
  failed: "Udførelsen fejlede",
  delivery_unknown: "Afsendelse uafklaret · må ikke gentages",
};
const stageNames = {
  live: "Verificeret live",
  draft: "Skjult kladde",
  research: "Research",
  unknown: "Status skal kontrolleres",
  archived: "Arkiveret i admin",
};
let state = { productions: [], requests: [] },
  view = "overview",
  limit = 18,
  selectedId = null,
  selectedRequestId = null,
  tab = "overview",
  edit = false,
  historyEvents = [],
  busy = false;
const requestsFor = (p) =>
  state.requests.filter((x) => x.productionId === p.id);
const pendingFor = (p) => requestsFor(p).filter((x) => x.status === "pending");
const findProduction = () => state.productions.find((x) => x.id === selectedId);
const findRequest = () =>
  state.requests.find((x) => x.id === selectedRequestId);
const dateLabel = (date, time) => {
  if (!date) return "Frist afklares";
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
      ? "I dag"
      : new Intl.DateTimeFormat("da-DK", {
          day: "numeric",
          month: "short",
          timeZone: "Europe/Copenhagen",
        }).format(d);
  return (
    label +
    (time
      ? " · kl. " + time
      : date.includes("T")
        ? " · " +
          new Intl.DateTimeFormat("da-DK", {
            hour: "2-digit",
            minute: "2-digit",
            timeZone: "Europe/Copenhagen",
          }).format(d)
        : "")
  );
};
const deadline = (p) => {
  const r = pendingFor(p).sort((a, b) =>
    (a.dueAt || "9999").localeCompare(b.dueAt || "9999"),
  )[0];
  return r?.dueAt
    ? {
        label: dateLabel(r.dueAt),
        value: r.dueAt,
        kind: r.payload.dueLabel || "Beslutningspakke",
      }
    : p.timing?.platformApplicationAt
      ? {
          label: dateLabel(p.timing.platformApplicationAt),
          value: p.timing.platformApplicationAt,
          kind: "Rollens frist i screeningpakken",
        }
      : {
          label: dateLabel(
            p.timing?.applicationDate,
            p.timing?.applicationTime,
          ),
          value: p.timing?.applicationDate,
          kind: p.timing?.deadlineKind || "Ansøgningsfrist",
        };
};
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
  const url = p.coverUrl ? safeUrl(p.coverUrl) : null;
  return `<div class="${thumb ? "dialog-thumb" : "cover"} cover-tone-${tone(p)}">${url && url !== "#" ? `<img src="${esc(url)}" alt="${esc(p.title)}" loading="lazy" referrerpolicy="no-referrer">` : ""}<div class="cover-illustration" ${url && url !== "#" ? "hidden" : ""}>${artwork(p)}</div>${thumb ? "" : `<span class="cover-badge ${p.stage === "live" ? "live" : ""}">${p.stage === "live" ? '<span class="green-dot"></span>' : ""}${esc(stageNames[p.stage] || p.stage)}</span><div class="cover-bottom"></div><span class="country-label">${esc(short(p.countries || "Europa", 30))}</span>`}</div>`;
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
    const e = new Error(data.error || "Der opstod en fejl.");
    e.status = r.status;
    e.code = data.code;
    throw e;
  }
  return data;
}
function toast(message, error = false) {
  const el = $("#toast");
  el.textContent = message;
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
function render() {
  const pending = state.requests.filter((x) => x.status === "pending");
  $("#nav-count").textContent = pending.length;
  $("#stat-pending").textContent = pending.length;
  $("#stat-live").textContent = state.productions.filter(
    (x) => x.stage === "live",
  ).length;
  $("#stat-all").textContent = state.productions.length;
  $("#today").textContent = new Intl.DateTimeFormat("da-DK", {
    weekday: "short",
    day: "numeric",
    month: "long",
    timeZone: "Europe/Copenhagen",
  }).format(new Date());
  $("#hero-description").textContent = pending.length
    ? `${pending.length} beslutningspakker venter på dig. Tag én produktion ad gangen.`
    : "Du har overblikket. Nye beslutningspakker samles her, når de er klar.";
  $("#sync-label").textContent = state.sync
    ? `Seneste aflevering ${dateLabel(state.sync.at)}. Nye sager hentes løbende.`
    : "Ingen Codex-aflevering endnu.";
  document
    .querySelectorAll("[data-view]")
    .forEach((x) => x.classList.toggle("active", x.dataset.view === view));
  const [kicker, title] = titles[view] || titles.overview;
  $("#section-kicker").textContent = kicker;
  $("#section-title").textContent = title;
  const query = $("#search").value.toLocaleLowerCase("da-DK");
  let list = state.productions.filter((p) => {
    const matches =
      !query ||
      [p.title, p.id, p.countries, p.kind, p.contact?.person, p.contact?.email]
        .join(" ")
        .toLocaleLowerCase("da-DK")
        .includes(query);
    return (
      matches &&
      (view === "pending"
        ? pendingFor(p).length
        : view === "live"
          ? p.stage === "live"
          : view === "draft"
            ? ["draft", "research", "unknown"].includes(p.stage)
            : view === "archive"
              ? p.stage === "archived" || p.historicalSource
              : view === "all"
                ? true
                : p.stage !== "archived" && !p.historicalSource)
    );
  });
  const sort = $("#sort").value;
  list.sort((a, b) =>
    sort === "title"
      ? a.title.localeCompare(b.title, "da-DK")
      : sort === "deadline"
        ? (deadline(a).value || "9999").localeCompare(
            deadline(b).value || "9999",
          )
        : Number(pendingFor(b).length > 0) - Number(pendingFor(a).length > 0) ||
          (deadline(a).value || "9999").localeCompare(
            deadline(b).value || "9999",
          ) ||
          a.title.localeCompare(b.title, "da-DK"),
  );
  $("#result-count").textContent = list.length + " produktioner";
  $("#load-more").hidden = list.length <= limit;
  $("#production-grid").innerHTML = list
    .slice(0, limit)
    .map((p) => {
      const open = pendingFor(p),
        latest = requestsFor(p).find((r) => r.status === "approved"),
        action =
          open[0]?.title ||
          (latest
            ? "Godkendt · venter på udførelse"
            : p.nextAction || "Åbn produktionen og se status");
      const due = deadline(p);
      return `<button class="production-card" data-open="${esc(p.id)}" aria-label="Åbn ${esc(p.title)}">${cover(p)}<div class="card-body"><div class="card-type">${esc(short(p.kind || "Casting", 35))} · ${esc(p.id)}</div><h3>${esc(p.title)}</h3><div class="next-action ${open.length ? "has-request" : ""}">${icon(open.length ? "check" : "arrow")}<span>${esc(short(action, 88))}</span></div></div><div class="card-footer"><span class="deadline ${due.value && due.value.slice(0, 10) <= new Date().toISOString().slice(0, 10) ? "urgent" : ""}" title="${esc(due.kind)}">${icon("clock")}${esc(due.label)}</span><span>${open.length ? `<span class="request-count">${open.length} til dit blik</span>` : ""}<span class="card-arrow">↗</span></span></div></button>`;
    })
    .join("");
  $("#empty").hidden = Boolean(list.length);
  $("#empty").innerHTML =
    view === "pending"
      ? "<strong>Du er ajour her.</strong>Nye beslutningspakker bliver lagt i denne kø."
      : "<strong>Her er ro lige nu.</strong>Prøv et andet filter eller en anden søgning. Historikken bliver bevaret.";
  $("#notice").hidden = state.environment !== "local";
  $("#notice").textContent =
    "Lokal arbejdsudgave · Dine valg gemmes i den lokale database. Ekstern afsendelse og ændringer på Selfcast er ikke tilsluttet.";
  $("#coverage").textContent =
    (state.sync?.coverage ||
      "Oversigten viser de importerede og dokumenterede produktioner. Hele platformens historik er ikke tilsluttet endnu.") +
    " · Live-status følger den viste verificeringstid. En passeret frist er ikke en dokumenteret lukning.";
}
function openProduction(id) {
  selectedId = id;
  tab = "overview";
  edit = false;
  historyEvents = [];
  selectedRequestId =
    pendingFor(findProduction())[0]?.id ||
    requestsFor(findProduction())[0]?.id ||
    null;
  renderDialog();
  $("#production-dialog").showModal();
}
function renderDialog() {
  const p = findProduction();
  if (!p) return;
  const requests = requestsFor(p),
    r = findRequest(),
    candidates = p.candidates || [],
    contact = p.contact || {};
  let content = "";
  if (tab === "overview") {
    content = `<div class="detail-layout"><div><section class="white-panel"><p class="panel-label">PRODUKTIONEN</p><h3>${esc(p.kind || "Castingbrief")}</h3><div class="body-text">${esc(p.brief || p.requirements || "Se de dokumenterede kilder og åbne punkter.")}</div></section><section class="white-panel"><p class="panel-label">BRIEF & DATOER</p><dl class="facts"><dt>Honorar</dt><dd>${esc(p.fee || "Ikke oplyst")}</dd><dt>Location</dt><dd>${esc(p.location || "Afklares")}</dd><dt>Ansøgningsfrist</dt><dd>${esc(p.timing?.applicationRaw || "Ikke verificeret")}</dd><dt>Rollens platformfrist</dt><dd>${esc(p.timing?.platformApplicationRaw || "Ikke særskilt dokumenteret")}</dd><dt>Kundens beslutning</dt><dd>${esc(p.timing?.customerDecisionRaw || "Ingen udtrykkelig frist oplyst")}</dd><dt>Optagelse</dt><dd>${esc(p.timing?.shootRaw || "Ikke oplyst")}</dd><dt>Portaludløb</dt><dd>${esc(p.timing?.portalExpiry || "Ikke oplyst")} · ikke en bekræftet ansøgningsfrist</dd></dl></section>${p.openIssues?.length ? `<section class="white-panel"><p class="panel-label">AFKLARING</p><div class="body-text">${esc(p.openIssues.join("\n\n"))}</div></section>` : ""}</div><aside class="white-panel sidebar-facts"><div class="side-fact"><small>STATUS</small><strong>${esc(stageNames[p.stage])}<br>${esc(p.liveEvidence?.verifiedAt ? dateLabel(p.liveEvidence.verifiedAt) : "Ingen ny live-verificering")}</strong></div><div class="side-fact"><small>KONTAKT</small><strong>${esc(contact.person || "Ansvarlig skal afklares")}<br>${esc(contact.email || "Ingen offentlig mail")}</strong><p class="body-text">${esc(contact.typeLabel || "")}</p></div><div class="side-fact"><small>DIN NÆSTE HANDLING</small><strong>${esc(r?.title || p.nextAction || "Gennemgå brief og afklar åbne punkter.")}</strong></div><div class="side-fact"><small>KILDER</small>${(p.sources || []).map((s) => `<a class="source-link" href="${esc(safeUrl(s.url))}" target="_blank" rel="noopener noreferrer">${esc(s.label || "Åbn kilde")} ↗</a>`).join("")}${(p.roles || []).map((x) => `<a class="source-link" href="${esc(safeUrl(x.url))}" target="_blank" rel="noopener noreferrer">${esc(x.title || "Rolle i Selfcast")} ↗</a>`).join("")}</div>${p.doNotContact ? '<div class="blocker">Eksisterende samarbejde · Kontakt ikke.</div>' : ""}</aside></div>`;
  } else if (tab === "talents") {
    content = candidates.length
      ? `<p class="body-text">Dokumenterede profiler fra screeningpakken. Et forslag er ikke en ansøgning, kundens valg eller en booking.</p><div class="candidate-grid">${candidates
          .map(
            (c) =>
              `<article class="candidate">${
                c.imageUrl
                  ? `<img class="candidate-photo" src="${esc(safeUrl(c.imageUrl))}" alt="${esc(c.name)}" loading="lazy">`
                  : `<div class="avatar-initials">${esc(
                      c.name
                        ?.split(" ")
                        .map((x) => x[0])
                        .slice(0, 2)
                        .join(""),
                    )}</div>`
              }<h3>${esc(c.name)}</h3><small>${esc(c.location || "")} · ${esc(c.status || "Status ukendt")}</small><p>${esc(c.match || "")}</p><p><strong>Materiale:</strong> ${esc(c.material || "Ikke verificeret")}</p><p><strong>Tilgængelighed:</strong> ${esc(c.availability || "Ikke verificeret")}</p><p><strong>Mangler:</strong> ${esc(c.gaps || "Se rollebrief")}</p><a class="profile-link" href="${esc(safeUrl(c.profile_url))}" target="_blank" rel="noopener noreferrer">Åbn den faktiske profil ↗</a></article>`,
          )
          .join("")}</div>`
      : '<section class="empty"><strong>Ingen screeningpakke afleveret endnu.</strong>Profiler og materiale vises her, når screeningchatten har afleveret dem.</section>';
  } else if (tab === "history") {
    content = historyEvents.length
      ? `<div class="timeline">${historyEvents.map((e) => `<article class="timeline-event"><strong>${esc({ production_imported: "Produktion importeret", request_submitted: "Beslutningspakke afleveret", request_revised: "Ny revision afleveret", decision_approve: "Godkendelse gemt", decision_reject: "Afvist", decision_changes: "Tilretning ønsket", execution_sent: "Afsendelse dokumenteret", execution_completed: "Udførelse dokumenteret", archived_in_admin: "Arkiveret i admin", restored_in_admin: "Gendannet fra arkiv" }[e.kind] || e.kind)}</strong><time>${esc(dateLabel(e.at))} · ${esc(e.actor)}</time>${e.payload?.note ? `<div class="body-text">${esc(e.payload.note)}</div>` : ""}${e.kind === "production_imported" && e.payload?.snapshot ? `<details class="history-snapshot"><summary>Se briefet på dette tidspunkt</summary><h4>${esc(e.payload.snapshot.title)}</h4><div class="body-text">${esc(e.payload.snapshot.brief || "")}</div><p class="body-text">Honorar: ${esc(e.payload.snapshot.fee || "Ikke oplyst")}<br>Optagelse: ${esc(e.payload.snapshot.timing?.shootRaw || "Ikke oplyst")}<br>Frist: ${esc(e.payload.snapshot.timing?.applicationRaw || "Ikke oplyst")}</p></details>` : ""}<small>${e.payload?.revision ? "Revision " + esc(e.payload.revision) : ""} ${e.payload?.id ? esc(e.payload.id) : ""}</small></article>`).join("")}</div>${(p.priorApprovals || []).length ? `<section class="white-panel"><p class="panel-label">TIDLIGERE GODKENDELSER FRA ARBEJDSREGISTRET</p>${p.priorApprovals.map((a) => `<h3>${esc(a.description)}</h3><p class="body-text">${esc(a.scope)}<br>${esc(a.humanMessage)}</p><small>${esc(dateLabel(a.at))} · ${esc(a.sourceFile)}</small>`).join("")}</section>` : ""}${historyEvents.length === 100 ? '<button class="button outline" data-more-history>Vis tidligere hændelser</button>' : ""}`
      : '<p class="body-text">Henter den gemte historik…</p>';
  } else {
    content = r
      ? `<section class="white-panel"><p class="panel-label">${esc(typeNames[r.type] || r.type)} · REVISION ${r.revision}</p><h3>${esc(r.title)}</h3><dl class="facts"><dt>Afsender</dt><dd>${esc(r.payload.sender || "Selfcast · afsender afklares før udførelse")}</dd><dt>Modtagere</dt><dd>${esc((r.payload.recipients || []).join(", ") || "Konkret modtager mangler")}</dd><dt>Konto / roller</dt><dd>${esc(r.payload.accountId || "Ikke angivet")}<br>${esc((r.payload.roleIds || []).join(", "))}</dd></dl>${edit ? `<label class="body-text">Modtagere (én pr. linje)<textarea class="approval-note" id="edit-recipients">${esc((r.payload.recipients || []).join("\n"))}</textarea></label><label class="body-text">Emne<input class="approval-note" id="edit-subject" value="${esc(r.payload.subject || "")}"></label><label class="body-text">Besked<textarea class="approval-note" rows="12" id="edit-body">${esc(r.payload.body || "")}</textarea></label>${["customer_email", "customer_selection"].includes(r.type) ? `<div class="selection-editor"><p class="panel-label">DIT ENDELIGE UDVALG</p>${candidates.map((c) => `<label class="selection-option"><input type="checkbox" data-selection-id="${esc(c.talentId)}" ${(r.payload.talentIds || []).includes(c.talentId) ? "checked" : ""}><span><strong>${esc(c.name)}</strong><small>${esc(c.location || "")}</small></span></label>`).join("")}<p class="body-text">Tilpas også mailteksten, hvis du ændrer udvalget. Profillinks og udvalg kontrolleres før godkendelse.</p></div>` : ""}<button class="button primary" data-save-edit>Gem som ny revision</button>` : `${r.payload.subject ? `<h3 class="mail-subject">${esc(r.payload.subject)}</h3>` : ""}<div class="body-text">${esc(r.payload.body || r.payload.recommendation || r.payload.summary || "Se den konkrete handling og forudsætninger.")}</div>${r.payload.selection?.length ? `<h3>Foreslået udvalg</h3>${r.payload.selection.map((c) => `<p class="body-text">${esc(c.name || c.talentId || c)} · ${esc(c.profile_url || "")}</p>`).join("")}` : ""}${r.payload.effect ? `<div class="blocker">${esc(r.payload.effect)}</div>` : ""}<button class="button outline" data-edit>Ret udkast</button>`}</section>`
      : '<section class="empty"><strong>Ingen konkret beslutningspakke endnu.</strong>Codex kan aflevere modtager, indhold og handling til denne produktion.</section>';
  }
  const picker = requests.length
    ? `<select id="action-picker" class="action-picker" aria-label="Vælg beslutningspakke">${requests.map((x) => `<option value="${esc(x.id)}" ${x.id === selectedRequestId ? "selected" : ""}>${esc(x.title)} · ${esc(statusNames[x.status] || x.status)}</option>`).join("")}</select>`
    : "";
  const decision = r
    ? `<section class="approval-box"><p class="panel-label">DIN BESLUTNING · REVISION ${r.revision}</p><h3>${esc(r.title)}</h3>${r.status === "pending" ? `${r.blockers?.length ? `<div class="blocker"><ul>${r.blockers.map((x) => `<li>${esc(x)}</li>`).join("")}</ul></div>` : ""}<p>${r.type === "research_review" || r.type === "internal_note" ? "Godkendelsen vedrører den viste interne vurdering." : "Du godkender denne konkrete handling og indholdet i den viste revision."} ${state.executionConnected ? "Udførelse journalføres særskilt." : "Godkendelsen gemmes i køen. Ekstern udførelse er ikke tilsluttet."}</p><textarea id="decision-note" class="approval-note" placeholder="Din kommentar eller ønskede ændring…" aria-label="Kommentar til beslutningen"></textarea><div class="approval-buttons"><button class="button primary" data-decision="approve" ${r.blockers?.length || edit ? "disabled" : ""}>Godkend ${icon("check")}</button><button class="button outline" data-decision="changes">Bed om ændring</button><button class="button subtle" data-decision="reject">Afvis denne pakke</button></div>` : `<div class="saved-status">${esc(statusNames[r.status] || r.status)}${r.decision?.at ? `<br><small>${esc(dateLabel(r.decision.at))} · ${esc(r.decision.actor)}</small>` : ""}${r.decision?.note ? `<p>${esc(r.decision.note)}</p>` : ""}</div>`}</section>`
    : "";
  $("#dialog-content").innerHTML =
    `<header class="dialog-head">${cover(p, true)}<div><span class="eyebrow">${esc(p.id)} · ${esc(short(p.countries, 35))}</span><h2 id="dialog-title">${esc(p.title)}</h2><span class="dialog-sub">${esc(stageNames[p.stage])} · ${esc(deadline(p).label)}</span></div><button class="dialog-close" data-close aria-label="Luk produktion">×</button></header><nav class="dialog-tabs" aria-label="Produktionsdetaljer">${[
      ["overview", "Overblik"],
      [
        "talents",
        `Talenter${candidates.length ? " · " + candidates.length : ""}`,
      ],
      [
        "decision",
        `Godkendelse${requests.length ? " · " + requests.length : ""}`,
      ],
      ["history", "Historik"],
    ]
      .map(
        ([key, title]) =>
          `<button data-tab="${key}" class="${key === tab ? "active" : ""}">${esc(title)}</button>`,
      )
      .join(
        "",
      )}</nav><div class="dialog-body">${picker}${content}${tab === "decision" || (tab === "overview" && r) ? decision : ""}${tab === "overview" ? `<button class="text-button source-link" data-archive>${p.stage === "archived" ? "Gendan fra adminarkiv" : "Flyt til adminarkiv"}</button><p class="dialog-sub">Arkiv i dette arbejdsbord ændrer ikke eller lukker rollen på Selfcast.</p>` : ""}</div>`;
}
document.addEventListener("click", async (e) => {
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
      ? [...document.querySelectorAll("[data-selection-id]:checked")].map(
          (x) => x.dataset.selectionId,
        )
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
          ...(selectionTypes ? { selection, talentIds: selectedIds } : {}),
          recipients: $("#edit-recipients")
            .value.split("\n")
            .map((s) => s.trim())
            .filter(Boolean),
          subject: $("#edit-subject").value,
          body: $("#edit-body").value,
        },
      });
      edit = false;
      await refresh();
      toast(
        "Ny revision gemt. Tidligere godkendelser gælder ikke den nye version.",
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
      toast("Læs det konkrete indhold her, før du godkender.");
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
      toast("Din beslutning er gemt i sagen.");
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
          ? "Gendan produktionen i adminoverblikket?"
          : "Flyt til adminarkivet? Det ændrer ikke rollen på Selfcast.",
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
      toast("Adminarkivet er opdateret. Ingen platformrolle er ændret.");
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
document.addEventListener("change", (e) => {
  if (e.target.id === "action-picker") {
    selectedRequestId = e.target.value;
    edit = false;
    renderDialog();
  }
  if (e.target.id === "sort") render();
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
  refresh().then(() => toast("Overblikket er opdateret.")),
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
    ? "Opret din personlige adgang"
    : "Åbn dit arbejdsbord";
  $("#login-description").textContent = setupToken
    ? "Brug din Selfcast-mailadresse, og vælg en adgangskode på mindst 12 tegn. Engangslinket kan kun bruges én gang."
    : "Dit personlige overblik venter på dig.";
  $("#confirm-password-label").hidden = !setupToken;
  $("#login-form [name=confirmation]").required = Boolean(setupToken);
  $("#login-form [name=password]").autocomplete = setupToken
    ? "new-password"
    : "current-password";
  $("#login-form button").innerHTML =
    `${setupToken ? "Opret adgang" : "Log ind"} <span aria-hidden="true">↗</span>`;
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
      throw new Error("De to adgangskoder skal være ens.");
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
