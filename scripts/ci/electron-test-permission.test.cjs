const assert = require("node:assert/strict");
const { test } = require("node:test");
const { spawnSync } = require("node:child_process");
const { resolve } = require("node:path");

const root = resolve(__dirname, "../..");

function runNode(args, overrides = {}) {
  const env = { ...process.env };
  delete env.GITHUB_ACTIONS;
  delete env.E2E_ALLOW_VISIBLE_DESKTOP;
  return spawnSync(process.execPath, args, {
    cwd: root,
    env: { ...env, ...overrides },
    encoding: "utf8",
    timeout: 15000
  });
}

test("visible Electron requires an exact explicit opt-in or GitHub Actions", () => {
  const { assertElectronDesktopAllowed } = require("./electron-test-permission.cjs");
  for (const env of [
    {},
    { CI: "true" },
    { GITHUB_ACTIONS: "1" },
    { GITHUB_ACTIONS: "TRUE" },
    { E2E_ALLOW_VISIBLE_DESKTOP: "true" },
    { E2E_ALLOW_VISIBLE_DESKTOP: "0" }
  ]) {
    assert.throws(() => assertElectronDesktopAllowed(env), {
      code: "VISIBLE_ELECTRON_REQUIRES_OPT_IN"
    });
  }
  assert.doesNotThrow(() => assertElectronDesktopAllowed({ GITHUB_ACTIONS: "true" }));
  assert.doesNotThrow(() => assertElectronDesktopAllowed({ E2E_ALLOW_VISIBLE_DESKTOP: "1" }));
});

test("CLI checks process.env without leaking profile paths or secrets", () => {
  const cli = resolve(__dirname, "electron-test-permission.cjs");
  const denied = runNode([cli], {
    CI: "true",
    HOME: "/synthetic-private-profile",
    USERPROFILE: "C:\\synthetic-private-profile",
    GITHUB_TOKEN: "synthetic-private-token"
  });
  assert.ifError(denied.error);
  assert.equal(denied.status, 1);
  assert.match(denied.stderr, /VISIBLE_ELECTRON_REQUIRES_OPT_IN/);
  assert.match(denied.stderr, /E2E_ALLOW_VISIBLE_DESKTOP=1 npm run test:e2e/);
  assert.doesNotMatch(denied.stdout + denied.stderr, /synthetic-private/);
  for (const env of [{ GITHUB_ACTIONS: "true" }, { E2E_ALLOW_VISIBLE_DESKTOP: "1" }]) {
    const allowed = runNode([cli], env);
    assert.ifError(allowed.error);
    assert.equal(allowed.status, 0, allowed.stderr);
    assert.equal(allowed.stdout + allowed.stderr, "");
  }
});

for (const config of [
  "playwright.config.ts",
  "playwright.typing.config.ts",
  "playwright.packaged.config.ts"
]) {
  test(`${config} refuses before Playwright can configure a server or launch Electron`, () => {
    const probe = `
      const Module = require("node:module");
      const fs = require("node:fs");
      const ts = require("typescript");
      require.extensions[".ts"] = (module, filename) => {
        module._compile(ts.transpileModule(fs.readFileSync(filename, "utf8"), {
          compilerOptions: { module: ts.ModuleKind.CommonJS }
        }).outputText, filename);
      };
      const load = Module._load;
      Module._load = function (id, ...args) {
        if (id === "@playwright/test") return {
          defineConfig() { throw new Error("PLAYWRIGHT_LAUNCHER_REACHED"); },
          _electron: { launch() { throw new Error("ELECTRON_LAUNCHER_REACHED"); } }
        };
        return load.call(this, id, ...args);
      };
      try { require(${JSON.stringify(resolve(root, config))}); }
      catch (error) { console.error(error.message); process.exitCode = 1; }
    `;
    const denied = runNode(["-e", probe], { CI: "true" });
    assert.ifError(denied.error);
    assert.equal(denied.status, 1);
    assert.match(denied.stderr, /VISIBLE_ELECTRON_REQUIRES_OPT_IN/);
    assert.doesNotMatch(denied.stdout + denied.stderr, /LAUNCHER_REACHED/);
    for (const env of [{ GITHUB_ACTIONS: "true" }, { E2E_ALLOW_VISIBLE_DESKTOP: "1" }]) {
      const allowed = runNode(["-e", probe], env);
      assert.ifError(allowed.error);
      assert.equal(allowed.status, 1);
      assert.match(allowed.stderr, /PLAYWRIGHT_LAUNCHER_REACHED/);
      assert.doesNotMatch(allowed.stderr, /VISIBLE_ELECTRON_REQUIRES_OPT_IN/);
    }
  });
}
