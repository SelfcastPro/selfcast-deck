import { describe, it, expect } from "vitest";
import { JSDOM } from "jsdom";
import { readFileSync } from "node:fs";
const root = new URL("../../admin/casting/", import.meta.url);
async function workspace(extraTalentDraft = false, customize = () => {}) {
  const dom = new JSDOM(readFileSync(new URL("index.html", root), "utf8"), {
    url: "https://example.test/admin/casting/",
    runScripts: "outside-only",
  });
  const state = {
    productions: [
      {
        id: "P1",
        title: "Dansk titel",
        stage: "draft",
        countries: ["Danmark"],
        brief: "Private brief",
        candidates: [
          {
            talentId: "T1",
            name: "Selected person",
            profile_url: "https://producer.selfcast.com/talent/T1",
            imageUrl: "/api/casting-admin?action=media&id=" + "a".repeat(64),
            gaps: "INTERNAL GAP",
            match: "INTERNAL ASSESSMENT",
          },
          {
            talentId: "T2",
            name: "Reserve person",
            profile_url: "https://producer.selfcast.com/talent/T2",
          },
        ],
      },
    ],
    requests: [
      {
        id: "R1",
        productionId: "P1",
        title: "Client selection",
        type: "customer_email",
        status: "pending",
        revision: 1,
        payload: {
          talentIds: ["T1"],
          subject: "Original subject",
          body: "Original outbound text",
        },
        blockers: [],
      },
    ],
    translations: {
      "Dansk titel": "English title",
      Danmark: "Denmark",
      "Original outbound text": "THIS MUST NOT REPLACE THE MESSAGE",
      "Original subject": "THIS MUST NOT REPLACE THE SUBJECT",
    },
    profileIntros: {
      T1: {
        profileUrl: "https://producer.selfcast.com/talent/T1",
        body: "A concise verified biography.",
      },
    },
    selectionCandidateHashes: { P1: "candidatehash" },
    instructions: [],
  };
  if (extraTalentDraft)
    state.requests.unshift({
      id: "TMsg",
      productionId: "P1",
      title: "Message to talent",
      type: "talent_message",
      status: "pending",
      revision: 1,
      payload: {},
      blockers: [],
    });
  customize(state);
  dom.calls = [];
  dom.window.fetch = async (url, options) => {
    if (options?.body) {
      const body = JSON.parse(options.body);
      dom.calls.push({ url, body });
      if (dom.onMutation) {
        const response = await dom.onMutation(url, body);
        if (response) return response;
      }
      if (url.includes("action=instruction"))
        state.instructions.push({
          ...body,
          id: "note1",
          actor: "Maria",
          status: "new",
          createdAt: "2026-12-10T18:00:00Z",
        });
    }
    if (url.includes("action=selection")) {
      const body = JSON.parse(options.body),
        p = state.productions.find((p) => p.id === body.productionId);
      p.workspaceSelection = {
        talentIds: body.talentIds,
        version: (p.workspaceSelection?.version || 0) + 1,
      };
      return {
        ok: true,
        json: async () => ({
          ok: true,
          result: { selection: p.workspaceSelection, emailDraftsUpdated: [] },
        }),
      };
    }
    return { ok: true, json: async () => structuredClone(state) };
  };
  dom.window.setInterval = () => 0;
  dom.window.HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  dom.window.eval(readFileSync(new URL("app.js", root), "utf8"));
  await new Promise((resolve) => setTimeout(resolve, 0));
  return dom;
}
describe("Private client preview", () => {
  it("uses the client-email context from its preview and allows a general production instruction", async () => {
    const dom = await workspace(true),
      d = dom.window.document;
    d.querySelector('[data-open="P1"]').click();
    d.querySelector('[data-tab="presentation"]').click();
    d.querySelector('[data-tab="codex"]').click();
    expect(d.querySelector(".instruction-context").textContent).toContain(
      "Client selection",
    );
    const picker = d.querySelector("#action-picker");
    picker.value = "";
    picker.dispatchEvent(new dom.window.Event("change", { bubbles: true }));
    expect(d.querySelector(".instruction-context").textContent).toContain(
      "General instruction for this production",
    );
    dom.window.close();
  });
  it("keeps Codex instructions inside the selected case and preserves unsaved text between tabs", async () => {
    const dom = await workspace(),
      d = dom.window.document;
    d.querySelector('[data-open="P1"]').click();
    d.querySelector('[data-tab="decision"]').click();
    d.querySelector('[data-tab="codex"]').click();
    expect(d.querySelector(".instruction-context").textContent).toContain(
      "Client selection",
    );
    const input = d.querySelector("#codex-message");
    input.value = "Internal instruction for this case";
    input.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
    d.querySelector('[data-tab="presentation"]').click();
    d.querySelector('[data-tab="codex"]').click();
    expect(d.querySelector("#codex-message").value).toBe(
      "Internal instruction for this case",
    );
    dom.window.close();
  });
  it("shows only the current proposed selection and excludes internal screening notes", async () => {
    const dom = await workspace(),
      d = dom.window.document;
    d.querySelector('[data-open="P1"]').click();
    d.querySelector('[data-tab="presentation"]').click();
    const preview = d.querySelector(".client-presentation");
    expect(preview.textContent).toContain("Selected person");
    expect(preview.textContent).toContain("English title");
    expect(preview.textContent).toContain("A concise verified biography.");
    expect(preview.textContent).not.toContain("Reserve person");
    expect(preview.textContent).not.toContain("INTERNAL");
    expect(preview.querySelector('img[alt="Selected person"]')).not.toBeNull();
    expect(d.querySelector("#dialog-content").textContent).toContain(
      "No public presentation link has been created",
    );
    dom.window.close();
  });
  it("keeps approval preview and editor identical to actual outbound text", async () => {
    const dom = await workspace(),
      d = dom.window.document;
    d.querySelector('[data-open="P1"]').click();
    d.querySelector('[data-tab="decision"]').click();
    expect(d.querySelector(".mail-subject").textContent).toBe(
      "Original subject",
    );
    expect(d.querySelector("#dialog-content").textContent).toContain(
      "Original outbound text",
    );
    expect(d.querySelector("#dialog-content").textContent).not.toContain(
      "THIS MUST NOT",
    );
    d.querySelector("[data-edit]").click();
    expect(d.querySelector("#edit-body").value).toBe("Original outbound text");
    expect(d.querySelector("#edit-subject").value).toBe("Original subject");
    dom.window.close();
  });
});

