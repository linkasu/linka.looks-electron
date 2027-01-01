import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RuntimeProfile } from "../../runtimeProfile";

const profile = Object.freeze({
  kind: "development",
  userDataPath: "/virtual/development/userData",
  setsPath: "/virtual/development/sets",
  syntheticIdentity: true
} satisfies RuntimeProfile);
const paths: Record<string, string> = {};
const resolveProfile = vi.fn(() => profile);
const prepareDirectories = vi.fn();
const initialize = vi.fn<(profile: RuntimeProfile) => string | undefined>(
  () => process.env.LINKA_HOME_DIR
);
let importedOverride: string | undefined;
const importLooksMain = vi.fn(() => {
  importedOverride = process.env.LINKA_HOME_DIR;
  return { initializeLooksMain: initialize };
});
const reportFailure = vi.fn();
const startAgent = vi.fn();
const app = {
  isPackaged: false,
  on: vi.fn(),
  getPath: vi.fn((name: string) => paths[name]),
  setPath: vi.fn((name: string, value: string) => {
    paths[name] = value;
  }),
  requestSingleInstanceLock: vi.fn(() => true),
  whenReady: vi.fn(() => Promise.resolve()),
  getVersion: vi.fn(() => "4.5.1"),
  quit: vi.fn(),
  exit: vi.fn()
};
const mkdir = vi.fn();
const read = vi.fn();

beforeEach(() => {
  vi.resetModules();
  vi.resetAllMocks();
  paths.userData = "/virtual/production/userData";
  paths.appData = "/virtual/appData";
  paths.documents = "/virtual/documents";
  importedOverride = undefined;
  vi.stubGlobal("process", { ...process, argv: ["electron"] });
  vi.stubEnv("IS_TEST", "");
  vi.stubEnv("PRINT_APP_VERSION", "");
  vi.stubEnv("TEST_USER_DATA_DIR", undefined);
  vi.stubEnv("LINKA_HOME_DIR", undefined);
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.doMock("electron", () => ({
    app,
    protocol: { registerSchemesAsPrivileged: vi.fn() }
  }));
  vi.doMock("node:fs", () => ({ mkdirSync: mkdir, readFileSync: read }));
  vi.doMock("node:os", () => ({ homedir: () => "/virtual/home" }));
  vi.doMock("../../runtimeProfile", () => ({ resolveRuntimeProfile: resolveProfile }));
  vi.doMock("../../runtimeProfilePaths", () => ({
    prepareDevelopmentDirectories: prepareDirectories
  }));
  vi.doMock("../../startupFailure", () => ({ reportStartupImportFailure: reportFailure }));
  vi.doMock("../../looksMain", importLooksMain);
  vi.doMock("../../bubble/agent", () => ({ startBubbleAgent: startAgent }));
});

