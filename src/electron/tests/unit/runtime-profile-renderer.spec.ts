import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RuntimeProfileView } from "../../runtimeProfile";

const invoke = vi.fn();
const bootstrap = vi.fn<(view: RuntimeProfileView) => string | undefined>(
  () => process.env.LINKA_HOME_DIR
);
let importedOverride: string | undefined;
const importBootstrap = vi.fn(() => {
  importedOverride = process.env.LINKA_HOME_DIR;
  return { bootstrapApplication: bootstrap };
});
const target = { textContent: "" };
const originalOverride = "/virtual/original/sets";
const startupMessage = "Не удалось безопасно открыть профиль приложения.";

beforeEach(() => {
  vi.resetModules();
  vi.resetAllMocks();
  target.textContent = "";
  importedOverride = undefined;
  vi.stubEnv("LINKA_HOME_DIR", originalOverride);
  vi.stubGlobal("document", { getElementById: vi.fn(() => target) });
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.doMock("electron", () => ({ ipcRenderer: { invoke } }));
  vi.doMock("../../../frontend/bootstrap", importBootstrap);
});

afterEach(() => {
  vi.doUnmock("electron");
  vi.doUnmock("../../../frontend/bootstrap");
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("renderer trusted profile entry boundary", () => {
  it.each([
    { kind: "production", setsPath: undefined, syntheticIdentity: false },
    { kind: "test", setsPath: "/virtual/test/sets", syntheticIdentity: false }
  ] satisfies RuntimeProfileView[])(
    "applies the admitted $kind library before importing application code",
    async (view) => {
      invoke.mockResolvedValueOnce(view);

      await import("../../../frontend/main");
      await vi.waitFor(() => expect(bootstrap).toHaveBeenCalledTimes(1));

      expect(invoke).toHaveBeenCalledExactlyOnceWith("app:runtimeProfile");
      expect(importBootstrap).toHaveBeenCalledTimes(1);
      expect(importedOverride).toBe(view.setsPath ?? originalOverride);
      expect(bootstrap).toHaveBeenCalledExactlyOnceWith(view);
      expect(bootstrap.mock.calls[0][0]).toBe(view);
      expect(bootstrap).toHaveReturnedWith(view.setsPath ?? originalOverride);
      expect(process.env.LINKA_HOME_DIR).toBe(view.setsPath ?? originalOverride);
      expect(invoke.mock.invocationCallOrder[0]).toBeLessThan(
        importBootstrap.mock.invocationCallOrder[0]
      );
      expect(importBootstrap.mock.invocationCallOrder[0]).toBeLessThan(
        bootstrap.mock.invocationCallOrder[0]
      );
      expect(target.textContent).toBe("");
      expect(console.error).not.toHaveBeenCalled();
      expect(console.log).not.toHaveBeenCalled();
    }
  );

  it.each([
    null,
    { kind: "test", setsPath: 17, syntheticIdentity: false, token: "SECRET_PROFILE_DETAIL" },
    { kind: "production", setsPath: "/virtual/forbidden", syntheticIdentity: false },
    { kind: "development", setsPath: "/virtual/development/sets", syntheticIdentity: true }
  ])(
    "rejects an invalid or build-forbidden view before importing application code: %#",
    async (view) => {
      invoke.mockResolvedValueOnce(view);

      await import("../../../frontend/main");
      await vi.waitFor(() => expect(target.textContent).toBe(startupMessage));

      expect(invoke).toHaveBeenCalledExactlyOnceWith("app:runtimeProfile");
      expect(importBootstrap).not.toHaveBeenCalled();
      expect(bootstrap).not.toHaveBeenCalled();
      expect(process.env.LINKA_HOME_DIR).toBe(originalOverride);
      expect(console.error).not.toHaveBeenCalled();
      expect(console.log).not.toHaveBeenCalled();
    }
  );

  it("fails closed without changing the library when profile IPC is unavailable", async () => {
    invoke.mockRejectedValueOnce(new Error("SECRET_IPC_DETAIL"));

    await import("../../../frontend/main");
    await vi.waitFor(() => expect(target.textContent).toBe(startupMessage));

    expect(invoke).toHaveBeenCalledExactlyOnceWith("app:runtimeProfile");
    expect(importBootstrap).not.toHaveBeenCalled();
    expect(bootstrap).not.toHaveBeenCalled();
    expect(process.env.LINKA_HOME_DIR).toBe(originalOverride);
    expect(console.error).not.toHaveBeenCalled();
    expect(console.log).not.toHaveBeenCalled();
  });
});