describe("Finding castings and leaving notes", () => {
  it("searches original and translated briefs, brands, notes and archived cases from any view", async () => {
    const dom = await workspace(false, (state) => {
        state.productions[0].brief = "Reklame med Æblebrand i København";
        state.translations["Reklame med Æblebrand i København"] =
          "Commercial for Applebrand in Copenhagen";
        state.productions.push({
          id: "P2",
          title: "Archived production",
          stage: "archived",
          brief: "Brooks running campaign",
          contact: { person: "Producer Example" },
        });
        state.instructions.push({
          id: "N1",
          productionId: "P2",
          body: "Client wants a trail runner",
          reply: "New dates being prepared",
        });
      }),
      d = dom.window.document;
    d.querySelector('[data-view="pending"]').click();
    const search = (value) => {
      d.querySelector("#search").value = value;
      d.querySelector("#search").dispatchEvent(
        new dom.window.Event("input", { bubbles: true }),
      );
    };
    search("applebrand copenhagen");
    expect(d.querySelectorAll("[data-open]").length).toBe(1);
    expect(d.querySelector('[data-open="P1"]')).not.toBeNull();
    search("aeblebrand kobenhavn");
    expect(d.querySelector('[data-open="P1"]')).not.toBeNull();
    search("BROOKS trail");
    expect(d.querySelector('[data-open="P2"]')).not.toBeNull();
    expect(d.querySelector("#result-count").textContent).toContain(
      "including archived",
    );
    search("new dates producer");
    expect(d.querySelector('[data-open="P2"]')).not.toBeNull();
    search("no-such-brand");
    expect(d.querySelector("#empty").textContent).toContain("No matches");
    d.querySelector("#clear-search").click();
    expect(d.querySelector('[data-open="P1"]')).not.toBeNull();
    expect(d.querySelector('[data-open="P2"]')).toBeNull();
    dom.window.close();
  });
  it("sends a note directly from a blocked approval without recording a decision", async () => {
    const dom = await workspace(false, (state) => {
        state.requests[0].blockers = ["Contact needs verification"];
      }),
      d = dom.window.document;
    d.querySelector('[data-open="P1"]').click();
    const note = d.querySelector("#decision-note");
    note.value = "Please prepare a test email for my review.";
    note.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
    expect(d.querySelector('[data-decision="approve"]').disabled).toBe(true);
    d.querySelector('[data-instruction-source="decision"]').click();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(dom.calls).toHaveLength(1);
    expect(dom.calls[0].url).toContain("action=instruction");
    expect(dom.calls[0].body).toMatchObject({
      productionId: "P1",
      contextRequestId: "R1",
      contextExpectedRevision: 1,
      body: "Please prepare a test email for my review.",
    });
    expect(d.querySelector(".instruction-list").textContent).toContain(
      "Waiting for Codex",
    );
    expect(d.querySelector(".instruction-list").textContent).toContain(
      "Please prepare a test email",
    );
    dom.window.close();
  });
  it("keeps an unsaved email revision intact when sending a note", async () => {
    const dom = await workspace(),
      d = dom.window.document;
    d.querySelector('[data-open="P1"]').click();
    d.querySelector('[data-tab="decision"]').click();
    d.querySelector("[data-edit]").click();
    d.querySelector("#edit-recipients").value = "internal@example.test";
    d.querySelector("#edit-subject").value = "My unsaved subject";
    d.querySelector("#edit-body").value = "My unsaved message";
    expect(
      d.querySelector('.selection-shortcut [data-tab="talents"]'),
    ).not.toBeNull();
    d.querySelector("#decision-note").value =
      "Please check the message before I save it";
    d.querySelector("#decision-note").dispatchEvent(
      new dom.window.Event("input", { bubbles: true }),
    );
    d.querySelector('[data-instruction-source="decision"]').click();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(dom.calls).toHaveLength(1);
    expect(dom.calls[0].url).toContain("action=instruction");
    expect(d.querySelector("#edit-recipients").value).toBe(
      "internal@example.test",
    );
    expect(d.querySelector("#edit-subject").value).toBe("My unsaved subject");
    expect(d.querySelector("#edit-body").value).toBe("My unsaved message");
    expect(
      d.querySelector('.selection-shortcut [data-tab="talents"]'),
    ).not.toBeNull();
    expect(d.querySelector("#decision-note").value).toBe("");
    dom.window.close();
  });
  it("preserves a note when switching away from the approval", async () => {
    const dom = await workspace(),
      d = dom.window.document;
    d.querySelector('[data-open="P1"]').click();
    const note = d.querySelector("#decision-note");
    note.value = "Keep this unsent note";
    note.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
    d.querySelector('[data-tab="presentation"]').click();
    d.querySelector('[data-tab="decision"]').click();
    expect(d.querySelector("#decision-note").value).toBe(
      "Keep this unsent note",
    );
    dom.window.close();
  });
});

