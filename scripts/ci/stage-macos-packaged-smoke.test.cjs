const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const { createHash } = require("node:crypto");
const { test } = require("node:test");
const { createSmokeApproval } = require("./stage-macos-packaged-smoke.cjs");
const base = require("../../build/predictor-approval.json");

const sourceHead = "ec07b2cd49c1c2c684e6643f0dab75cf5895ebca";

function fixture(t, arch = "arm64") {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "linka-macos-smoke-")));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const file = path.join(root, "lp-electron");
  const header = Buffer.alloc(32);
  header.writeUInt32LE(0xfeedfacf, 0);
  header.writeUInt32LE(arch === "arm64" ? 0x0100000c : 0x01000007, 4);
  header.writeUInt32LE(2, 12);
  fs.writeFileSync(file, header, { mode: 0o755 });
  return file;
}

for (const arch of ["arm64", "x64"]) {
  test(`derives only an unapproved ${arch} target without changing protected downloads`, (t) => {
    const file = fixture(t, arch);
    const before = structuredClone(base);
    const approval = createSmokeApproval(base, file, arch, sourceHead);
    assert.deepEqual(base, before);
    assert.equal(approval.productionApproved, false);
    assert.equal(approval.releaseTag, before.releaseTag);
    assert.equal(approval.modelSha256, before.modelSha256);
    assert.equal(approval.runtimeBytes, 32);
    assert.deepEqual(approval.binaries, {
      [`darwin-${arch}`]: createHash("sha256").update(fs.readFileSync(file)).digest("hex")
    });
    const downloads = structuredClone(before.downloads);
    delete downloads["lp-electron.exe"];
    assert.deepEqual(approval.downloads, downloads);
    approval.downloads.LICENSE.bytes = 1;
    assert.deepEqual(base, before);
  });
}

test("rejects a different source or unsupported architecture", (t) => {
  const file = fixture(t);
  assert.throws(() => createSmokeApproval(base, file, "arm64", "0".repeat(40)), /pinned/);
  assert.throws(() => createSmokeApproval(base, file, "ia32", sourceHead), /unsupported/);
});

test("rejects a runtime for the other architecture", (t) => {
  const file = fixture(t);
  assert.throws(() => createSmokeApproval(base, file, "x64", sourceHead), /architecture/);
});

test("rejects a missing runtime, directory, symlink, empty or oversized file", (t) => {
  const file = fixture(t);
  assert.throws(() => createSmokeApproval(base, `${file}-missing`, "arm64", sourceHead), /ENOENT/);
  assert.throws(
    () => createSmokeApproval(base, path.dirname(file), "arm64", sourceHead),
    /regular/
  );
  const symlink = `${file}-symlink`;
  fs.symlinkSync(file, symlink);
  assert.throws(() => createSmokeApproval(base, symlink, "arm64", sourceHead), /regular/);
  const alias = path.join(path.dirname(file), "alias-dir");
  fs.symlinkSync(path.dirname(file), alias, "dir");
  assert.throws(
    () => createSmokeApproval(base, path.join(alias, "lp-electron"), "arm64", sourceHead),
    /symlink/
  );
  fs.truncateSync(file, 0);
  assert.throws(() => createSmokeApproval(base, file, "arm64", sourceHead), /regular/);
  fs.truncateSync(file, 16 * 1024 * 1024 + 1);
  assert.throws(() => createSmokeApproval(base, file, "arm64", sourceHead), /regular/);
});

test("rejects a non-executable or malformed Mach-O runtime", (t) => {
  const file = fixture(t);
  fs.chmodSync(file, 0o644);
  assert.throws(() => createSmokeApproval(base, file, "arm64", sourceHead), /regular/);
  fs.chmodSync(file, 0o755);
  fs.writeFileSync(file, Buffer.alloc(32));
  assert.throws(() => createSmokeApproval(base, file, "arm64", sourceHead), /Mach-O/);
});

test("CLI rejects outside authorized CI before creating evidence or staging", (t) => {
  const file = fixture(t);
  const root = path.dirname(file);
  const result = spawnSync(
    process.execPath,
    [path.join(__dirname, "stage-macos-packaged-smoke.cjs")],
    {
      cwd: root,
      env: { ...process.env, GITHUB_ACTIONS: "false" },
      encoding: "utf8",
      timeout: 10000
    }
  );
  assert.ifError(result.error);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /official hosted macOS PR CI only/);
  assert.deepEqual(fs.readdirSync(root), ["lp-electron"]);
});
