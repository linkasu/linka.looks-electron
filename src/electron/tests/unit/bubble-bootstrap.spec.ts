import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  app: {
    getPath: vi.fn(() => "/test/profile"),
    setPath: vi.fn(),
    requestSingleInstanceLock: vi.fn(() => true),
    quit: vi.fn(),
    exit: vi.fn(),
    on: vi.fn()
  },
  read: vi.fn(),
  write: vi.fn(),
  start: vi.fn(async () => {})
}));
vi.mock("electron", () => ({ app: mocks.app, protocol: { registerSchemesAsPrivileged: vi.fn() } }));
vi.mock("node:fs", () => ({
  mkdirSync: vi.fn(),
  readFileSync: mocks.read,
  writeSync: mocks.write
}));
vi.mock("../../bubble/client", () => ({
  bubbleInstallationId: () => "installation",
  prepareBubbleUpdate: vi.fn()
}));
vi.mock("../../bubble/agent", () => ({ startBubbleAgent: mocks.start }));
beforeEach(() => {
  vi.resetModules();
  vi.resetAllMocks();
  vi.stubGlobal("process", {
    ...process,
    platform: "win32",
    argv: ["electron", "--bubble-resume"],
    env: { ...process.env, IS_TEST: "", PRINT_APP_VERSION: "" }
  });
});

describe("startup import failure receipt", () => {
  const secret = "SECRET_SENTINEL";
  function setStartupEnvironment(isTest = "1", githubActions = "true") {
    vi.stubGlobal("process", {
      ...process,
      argv: ["electron"],
      env: {
        ...process.env,
        IS_TEST: isTest,
        GITHUB_ACTIONS: githubActions,
        PRINT_APP_VERSION: ""
      }
    });
  }
  async function reportFailure(error: unknown, isTest = "1", githubActions = "true") {
    setStartupEnvironment(isTest, githubActions);
    const { reportStartupImportFailure } = await import("../../startupFailure");
    reportStartupImportFailure(error);
  }
  function expectReceipt(name: string, code: string) {
    expect(mocks.write).toHaveBeenCalledExactlyOnceWith(
      2,
      `[startup] import-failed ${JSON.stringify({ phase: "looks-main-import", name, code })}\n`
    );
    expect(JSON.stringify(mocks.write.mock.calls)).not.toContain(secret);
  }

  it.each([false, true])(
    "reports the actual main import rejection before exit1 (stderr fails=%s)",
    async (writeFails) => {
      setStartupEnvironment();
      if (writeFails)
        mocks.write.mockImplementation(() => {
          throw new Error(secret);
        });
      // Vitest wraps rejected mock factories in Error; raw values are tested directly below.
      vi.doMock("../../looksMain", () => {
        throw new Error(secret);
      });
      await import("../../main");
      await vi.waitFor(() => expect(mocks.app.exit).toHaveBeenCalledExactlyOnceWith(1));
      expectReceipt("Error", "UNKNOWN");
      expect(mocks.write.mock.invocationCallOrder[0]).toBeLessThan(
        mocks.app.exit.mock.invocationCallOrder[0]
      );
    }
  );
  it.each([Error, TypeError, SyntaxError, ReferenceError, RangeError])(
    "categorizes built-in %s without reading forbidden fields",
    async (ErrorClass) => {
      const error = new ErrorClass(secret);
      Object.defineProperty(error, "code", { value: "ERR_DLOPEN_FAILED" });
      for (const field of [
        "name",
        "message",
        "stack",
        "cause",
        "headers",
        "url",
        "profile",
        "otp",
        "nonce",
        "token"
      ])
        Object.defineProperty(error, field, {
          get() {
            throw new Error(secret);
          }
        });
      await reportFailure(error);
      expectReceipt(ErrorClass.name, "ERR_DLOPEN_FAILED");
    }
  );
  it.each([
    "MODULE_NOT_FOUND",
    "ERR_MODULE_NOT_FOUND",
    "ERR_DLOPEN_FAILED",
    "ERR_REQUIRE_ESM",
    "ERR_REQUIRE_ASYNC_MODULE",
    "ERR_REQUIRE_CYCLE_MODULE",
    "ENOENT",
    "EACCES",
    "EPERM",
    "EEXIST"
  ])("allows only the fixed code %s", async (code) => {
    await reportFailure(Object.assign(new Error(secret), { code }));
    expectReceipt("Error", code);
  });
  it.each([
    null,
    undefined,
    "SECRET_SENTINEL",
    { name: secret, code: secret },
    {
      code: {
        toString() {
          throw new Error(secret);
        }
      }
    }
  ])("does not echo malformed or unknown rejection values: %#", async (error) => {
    await reportFailure(error);
    expectReceipt("UNKNOWN", "UNKNOWN");
  });
  it("does not invoke code getters or accept inherited codes", async () => {
    const getter = vi.fn(() => {
      throw new Error(secret);
    });
    const error = Object.create({ code: "ENOENT" });
    Object.defineProperty(error, "code", { get: getter });
    await reportFailure(error);
    expectReceipt("UNKNOWN", "UNKNOWN");
    expect(getter).not.toHaveBeenCalled();
  });
  it("does not accept an inherited allowlisted code", async () => {
    await reportFailure(Object.create({ code: "ENOENT" }));
    expectReceipt("UNKNOWN", "UNKNOWN");
  });
  it("contains hostile proxies", async () => {
    await reportFailure(
      new Proxy(
        {},
        {
          getPrototypeOf() {
            throw new Error(secret);
          },
          getOwnPropertyDescriptor() {
            throw new Error(secret);
          },
          get() {
            throw new Error(secret);
          }
        }
      )
    );
    expectReceipt("UNKNOWN", "UNKNOWN");
  });
  it.each([
    ["", "true"],
    ["1", ""],
    ["", ""],
    ["true", "true"],
    ["1", "1"]
  ])(
    "is silent unless both guards match: IS_TEST=%s GITHUB_ACTIONS=%s",
    async (isTest, githubActions) => {
      await reportFailure(new Error(secret), isTest, githubActions);
      expect(mocks.write).not.toHaveBeenCalled();
    }
  );
});
afterEach(() => vi.unstubAllGlobals());