describe("Client reply approval priority", () => {
  it("puts a verified client reply in For approval first and opens its response draft", async () => {
    const received = "2026-12-10T15:13:45Z";
    const dom = await workspace(false, (s) => {
      s.productions[0].stage = "live";
      s.productions[0].clientCorrespondenceEvidence = {
        reply: { id: "client-reply-1", received_at: received },
      };
      s.progress = {
        P1: { clientContact: "reported_sent", booking: "unconfirmed" },
      };
      s.productions.push({
        id: "P2",
        title: "Earlier routine approval",
        stage: "draft",
        candidates: [],
      });
      s.requests.push({
        id: "Routine",
        productionId: "P2",
        title: "Older routine item",
        type: "internal_note",
        status: "pending",
        revision: 1,
        dueAt: "2026-12-01T10:00:00Z",
        payload: {},
        blockers: [],
      });
      s.requests.push({
        id: "ClientReply",
        productionId: "P1",
        title: "Reply to the client",
        type: "followup_email",
        status: "pending",
        revision: 1,
        payload: {
          clientReplyReceivedAt: received,
          body: "Exact proposed reply",
        },
        blockers: [],
      });
    });
    const d = dom.window.document;
    d.querySelector('[data-view="pending"]').click();
    const card = d.querySelector("#production-grid .production-card");
    expect(card.dataset.open).toBe("P1");
    expect(card.textContent).toContain(
      "Urgent · client replied — response needs approval",
    );
    expect(card.textContent).not.toContain("Awaiting client selection");
    card.click();
    expect(d.querySelector("#action-picker").value).toBe("ClientReply");
    d.querySelector('[data-tab="overview"]').click();
    expect(d.querySelector(".sidebar-facts").textContent).toContain(
      "Urgent · client replied — response needs approval",
    );
    dom.window.close();
  });
  it("keeps a sent-email report distinct from a real client reply", async () => {
    const dom = await workspace(false, (s) => {
      s.progress = {
        P1: { clientContact: "reported_sent", booking: "unconfirmed" },
      };
    });
    const card = dom.window.document.querySelector('[data-open="P1"]');
    expect(card.textContent).toContain(
      "Awaiting client selection · booking unconfirmed",
    );
    expect(card.textContent).not.toContain("Urgent · client replied");
    dom.window.close();
  });
});

