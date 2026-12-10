// Canonical, escaped HTML and plain text for the same reviewed selection.
export const MAIL_VERSION = 1;
export const escapeHtml = (x) =>
  String(x ?? "").replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        c
      ],
  );
const profilePath = /^\/talent\/[a-zA-Z0-9-]+$/;
const rolePath = /^\/production\/[a-zA-Z0-9-]+\/role\/[a-zA-Z0-9-]+$/;
const materialPath =
  /^\/production\/[a-zA-Z0-9-]+\/role\/[a-zA-Z0-9-]+\/candidate\/[a-zA-Z0-9-]+$/;
export function clientUrl(value, kind) {
  try {
    const u = new URL(value);
    return u.protocol === "https:" &&
      u.host === "producer.selfcast.com" &&
      !u.username &&
      !u.password &&
      !u.search &&
      !u.hash &&
      (kind === "profile"
        ? profilePath
        : kind === "role"
          ? rolePath
          : materialPath
      ).test(u.pathname)
      ? u.href
      : null;
  } catch {
    return null;
  }
}
const paras = (text) =>
  String(text || "")
    .split(/\n\s*\n/)
    .map(
      (s) =>
        `<p style="margin:0 0 16px;line-height:1.65">${escapeHtml(s).replace(/\n/g, "<br>")}</p>`,
    )
    .join("");