describe("Bubble update resume", () => {
  it.each([null, { installationId: "installation", createdAt: Date.now() - 7200000 }])(
    "does not compete for the agent lock without a current resume ticket: %j",
    async (ticket) => {
      mocks.read.mockImplementation(() => {
        if (!ticket) throw new Error("missing");
        return JSON.stringify(ticket);
      });
      await import("../../main");
      await vi.waitFor(() => expect(mocks.app.quit).toHaveBeenCalled());
      expect(mocks.app.requestSingleInstanceLock).not.toHaveBeenCalled();
      expect(mocks.start).not.toHaveBeenCalled();
    }
  );
  it("acquires the lock and starts only after validating the installation ticket", async () => {
    mocks.read.mockReturnValue(
      JSON.stringify({ installationId: "installation", createdAt: Date.now() })
    );
    await import("../../main");
    await vi.waitFor(() => expect(mocks.start).toHaveBeenCalledTimes(1));
    expect(mocks.app.requestSingleInstanceLock).toHaveBeenCalledTimes(1);
  });
  it("starts a separate Darwin agent with the original calibration directory", async () => {
    vi.stubGlobal("process", {
      ...process,
      platform: "darwin",
      argv: ["electron", "--bubble-agent"]
    });
    await import("../../main");
    await vi.waitFor(() => expect(mocks.start).toHaveBeenCalledWith("/test/profile", "production"));
    expect(mocks.app.setPath).toHaveBeenCalledWith(
      "userData",
      join("/test/profile", "bubble-agent")
    );
    expect(mocks.app.requestSingleInstanceLock).toHaveBeenCalledTimes(1);
  });
});