describe("Direct access to the matching Selfcast role", () => {
  const platformRole = (id = "RoleA") => ({
    id,
    accountId: "AccountA",
    productionId: "ProductionA",
    url: `https://producer.selfcast.com/admin/AccountA/production/ProductionA/role/${id}/1`,
    productionName: "Exact platform production",
    roleName: "Exact platform role " + id,
    producerName: "Original Producer Name",
    coverUrl: `https://d3tzh5dccjm7tb.cloudfront.net/role/${id}/original-cover/300`,
  });
  it("keeps the original names, role cover and exact role link visible from every case tab", async () => {
    const role = platformRole();
    const dom = await workspace(false, (state) => {
        state.productions[0].roles = [role];
        state.productions[0].coverUrl =
          "https://research.example.test/other.jpg";
        state.translations[role.productionName] =
          "Must not translate a platform name";
        state.events = [];
      }),
      d = dom.window.document;
    expect(d.querySelector(".production-card h3").textContent).toBe(
      role.productionName,
    );
    expect(d.querySelector(".card-producer").textContent).toBe(
      role.producerName,
    );
    expect(
      d.querySelector(".production-card .cover img").getAttribute("src"),
    ).toBe(role.coverUrl);
    d.querySelector('[data-open="P1"]').click();
    for (const tab of [
      "overview",
      "talents",
      "presentation",
      "decision",
      "codex",
      "history",
    ]) {
      d.querySelector(`[data-tab="${tab}"]`).click();
      await new Promise((resolve) => setTimeout(resolve, 0));
      const link = d.querySelector('[data-selfcast-role="RoleA"]');
      expect(link.getAttribute("href")).toBe(role.url);
      expect(link.getAttribute("target")).toBe("_blank");
      expect(link.getAttribute("rel")).toContain("noopener");
      expect(d.querySelector(".role-access").textContent).toContain(
        role.producerName,
      );
      expect(d.querySelector(".role-access").textContent).toContain(
        role.roleName,
      );
    }
    dom.window.close();
  });
  it("gives each role its own link and omits mismatched or external destinations", async () => {
    const one = platformRole(),
      two = platformRole("RoleB");
    const invalid = [
      { ...platformRole("BadAccount"), accountId: "WrongAccount" },
      {
        ...platformRole("WrongHost"),
        url: "https://example.test/admin/AccountA/production/ProductionA/role/WrongHost/1",
      },
      { ...platformRole("WrongId"), url: one.url },
      {
        ...platformRole("Query"),
        url: platformRole("Query").url + "?redirect=elsewhere",
      },
    ];
    const dom = await workspace(false, (state) => {
        state.productions[0].roles = [one, two, ...invalid];
      }),
      d = dom.window.document;
    d.querySelector('[data-open="P1"]').click();
    const links = [...d.querySelectorAll("[data-selfcast-role]")];
    expect(links.map((a) => a.getAttribute("href"))).toEqual([
      one.url,
      two.url,
    ]);
    dom.window.close();
  });
  it("finds a case using the original producer and production names", async () => {
    const dom = await workspace(false, (state) => {
        state.productions[0].roles = [platformRole()];
      }),
      d = dom.window.document;
    d.querySelector("#search").value = "original producer platform production";
    d.querySelector("#search").dispatchEvent(
      new dom.window.Event("input", { bubbles: true }),
    );
    expect(d.querySelector('[data-open="P1"]')).not.toBeNull();
    dom.window.close();
  });
});

describe("Consistent talent selection", () => {
  it.each(["research_review", "customer_email"])(
    "selects and persists photo cards on a %s casting",
    async (type) => {
      const dom = await workspace(false, (s) => {
        s.requests[0].type = type;
        s.requests[0].payload.talentIds = ["T1", "T2"];
      });
      const d = dom.window.document;
      d.querySelector('[data-open="P1"]').click();
      d.querySelector('[data-tab="decision"]').click();
      d.querySelector('.selection-shortcut [data-tab="talents"]').click();
      expect(d.querySelectorAll(".candidate-select input")).toHaveLength(2);
      d.querySelector('[data-casting-talent-id="T2"]').click();
      expect(
        d.querySelector(".talent-selection-toolbar").textContent,
      ).toContain("1 of 2 selected");
      d.querySelector('[data-tab="overview"]').click();
      d.querySelector('[data-tab="talents"]').click();
      expect(d.querySelector('[data-casting-talent-id="T2"]').checked).toBe(
        false,
      );
      d.querySelector("[data-save-talent-selection]").click();
      await new Promise((r) => setTimeout(r, 0));
      expect(dom.calls).toHaveLength(1);
      expect(dom.calls[0].url).toContain("action=selection");
      expect(dom.calls[0].body).toEqual({
        productionId: "P1",
        talentIds: ["T1"],
        expectedVersion: 0,
        expectedCandidateHash: "candidatehash",
      });
      expect(
        d.querySelector(".talent-selection-toolbar").textContent,
      ).toContain("Your saved selection");
      d.querySelector("[data-clear-talents]").click();
      d.querySelector("[data-reset-talents]").click();
      await new Promise((r) => setTimeout(r, 0));
      expect(d.querySelector('[data-casting-talent-id="T1"]').checked).toBe(
        true,
      );
      expect(d.querySelector('[data-casting-talent-id="T2"]').checked).toBe(
        false,
      );
      d.querySelector("[data-clear-talents]").click();
      d.querySelector("[data-save-talent-selection]").click();
      await new Promise((r) => setTimeout(r, 0));
      expect(dom.calls[1].body).toMatchObject({
        talentIds: [],
        expectedVersion: 1,
      });
      d.querySelector('[data-tab="overview"]').click();
      d.querySelector('[data-tab="talents"]').click();
      expect(
        d.querySelectorAll(".candidate-select input:checked"),
      ).toHaveLength(0);
      dom.window.close();
    },
  );
});

