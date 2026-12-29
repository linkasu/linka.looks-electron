const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const yaml = require("yaml");

const smokeScript = path.resolve("scripts/ci/windows-native-smoke.cjs");
const appPass = "[native-smoke] app-usb PASS\n";
const helperPass = "[native-smoke] helper-usb PASS\n";
const secret = "SECRET_SENTINEL";
const validModule = `require("node:assert/strict").equal(process.env.ELECTRON_RUN_AS_NODE, "1");
exports.getDeviceList = () => { throw new Error("${secret}: hardware must not be queried"); };`;

// Ordinary Node modules exercise orchestration, not Windows native/ASAR loading.
function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "windows-native-smoke-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const resources = path.join(root, "dist/win-unpacked/resources");
  const targets = [
    path.join(resources, "app.asar/node_modules/usb"),
    path.join(resources, "extraResources/bin/node_modules/usb")
  ];
  const markers = [path.join(root, "app-loaded"), path.join(root, "helper-loaded")];
  function writeModule(index, source = validModule) {
    fs.mkdirSync(targets[index], { recursive: true });
    fs.writeFileSync(
      path.join(targets[index], "index.js"),
      `require("node:fs").writeFileSync(${JSON.stringify(markers[index])}, "loaded");\n${source}`
    );
  }
  function run(executable = process.execPath) {
    return spawnSync(
      process.execPath,
      [
        "-e",
        `try {
          require(${JSON.stringify(smokeScript)}).runNativeSmoke(${JSON.stringify(executable)}, ${JSON.stringify(resources)});
        } catch {
          process.stderr.write("[fixture] FAIL\\n");
          process.exitCode = 1;
        }`
      ],
      { cwd: root, encoding: "utf8", timeout: 10000, maxBuffer: 64 * 1024 }
    );
  }
  return { root, targets, markers, writeModule, run };
}

function expectResult(result, status, stdout) {
  assert.ifError(result.error);
  assert.equal(result.signal, null);
  assert.equal(result.status, status);
  assert.equal(result.stdout, stdout);
  assert.equal(result.stderr, status === 0 ? "" : "[fixture] FAIL\n");
  assert(!`${result.stdout}${result.stderr}`.includes(secret));
}

test("both absolute packaged targets load, with post-assertion receipts and no hardware calls", (t) => {
  const f = fixture(t);
  f.writeModule(0);
  f.writeModule(1);
  expectResult(f.run(), 0, appPass + helperPass);
  for (const marker of f.markers) assert(fs.existsSync(marker));
});

for (const status of [7, 0]) {
  test(`first child exit${status} without receipt fails before helper execution`, (t) => {
    const f = fixture(t);
    f.writeModule(0, `process.stderr.write("${secret}"); process.exit(${status});`);
    f.writeModule(1);
    expectResult(f.run(), 1, "");
    assert(fs.existsSync(f.markers[0]));
    assert.equal(fs.existsSync(f.markers[1]), false);
  });
}

test("invalid USB API fails without echoing child errors or starting the helper", (t) => {
  const f = fixture(t);
  f.writeModule(0, `process.stderr.write("${secret}"); exports.getDeviceList = "invalid";`);
  f.writeModule(1);
  expectResult(f.run(), 1, "");
  assert.equal(fs.existsSync(f.markers[1]), false);
});

for (const missing of [0, 1]) {
  test(`missing packaged copy ${missing} fails despite an available project-root USB module`, (t) => {
    const f = fixture(t);
    f.writeModule(1 - missing);
    const wrongRoot = path.join(f.root, "node_modules/usb");
    const wrongMarker = path.join(f.root, "wrong-root-loaded");
    fs.mkdirSync(wrongRoot, { recursive: true });
    fs.writeFileSync(
      path.join(wrongRoot, "index.js"),
      `require("node:fs").writeFileSync(${JSON.stringify(wrongMarker)}, "loaded");\n${validModule}`
    );
    expectResult(f.run(), 1, missing === 0 ? "" : appPass);
    assert.equal(fs.existsSync(wrongMarker), false);
    assert.equal(fs.existsSync(f.markers[1]), false);
  });
}

for (const status of [7, 0]) {
  test(`second child exit${status} without receipt never reports helper PASS`, (t) => {
    const f = fixture(t);
    f.writeModule(0);
    f.writeModule(1, `process.stderr.write("${secret}"); process.exit(${status});`);
    expectResult(f.run(), 1, appPass);
    assert(fs.existsSync(f.markers[1]));
  });
}

test("spawn failure fails closed without running either module", (t) => {
  const f = fixture(t);
  f.writeModule(0);
  f.writeModule(1);
  expectResult(f.run(path.join(f.root, "missing-executable")), 1, "");
  for (const marker of f.markers) assert.equal(fs.existsSync(marker), false);
});

test("CLI uses fixed packaged defaults and reports only fixed failure metadata", (t) => {
  const f = fixture(t);
  const result = spawnSync(process.execPath, [smokeScript], {
    cwd: f.root,
    encoding: "utf8",
    timeout: 10000
  });
  assert.ifError(result.error);
  assert.equal(result.signal, null);
  assert.equal(result.status, 1);
  assert.equal(result.stdout, "");
  assert.equal(result.stderr, "[native-smoke] FAIL\n");
});

const workflow = yaml.parse(fs.readFileSync(".github/workflows/ci.yml", "utf8"));
const step = workflow.jobs.windows.steps.find(
  (item) => item.name === "Load native modules with packaged Windows Electron (no hardware access)"
);
function assertWiring(candidate) {
  assert.deepEqual(candidate.env, { ELECTRON_RUN_AS_NODE: "1" });
  assert.equal(candidate.if, undefined);
  assert.equal(candidate["continue-on-error"], undefined);
  assert.equal(candidate.run, "node scripts/ci/windows-native-smoke.cjs");
}

test("existing native step invokes the blocking Node orchestrator without weakening its gate", () => {
  assertWiring(step);
});

test("workflow wiring rejects legacy and project-root native probes", () => {
  for (const run of [
    '& "dist/win-unpacked/LINKa. смотри.exe" node_modules/@linkasu/tobii-electron/native/tobiifree-native/scripts/smoke-test.js',
    '& "dist/win-unpacked/LINKa. смотри.exe" -e \'require("usb")\''
  ]) {
    assert.throws(() => assertWiring({ ...step, run }));
  }
});

test("both Windows Node invocations include the real bootstrap regression suite", () => {
  for (const job of ["windows", "windows-contracts"]) {
    const invocation = workflow.jobs[job].steps.find((item) =>
      item.run?.includes("bubble-channel.spec.ts")
    );
    assert.match(invocation.run, /--config vitest\.node\.config\.ts/);
    assert.match(invocation.run, /src\/electron\/tests\/unit\/bubble-bootstrap\.spec\.ts/);
  }
});
