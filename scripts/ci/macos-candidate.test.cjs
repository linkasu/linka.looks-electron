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
function generatedConfig(arch) {
  const vm = require("node:vm");
  const template = /const config = (`[\s\S]*?`);/.exec(workflow);
  assert(template, "generated builder configuration required");
  const tooling = path.resolve("fixture-tooling");
  const source = vm.runInNewContext(template[1], { path, tooling, JSON });
  const executions = [];
  const snapshots = [];
  const original = {
    files: ["immutable app files"],
    dmg: { title: "preserved", writeUpdateInfo: true },
    afterPack: async (context) => {
      snapshots.push(context);
    }
  };
  const notarize = async () => {};
  const module = { exports: {} };
  vm.runInNewContext(source, {
    module,
    process: {
      execPath: process.execPath,
      env: { EXPECTED_ARCH: arch, TRUSTED_RUNTIME_DIR: path.resolve("fixture-runtime") }
    },
    require: (name) => {
      if (name === "node:path") return path;
      if (name === "node:assert/strict") return assert;
      if (name === "node:child_process")
        return {
          execFileSync: (...args) => {
            executions.push(args);
          }
        };
      if (name === path.join(tooling, "scripts/ci/macos-single-build.cjs")) return original;
      assert.equal(name, path.join(tooling, "scripts/ci/macos-dmg-notarize.cjs"));
      return notarize;
    }
  });
  return { config: module.exports, original, notarize, executions, snapshots };
}
test("DMGs are signed and finalized by the awaited artifact hook", () => {
  const { config, original, notarize } = generatedConfig("arm64");
  assert.equal(config.dmg.sign, true);
  assert.equal(config.dmg.title, original.dmg.title);
  assert.equal(config.dmg.writeUpdateInfo, true);
  assert.equal(config.files, original.files);
  assert.equal(config.artifactBuildCompleted, notarize);
});
for (const arch of ["arm64", "x64"]) {
  test(`${arch}: CLI target selection resolves to one architecture`, () => {
    const { Arch, Platform } = require("electron-builder");
    const { normalizeOptions } = require("electron-builder/out/builder");
    const builderRequire = require("node:module").createRequire(
      require.resolve("electron-builder")
    );
    const { computeArchToTargetNamesMap } = builderRequire(
      "app-builder-lib/out/targets/targetFactory"
    );
    const command = /electron-builder --mac(.*?) --"\$EXPECTED_ARCH"/.exec(workflow);
    assert(command);
    const mac = command[1].trim().split(/\s+/).filter(Boolean);
    const options = normalizeOptions({ mac, [arch]: true });
    const targets = computeArchToTargetNamesMap(
      options.targets.get(Platform.MAC),
      { platformSpecificBuildOptions: require("../../package.json").build.mac },
      Platform.MAC
    );
    assert.deepEqual([...targets.keys()], [Arch[arch]]);
    assert.deepEqual(targets.get(Arch[arch]), ["dmg", "zip"]);
  });
  test(`${arch}: afterPack rejects wrong architecture before I/O`, async () => {
    const { Arch } = require("electron-builder");
    const { config, executions, snapshots } = generatedConfig(arch);
    const context = {
      arch: Arch[arch],
      appOutDir: path.resolve("fixture-app", "dist", arch === "x64" ? "mac" : "mac-arm64"),
      packager: {
        projectDir: path.resolve("fixture-app"),
        appInfo: { productFilename: "LINKa. смотри" }
      }
    };
    await config.afterPack(context);
    assert.equal(executions.length, 2);
    assert.deepEqual(snapshots, [context]);
    await assert.rejects(
      config.afterPack({ ...context, arch: Arch[arch === "arm64" ? "x64" : "arm64"] }),
      { code: "ERR_ASSERTION", message: /CANDIDATE_ARCH_MISMATCH/ }
    );
    assert.equal(executions.length, 2);
    assert.deepEqual(snapshots, [context]);
  });
}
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
