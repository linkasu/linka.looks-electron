const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
test("the shared packaging configuration matches the pinned builder schema", async () => {
  const builderRequire = require("node:module").createRequire(require.resolve("electron-builder"));
  const { validateConfiguration } = builderRequire("app-builder-lib/out/util/config/config");
  const build = require("../../package.json").build;
  await validateConfiguration(build, { isEnabled: false });
  await validateConfiguration(
    { ...build, dmg: { ...build.dmg, sign: true }, artifactBuildCompleted: async () => {} },
    { isEnabled: false }
  );
});
test("the macOS updater retains the verified 3.3.1 minimum system version", () => {
  const { build } = require("../../package.json");
  assert.equal(build.mac.minimumSystemVersion, "12.0");
  assert.equal(build.mac.releaseInfo?.minimumSystemVersion, undefined);
  assert.equal(build.releaseInfo?.minimumSystemVersion, undefined);
  assert.equal(build.win.releaseInfo?.minimumSystemVersion, undefined);
});
const workflow = fs.readFileSync(
  path.join(__dirname, "../../.github/workflows/macos-candidate.yml"),
  "utf8"
);
test("the native payload verification script is valid Python after YAML decoding", () => {
  const { execFileSync } = require("node:child_process");
  const { parse } = require("yaml");
  const step = parse(workflow).jobs.candidate.steps.find((entry) =>
    entry.name?.startsWith("Verify signing, notarization")
  );
  const source = /python3 <<'PY'\n([\s\S]*?)\nPY(?:\n|$)/.exec(step.run);
  assert(source, "payload verification heredoc required");
  execFileSync(
    process.platform === "win32" ? "python" : "python3",
    ["-c", "import ast, sys; ast.parse(sys.stdin.read())"],
    { input: source[1], timeout: 10000 }
  );
});
test("candidate is manual own-main build only, not a publisher", () => {
  assert.match(workflow, /workflow_dispatch:/);
  assert.doesNotMatch(
    workflow,
    /pull_request:|workflow_run:|contents: write|gh release|skipSigning/
  );
  assert.match(workflow, /github\.repository == 'linkasu\/linka\.looks-electron'/);
  assert.match(workflow, /github\.ref == 'refs\/heads\/main'/);
  assert.match(workflow, /environment: release-production/);
  assert.match(workflow, /actions: read/);
  assert.match(workflow, /ref: \$\{\{ github\.sha \}\}/);
  assert.match(workflow, /persist-credentials: false/);
});
test("native rebuilds use C++17 only in the build step", () => {
  const { parse } = require("yaml");
  const job = parse(workflow).jobs.candidate;
  const build = job.steps.find((step) => step.name === "Build once with signing and notarization");
  assert.equal(build.env.CXXFLAGS, "-std=c++17");
  assert.equal(job.env.CXXFLAGS, undefined);
  assert.doesNotMatch(workflow, /sed .*binding\.gyp|writeFileSync\([^)]*binding\.gyp/);
});
test("DMGs are signed and finalized by the awaited artifact hook", () => {
  const vm = require("node:vm");
  const template = /const config = (`[\s\S]*?`);/.exec(workflow);
  assert(template, "generated builder configuration required");
  const tooling = path.resolve("fixture-tooling");
  const source = vm.runInNewContext(template[1], { path, tooling, JSON });
  const original = {
    files: ["immutable app files"],
    dmg: { title: "preserved", writeUpdateInfo: true }
  };
  const notarize = async () => {};
  const module = { exports: {} };
  vm.runInNewContext(source, {
    module,
    require: (name) => {
      if (name === "node:path") return path;
      if (name === "node:child_process")
        return { execFileSync: () => assert.fail("unexpected build execution") };
      if (name === path.join(tooling, "scripts/ci/macos-single-build.cjs")) return original;
      assert.equal(name, path.join(tooling, "scripts/ci/macos-dmg-notarize.cjs"));
      return notarize;
    }
  });
  assert.equal(module.exports.dmg.sign, true);
  assert.equal(module.exports.dmg.title, original.dmg.title);
  assert.equal(module.exports.dmg.writeUpdateInfo, true);
  assert.equal(module.exports.files, original.files);
  assert.equal(module.exports.artifactBuildCompleted, notarize);
});
test("one native build preserves original config and does not invoke Windows prehook", () => {
  assert.match(workflow, /runner: macos-26\n\s+arch: arm64/);
  assert.match(workflow, /runner: macos-15-intel\n\s+arch: x64/);
  assert.equal((workflow.match(/node_modules\/\.bin\/electron-builder --mac/g) || []).length, 1);
  assert.match(workflow, /--publish never/);
  assert.doesNotMatch(workflow, /npm run electron:build|sed -i|writeFileSync\([^)]*package\.json/);
  assert.match(workflow, /npm ci --ignore-scripts/);
  assert.match(workflow, /macos-runtime-input\.cjs/);
  assert.match(workflow, /filter=latest/);
  assert.match(workflow, /merge-base --is-ancestor/);
  assert.match(workflow, /codesign --verify --deep --strict/);
  assert.match(workflow, /stapler validate/);
  assert.match(workflow, /spctl --assess/);
  assert.match(workflow, /resources\(before, current, signing=True\)/);
  assert.match(workflow, /bundle_equal\(current, unpacked\)/);
  assert.match(workflow, /"hdiutil", "attach", "-readonly", "-nobrowse"/);
  assert.match(workflow, /bundle_equal\(current, installed\)/);
  assert.match(workflow, /"hdiutil", "detach"/);
});
test("signing secrets exist only in the build step and artifact upload is success-only", () => {
  const before = workflow.split("- name: Build once with signing and notarization")[0];
  assert.doesNotMatch(before, /secrets\./);
  assert.equal((workflow.match(/secrets\./g) || []).length, 5);
  assert.match(workflow, /CSC_IDENTITY_AUTO_DISCOVERY: "true"/);
  assert.match(workflow, /if: success\(\)/);
  assert.match(workflow, /if: failure\(\)/);
});
test("native updater metadata and packaged public updater configuration are mandatory", () => {
  assert.match(workflow, /require\("\.\/scripts\/ci\/macos-artifacts\.cjs"\)/);
  assert.match(
    workflow,
    /verifyMacMetadata\("app\/dist", version, \[process\.env\.EXPECTED_ARCH\]\)/
  );
  assert.match(workflow, /Contents\/Resources\/app-update\.yml/);
  assert.match(workflow, /config\.provider === "github"/);
  assert.match(workflow, /config\.owner === "linkasu"/);
  assert.match(workflow, /config\.repo === "linka\.looks-electron"/);
  assert.match(workflow, /Print :LSMinimumSystemVersion/);
  assert.match(workflow, /metadata\.minimumSystemVersion = minimum/);
  assert.match(workflow, /token\|password\|authorization\|credential\|secret/);
  assert.doesNotMatch(workflow, /writeFileSync\([^)]*app-update/);
});
test("both packaged software suites run sequentially after signing and before artifact capture", () => {
  const start = workflow.indexOf("- name: Mandatory packaged software smoke");
  const end = workflow.indexOf("- name: Prepare bounded candidate digest evidence");
  assert(start > workflow.indexOf("- name: Verify signing, notarization"));
  assert(start < end);
  const smoke = workflow.slice(start, end);
  assert.match(smoke, /working-directory: app/);
  assert.match(smoke, /PACKAGED_EXECUTABLE: \$\{\{ github\.workspace \}\}\/app\/dist/);
  assert.match(smoke, /TYPING_ELECTRON_EXECUTABLE: \$\{\{ github\.workspace \}\}\/app\/dist/);
  assert.match(smoke, /TOBIIFREE_HELPER_COMMAND: \/usr\/bin\/false/);
  assert.match(smoke, /UPDATE_FEED_URL: http:\/\/127\.0\.0\.1:1\//);
  assert.match(
    smoke,
    /npx playwright test --config=playwright\.packaged\.config\.ts\n\s+npx playwright test --config=playwright\.typing\.config\.ts tests\/e2e\/typing-packaged\.spec\.ts/
  );
  assert.match(smoke, /codesign --verify --deep --strict/);
  assert.match(smoke, /git -C app status --porcelain --untracked-files=no/);
  assert.doesNotMatch(smoke, /continue-on-error|if:|skip|waiver/i);
});