afterEach(() => {
  vi.doUnmock("electron");
  vi.doUnmock("node:fs");
  vi.doUnmock("node:os");
  vi.doUnmock("../../runtimeProfile");
  vi.doUnmock("../../runtimeProfilePaths");
  vi.doUnmock("../../startupFailure");
  vi.doUnmock("../../looksMain");
  vi.doUnmock("../../bubble/agent");
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("main runtime profile entry ordering", () => {
  it("passes the selected development profile kind and calibration base to the Bubble agent", async () => {
    vi.stubGlobal("process", {
      ...process,
      argv: ["electron", "--bubble-agent"],
      platform: "win32"
    });

    await import("../../main");
    await vi.waitFor(() => expect(startAgent).toHaveBeenCalledTimes(1));

    expect(startAgent).toHaveBeenCalledExactlyOnceWith(profile.userDataPath, "development");
  });

  it.each([undefined, "/virtual/original/sets"])(
    "captures selected library at import but restores original override %s before initialization",
    async (originalOverride) => {
      vi.stubEnv("LINKA_HOME_DIR", originalOverride);

      await import("../../main");
      await vi.waitFor(() => expect(initialize).toHaveBeenCalledTimes(1));

      expect(resolveProfile).toHaveBeenCalledExactlyOnceWith({
        isPackaged: false,
        isDevelopmentBuild: false,
        isTest: false,
        appDataPath: "/virtual/appData",
        documentsPath: "/virtual/documents",
        productionUserDataPath: "/virtual/production/userData",
        testUserDataPath: undefined,
        testSetsPath: originalOverride
      });
      expect(prepareDirectories).toHaveBeenCalledExactlyOnceWith(profile, {
        userDataPath: "/virtual/production/userData",
        setsPath: originalOverride ?? join("/virtual/home", "Documents", "LINKa")
      });
      expect(app.setPath).toHaveBeenCalledExactlyOnceWith("userData", profile.userDataPath);
      expect(paths.userData).toBe(profile.userDataPath);
      expect(importedOverride).toBe(profile.setsPath);
      expect(initialize).toHaveBeenCalledExactlyOnceWith(profile);
      expect(initialize.mock.calls[0][0]).toBe(profile);
      expect(initialize).toHaveReturnedWith(originalOverride);
      expect(process.env.LINKA_HOME_DIR).toBe(originalOverride);
      expect(prepareDirectories.mock.invocationCallOrder[0]).toBeLessThan(
        app.setPath.mock.invocationCallOrder[0]
      );
      expect(app.setPath.mock.invocationCallOrder[0]).toBeLessThan(
        importLooksMain.mock.invocationCallOrder[0]
      );
      expect(importLooksMain.mock.invocationCallOrder[0]).toBeLessThan(
        initialize.mock.invocationCallOrder[0]
      );
      // macOS can report the file it was launched with before the application is loaded.
      expect(app.on).toHaveBeenCalledExactlyOnceWith("open-file", expect.any(Function));
      expect(app.on.mock.invocationCallOrder[0]).toBeLessThan(
        importLooksMain.mock.invocationCallOrder[0]
      );
      expect(app.exit).not.toHaveBeenCalled();
      expect(mkdir).not.toHaveBeenCalled();
      expect(read).not.toHaveBeenCalled();
    }
  );

  it("stops before path changes or application import when admission fails", async () => {
    prepareDirectories.mockImplementationOnce(() => {
      throw new Error("SECRET_ADMISSION_DETAIL");
    });

    await import("../../main");

    expect(app.setPath).not.toHaveBeenCalled();
    expect(importLooksMain).not.toHaveBeenCalled();
    expect(initialize).not.toHaveBeenCalled();
    expect(console.error).toHaveBeenCalledExactlyOnceWith(
      "Не удалось безопасно выбрать профиль приложения."
    );
    expect(console.log).not.toHaveBeenCalled();
    expect(reportFailure).not.toHaveBeenCalled();
    expect(app.exit).toHaveBeenCalledExactlyOnceWith(1);
    expect(process.env.LINKA_HOME_DIR).toBeUndefined();
  });

  it("restores the original override before reporting an application import failure and exiting", async () => {
    const originalOverride = "/virtual/original/sets";
    let reportedOverride: string | undefined;
    let exitedOverride: string | undefined;
    vi.stubEnv("LINKA_HOME_DIR", originalOverride);
    importLooksMain.mockImplementationOnce(() => {
      importedOverride = process.env.LINKA_HOME_DIR;
      throw new Error("SECRET_IMPORT_DETAIL");
    });
    reportFailure.mockImplementationOnce(() => {
      reportedOverride = process.env.LINKA_HOME_DIR;
    });
    app.exit.mockImplementationOnce(() => {
      exitedOverride = process.env.LINKA_HOME_DIR;
    });

    await import("../../main");
    await vi.waitFor(() => expect(app.exit).toHaveBeenCalledExactlyOnceWith(1));

    expect(initialize).not.toHaveBeenCalled();
    expect(importedOverride).toBe(profile.setsPath);
    expect(reportedOverride).toBe(originalOverride);
    expect(exitedOverride).toBe(originalOverride);
    expect(reportFailure).toHaveBeenCalledTimes(1);
    expect(reportFailure.mock.invocationCallOrder[0]).toBeLessThan(
      app.exit.mock.invocationCallOrder[0]
    );
    expect(process.env.LINKA_HOME_DIR).toBe(originalOverride);
    expect(console.error).not.toHaveBeenCalled();
    expect(console.log).not.toHaveBeenCalled();
  });

  it("prints the version without resolving or applying any persistent profile", async () => {
    vi.stubEnv("PRINT_APP_VERSION", "1");
    vi.stubEnv("LINKA_HOME_DIR", "/virtual/original/sets");

    await import("../../main");
    await vi.waitFor(() => expect(app.exit).toHaveBeenCalledExactlyOnceWith(0));

    expect(app.whenReady).toHaveBeenCalledTimes(1);
    expect(app.getVersion).toHaveBeenCalledTimes(1);
    expect(console.log).toHaveBeenCalledExactlyOnceWith("4.5.1");
    expect(app.getPath).not.toHaveBeenCalled();
    expect(resolveProfile).not.toHaveBeenCalled();
    expect(prepareDirectories).not.toHaveBeenCalled();
    expect(app.setPath).not.toHaveBeenCalled();
    expect(importLooksMain).not.toHaveBeenCalled();
    expect(initialize).not.toHaveBeenCalled();
    expect(mkdir).not.toHaveBeenCalled();
    expect(read).not.toHaveBeenCalled();
    expect(process.env.LINKA_HOME_DIR).toBe("/virtual/original/sets");
    expect(console.error).not.toHaveBeenCalled();
  });
});
