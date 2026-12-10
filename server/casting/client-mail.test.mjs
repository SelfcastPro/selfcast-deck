import { describe, it, expect } from "vitest";
import { composeClientMail, clientMailBlockers } from "./client-mail.mjs";
const portrait = "a".repeat(64);
const candidate = {
  talentId: "T1",
  name: "Test Person",
  location: "Berlin",
  bio: "Commercial experience.",
  profileUrl: "https://producer.selfcast.com/talent/T1",
  imageId: portrait,
  hasRequestedMaterial: true,
  requestedMaterialUrl:
    "https://producer.selfcast.com/production/P1/role/ROLE1/candidate/C1",
  materialVerifiedAt: "2026-12-10T12:00:00Z",
  extraFields: [
    { label: "Height", value: "180 cm" },
    { label: "", value: "" },
  ],
};
const model = () => ({
  version: 1,
  recipientName: "Alex",
  roleUrl: "https://producer.selfcast.com/production/P1/role/ROLE1",
  title: "Example production",
  opening: "Hi Alex,\n\nHere is our selection.",
  talents: [structuredClone(candidate)],
  closing: "Best,\nSelfcast",
});
describe("Canonical client email", () => {
  it("includes separate profile/material links, optional details and embedded-image references", () => {
    const email = composeClientMail(model());
    expect(email.html).toContain("cid:selfcast-logo-v1");
    expect(email.html).toContain("cid:talent-" + portrait);
    expect(email.html).not.toContain("action=media");
    expect(email.html).toContain("Requested videos and photos");
    expect(email.html).toContain(candidate.requestedMaterialUrl);
    expect(email.text).toContain("View profile: " + candidate.profileUrl);
    expect(email.text).toContain("Height: 180 cm");
    expect(email.attachments).toHaveLength(2);
  });
  it("personalises the greeting once and places the real role link below the talent cards", () => {
    const m = model();
    m.recipientName = "Riley & Co";
    const email = composeClientMail(m);
    expect(email.text).toMatch(/^Hi Riley & Co,\n\nHere is our selection/);
    expect(email.text).not.toContain("Hi Alex");
    expect(email.html).toContain("Hi Riley &amp; Co,");
    expect(email.html.indexOf("View role &amp; all talents")).toBeGreaterThan(
      email.html.indexOf("Requested videos and photos"),
    );
    expect(email.text).toContain("View role and all talents: " + m.roleUrl);
    for (const roleUrl of [
      "javascript:alert(1)",
      "https://producer.selfcast.com/admin/production/P1/role/ROLE1",
      "https://other.example.test/production/P1/role/ROLE1",
    ])
      expect(() => composeClientMail({ ...m, roleUrl })).toThrow();
  });
  it("keeps missing recipient names and mismatched role links out of approval", () => {
    const m = model();
    delete m.recipientName;
    const email = composeClientMail(m),
      p = {
        emailPresentation: m,
        ...{
          body: email.text,
          emailHtml: email.html,
          emailAttachments: email.attachments,
        },
        talentIds: ["T1"],
        roleIds: ["OTHER"],
        customerShareLink: m.roleUrl,
      };
    const blocks = clientMailBlockers(p, { candidates: [] }).join(" ");
    expect(blocks).toContain("client’s name");
    expect(blocks).toContain("actual client role link");
  });
  it("hides requested-material links unless an upload is explicitly documented", () => {
    const m = model();
    m.talents[0].hasRequestedMaterial = false;
    const email = composeClientMail(m);
    expect(email.html).not.toContain("Requested videos and photos");
    expect(email.html).not.toContain(candidate.requestedMaterialUrl);
    expect(email.text).not.toContain(candidate.requestedMaterialUrl);
  });
  it("escapes text and rejects script, admin and unrelated links", () => {
    const m = model();
    m.talents[0].name = "<img src=x onerror=alert(1)>";
    expect(composeClientMail(m).html).toContain("&lt;img");
    expect(composeClientMail(m).html).not.toContain("<img src=x");
    m.talents[0].requestedMaterialUrl = "javascript:alert(1)";
    expect(() => composeClientMail(m)).toThrow();
    m.talents[0].requestedMaterialUrl =
      "https://producer.selfcast.com/admin/production/P1";
    expect(() => composeClientMail(m)).toThrow();
  });
  it("binds reviewed HTML, selected people, portrait and role-specific client access", () => {
    const m = model(),
      email = composeClientMail(m),
      p = {
        customerShareLink: m.roleUrl,
        emailPresentation: m,
        body: email.text,
        emailHtml: email.html,
        emailAttachments: email.attachments,
        talentIds: ["T1"],
        roleIds: ["ROLE1"],
        selection: [{ talentId: "T1", profile_url: candidate.profileUrl }],
      };
    const production = {
      candidates: [
        {
          talentId: "T1",
          profile_url: candidate.profileUrl,
          imageUrl: "/api/casting-admin?action=media&id=" + portrait,
        },
      ],
    };
    expect(clientMailBlockers(p, production).join(" ")).toContain(
      "Client access",
    );
    m.talents[0].materialClientAccessVerifiedAt = "2026-12-10T13:00:00Z";
    expect(clientMailBlockers(p, production)).toEqual([]);
    p.emailHtml += "tampered";
    expect(clientMailBlockers(p, production).join(" ")).toContain("match");
    p.emailHtml = email.html;
    p.roleIds = ["OTHER"];
    expect(clientMailBlockers(p, production).join(" ")).toContain("exact role");
  });
});