describe("Latest casting choices and client mail details", () => {
  it("loads the latest saved selection and candidate pool when resetting an open casting", async () => {
    let fixture;
    const dom = await workspace(false, (s) => {
        fixture = s;
      }),
      d = dom.window.document;
    d.querySelector('[data-open="P1"]').click();
    d.querySelector('[data-tab="talents"]').click();
    d.querySelector("[data-clear-talents]").click();
    fixture.productions[0].workspaceSelection = {
      talentIds: ["T2"],
      version: 5,
    };
    fixture.selectionCandidateHashes.P1 = "newpool";
    d.querySelector("[data-reset-talents]").click();
    await new Promise((r) => setTimeout(r, 0));
    expect(d.querySelector('[data-casting-talent-id="T2"]').checked).toBe(true);
    expect(d.querySelector('[data-casting-talent-id="T1"]').checked).toBe(
      false,
    );
    d.querySelector("[data-save-talent-selection]").click();
    await new Promise((r) => setTimeout(r, 0));
    expect(dom.calls[0].body).toMatchObject({
      talentIds: ["T2"],
      expectedVersion: 5,
      expectedCandidateHash: "newpool",
    });
    dom.window.close();
  });
  it("saves the customer name and role link as a reviewable email revision", async () => {
    const oldLink = "https://producer.selfcast.com/production/P1/role/ROLE1",
      newLink = "https://producer.selfcast.com/production/P1/role/ROLE2";
    const dom = await workspace(false, (s) => {
        s.requests[0].payload.customerShareLink = oldLink;
        s.requests[0].payload.shareLinkVerifiedAt = "previous verification";
        s.requests[0].payload.emailPresentation = {
          version: 1,
          title: "Casting",
          opening: "Our selection.",
          closing: "Selfcast",
          talents: [],
        };
      }),
      d = dom.window.document;
    d.querySelector('[data-open="P1"]').click();
    d.querySelector('[data-tab="decision"]').click();
    d.querySelector("[data-edit]").click();
    d.querySelector("#email-recipient-name").value = "Riley";
    d.querySelector("#email-role-link").value = newLink;
    d.querySelector("[data-save-edit]").click();
    await new Promise((r) => setTimeout(r, 0));
    expect(dom.calls[0].url).toContain("action=revise");
    expect(dom.calls[0].body.payload).toMatchObject({
      customerShareLink: newLink,
      shareLinkVerifiedAt: null,
      emailPresentation: { recipientName: "Riley", roleUrl: newLink },
    });
    dom.window.close();
  });
});

