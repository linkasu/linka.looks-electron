// Offline trust boundary: no downloaded code is executed and no credentials enter the report.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { decodeArchive } = require("./candidate-io.cjs");
const { architecture } = require("./verify-predictor-resources.cjs");
const pinned = require("../../build/predictor-approval.json");
const REPOSITORY = "linkasu/linka.looks-electron";
const WORKFLOW = ".github/workflows/macos-predictor-runtime.yml";
const SOURCE = "ec07b2cd49c1c2c684e6643f0dab75cf5895ebca";
const MiB = 1024 ** 2;
const LIMIT = 256 * MiB;
const limits = {
  LICENSE: MiB,
  MODEL_LICENSE: MiB,
  "MODEL_NOTICE.md": MiB,
  "dylibs.txt": MiB,
  "lp-electron": 16 * MiB,
  "model.lpk": 128 * MiB,
  "predictor-source.tar": 64 * MiB,
  "smoke.tap": MiB,
  "toolchain.txt": MiB
};
const digest = (data) => createHash("sha256").update(data).digest("hex");
function id(value) {
  assert(
    /^(?:[1-9]\d{0,15})$/.test(String(value)) && Number.isSafeInteger(Number(value)),
    "positive safe numeric ID required"
  );
  return String(value);
}
function validateOrigin(metadata, expected) {
  assert.equal(expected.repository, REPOSITORY, "only own repository trusted");
  assert(/^[a-f0-9]{40}$/.test(expected.appSha), "full app SHA required");
  assert(["arm64", "x64"].includes(expected.arch), "native architecture required");
  const runId = id(expected.runId);
  const { run, artifact, artifacts, jobs } = metadata;
  assert.equal(id(run.id), runId, "wrong runtime run");
  assert(Number.isSafeInteger(run.run_attempt) && run.run_attempt > 0, "current attempt required");
  assert.equal(run.status, "completed");
  assert.equal(run.conclusion, "success");
  assert.equal(run.repository?.full_name, REPOSITORY);
  assert.equal(run.head_repository?.full_name, REPOSITORY);
  assert.equal(run.head_branch, "main");
  assert.equal(run.event, "workflow_dispatch");
  assert.equal(run.path, WORKFLOW);
  assert.equal(run.head_sha, expected.appSha);
  for (const [listing, key] of [
    [artifacts, "artifacts"],
    [jobs, "jobs"]
  ]) {
    assert(
      Array.isArray(listing?.[key]) &&
        Number.isSafeInteger(listing.total_count) &&
        listing.total_count > 0 &&
        listing.total_count <= 1000 &&
        listing[key].length === listing.total_count,
      `complete bounded ${key} listing required`
    );
    assert.equal(new Set(listing[key].map((item) => id(item.id))).size, listing.total_count);
  }
  for (const arch of ["arm64", "x64"]) {
    const matches = jobs.jobs.filter((job) => job.name === `runtime-${arch}`);
    assert.equal(matches.length, 1, "one latest producing job per architecture required");
    const [job] = matches;
    assert.equal(id(job.run_id), runId);
    assert.equal(job.run_attempt, run.run_attempt, "stale producing attempt");
    assert.equal(job.head_sha, expected.appSha);
    assert.equal(job.status, "completed");
    assert.equal(job.conclusion, "success");
  }
  const target = expected.arch === "arm64" ? "aarch64-apple-darwin" : "x86_64-apple-darwin";
  assert.equal(artifact.name, `macos-predictor-${target}-${runId}-${run.run_attempt}`);
  assert.equal(artifact.expired, false);
  assert.equal(id(artifact.workflow_run?.id), runId);
  assert.equal(artifact.workflow_run?.head_sha, expected.appSha);
  id(artifact.id);
  const members = artifacts.artifacts.filter((item) => String(item.id) === String(artifact.id));
  assert.equal(members.length, 1, "exact artifact membership required");
  assert.deepEqual(members[0], artifact);
  assert.equal(artifacts.artifacts.filter((item) => item.name === artifact.name).length, 1);
  assert(
    Number.isSafeInteger(artifact.size_in_bytes) &&
      artifact.size_in_bytes > 0 &&
      artifact.size_in_bytes <= LIMIT,
    "bounded artifact ZIP required"
  );
  assert(/^sha256:[a-f0-9]{64}$/.test(artifact.digest), "API digest required");
  return { run, artifact, target, arch: expected.arch };
}
function validateManifest(provenance, origin) {
  const { run, target } = origin;
  assert.equal(provenance.sourceRepository, "https://github.com/linkasu/linka.predictor-rust");
  assert.equal(provenance.sourceSha, SOURCE);
  assert.equal(provenance.target, target);
  assert.equal(provenance.workflowSha, run.head_sha);
  assert.equal(provenance.workflowRef, `${REPOSITORY}/${WORKFLOW}@refs/heads/main`);
  assert.equal(provenance.runId, String(run.id));
  assert.equal(provenance.runAttempt, String(run.run_attempt));
  assert.equal(provenance.modelRelease, "base-ru-v1");
  assert.equal(provenance.productionApproved, false);
  assert.deepEqual(Object.keys(provenance.files ?? {}).sort(), Object.keys(limits).sort());
  const files = Object.entries(limits).map(([name, maximum]) => {
    const entry = provenance.files[name];
    assert.deepEqual(Object.keys(entry).sort(), ["bytes", "sha256"]);
    assert(
      Number.isSafeInteger(entry.bytes) &&
        entry.bytes > 0 &&
        entry.bytes <= maximum &&
        typeof entry.sha256 === "string" &&
        /^[a-f0-9]{64}$/.test(entry.sha256),
      `invalid payload entry: ${name}`
    );
    return { name, ...entry };
  });
  assert.equal(pinned.releaseTag, "base-ru-v1");
  assert.equal(
    pinned.modelSha256,
    "b3e736c8b42f6b75f39c26076d13ac99a65e6d10ef43b92de13ac288953b430a"
  );
  for (const [name, approved] of [
    ["model.lpk", "model.lpk"],
    ["MODEL_LICENSE", "LICENSE"],
    ["MODEL_NOTICE.md", "MODEL_NOTICE.md"]
  ]) {
    assert.equal(provenance.files[name].sha256, pinned.downloads[approved].sha256);
    assert.equal(provenance.files[name].bytes, pinned.downloads[approved].bytes);
  }
  assert.equal(provenance.files["model.lpk"].bytes, 13330710);
  return files;
}
function validateArchive(bytes, origin) {
  assert(Buffer.isBuffer(bytes));
  assert.equal(bytes.length, origin.artifact.size_in_bytes, "API archive byte mismatch");
  assert.equal(`sha256:${digest(bytes)}`, origin.artifact.digest, "API archive digest mismatch");
  // Bound directory parsing too, before asking adm-zip to locate the small descriptor.
  assert(bytes.length >= 22);
  const end = bytes.length - 22;
  assert.equal(bytes.readUInt32LE(end), 0x06054b50, "canonical ZIP required");
  assert.equal(bytes.readUInt16LE(end + 20), 0);
  assert.equal(bytes.readUInt16LE(end + 8), 10);
  assert.equal(bytes.readUInt16LE(end + 10), 10);
  const directorySize = bytes.readUInt32LE(end + 12);
  assert(directorySize <= 10 * 1024);
  assert.equal(bytes.readUInt32LE(end + 16) + directorySize, end);
  // Read only the bounded provenance member; the shared decoder checks every header before payload inflation.
  const zip = new (require("adm-zip"))(bytes);
  const descriptors = zip.getEntries().filter((entry) => entry.entryName === "provenance.json");
  assert.equal(descriptors.length, 1, "one provenance required");
  const [entry] = descriptors;
  assert(
    !entry.isDirectory &&
      entry.header.size > 0 &&
      entry.header.size <= 64 * 1024 &&
      entry.header.compressedSize > 0 &&
      entry.header.compressedSize <= 64 * 1024 &&
      !(entry.header.flags & 1) &&
      [0, 8].includes(entry.header.method),
    "bounded provenance required"
  );
  const data = entry.getData();
  assert.equal(data.length, entry.header.size);
  const text = new TextDecoder("utf-8", { fatal: true }).decode(data);
  const provenance = JSON.parse(text);
  // The producer uses this exact serialization; also reject duplicate JSON keys.
  assert.equal(text, JSON.stringify(provenance, null, 2) + "\n", "canonical provenance required");
  const files = validateManifest(provenance, origin);
  return {
    provenance,
    entries: decodeArchive(
      bytes,
      [...files, { name: "provenance.json", bytes: data.length, sha256: digest(data) }],
      LIMIT
    )
  };
}
function stageInput(metadata, bytes, expected, parent) {
  const origin = validateOrigin(metadata, expected);
  const verified = validateArchive(bytes, origin);
  const runtime = verified.entries.find((entry) => entry.name === "lp-electron").bytes;
  // The existing static Mach-O checker accepts paths, not buffers. Never execute this probe.
  const probe = fs.mkdtempSync(path.join(os.tmpdir(), "linka-runtime-probe-"));
  try {
    const file = path.join(probe, "runtime");
    fs.writeFileSync(file, runtime, { flag: "wx", mode: 0o600 });
    architecture(file, "darwin", expected.arch);
  } finally {
    fs.rmSync(probe, { recursive: true, force: true });
  }
  const directory = fs.mkdtempSync(path.join(parent, "macos-runtime-"));
  const target = `darwin-${expected.arch}`;
  const approval = {
    releaseTag: pinned.releaseTag,
    modelSha256: pinned.modelSha256,
    binaries: { [target]: digest(runtime) },
    runtimeBytes: runtime.length,
    downloads: Object.fromEntries(
      ["model.lpk", "LICENSE", "MODEL_NOTICE.md"].map((name) => [name, pinned.downloads[name]])
    )
  };
  for (const entry of verified.entries)
    fs.writeFileSync(path.join(directory, entry.name), entry.bytes, {
      flag: "wx",
      mode: entry.name === "lp-electron" ? 0o755 : 0o600
    });
  const approvalPath = path.join(directory, "trusted-approval.json");
  fs.writeFileSync(approvalPath, JSON.stringify(approval, null, 2) + "\n", {
    flag: "wx",
    mode: 0o600
  });
  const report = {
    appSha: expected.appSha,
    target,
    runtimeRunId: String(origin.run.id),
    runtimeRunAttempt: origin.run.run_attempt,
    artifactId: String(origin.artifact.id),
    artifactDigest: origin.artifact.digest,
    sourceSha: SOURCE,
    runtimeSha256: digest(runtime),
    modelSha256: pinned.modelSha256,
    productionQualified: false
  };
  fs.writeFileSync(
    path.join(directory, "verified-origin.json"),
    JSON.stringify(report, null, 2) + "\n",
    { flag: "wx" }
  );
  return { directory, approvalPath, runtimeFile: path.join(directory, "lp-electron"), report };
}
function main(args) {
  const options = {};
  const keys = [
    "--run",
    "--artifact",
    "--artifacts",
    "--jobs",
    "--zip",
    "--app-sha",
    "--arch",
    "--repository",
    "--run-id",
    "--output-parent",
    "--origin-only"
  ];
  for (let i = 0; i < args.length; i += 2) {
    assert(
      keys.includes(args[i]) && args[i + 1] && !Object.hasOwn(options, args[i]),
      "explicit unique arguments required"
    );
    options[args[i]] = args[i + 1];
  }
  const read = (key) => {
    const file = options[key];
    assert(path.isAbsolute(file), "absolute metadata file required");
    const stat = fs.lstatSync(file);
    assert(stat.isFile() && stat.size > 0 && stat.size <= 16 * MiB, "bounded metadata required");
    return JSON.parse(fs.readFileSync(file, "utf8"));
  };
  const metadata = {
    run: read("--run"),
    artifact: read("--artifact"),
    artifacts: read("--artifacts"),
    jobs: read("--jobs")
  };
  const expected = {
    appSha: options["--app-sha"],
    arch: options["--arch"],
    repository: options["--repository"],
    runId: options["--run-id"]
  };
  const origin = validateOrigin(metadata, expected);
  if (options["--origin-only"]) {
    assert.equal(options["--origin-only"], "true");
    assert.equal(options["--zip"], undefined);
    console.log(id(origin.artifact.id));
    return;
  }
  const file = options["--zip"];
  assert(
    path.isAbsolute(file) && path.isAbsolute(options["--output-parent"]),
    "absolute ZIP and output parent required"
  );
  const stat = fs.lstatSync(file);
  assert(stat.isFile() && stat.size === origin.artifact.size_in_bytes && stat.size <= LIMIT);
  const staged = stageInput(metadata, fs.readFileSync(file), expected, options["--output-parent"]);
  // Runner-local paths only, no API bodies, URLs or credentials.
  console.log(staged.directory);
}
module.exports = { validateOrigin, validateManifest, validateArchive, stageInput };
if (require.main === module) {
  try {
    main(process.argv.slice(2));
  } catch {
    console.error(
      "Runtime input BLOCKED: origin, attempt, archive, pinned payload or architecture invalid."
    );
    process.exitCode = 1;
  }
}
