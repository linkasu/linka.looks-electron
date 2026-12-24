// Offline candidate trust boundary: never unpacks application ZIPs or executes downloaded code.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { decodeArchive } = require("./candidate-io.cjs");
const { verifyMacMetadata } = require("./macos-artifacts.cjs");

const REPOSITORY = "linkasu/linka.looks-electron";
const WORKFLOW = ".github/workflows/macos-candidate.yml";
const RECEIPT = "candidate-provenance.json";
const MiB = 1024 ** 2;
const LIMIT = 1024 * MiB;
const JSON_LIMIT = 64 * 1024;
const digest = (data) => createHash("sha256").update(data).digest("hex");
const hex = (value) => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
function id(value) {
  assert(
    (typeof value === "string" || typeof value === "number") &&
      /^[1-9]\d{0,15}$/.test(String(value)) &&
      Number.isSafeInteger(Number(value)),
    "positive safe numeric ID required"
  );
  return String(value);
}
function expectations(expected) {
  assert.equal(expected.repository, REPOSITORY, "only own repository trusted");
  assert(
    typeof expected.appSha === "string" &&
      /^[a-f0-9]{40}$/.test(expected.appSha) &&
      typeof expected.toolingSha === "string" &&
      /^[a-f0-9]{40}$/.test(expected.toolingSha),
    "full app and tooling SHAs required"
  );
  assert(
    typeof expected.version === "string" &&
      /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(expected.version) &&
      expected.version !== "3.3.1",
    "stable new Mac version required"
  );
  assert(["arm64", "x64"].includes(expected.arch), "native architecture required");
  id(expected.runId);
  const stem = `linka.looks-${expected.version}-mac-${expected.arch}`;
  const limits = {
    [`${stem}.zip`]: 512 * MiB,
    [`${stem}.dmg`]: 512 * MiB,
    [`${stem}.dmg.blockmap`]: 16 * MiB,
    "latest-mac.yml": JSON_LIMIT,
    [`${stem}.zip.blockmap`]: 16 * MiB
  };
  assert(
    Object.keys(limits).every((name) => name.length <= 100),
    "bounded flat names required"
  );
  return limits;
}
function validateOrigin(metadata, expected) {
  expectations(expected);
  const { run, artifact, artifacts, jobs } = metadata;
  const runId = id(expected.runId);
  assert.equal(id(run.id), runId, "wrong candidate run");
  assert(Number.isSafeInteger(run.run_attempt) && run.run_attempt > 0, "current attempt required");
  assert.equal(run.status, "completed");
  assert.equal(run.conclusion, "success");
  assert.equal(run.repository?.full_name, REPOSITORY);
  assert.equal(run.head_repository?.full_name, REPOSITORY);
  assert.equal(run.event, "workflow_dispatch");
  assert.equal(run.head_branch, "main");
  assert.equal(run.path, WORKFLOW);
  assert.equal(run.head_sha, expected.toolingSha);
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
    const matches = jobs.jobs.filter((job) => job.name === `candidate-${arch}`);
    assert.equal(matches.length, 1, "one latest producing job per architecture required");
    const [job] = matches;
    assert.equal(id(job.run_id), runId);
    assert.equal(job.run_attempt, run.run_attempt, "stale producing attempt");
    assert.equal(job.head_sha, expected.toolingSha);
    assert.equal(job.status, "completed");
    assert.equal(job.conclusion, "success");
  }
  id(artifact.id);
  assert.equal(artifact.name, `macos-candidate-${expected.arch}-${runId}-${run.run_attempt}`);
  assert.equal(artifact.expired, false);
  assert.equal(id(artifact.workflow_run?.id), runId);
  assert.equal(artifact.workflow_run?.head_sha, expected.toolingSha);
  const members = artifacts.artifacts.filter((item) => String(item.id) === String(artifact.id));
  assert.equal(members.length, 1, "exact artifact membership required");
  assert.deepEqual(members[0], artifact);
  assert.equal(artifacts.artifacts.filter((item) => item.name === artifact.name).length, 1);
  assert(
    Number.isSafeInteger(artifact.size_in_bytes) &&
      artifact.size_in_bytes > 0 &&
      artifact.size_in_bytes <= LIMIT,
    "bounded candidate archive required"
  );
  assert(
    typeof artifact.digest === "string" && /^sha256:[a-f0-9]{64}$/.test(artifact.digest),
    "API artifact digest required"
  );
  // Keep the API snapshot so direct archive validation also rechecks origin before reading JSON.
  return { run, artifact, artifacts, jobs, arch: expected.arch };
}
function receiptFiles(provenance, origin, expected, descriptorBytes) {
  assert(provenance && typeof provenance === "object" && !Array.isArray(provenance));
  assert.deepEqual(
    Object.keys(provenance).sort(),
    [
      "appSha",
      "target",
      "runtimeRunId",
      "runtimeRunAttempt",
      "artifactId",
      "artifactDigest",
      "sourceSha",
      "runtimeSha256",
      "modelSha256",
      "productionQualified",
      "toolingSha",
      "candidateRunId",
      "candidateRunAttempt",
      "version",
      "files",
      "genuineUpgradeQualified",
      "hardwareQualified",
      "published"
    ].sort(),
    "exact candidate receipt schema required"
  );
  assert.equal(provenance.appSha, expected.appSha);
  assert.equal(provenance.toolingSha, origin.run.head_sha);
  assert.equal(provenance.candidateRunId, String(origin.run.id));
  assert.equal(provenance.candidateRunAttempt, String(origin.run.run_attempt));
  assert.equal(provenance.version, expected.version);
  assert.equal(provenance.target, `darwin-${expected.arch}`);
  for (const flag of [
    "productionQualified",
    "genuineUpgradeQualified",
    "hardwareQualified",
    "published"
  ])
    assert.equal(provenance[flag], false, "candidate is not a qualified or published release");
  id(provenance.runtimeRunId);
  id(provenance.artifactId);
  assert(
    Number.isSafeInteger(provenance.runtimeRunAttempt) && provenance.runtimeRunAttempt > 0,
    "positive runtime attempt required"
  );
  assert(
    typeof provenance.artifactDigest === "string" &&
      /^sha256:[a-f0-9]{64}$/.test(provenance.artifactDigest),
    "runtime artifact digest required"
  );
  assert.equal(provenance.sourceSha, "ec07b2cd49c1c2c684e6643f0dab75cf5895ebca");
  assert.equal(
    provenance.modelSha256,
    "b3e736c8b42f6b75f39c26076d13ac99a65e6d10ef43b92de13ac288953b430a"
  );
  assert(hex(provenance.runtimeSha256), "runtime hash required");
  const limits = expectations(expected);
  assert(Array.isArray(provenance.files) && [4, 5].includes(provenance.files.length));
  const names = new Set();
  let total = descriptorBytes;
  for (const file of provenance.files) {
    assert(file && typeof file === "object" && !Array.isArray(file));
    assert.deepEqual(Object.keys(file).sort(), ["bytes", "name", "sha256"]);
    assert(
      typeof file.name === "string" &&
        /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/.test(file.name) &&
        Object.hasOwn(limits, file.name) &&
        !names.has(file.name.toLowerCase()),
      "unexpected or duplicate candidate file"
    );
    names.add(file.name.toLowerCase());
    assert(
      Number.isSafeInteger(file.bytes) &&
        file.bytes > 0 &&
        file.bytes <= limits[file.name] &&
        hex(file.sha256),
      "invalid candidate file hash or size"
    );
    total += file.bytes;
    assert(total <= LIMIT, "expanded candidate archive exceeds bound");
  }
  for (const name of Object.keys(limits).slice(0, 4)) {
    assert(names.has(name), "missing mandatory candidate asset");
  }
  return provenance.files;
}
function validateArchive(bytes, origin, expected) {
  origin = validateOrigin(origin, expected);
  assert(Buffer.isBuffer(bytes), "archive Buffer required");
  assert.equal(bytes.length, origin.artifact.size_in_bytes, "API archive byte mismatch");
  assert.equal(`sha256:${digest(bytes)}`, origin.artifact.digest, "API archive digest mismatch");
  assert(bytes.length >= 22);
  const end = bytes.length - 22;
  assert.equal(bytes.readUInt32LE(end), 0x06054b50, "canonical ZIP required");
  assert.equal(bytes.readUInt16LE(end + 20), 0, "ZIP comments forbidden");
  assert.equal(bytes.readUInt16LE(end + 4), 0, "multi-disk ZIP forbidden");
  assert.equal(bytes.readUInt16LE(end + 6), 0, "multi-disk ZIP forbidden");
  const count = bytes.readUInt16LE(end + 10);
  assert([5, 6].includes(count), "five or six flat candidate members required");
  assert.equal(bytes.readUInt16LE(end + 8), count);
  const directorySize = bytes.readUInt32LE(end + 12);
  // Only a bounded flat CI file set is supported; retain the shared decoder's small non-ZIP64 limits.
  assert(directorySize <= count * 1024, "bounded central directory required");
  assert.equal(bytes.readUInt32LE(end + 16) + directorySize, end);
  const zip = new (require("adm-zip"))(bytes);
  const entries = zip.getEntries();
  assert.equal(entries.length, count);
  assert(
    entries.every((entry) => entry.header.commentLength === 0),
    "ZIP comments forbidden"
  );
  const descriptors = entries.filter((entry) => entry.entryName === RECEIPT);
  assert.equal(descriptors.length, 1, "one candidate receipt required");
  const [entry] = descriptors;
  assert(
    !entry.isDirectory &&
      [0, 0x8000].includes((entry.attr >>> 16) & 0xf000) &&
      entry.header.version < 45 &&
      !(entry.header.flags & 1) &&
      [0, 8].includes(entry.header.method) &&
      entry.header.size > 0 &&
      entry.header.size <= JSON_LIMIT &&
      entry.header.compressedSize > 0 &&
      entry.header.compressedSize <= JSON_LIMIT,
    "bounded regular unencrypted receipt required"
  );
  if (entry.header.method === 0) {
    assert.equal(entry.header.compressedSize, entry.header.size);
  }
  const data = entry.getData();
  assert.equal(data.length, entry.header.size);
  const text = new TextDecoder("utf-8", { fatal: true }).decode(data);
  const provenance = JSON.parse(text);
  assert(
    data.equals(Buffer.from(JSON.stringify(provenance, null, 2) + "\n")),
    "canonical receipt JSON required"
  );
  const files = receiptFiles(provenance, origin, expected, data.length);
  return {
    provenance,
    entries: decodeArchive(
      bytes,
      [...files, { name: RECEIPT, bytes: data.length, sha256: digest(data) }],
      LIMIT
    )
  };
}
function stageInput(metadata, bytes, expected, parent) {
  const origin = validateOrigin(metadata, expected);
  const verified = validateArchive(bytes, origin, expected);
  assert(typeof parent === "string" && path.isAbsolute(parent), "absolute staging parent required");
  assert(fs.lstatSync(parent).isDirectory(), "existing regular staging parent required");
  assert.equal(fs.realpathSync(parent), path.resolve(parent), "real staging parent required");
  const directory = fs.mkdtempSync(path.join(parent, "macos-candidate-"));
  try {
    for (const entry of verified.entries) {
      fs.writeFileSync(path.join(directory, entry.name), entry.bytes, { flag: "wx", mode: 0o600 });
    }
    verifyMacMetadata(directory, expected.version, [expected.arch]);
    return {
      directory,
      provenance: verified.provenance,
      artifactId: String(origin.artifact.id),
      artifactDigest: origin.artifact.digest
    };
  } catch (error) {
    fs.rmSync(directory, { recursive: true, force: true });
    throw error;
  }
}
function readRegular(file, maximum) {
  assert(typeof file === "string" && path.isAbsolute(file), "absolute input file required");
  const stat = fs.lstatSync(file);
  assert(stat.isFile() && stat.size > 0 && stat.size <= maximum, "bounded regular input required");
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  try {
    const opened = fs.fstatSync(fd);
    assert(opened.isFile() && opened.ino === stat.ino && opened.dev === stat.dev);
    assert.equal(opened.size, stat.size, "input changed while opening");
    const data = Buffer.allocUnsafe(stat.size);
    let offset = 0;
    while (offset < data.length) {
      const count = fs.readSync(fd, data, offset, data.length - offset, offset);
      assert(count > 0, "truncated input file");
      offset += count;
    }
    assert.equal(fs.fstatSync(fd).size, data.length, "input changed while reading");
    return data;
  } finally {
    fs.closeSync(fd);
  }
}
function main(args) {
  const required = [
    "--run",
    "--artifact",
    "--artifacts",
    "--jobs",
    "--app-sha",
    "--tooling-sha",
    "--version",
    "--arch",
    "--repository",
    "--run-id"
  ];
  const allowed = [...required, "--zip", "--output-parent", "--origin-only"];
  const options = {};
  assert(args.length % 2 === 0, "explicit argument pairs required");
  for (let i = 0; i < args.length; i += 2) {
    assert(
      allowed.includes(args[i]) && args[i + 1] && !Object.hasOwn(options, args[i]),
      "explicit unique arguments required"
    );
    options[args[i]] = args[i + 1];
  }
  assert(
    required.every((key) => Object.hasOwn(options, key)),
    "all expectation inputs required"
  );
  const originOnly = Object.hasOwn(options, "--origin-only");
  if (originOnly) {
    assert.equal(options["--origin-only"], "true");
    assert(!Object.hasOwn(options, "--zip") && !Object.hasOwn(options, "--output-parent"));
  } else {
    assert(Object.hasOwn(options, "--zip") && Object.hasOwn(options, "--output-parent"));
  }
  const metadata = {};
  for (const key of ["run", "artifact", "artifacts", "jobs"]) {
    metadata[key] = JSON.parse(
      new TextDecoder("utf-8", { fatal: true }).decode(readRegular(options[`--${key}`], 16 * MiB))
    );
  }
  const expected = {
    repository: options["--repository"],
    runId: options["--run-id"],
    toolingSha: options["--tooling-sha"],
    appSha: options["--app-sha"],
    version: options["--version"],
    arch: options["--arch"]
  };
  const origin = validateOrigin(metadata, expected);
  if (originOnly) {
    console.log(String(origin.artifact.id));
    return;
  }
  const bytes = readRegular(options["--zip"], origin.artifact.size_in_bytes);
  assert.equal(bytes.length, origin.artifact.size_in_bytes);
  console.log(stageInput(metadata, bytes, expected, options["--output-parent"]).directory);
}
module.exports = { validateOrigin, validateArchive, stageInput };
if (require.main === module) {
  try {
    main(process.argv.slice(2));
  } catch {
    console.error("Candidate input BLOCKED: invalid origin, archive, receipt or Mac metadata.");
    process.exitCode = 1;
  }
}
