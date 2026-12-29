// PR software input only: never production approval or historical runtime evidence.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const { createHash } = require("node:crypto");
const { architecture } = require("./verify-predictor-resources.cjs");
const { stage } = require("./stage-approved-predictor.cjs");

const SOURCE_HEAD = "ec07b2cd49c1c2c684e6643f0dab75cf5895ebca";
const targets = { arm64: "aarch64-apple-darwin", x64: "x86_64-apple-darwin" };
const digest = (file) => createHash("sha256").update(fs.readFileSync(file)).digest("hex");

function createSmokeApproval(baseApproval, runtimeFile, arch, sourceHead) {
  assert.equal(sourceHead, SOURCE_HEAD, "pinned predictor source required");
  assert(Object.hasOwn(targets, arch), "unsupported native architecture");
  const stat = fs.lstatSync(runtimeFile);
  assert(
    stat.isFile() && stat.size > 0 && stat.size <= 16 * 1024 * 1024 && stat.mode & 0o111,
    "runtime must be a bounded executable regular file"
  );
  assert.equal(
    fs.realpathSync(runtimeFile),
    path.resolve(runtimeFile),
    "symlink runtime forbidden"
  );
  architecture(runtimeFile, "darwin", arch);
  assert.equal(baseApproval.releaseTag, "base-ru-v1", "protected model release required");
  const approval = structuredClone(baseApproval);
  delete approval.downloads["lp-electron.exe"];
  approval.binaries = { [`darwin-${arch}`]: digest(runtimeFile) };
  approval.runtimeBytes = stat.size;
  approval.productionApproved = false;
  return approval;
}

async function main() {
  const env = process.env;
  assert(
    process.argv.length === 2 &&
      env.GITHUB_ACTIONS === "true" &&
      env.GITHUB_EVENT_NAME === "pull_request" &&
      env.GITHUB_BASE_REF === "main" &&
      env.GITHUB_REPOSITORY === "linkasu/linka.looks-electron" &&
      env.RUNNER_ENVIRONMENT === "github-hosted" &&
      env.RUNNER_OS === "macOS" &&
      process.platform === "darwin",
    "official hosted macOS PR CI only; no arguments"
  );
  assert(Object.hasOwn(targets, process.arch), "native Darwin architecture required");
  assert.equal(env.EXPECTED_ARCH, process.arch, "cross-architecture staging forbidden");
  assert.equal(env.RUNTIME_TARGET, targets[process.arch], "native runtime target required");
  assert.equal(env.MACOSX_DEPLOYMENT_TARGET, "12.0");
  assert.equal(process.versions.node, "22.22.2");
  const root = fs.realpathSync(path.resolve(__dirname, "../.."));
  assert.equal(fs.realpathSync(env.GITHUB_WORKSPACE), root, "canonical project workspace required");
  assert.equal(fs.realpathSync(process.cwd()), root, "project working directory required");
  const command = (program, args, cwd = root) =>
    execFileSync(program, args, { cwd, encoding: "utf8", maxBuffer: 1024 * 1024 }).trim();
  const git = (cwd, ...args) => command("git", args, cwd);
  assert(/^[a-f0-9]{40}$/.test(env.APP_SHA), "full app SHA required");
  assert.equal(git(root, "rev-parse", "HEAD"), env.APP_SHA, "exact PR head required");
  assert.equal(git(root, "status", "--porcelain", "--untracked-files=no"), "", "dirty app source");
  const source = path.join(root, "predictor-source");
  assert.equal(fs.realpathSync(source), source, "canonical predictor source required");
  const sourceHead = git(source, "rev-parse", "HEAD");
  assert.equal(sourceHead, SOURCE_HEAD, "pinned predictor source required");
  assert.equal(
    git(source, "remote", "get-url", "origin"),
    "https://github.com/linkasu/linka.predictor-rust",
    "public predictor source required"
  );
  assert.equal(
    git(source, "status", "--porcelain", "--untracked-files=no"),
    "",
    "dirty predictor source"
  );
  const versions = {
    node: process.version,
    npm: command("npm", ["--version"]),
    rustc: command("rustc", ["+1.98.1", "-Vv"]),
    cargo: command("cargo", ["+1.98.1", "-V"]),
    electron: require("electron/package.json").version,
    electronBuilder: require("electron-builder/package.json").version
  };
  assert.equal(versions.npm, "10.9.7");
  assert.match(versions.rustc, /^rustc 1\.98\.1 /);
  assert.match(versions.cargo, /^cargo 1\.98\.1 /);
  const runtime = path.join(source, "target", env.RUNTIME_TARGET, "release/lp-electron");
  const base = JSON.parse(
    fs.readFileSync(path.join(root, "build/predictor-approval.json"), "utf8")
  );
  const approval = createSmokeApproval(base, runtime, process.arch, sourceHead);
  const build = command("xcrun", ["vtool", "-show-build", runtime]);
  const minimum = [...build.matchAll(/\bminos\s+([0-9.]+)/g)].map((match) => match[1]);
  assert(
    minimum.length > 0 && minimum.every((version) => /^12\.0(?:\.0)?$/.test(version)),
    "runtime must retain minos 12.0"
  );
  const results = path.join(root, "test-results");
  fs.mkdirSync(results, { recursive: true });
  assert.equal(fs.realpathSync(results), results, "canonical evidence parent required");
  const evidence = path.join(results, "macos-packaged-software");
  fs.mkdirSync(evidence);
  const manifest = path.join(evidence, "test-only-approval.json");
  const write = (name, value) =>
    fs.writeFileSync(path.join(evidence, name), value, { flag: "wx", mode: 0o600 });
  write("test-only-approval.json", JSON.stringify(approval, null, 2) + "\n");
  write(
    "electron-builder.cjs",
    `const { build } = require(${JSON.stringify(path.join(root, "package.json"))});\n` +
      "module.exports = { ...build, mac: { ...build.mac, identity: null, notarize: false } };\n"
  );
  write(
    "provenance.json",
    JSON.stringify(
      {
        productionApproved: false,
        signingQualified: false,
        hardwareQualified: false,
        releaseQualified: false,
        appSha: env.APP_SHA,
        appLockSha256: digest(path.join(root, "package-lock.json")),
        sourceRepository: "https://github.com/linkasu/linka.predictor-rust",
        sourceSha: sourceHead,
        sourceLockSha256: digest(path.join(source, "Cargo.lock")),
        target: env.RUNTIME_TARGET,
        runtimeSha256: approval.binaries[`darwin-${process.arch}`],
        runtimeBytes: approval.runtimeBytes,
        minimumSystemVersion: "12.0",
        modelRelease: approval.releaseTag,
        modelSha256: approval.modelSha256,
        workflowRef: env.GITHUB_WORKFLOW_REF,
        workflowSha: env.GITHUB_WORKFLOW_SHA,
        runId: env.GITHUB_RUN_ID,
        runAttempt: env.GITHUB_RUN_ATTEMPT,
        runner: { os: env.ImageOS, version: env.ImageVersion, arch: process.arch },
        versions
      },
      null,
      2
    ) + "\n"
  );
  await stage(root, manifest, `darwin-${process.arch}`, runtime);
}

if (require.main === module) {
  main().catch((error) => {
    console.error(`macOS software smoke staging BLOCKED: ${error.message}`);
    process.exitCode = 1;
  });
}
module.exports = { createSmokeApproval };
