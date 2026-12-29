import { expect, it, vi } from "vitest";
import { createPinia, setActivePinia } from "pinia";

vi.unmock("@/frontend/store/eStore");

const adapter = vi.hoisted(() => ({
  construct: vi.fn(),
  get: vi.fn(() => "value"),
  set: vi.fn(),
  has: vi.fn(() => true),
  delete: vi.fn()
}));

vi.mock("electron-store", () => ({
  default: class {
    constructor() {
      adapter.construct();
    }
    get = adapter.get;
    set = adapter.set;
    has = adapter.has;
    delete = adapter.delete;
  }
}));

it("constructs the real adapter only on explicit access and reuses it for all four methods", async () => {
  vi.resetModules();
  const { eStore } =
    await vi.importActual<typeof import("@/frontend/store/eStore")>("@/frontend/store/eStore");
  const { useLooksStore } = await import("@/frontend/store");
  const pinia = createPinia();
  setActivePinia(pinia);
  useLooksStore(pinia);
  expect(adapter.construct).not.toHaveBeenCalled();
  expect(eStore.get("key", "fallback")).toBe("value");
  eStore.set("key", "next");
  expect(eStore.has("key")).toBe(true);
  eStore.delete("key");
  expect(adapter.construct).toHaveBeenCalledTimes(1);
  expect(adapter.get).toHaveBeenCalledWith("key", "fallback");
  expect(adapter.set).toHaveBeenCalledWith("key", "next");
  expect(adapter.has).toHaveBeenCalledWith("key");
  expect(adapter.delete).toHaveBeenCalledWith("key");
});