describe("Visible review activity", () => {
  it("keeps handled castings neutral and shows only new Codex work in the approval queue", async () => {
    const dom = await workspace(false, (s) => {
        s.reviewActivity = {
          P1: {
            activityHash: "seen",
            needsAttention: false,
            handledAt: "2026-12-10T18:00:00Z",
          },
        };
      }),
      d = dom.window.document;
    expect(
      d.querySelector('[data-open="P1"]').classList.contains("is-handled"),
    ).toBe(true);
    expect(d.querySelector("#nav-count").textContent).toBe("0");
    d.querySelector('[data-view="pending"]').click();
    expect(d.querySelector('[data-open="P1"]')).toBeNull();
    d.querySelector('[data-view="handled"]').click();
    expect(d.querySelector('[data-open="P1"]')).not.toBeNull();
    d.querySelector('[data-open="P1"]').click();
    expect(d.querySelector(".review-status").textContent).toContain(
      "Your action is recorded",
    );
    expect(d.querySelector("[data-mark-reviewed]")).toBeNull();
    dom.window.close();
  });
  it("shows a red update and submits the exact activity hash for a review marker", async () => {
    const dom = await workspace(false, (s) => {
        s.reviewActivity = {
          P1: {
            activityHash: "new-update",
            needsAttention: true,
            handledAt: "2026-12-10T18:00:00Z",
          },
        };
      }),
      d = dom.window.document;
    expect(
      d.querySelector('[data-open="P1"]').classList.contains("has-new-action"),
    ).toBe(true);
    expect(d.querySelector(".review-badge").textContent).toBe("New from Codex");
    d.querySelector('[data-open="P1"]').click();
    d.querySelector("[data-mark-reviewed]").click();
    await new Promise((r) => setTimeout(r, 0));
    expect(dom.calls).toHaveLength(1);
    expect(dom.calls[0].url).toContain("action=review");
    expect(dom.calls[0].body).toEqual({
      productionId: "P1",
      expectedActivityHash: "new-update",
    });
    dom.window.close();
  });
  it("binds personal notes to the seen activity without discarding unsaved email text", async () => {
    const dom = await workspace(false, (s) => {
        s.reviewActivity = {
          P1: { activityHash: "original", needsAttention: true },
        };
      }),
      d = dom.window.document;
    d.querySelector('[data-open="P1"]').click();
    d.querySelector('[data-tab="decision"]').click();
    d.querySelector("[data-edit]").click();
    d.querySelector("#edit-body").value = "Unsaved content";
    expect(d.querySelector("[data-mark-reviewed]").disabled).toBe(true);
    d.querySelector("#decision-note").value = "Please check this";
    d.querySelector('[data-instruction-source="decision"]').click();
    await new Promise((r) => setTimeout(r, 0));
    expect(dom.calls[0].body.reviewActivityHash).toBe("original");
    expect(d.querySelector("#edit-body").value).toBe("Unsaved content");
    dom.window.close();
  });
});

describe("Unseen updates during email editing", () => {
  it("keeps successive notes bound to loaded content until the new content is refreshed", async () => {
    const dom = await workspace(false, (s) => {
        s.reviewActivity = {
          P1: { activityHash: "loaded-content", needsAttention: true },
        };
      }),
      d = dom.window.document;
    dom.onMutation = async (url, body) =>
      url.includes("action=instruction")
        ? {
            ok: true,
            json: async () => ({
              result: {
                ...body,
                id: "note-" + dom.calls.length,
                status: "new",
              },
              reviewActivity: {
                P1: {
                  activityHash: "new-unseen-content",
                  needsAttention: true,
                },
              },
            }),
          }
        : null;
    d.querySelector('[data-open="P1"]').click();
    d.querySelector('[data-tab="decision"]').click();
    d.querySelector("[data-edit]").click();
    d.querySelector("#edit-body").value = "My unfinished email";
    for (const body of [
      "Please check the wording",
      "A second note from the same screen",
    ]) {
      d.querySelector("#decision-note").value = body;
      d.querySelector('[data-instruction-source="decision"]').click();
      await new Promise((r) => setTimeout(r, 0));
    }
    expect(dom.calls).toHaveLength(2);
    expect(dom.calls.map((c) => c.body.reviewActivityHash)).toEqual([
      "loaded-content",
      "loaded-content",
    ]);
    expect(d.querySelector("#edit-body").value).toBe("My unfinished email");
    expect(
      d.querySelector(".review-status").classList.contains("needs-attention"),
    ).toBe(true);
    expect(d.querySelector("[data-mark-reviewed]").disabled).toBe(true);
    dom.window.close();
  });
});


describe("Recovered workspace", () => {
  it("shows the saved notes as history without creating approval controls", async () => {
    const dom = await workspace(false, s => {
      s.requests = [];
      s.environment = "hosted";
      s.recovery = { capturedAt: "2026-12-10T19:29:10Z" };
      s.productions[0].recovery = { capturedAt: s.recovery.capturedAt };
      s.reviewActivity = { P1: { needsAttention: true } };
      s.events = [{ kind: "recovery_snapshot", at: "2026-12-12T12:00:00Z", actor: "Selfcast local rebuild", payload: {
        capturedAt: s.recovery.capturedAt,
        instructions: [{ body: "Earlier internal instruction <script>unsafe()</script>", createdAt: s.recovery.capturedAt }],
        requests: [{ id: "old1", title: "Earlier client draft", status: "approved", revision: 1, payload: { body: "Earlier exact copy" } }],
      } }];
    });
    const d = dom.window.document;
    expect(d.querySelector("#notice").hidden).toBe(false);
    expect(d.querySelector(".review-badge").textContent).toContain("Recovered");
    d.querySelector('[data-open="P1"]').click();
    d.querySelector('[data-tab="history"]').click();
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(d.querySelector(".history-snapshot").textContent).toContain("Earlier internal instruction");
    expect(d.querySelector(".history-snapshot").textContent).toContain("Earlier exact copy");
    expect(d.querySelector(".history-snapshot script")).toBeNull();
    expect(d.querySelector("[data-decision]")).toBeNull();
    dom.window.close();
  });
});

