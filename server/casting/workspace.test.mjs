import { describe, it, expect } from "vitest";
import { JSDOM } from "jsdom";
import { readFileSync } from "node:fs";
const root = new URL("../../admin/casting/", import.meta.url);
async function workspace(extraTalentDraft = false) {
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
  dom.window.fetch = async () => ({ ok: true, json: async () => state });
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
