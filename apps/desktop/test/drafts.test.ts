import { afterEach, describe, expect, it } from "vitest";
import { clearAllDrafts, clearDraft, loadDraft, saveDraft } from "../src/renderer/src/panel/drafts";

afterEach(clearAllDrafts);

describe("drafts", () => {
  it("keeps a draft per memory, and one for the new memory", () => {
    saveDraft("m1", {
      title: "Cà phê",
      body: "Sữa đá ☕",
      baseUpdatedAt: "2026-12-01T10:00:00.000Z",
    });
    saveDraft("new", { title: "Plan", body: "" });
    expect(loadDraft("m1")).toEqual({
      title: "Cà phê",
      body: "Sữa đá ☕",
      baseUpdatedAt: "2026-12-01T10:00:00.000Z",
    });
    expect(loadDraft("new")).toEqual({ title: "Plan", body: "" });
    expect(loadDraft("m2")).toBeUndefined();
  });

  it("a later save replaces the draft; clearing removes only that one", () => {
    saveDraft("m1", { title: "a", body: "b" });
    saveDraft("m1", { title: "a", body: "bc" });
    saveDraft("m2", { title: "x", body: "y" });
    expect(loadDraft("m1")?.body).toBe("bc");
    clearDraft("m1");
    expect(loadDraft("m1")).toBeUndefined();
    expect(loadDraft("m2")?.body).toBe("y");
  });

  it("hands out copies, so a caller can't change the stored draft", () => {
    const draft = { title: "a", body: "b" };
    saveDraft("m1", draft);
    draft.body = "changed";
    const loaded = loadDraft("m1");
    if (loaded) loaded.title = "changed";
    expect(loadDraft("m1")).toEqual({ title: "a", body: "b" });
  });
});