describe("Next action first", () => {
  function packet(productionId, type, fields = {}) {
    return {
      productionId,
      id: "request-" + productionId,
      title: "Review draft",
      status: "pending",
      revision: 1,
      type,
      payload: {},
      blockers: [],
      ...fields,
    };
  }
  function show(dom, view = "pending") {
    const d = dom.window.document;
    d.querySelector('[data-view="' + view + '"]').click();
    return [...d.querySelectorAll("#production-grid [data-open]")].map(
      (el) => el.dataset.open,
    );
  }
  it("uses the same pending action for date, label, picker and count", async () => {
    const dom = await workspace(false, (s) => {
      s.requests[0].dueAt = "2098-12-23";
      s.requests.unshift(
        packet("P1", "customer_email", {
          id: "blocked",
          title: "Past due",
          dueAt: "2001-01-01",
        }),
        packet("P1", "customer_email", {
          id: "wrong",
          dueAt: "2098-12-19",
          blockers: ["Unverified terms"],
        }),
        packet("P1", "followup_email", {
          id: "right",
          title: "Check final copy",
          dueAt: "2098-12-21",
        }),
      );
      s.productions.push({
        id: "P2",
        title: "Earlier",
        stage: "live",
        timing: { applicationDate: "2098-12-20" },
      });
      s.requests.push(packet("P2", "publish_role"));
    });
    const d = dom.window.document;
    expect(show(dom)).toEqual(["P2", "P1"]);
    const card = d.querySelector('[data-open="P1"]');
    expect(card.textContent).toContain("Check final copy");
    expect(card.querySelector(".deadline").textContent).toBe(
      "Review by · 21 Dec",
    );
    card.click();
    expect(d.querySelector("#action-picker").value).toBe("right");
    expect(d.querySelector(".dialog-sub").textContent).toContain(
      "Review by · 21 Dec",
    );
    expect(dom.calls).toEqual([]);
    dom.window.close();
  });
  it("separates checks, dated actions, portal expiry and zero applicants", async () => {
    const dom = await workspace(false, (s) => {
      s.productions = [
        { id: "meeting", timing: { customerDecisionDate: "2098-12-21" } },
        { id: "shoot", timing: { shootRaw: "22. december 2098" } },
        { id: "cutoff", timing: { applicationDate: "2098-12-22" } },
        {
          id: "none",
          applicantCount: 0,
          timing: { applicationDate: "2098-12-23" },
        },
        {
          id: "portal",
          timing: {
            applicationDate: "2098-12-19",
            deadlineKind: "portal_expiry_only",
            portalExpiry: "2098-12-19",
          },
        },
      ].map((p) => ({ ...p, title: p.id, stage: "live" }));
      s.requests = [
        packet("cutoff", "research_review", {
          payload: { requiresRouteCheck: true },
        }),
        packet("shoot", "internal_note", {
          payload: { requiresBookingCheck: true },
        }),
        packet("meeting", "customer_email", {
          blockers: ["The specific recipients are missing."],
        }),
        packet("none", "customer_email"),
        packet("portal", "publish_role"),
      ];
    });
    const d = dom.window.document;
    expect(show(dom)).toEqual(["portal"]);
    expect(d.querySelector(".deadline").textContent).toBe(
      "No confirmed deadline",
    );
    expect(d.querySelector("#nav-count").textContent).toBe("1");
    expect(d.querySelector("#check-count").textContent).toBe("3");
    expect(show(dom, "checks")).toEqual(["meeting", "cutoff", "shoot"]);
    expect(d.querySelector('[data-open="shoot"] .deadline').textContent).toBe(
      "Shoot · 22 Dec",
    );
    expect(d.querySelector('[data-open="cutoff"] .deadline').textContent).toBe(
      "Apply by · 22 Dec",
    );
    expect(show(dom, "handled")).toEqual(["none"]);
    dom.window.close();
  });
  it("keeps historical, stopped, expired, changed-only and delivered packets out of approvals", async () => {
    const dom = await workspace(false, (s) => {
      s.productions = [
        { id: "past", timing: { applicationDate: "2002-12-11" } },
        {
          id: "finished",
          timing: {
            shootEvidence: [
              "Shoot: Thursday, 17 December 2002, 10:30–14:00.",
              "Shoot: Friday, 18 December 2002, 12:45–15:30.",
            ],
          },
        },
        { id: "stop" },
        { id: "blocked" },
        { id: "sent" },
        { id: "held" },
        { id: "fyi" },
        { id: "old" },
        { id: "expired" },
      ].map((p) => ({ ...p, stage: "live", title: p.id }));
      s.reviewActivity = {
        old: { needsAttention: true, handledAt: "2026-12-05T12:00:00Z" },
      };
      s.requests = [
        packet("past", "publish_role"),
        packet("finished", "customer_email"),
        packet("stop", "internal_note", { title: "DO NOT SEND" }),
        packet("held", "customer_email", { title: "ON HOLD" }),
        packet("blocked", "customer_email", {
          blockers: ["Waiting for rights"],
        }),
        packet("sent", "customer_email", { status: "sent", id: "receipt" }),
        packet("sent", "customer_email"),
        packet("fyi", "internal_note"),
        packet("old", "customer_email", { updatedAt: "2026-12-04T12:00:00Z" }),
        packet("expired", "publish_role", { expiresAt: "2002-12-12" }),
      ];
    });
    expect(show(dom)).toEqual([]);
    expect(show(dom, "handled")).toHaveLength(9);
    expect(dom.calls).toEqual([]);
    dom.window.close();
  });
  it("allows a distinct follow-up after delivery, without reviving the original request", async () => {
    const dom = await workspace(false, (s) => {
      s.progress = {
        P1: {
          clientContact: "reported_sent",
          reportedAt: "2026-12-05T10:00:00Z",
        },
      };
      s.productions[0].timing = { applicationDate: "2001-12-05" };
      s.requests.push(
        packet("P1", "followup_email", { createdAt: "2026-12-06T10:00:00Z" }),
      );
    });
    expect(show(dom)).toEqual(["P1"]);
    const d = dom.window.document;
    d.querySelector("[data-open]").click();
    expect(d.querySelector("#action-picker").value).toBe("request-P1");
    dom.window.close();
  });
  it("keeps a date-only cutoff throughout the Copenhagen day and respects explicit offsets", async () => {
    const dom = await workspace();
    const evaluate = (expr) => dom.window.eval(expr);
    expect(
      evaluate('queueDate("2026-12-21","Apply","2026-12-21T23:59:59").past'),
    ).toBe(false);
    expect(
      evaluate('queueDate("2026-12-21","Apply","2026-12-22T00:00:00").past'),
    ).toBe(true);
    expect(
      evaluate(
        'queueDate("2026-12-20T23:30:00Z","Apply","2026-12-21T00:00:00").past',
      ),
    ).toBe(false);
    expect(
      evaluate(
        'queueDate("2026-12-21","Apply","2026-12-21T21:00:00","17:00").past',
      ),
    ).toBe(true);
    dom.window.close();
  });
});

