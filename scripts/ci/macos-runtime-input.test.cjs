const test = require("node:test");
const assert = require("node:assert/strict");
const {
  validateOrigin,
  validateManifest,
  validateArchive,
  stageInput
} = require("./macos-runtime-input.cjs");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const approval = require("../../build/predictor-approval.json");
const { createHash } = require("node:crypto");
const Zip = require("adm-zip");
const sha = (data) => createHash("sha256").update(data).digest("hex");
const names = [
  "LICENSE",
  "MODEL_LICENSE",
  "MODEL_NOTICE.md",
  "dylibs.txt",
  "lp-electron",
  "model.lpk",
  "predictor-source.tar",
  "smoke.tap",
  "toolchain.txt"
];
function fixture() {
  const expected = {
    appSha: "a".repeat(40),
    arch: "arm64",
    repository: "linkasu/linka.looks-electron",
    runId: "123"
  };
  const run = {
    id: 123,
    run_attempt: 2,
    status: "completed",
    conclusion: "success",
    repository: { full_name: expected.repository },
    head_repository: { full_name: expected.repository },
    head_branch: "main",
    event: "workflow_dispatch",
    head_sha: expected.appSha,
    path: ".github/workflows/macos-predictor-runtime.yml"
  };
  const artifact = {
    id: 456,
    name: "macos-predictor-aarch64-apple-darwin-123-2",
    expired: false,
    workflow_run: { id: 123, head_sha: expected.appSha },
    size_in_bytes: 100,
    digest: `sha256:${"b".repeat(64)}`
  };
  const jobs = {
    total_count: 2,
    jobs: ["arm64", "x64"].map((arch, i) => ({
      id: 10 + i,
      run_id: 123,
      run_attempt: 2,
      head_sha: expected.appSha,
      name: `runtime-${arch}`,
      status: "completed",
      conclusion: "success"
    }))
  };
  const metadata = {
    run,
    artifact,
    artifacts: { total_count: 1, artifacts: [structuredClone(artifact)] },
    jobs
  };
  const provenance = {
    target: "aarch64-apple-darwin",
    sourceRepository: "https://github.com/linkasu/linka.predictor-rust",
    sourceSha: "ec07b2cd49c1c2c684e6643f0dab75cf5895ebca",
    workflowRef: `${expected.repository}/.github/workflows/macos-predictor-runtime.yml@refs/heads/main`,
    workflowSha: expected.appSha,
    runId: "123",
    runAttempt: "2",
    modelRelease: "base-ru-v1",
    productionApproved: false,
    files: Object.fromEntries(names.map((name) => [name, { bytes: 32, sha256: "c".repeat(64) }]))
  };
  provenance.files["model.lpk"] = { bytes: 13330710, sha256: approval.modelSha256 };
  provenance.files.MODEL_LICENSE = {
    bytes: approval.downloads.LICENSE.bytes,
    sha256: approval.downloads.LICENSE.sha256
  };
  provenance.files["MODEL_NOTICE.md"] = { ...approval.downloads["MODEL_NOTICE.md"] };
  delete provenance.files["MODEL_NOTICE.md"].url;
  return { expected, metadata, provenance };
}
test("happy current-attempt origin and pinned payload manifest", () => {
  const f = fixture();
  const origin = validateOrigin(f.metadata, f.expected);
  assert.equal(validateManifest(f.provenance, origin).length, 9);
});
for (const [label, change] of [
  ["wrong run", (f) => f.metadata.run.id++],
  ["PR", (f) => (f.metadata.run.event = "pull_request")],
  ["fork", (f) => (f.metadata.run.head_repository.full_name = "fork/repo")],
  ["cancelled", (f) => (f.metadata.run.conclusion = "cancelled")],
  ["stale attempt", (f) => f.metadata.jobs.jobs[0].run_attempt--],
  ["failed other architecture", (f) => (f.metadata.jobs.jobs[1].conclusion = "failure")],
  ["wrong path", (f) => (f.metadata.run.path += "@main")],
  ["expired", (f) => (f.metadata.artifact.expired = true)],
  ["wrong membership", (f) => f.metadata.artifacts.artifacts[0].id++],
  ["wrong SHA", (f) => (f.metadata.run.head_sha = "d".repeat(40))],
  ["unsafe ID", (f) => (f.metadata.artifact.id = "456/zip")],
  ["incomplete jobs", (f) => f.metadata.jobs.total_count++]
])
  test(`origin rejects ${label}`, () => {
    const f = fixture();
    change(f);
    assert.throws(() => validateOrigin(f.metadata, f.expected));
  });
