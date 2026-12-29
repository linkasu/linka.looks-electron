import { createLooksTestContext } from "./helpers/looksStore";
import type { useLooksStore } from "@/frontend/store";
let store: ReturnType<typeof useLooksStore>;

vi.mock("@/frontend/utils/Telemetry", () => ({ Telemetry: { product: vi.fn() } }));

describe("fixed modal gaze ownership (real store)", () => {
  beforeEach(() => {
    store = createLooksTestContext().store;
  });

  for (const first of ["tools", "updater"] as const) {
    it(`keeps the other owner suspended after ${first} closes, with idempotent open/close`, () => {
      const second = first === "tools" ? "updater" : "tools";
      store.updateButton({ enabled: false });
      store.setGazeSuspension(first, true);
      store.setGazeSuspension(first, true);
      store.setGazeSuspension(second, true);
      expect(store.ui.gazeSuspended).toBe(true);
      store.setGazeSuspension(first, false);
      store.setGazeSuspension(first, false);
      expect(store.ui.gazeSuspended).toBe(true);
      store.setGazeSuspension(second, false);
      expect(store.ui.gazeSuspended).toBe(false);
      expect(store.button.enabled).toBe(false);
    });
  }
});