describe("Private queue routing", () => {
  it("opens the matching selection and leaves the saved choices untouched", async () => {
    const dom = await workspace(false, (s) => {
      s.requests[0].type = "customer_selection";
      s.productions[0].workspaceSelection = { talentIds: ["T2"], version: 3 };
    });
    const d = dom.window.document;
    d.querySelector('[data-view="pending"]').click();
    d.querySelector('[data-open="P1"]').click();
    expect(d.querySelector('[data-tab="talents"].active')).toBeTruthy();
    expect(d.querySelector(".candidate.is-selected").textContent).toContain(
      "Reserve person",
    );
    expect(dom.calls).toEqual([]);
    dom.window.close();
  });
  it("does not promote a sibling draft over an owner stop or uncertain delivery", async () => {
    for (const extra of [
      { title: "DO NOT SEND" },
      { status: "delivery_unknown" },
    ]) {
      const dom = await workspace(false, (s) => {
        s.requests.push({ ...s.requests[0], id: "stop", ...extra });
      });
      const d = dom.window.document;
      expect(d.querySelector("#stat-pending").textContent).toBe("0");
      expect(d.querySelector(".next-action").textContent).not.toContain(
        "Awaiting client selection",
      );
      dom.window.close();
    }
  });
});

it("previews the current selection instead of an older email when no selection was saved", async () => {
  const dom = await workspace(false, s => {
    s.requests[0].status = "rejected";
    s.requests.push({
      id: "new-selection", productionId: "P1", title: "Check shortlist",
      status: "pending", type: "customer_selection", revision: 1,
      payload: { talentIds: ["T2"] }, blockers: [],
    });
  });
  const d = dom.window.document;
  d.querySelector('[data-view="pending"]').click();
  d.querySelector('[data-open="P1"]').click();
  expect(d.querySelector(".candidate.is-selected").textContent).toContain("Reserve person");
  expect(dom.calls).toEqual([]);
  dom.window.close();
});
