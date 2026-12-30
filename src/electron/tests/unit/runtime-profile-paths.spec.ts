import * as fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RuntimeProfile } from "../../runtimeProfile";
import { prepareDevelopmentDirectories } from "../../runtimeProfilePaths";

vi.mock("node:fs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs")>();
  const wrapped = {
    ...actual,
    mkdirSync: vi.fn(actual.mkdirSync),
    readFileSync: vi.fn(actual.readFileSync),
    writeFileSync: vi.fn(actual.writeFileSync),
    appendFileSync: vi.fn(actual.appendFileSync),
    copyFileSync: vi.fn(actual.copyFileSync),
    cpSync: vi.fn(actual.cpSync)
  };
  return { ...wrapped, default: wrapped };
});

describe("development profile directory admission", () => {
  let root: string | undefined;
  let production: { userDataPath: string; setsPath: string };
  let profile: RuntimeProfile;
  let configPath: string;
  let libraryPath: string;
  const configBytes = Buffer.from('{"production":"config sentinel"}\n');
  const libraryBytes = Buffer.from("production library sentinel\0");

  beforeEach(() => {
    root = fs.mkdtempSync(join(tmpdir(), "linka-runtime-profile-paths-"));
    production = {
      userDataPath: join(root, "production", "userData"),
      setsPath: join(root, "production", "sets")
    };
    profile = {
      kind: "development",
      userDataPath: join(root, "development", "userData"),
      setsPath: join(root, "development", "sets"),
      syntheticIdentity: true
    };
    fs.mkdirSync(production.userDataPath, { recursive: true });
    fs.mkdirSync(production.setsPath, { recursive: true });
    configPath = join(production.userDataPath, "config.json");
    libraryPath = join(production.setsPath, "library.sentinel");
    fs.writeFileSync(configPath, configBytes);
    fs.writeFileSync(libraryPath, libraryBytes);
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    if (root !== undefined) {
      fs.rmSync(root, { recursive: true, force: true });
      root = undefined;
    }
  });

  function expectNoContentIO() {
    for (const operation of [
      fs.readFileSync,
      fs.writeFileSync,
      fs.appendFileSync,
      fs.copyFileSync,
      fs.cpSync
    ]) {
      expect(operation).not.toHaveBeenCalled();
    }
  }

  function expectProductionUnchanged() {
    expect(fs.readFileSync(configPath)).toEqual(configBytes);
    expect(fs.readFileSync(libraryPath)).toEqual(libraryBytes);
  }

  function expectRejected() {
    const mkdir = vi.mocked(fs.mkdirSync);
    const implementation = mkdir.getMockImplementation();
    if (!implementation) throw new Error("Missing test mkdir implementation");
    try {
      mkdir.mockImplementation(() => {
        throw new Error("UNEXPECTED_TEST_DIRECTORY_WRITE");
      });
      expect(() => prepareDevelopmentDirectories(profile, production)).toThrow();
      expect(fs.mkdirSync).not.toHaveBeenCalled();
      expectNoContentIO();
    } finally {
      mkdir.mockImplementation(implementation);
    }
    expectProductionUnchanged();
  }

  it("creates only the two selected fresh development directories", () => {
    prepareDevelopmentDirectories(profile, production);

    expect(fs.mkdirSync).toHaveBeenCalledTimes(2);
    expect(vi.mocked(fs.mkdirSync).mock.calls.map(([path]) => path)).toEqual(
      expect.arrayContaining([profile.userDataPath, profile.setsPath])
    );
    expectNoContentIO();
    expect(fs.statSync(profile.userDataPath).isDirectory()).toBe(true);
    expect(fs.statSync(profile.setsPath!).isDirectory()).toBe(true);
    expect(fs.readdirSync(profile.userDataPath)).toEqual([]);
    expect(fs.readdirSync(profile.setsPath!)).toEqual([]);
    expectProductionUnchanged();
  });

  it("preserves existing development settings and draft without copying production content", () => {
    fs.mkdirSync(profile.userDataPath, { recursive: true });
    fs.mkdirSync(profile.setsPath!, { recursive: true });
    const settingsPath = join(profile.userDataPath, "config.json");
    const draftPath = join(profile.setsPath!, "draft.txt");
    const settings = Buffer.from('{"development":"own settings"}\n');
    const draft = Buffer.from("Собственный черновик");
    fs.writeFileSync(settingsPath, settings);
    fs.writeFileSync(draftPath, draft);
    vi.clearAllMocks();

    prepareDevelopmentDirectories(profile, production);

    expectNoContentIO();
    for (const [path] of vi.mocked(fs.mkdirSync).mock.calls) {
      expect([profile.userDataPath, profile.setsPath]).toContain(path);
    }
    expect(fs.readdirSync(profile.userDataPath)).toEqual(["config.json"]);
    expect(fs.readdirSync(profile.setsPath!)).toEqual(["draft.txt"]);
    expect(fs.readFileSync(settingsPath)).toEqual(settings);
    expect(fs.readFileSync(draftPath)).toEqual(draft);
    expectProductionUnchanged();
  });

  it.each(["production", "test"] as const)(
    "does nothing in %s mode even with otherwise unsafe paths",
    (kind) => {
      prepareDevelopmentDirectories(
        {
          kind,
          userDataPath: production.userDataPath,
          setsPath: undefined,
          syntheticIdentity: false
        },
        production
      );

      expect(fs.mkdirSync).not.toHaveBeenCalled();
      expectNoContentIO();
      expectProductionUnchanged();
    }
  );

  it.each([
    { name: "relative userData", target: "userDataPath", value: "relative-development" },
    { name: "empty userData", target: "userDataPath", value: "" },
    { name: "relative sets", target: "setsPath", value: "relative-development" },
    { name: "missing sets", target: "setsPath", value: undefined }
  ] as const)("rejects $name before creating either directory", ({ target, value }) => {
    if (target === "userDataPath") profile.userDataPath = value;
    else profile.setsPath = value;

    expectRejected();
  });

  it.each([
    { target: "userDataPath", protectedRoot: "userDataPath", relation: "equal" },
    { target: "userDataPath", protectedRoot: "setsPath", relation: "equal" },
    { target: "setsPath", protectedRoot: "userDataPath", relation: "equal" },
    { target: "setsPath", protectedRoot: "setsPath", relation: "equal" },
    { target: "userDataPath", protectedRoot: "userDataPath", relation: "inside" },
    { target: "userDataPath", protectedRoot: "setsPath", relation: "inside" },
    { target: "setsPath", protectedRoot: "userDataPath", relation: "inside" },
    { target: "setsPath", protectedRoot: "setsPath", relation: "inside" },
    { target: "userDataPath", protectedRoot: "userDataPath", relation: "ancestor" },
    { target: "userDataPath", protectedRoot: "setsPath", relation: "ancestor" },
    { target: "setsPath", protectedRoot: "userDataPath", relation: "ancestor" },
    { target: "setsPath", protectedRoot: "setsPath", relation: "ancestor" }
  ] as const)(
    "rejects $target $relation protected $protectedRoot before any mkdir",
    ({ target, protectedRoot, relation }) => {
      profile[target] =
        relation === "inside"
          ? join(production[protectedRoot], "new-development")
          : relation === "ancestor"
            ? join(production[protectedRoot], "..")
            : production[protectedRoot];

      expectRejected();
    }
  );

  it.each(["userDataPath", "setsPath"] as const)(
    "rejects a leaf directory symlink or junction at %s even to an isolated target",
    (target) => {
      const destination = join(root!, "isolated-alias-target");
      const alias = join(root!, "development-leaf-alias");
      fs.mkdirSync(destination);
      fs.symlinkSync(destination, alias, process.platform === "win32" ? "junction" : "dir");
      profile[target] = alias;
      vi.clearAllMocks();

      expectRejected();
      expect(fs.readdirSync(destination)).toEqual([]);
    }
  );

  it.each([
    { target: "userDataPath", protectedRoot: "userDataPath" },
    { target: "userDataPath", protectedRoot: "setsPath" },
    { target: "setsPath", protectedRoot: "userDataPath" },
    { target: "setsPath", protectedRoot: "setsPath" }
  ] as const)(
    "rejects nonexistent $target under an aliased protected $protectedRoot",
    ({ target, protectedRoot }) => {
      const alias = join(root!, "production-parent-alias");
      fs.symlinkSync(
        production[protectedRoot],
        alias,
        process.platform === "win32" ? "junction" : "dir"
      );
      profile[target] = join(alias, "missing-parent", "missing-leaf");
      vi.clearAllMocks();

      expectRejected();
      expect(fs.existsSync(join(production[protectedRoot], "missing-parent"))).toBe(false);
    }
  );

  it("fails closed on metadata EACCES before any mkdir or content I/O", () => {
    const denied = Object.assign(new Error("metadata access denied"), { code: "EACCES" });
    for (const operation of ["lstatSync", "statSync", "realpathSync"] as const) {
      vi.spyOn(fs, operation).mockImplementation(() => {
        throw denied;
      });
    }

    expect(() => prepareDevelopmentDirectories(profile, production)).toThrow();
    expect(fs.mkdirSync).not.toHaveBeenCalled();
    expectNoContentIO();
    expectProductionUnchanged();
  });
});
