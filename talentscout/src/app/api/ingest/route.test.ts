import { afterEach, describe, expect, it, vi } from "vitest";
import { POST } from "./route";
import { GET, DELETE } from "../profiles/route";
import { addItemsToBuffer, clearBuffer, getBufferEntries } from "@/lib/ingest-buffer";

afterEach(() => {
  vi.unstubAllGlobals();
  clearBuffer();
});

describe("retired TalentScout", () => {
  it("rejects profile and webhook traffic without making external requests", async () => {
    const fetch = vi.fn(() => { throw new Error("Retired module called a provider"); });
    vi.stubGlobal("fetch", fetch);
    for (const handler of [GET, DELETE, POST]) {
      const response = await handler();
      expect(response.status).toBe(410);
      expect(await response.json()).toMatchObject({ code: "module_retired" });
    }
    expect(fetch).not.toHaveBeenCalled();
  });

  it("preserves existing buffered records when the retired deletion URL is called", async () => {
    addItemsToBuffer([{ id: "preserved-record" }]);
    const before = getBufferEntries();
    expect((await DELETE()).status).toBe(410);
    expect(getBufferEntries()).toEqual(before);
  });
});
