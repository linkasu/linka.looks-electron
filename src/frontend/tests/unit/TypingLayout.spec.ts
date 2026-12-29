import { describe, expect, it, vi } from "vitest";
import { normalizeTypingLayout } from "@/common/typingLayout";
import { createLooksTestContext } from "./helpers/looksStore";
import { hydrateSettings } from "@/frontend/store/settingsPersistence";

describe("persistent keyboard layout", () => {
  it.each(["A", "B", "C"])("saves %s and restores it in a fresh store", async (layout) => {
    vi.resetModules();
    const { store } = createLooksTestContext();
    store.initializeSettings();
    store.setTypingLayout(normalizeTypingLayout(layout));
    const { eStore } = await import("@/frontend/store/eStore");
    expect(eStore.get("typingLayout")).toBe("C");
    vi.resetModules();
    const { store: fresh } = createLooksTestContext();
    fresh.initializeSettings();
    expect(fresh.typingLayout).toBe("C");
  });

  it.each([undefined, null, "A", "B", "D", {}, 1])(
    "migrates %s on read without changing draft/caret or the rollback preference",
    async (value) => {
      expect(normalizeTypingLayout(value)).toBe("C");
      vi.resetModules();
      const { eStore } = await import("@/frontend/store/eStore");
      eStore.set("typingLayout", value);
      eStore.set("eyeTypingDraftV1", { text: "привет", caret: 3 });
      const { store } = createLooksTestContext();
      hydrateSettings(store.$state);
      expect(store.typingLayout).toBe("C");
      expect(eStore.get("typingLayout")).toEqual(value);
      store.initializeSettings();
      store.setTypingLayout(normalizeTypingLayout("B"));
      expect(eStore.get("eyeTypingDraftV1")).toEqual({ text: "привет", caret: 3 });
    }
  );

  it("does not claim a new selection when persistence fails", async () => {
    vi.resetModules();
    const { store } = createLooksTestContext();
    store.initializeSettings();
    const { eStore } = await import("@/frontend/store/eStore");
    store.setTypingLayout(normalizeTypingLayout("B"));
    vi.mocked(eStore.set).mockImplementationOnce(() => {
      throw new Error("disk full");
    });
    expect(() => store.setTypingLayout("C")).toThrow("disk full");
    expect(store.typingLayout).toBe("C");
    expect(eStore.get("typingLayout")).toBe("C");
  });
});