function validate(model) {
  if (
    !model ||
    model.version !== MAIL_VERSION ||
    typeof model.title !== "string" ||
    model.title.length > 300 ||
    typeof model.opening !== "string" ||
    typeof model.closing !== "string" ||
    model.opening.length > 10000 ||
    model.closing.length > 10000 ||
    (model.recipientName !== undefined &&
      (typeof model.recipientName !== "string" ||
        model.recipientName.length > 150 ||
        /[\r\n]/.test(model.recipientName))) ||
    (model.roleUrl && !clientUrl(model.roleUrl, "role")) ||
    !Array.isArray(model.talents) ||
    !model.talents.length ||
    model.talents.length > 40
  )
    throw new Error("Invalid client email presentation.");
  const ids = new Set();
  for (const c of model.talents) {
    if (
      !c ||
      typeof c.talentId !== "string" ||
      ids.has(c.talentId) ||
      typeof c.name !== "string" ||
      c.name.length > 150 ||
      typeof c.bio !== "string" ||
      c.bio.length > 5000 ||
      !clientUrl(c.profileUrl, "profile") ||
      (c.imageId && !/^[a-f0-9]{64}$/.test(c.imageId)) ||
      (c.requestedMaterialUrl &&
        !clientUrl(c.requestedMaterialUrl, "material")) ||
      !Array.isArray(c.extraFields || []) ||
      (c.extraFields || []).length > 10 ||
      (c.extraFields || []).some(
        (f) =>
          typeof f.label !== "string" ||
          typeof f.value !== "string" ||
          f.label.length > 60 ||
          f.value.length > 200,
      )
    )
      throw new Error("Invalid talent in client email presentation.");
    ids.add(c.talentId);
  }
}
export function composeClientMail(model) {
  validate(model);
  const opening = model.recipientName?.trim()
    ? `Hi ${model.recipientName.trim()},\n\n${model.opening.replace(/^(?:Hi|Hello|Dear)\s+[^,\n]{1,160},[ \t]*(?:\n+)?/i, "")}`
    : model.opening;
  const roleLink = model.roleUrl ? clientUrl(model.roleUrl, "role") : null;
  const text = [
    opening,
    ...model.talents.map((c) =>
      [
        c.name + (c.location ? " — " + c.location : ""),
        c.bio,
        ...(c.extraFields || [])
          .filter((f) => f.label.trim() && f.value.trim())
          .map((f) => f.label + ": " + f.value),
        "View profile: " + c.profileUrl,
        ...(c.hasRequestedMaterial === true && c.requestedMaterialUrl
          ? ["Requested videos and photos: " + c.requestedMaterialUrl]
          : []),
      ]
        .filter(Boolean)
        .join("\n"),
    ),
    ...(roleLink ? ["View role and all talents: " + roleLink] : []),
    model.closing,
  ]
    .filter(Boolean)
    .join("\n\n");
  const link = (url, label) =>
    `<a href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer" style="display:block;padding:12px 0;border-top:1px solid #dfe5dc;color:#233c31;text-decoration:none;font-size:13px;font-weight:bold">${label} &nbsp; ↗</a>`;
  const cards = model.talents.map(
    (c) =>
      `<td class="talent-column" width="${model.talents.length === 1 ? "100%" : "50%"}" valign="top" style="padding:0 12px 28px"><table role="presentation" width="100%" cellspacing="0" cellpadding="0"><tr><td align="center" style="background:#f2f1ec;border-radius:8px">${c.imageId ? `<a href="${escapeHtml(c.profileUrl)}" target="_blank" rel="noopener noreferrer"><img src="cid:talent-${c.imageId}" alt="${escapeHtml(c.name)}" width="272" style="display:block;max-width:${model.talents.length === 1 ? "320px" : "100%"};width:100%;height:auto;border:0;border-radius:8px"></a>` : `<p style="padding:45px 10px;color:#65796a">${escapeHtml(c.name)}</p>`}</td></tr><tr><td style="padding:18px 0 0"><p style="margin:0 0 7px;color:#7a887c;font-size:11px;letter-spacing:1px">${escapeHtml(c.location || "")}</p><h2 style="margin:0 0 12px;font-size:23px;line-height:1.2;color:#1f302a">${escapeHtml(c.name)}</h2><div style="font-size:13px;color:#617166">${paras(c.bio)}</div>${(
        c.extraFields || []
      )
        .filter((f) => f.label.trim() && f.value.trim())
        .map(
          (f) =>
            `<p style="margin:0 0 8px;color:#617166;font-size:12px"><strong>${escapeHtml(f.label)}:</strong> ${escapeHtml(f.value)}</p>`,
        )
        .join(
          "",
        )}${link(c.profileUrl, "View profile")}${c.hasRequestedMaterial === true && c.requestedMaterialUrl ? link(c.requestedMaterialUrl, "Requested videos and photos") : ""}</td></tr></table></td>`,
  );
  const rows = [];
  for (let i = 0; i < cards.length; i += 2)
    rows.push(
      `<tr>${cards[i]}${cards[i + 1] || (model.talents.length === 1 ? "" : '<td width="50%"></td>')}</tr>`,
    );
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${escapeHtml(model.title)} · Selfcast</title><style>@media only screen and (max-width:600px){.mail-container{width:100%!important}.talent-column{display:block!important;width:auto!important;padding:0 0 28px!important}.mail-padding{padding:24px!important}}</style></head><body style="margin:0;padding:0;background:#f2f5ef;font-family:Arial,Helvetica,sans-serif;color:#26382d"><table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:#f2f5ef"><tr><td align="center" style="padding:28px 12px"><table role="presentation" class="mail-container" width="640" cellspacing="0" cellpadding="0" style="width:640px;max-width:100%;background:#fff;border:1px solid #e1e6df;border-radius:12px"><tr><td class="mail-padding" style="padding:34px 36px 26px"><a href="https://selfcast.com/" target="_blank" rel="noopener noreferrer"><img src="cid:selfcast-logo-v1" alt="Selfcast" width="190" height="34" style="display:block;width:190px;height:auto;border:0"></a><p style="margin:30px 0 9px;color:#788778;font-size:10px;letter-spacing:2px">TALENT SELECTION</p><h1 style="margin:0 0 24px;font-size:27px;line-height:1.2;letter-spacing:-.7px;color:#1e3028">${escapeHtml(model.title)}</h1><div style="font-size:14px">${paras(opening)}</div></td></tr><tr><td class="mail-padding" style="padding:0 24px">${`<table role="presentation" width="100%" cellspacing="0" cellpadding="0">${rows.join("")}</table>`}</td></tr><tr><td class="mail-padding" style="padding:0 36px 24px;font-size:13px">${roleLink ? `<div style="margin:0 0 24px;padding:18px;background:#edf2e8;border-radius:8px"><p style="margin:0 0 6px;font-size:12px;color:#617166">Explore the full casting</p>${link(roleLink, "View role &amp; all talents")}</div>` : ""}${paras(model.closing)}</td></tr><tr><td style="padding:20px 36px;background:#edf2e8;border-radius:0 0 12px 12px;font-size:11px;color:#64775f"><a href="https://selfcast.com/" target="_blank" rel="noopener noreferrer" style="color:#304b36;text-decoration:none">Selfcast · Casting Made Easy · selfcast.com</a></td></tr></table></td></tr></table></body></html>`;
  return {
    text,
    html,
    attachments: [
      {
        cid: "selfcast-logo-v1",
        asset: "selfcast-logo.png",
        contentType: "image/png",
      },
      ...model.talents
        .filter((c) => c.imageId)
        .map((c) => ({ cid: "talent-" + c.imageId, mediaId: c.imageId })),
    ],
  };
}
export function clientMailBlockers(payload, production) {
  if (!payload.emailPresentation) return [];
  try {
    const m = payload.emailPresentation,
      composed = composeClientMail(m),
      blocks = [];
    if (!m.recipientName?.trim())
      blocks.push(
        "Add the client’s name for the email greeting before approval.",
      );
    if (
      !m.roleUrl ||
      m.roleUrl !== payload.customerShareLink ||
      !payload.roleIds?.includes(new URL(m.roleUrl).pathname.split("/").at(-1))
    )
      blocks.push(
        "Add the actual client role link for this casting before approval.",
      );
    if (
      composed.text !== payload.body ||
      composed.html !== payload.emailHtml ||
      JSON.stringify(composed.attachments) !==
        JSON.stringify(payload.emailAttachments)
    )
      blocks.push(
        "The visual email and plain text must match the current reviewed revision.",
      );
    if (
      m.talents.length !== payload.talentIds?.length ||
      m.talents.some((c) => !payload.talentIds.includes(c.talentId))
    )
      blocks.push(
        "The visual email must contain exactly the selected talent IDs.",
      );
    for (const c of m.talents) {
      const current = (production.candidates || []).find(
        (x) => x.talentId === c.talentId,
      );
      const selected = (payload.selection || []).find(
        (x) => x.talentId === c.talentId,
      );
      if (
        !current ||
        current.profile_url !== c.profileUrl ||
        !selected ||
        selected.profile_url !== c.profileUrl
      )
        blocks.push(
          "A presentation profile does not match the selected candidate.",
        );
      if (
        c.imageId &&
        !String(current?.imageUrl || "").endsWith("id=" + c.imageId)
      )
        blocks.push(
          "A presentation portrait does not match the selected candidate’s protected photo.",
        );
      if (!c.imageId)
        blocks.push(
          "Choose and review a suitable portrait before approving the client email.",
        );
      if (c.hasRequestedMaterial === true) {
        if (!c.requestedMaterialUrl || !c.materialVerifiedAt)
          blocks.push(
            "Uploaded requested material needs its actual role-specific link and verification time.",
          );
        else if (
          !payload.roleIds?.some((id) =>
            new URL(c.requestedMaterialUrl).pathname.includes(
              "/role/" + id + "/candidate/",
            ),
          )
        )
          blocks.push("Requested material must belong to this exact role.");
        if (!c.materialClientAccessVerifiedAt)
          blocks.push(
            "Client access to the requested videos/photos link must be verified before sending.",
          );
      }
    }
    return blocks;
  } catch {
    return ["The client email presentation is incomplete or invalid."];
  }
}