for (const [label, change] of [
  ["unapproved model", (p) => (p.files["model.lpk"].sha256 = "d".repeat(64))],
  ["wrong model size", (p) => p.files["model.lpk"].bytes++],
  ["unknown file", (p) => (p.files.unreviewed = p.files.LICENSE)],
  [
    "path",
    (p) => {
      p.files["../LICENSE"] = p.files.LICENSE;
      delete p.files.LICENSE;
    }
  ],
  ["stale provenance", (p) => (p.runAttempt = "1")],
  ["unreviewed source", (p) => (p.sourceSha = "d".repeat(40))],
  ["wrong architecture", (p) => (p.target = "x86_64-apple-darwin")],
  ["oversized runtime", (p) => (p.files["lp-electron"].bytes = 16 * 1024 ** 2 + 1)],
  ["empty source", (p) => (p.files["predictor-source.tar"].bytes = 0)]
])
  test(`manifest rejects ${label}`, () => {
    const f = fixture();
    change(f.provenance);
    assert.throws(() => validateManifest(f.provenance, validateOrigin(f.metadata, f.expected)));
  });
test("rejects bad ZIP and API hash disagreement before provenance", () => {
  const f = fixture();
  const origin = validateOrigin(f.metadata, f.expected);
  assert.throws(() => validateArchive(Buffer.from("badzip"), origin));
  const zip = new Zip();
  zip.addFile("provenance.json", Buffer.from(JSON.stringify(f.provenance, null, 2) + "\n"));
  const bytes = zip.toBuffer();
  origin.artifact.size_in_bytes = bytes.length;
  origin.artifact.digest = `sha256:${sha(bytes)}`;
  assert.throws(() => validateArchive(bytes, origin));
  bytes[10] ^= 1;
  assert.throws(() => validateArchive(bytes, origin), /digest/);
});
const fixtureDirectory = process.env.MACOS_RUNTIME_FIXTURE_DIR;
test(
  "full ZIP staging happy fixture and adversarial archives",
  {
    skip: !fixtureDirectory && "set MACOS_RUNTIME_FIXTURE_DIR to verified base-ru-v1 model/docs"
  },
  (t) => {
    const f = fixture();
    const binary = Buffer.alloc(32);
    binary.writeUInt32LE(0xfeedfacf, 0);
    binary.writeUInt32LE(0x0100000c, 4);
    binary.writeUInt32LE(2, 12);
    const payload = Object.fromEntries(names.map((name) => [name, Buffer.from(`fixture ${name}`)]));
    payload["lp-electron"] = binary;
    const license = fs.existsSync(path.join(fixtureDirectory, "MODEL_LICENSE"))
      ? "MODEL_LICENSE"
      : "LICENSE";
    for (const [name, file] of [
      ["model.lpk", "model.lpk"],
      ["MODEL_LICENSE", license],
      ["MODEL_NOTICE.md", "MODEL_NOTICE.md"]
    ])
      payload[name] = fs.readFileSync(path.join(fixtureDirectory, file));
    f.provenance.files = Object.fromEntries(
      Object.entries(payload).map(([name, data]) => [
        name,
        { bytes: data.length, sha256: sha(data) }
      ])
    );
    const archive = (change = () => {}) => {
      const files = { ...payload };
      const provenance = structuredClone(f.provenance);
      change(files, provenance);
      const zip = new Zip();
      for (const [name, data] of Object.entries(files)) zip.addFile(name, data);
      zip.addFile("provenance.json", Buffer.from(JSON.stringify(provenance, null, 2) + "\n"));
      const bytes = zip.toBuffer();
      const metadata = structuredClone(f.metadata);
      metadata.artifact.size_in_bytes = bytes.length;
      metadata.artifact.digest = `sha256:${sha(bytes)}`;
      metadata.artifacts.artifacts = [structuredClone(metadata.artifact)];
      return { bytes, metadata };
    };
    const parent = fs.mkdtempSync(path.join(os.tmpdir(), "runtime-input-test-"));
    t.after(() => fs.rmSync(parent, { recursive: true, force: true }));
    const good = archive();
    const first = stageInput(good.metadata, good.bytes, f.expected, parent);
    const second = stageInput(good.metadata, good.bytes, f.expected, parent);
    assert.notEqual(
      first.directory,
      second.directory,
      "exclusive staging must never merge attempts"
    );
    const trusted = JSON.parse(fs.readFileSync(first.approvalPath));
    assert.deepEqual(Object.keys(trusted.downloads).sort(), [
      "LICENSE",
      "MODEL_NOTICE.md",
      "model.lpk"
    ]);
    assert.equal(trusted.binaries["darwin-arm64"], sha(binary));
    assert.equal(trusted.runtimeBytes, binary.length);
    assert(fs.statSync(first.runtimeFile).mode & 0o111);
    assert.equal(first.report.productionQualified, false);
    const cliArgs = [];
    for (const [name, value] of Object.entries(good.metadata)) {
      const file = path.join(parent, `${name}.json`);
      fs.writeFileSync(file, JSON.stringify(value));
      cliArgs.push(`--${name}`, file);
    }
    cliArgs.push(
      "--app-sha",
      f.expected.appSha,
      "--arch",
      "arm64",
      "--repository",
      f.expected.repository,
      "--run-id",
      "123",
      "--origin-only",
      "true"
    );
    const cli = spawnSync(
      process.execPath,
      [path.join(__dirname, "macos-runtime-input.cjs"), ...cliArgs],
      { encoding: "utf8" }
    );
    assert.equal(cli.status, 0, cli.stderr);
    assert.equal(cli.stdout.trim(), "456");
    const rejected = spawnSync(
      process.execPath,
      [path.join(__dirname, "macos-runtime-input.cjs"), "--run", "secret-marker"],
      { encoding: "utf8" }
    );
    assert.notEqual(rejected.status, 0);
    assert.doesNotMatch(rejected.stdout + rejected.stderr, /secret-marker/);
    const intel = archive((files, p) => {
      p.target = "x86_64-apple-darwin";
      files["lp-electron"] = Buffer.from(binary);
      files["lp-electron"].writeUInt32LE(0x01000007, 4);
      p.files["lp-electron"].sha256 = sha(files["lp-electron"]);
    });
    intel.metadata.artifact.name = "macos-predictor-x86_64-apple-darwin-123-2";
    intel.metadata.artifacts.artifacts = [structuredClone(intel.metadata.artifact)];
    const x64 = stageInput(intel.metadata, intel.bytes, { ...f.expected, arch: "x64" }, parent);
    assert.deepEqual(Object.keys(JSON.parse(fs.readFileSync(x64.approvalPath)).binaries), [
      "darwin-x64"
    ]);
    for (const [label, change] of [
      [
        "wrongarch",
        (files, p) => {
          files["lp-electron"] = Buffer.from(binary);
          files["lp-electron"].writeUInt32LE(0x01000007, 4);
          p.files["lp-electron"].sha256 = sha(files["lp-electron"]);
        }
      ],
      [
        "hash",
        (files) => {
          files.LICENSE = Buffer.alloc(payload.LICENSE.length, 7);
        }
      ],
      [
        "unknownfile",
        (files) => {
          files.unknown = files["toolchain.txt"];
          delete files["toolchain.txt"];
        }
      ],
      [
        "path",
        (files) => {
          files["x/toolchain.txt"] = files["toolchain.txt"];
          delete files["toolchain.txt"];
        }
      ],
      [
        "duplicate case",
        (files) => {
          files.license = files["toolchain.txt"];
          delete files["toolchain.txt"];
        }
      ],
      [
        "oversized provenance",
        (_, p) => {
          p.padding = "x".repeat(65536);
        }
      ],
      [
        "model digest",
        (files) => {
          files["model.lpk"] = Buffer.alloc(payload["model.lpk"].length);
        }
      ]
    ]) {
      const bad = archive(change);
      const before = fs.readdirSync(parent);
      assert.throws(() => stageInput(bad.metadata, bad.bytes, f.expected, parent), label);
      assert.deepEqual(
        fs.readdirSync(parent),
        before,
        "invalid input must not publish a trusted directory"
      );
    }
    const duplicate = new Zip(good.bytes);
    const text = duplicate.getEntry("provenance.json").getData().toString();
    duplicate.updateFile(
      "provenance.json",
      Buffer.from(text.replace('"files": {', '"runId": "123",\n  "files": {'))
    );
    const duplicateBytes = duplicate.toBuffer();
    const origin = validateOrigin(good.metadata, f.expected);
    origin.artifact.size_in_bytes = duplicateBytes.length;
    origin.artifact.digest = `sha256:${sha(duplicateBytes)}`;
    assert.throws(() => validateArchive(duplicateBytes, origin), /canonical/);
  }
);
