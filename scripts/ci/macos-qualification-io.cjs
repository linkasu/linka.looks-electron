// Read-only promotion boundary: downloaded applications remain opaque, unexecuted bytes.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { REPOSITORY, positiveId, digest, fileRecord } = require("./release-publication.cjs");
const { validateOrigin, stageInput } = require("./macos-candidate-input.cjs");
const { decodeArchive } = require("./candidate-io.cjs");
const { mergeMacMetadata, verifyMacMetadata } = require("./macos-artifacts.cjs");
const {
  validateUpgradeEvidence,
  validateMatrix,
  validateHardwareEvidence
} = require("./macos-qualification-contract.cjs");
const frozen = require("./macos-bubble-baseline.cjs");
const prefix = `/repos/${REPOSITORY}`;
const arches = ["arm64", "x64"];
const scenarios = ["legacy", "bubble-off", "bubble-on"];
const MiB = 1024 ** 2;
function id(value) {
  assert(positiveId(String(value)), "positive safe GitHub ID required");
  return String(value);
}
function select(value, fields) {
  return Object.fromEntries(fields.map((key) => [key, value[key]]));
}
function snapshot(value, kind) {
  if (kind === "run")
    return {
      ...select(value, [
        "id",
        "run_attempt",
        "head_sha",
        "head_branch",
        "status",
        "conclusion",
        "event",
        "path"
      ]),
      repository: select(value.repository || {}, ["id", "full_name"]),
      head_repository: select(value.head_repository || {}, ["id", "full_name"])
    };
  if (kind === "artifact")
    return {
      ...select(value, ["id", "name", "expired", "digest", "size_in_bytes", "created_at"]),
      workflow_run: select(value.workflow_run || {}, ["id", "head_sha"])
    };
  if (kind === "job")
    return select(value, [
      "id",
      "run_id",
      "run_attempt",
      "head_sha",
      "name",
      "status",
      "conclusion",
      "started_at",
      "completed_at",
      "runner_id",
      "labels"
    ]);
  return {
    total_count: value.total_count,
    [kind]: value[kind]
      .map((item) => snapshot(item, kind === "jobs" ? "job" : "artifact"))
      .sort((a, b) => String(a.id).localeCompare(String(b.id)))
  };
}
function upgradeFiles(bytes) {
  const limits = { "upgrade-report.json": MiB, "upgrade-origin.json": 64 * 1024 };
  assert(Buffer.isBuffer(bytes) && bytes.length >= 22 && bytes.length <= 2 * MiB);
  const end = bytes.length - 22;
  assert.equal(bytes.readUInt32LE(end), 0x06054b50, "canonical evidence ZIP required");
  assert.equal(bytes.readUInt16LE(end + 10), 2, "exactly two evidence files required");
  assert(bytes.readUInt32LE(end + 12) <= 2048, "bounded evidence directory required");
  assert.equal(bytes.readUInt32LE(end + 16) + bytes.readUInt32LE(end + 12), end);
  const entries = new (require("adm-zip"))(bytes).getEntries();
  assert.equal(entries.length, 2);
  // Inspect every declared expanded size before the shared decoder inflates any member.
  for (const entry of entries)
    assert(
      Object.hasOwn(limits, entry.entryName) &&
        !entry.isDirectory &&
        [0, 0x8000].includes((entry.attr >>> 16) & 0xf000) &&
        entry.header.size > 0 &&
        entry.header.size <= limits[entry.entryName] &&
        entry.header.commentLength === 0,
      "bounded regular evidence files required"
    );
  return Object.fromEntries(
    decodeArchive(
      bytes,
      entries.map((entry) => ({ name: entry.entryName, bytes: entry.header.size })),
      MiB + 64 * 1024
    ).map((entry) => [entry.name, entry.bytes])
  );
}
async function qualifyMac(params, io = {}) {
  const { candidateRunId, upgradeRunId, appSha, version, directory } = params;
  assert(
    positiveId(candidateRunId) && positiveId(upgradeRunId),
    "explicit positive run IDs required"
  );
  assert(typeof appSha === "string" && /^[a-f0-9]{40}$/.test(appSha));
  assert(typeof version === "string" && /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(version));
  const receipt = structuredClone(params.hardwareEvidence);
  validateHardwareEvidence(receipt, receipt?.candidate, { appSha, version });
  assert.equal(receipt.candidate.runId, candidateRunId);
  assert(Number.isSafeInteger(receipt.candidate.runAttempt) && receipt.candidate.runAttempt > 0);
  assert(
    typeof directory === "string" &&
      path.isAbsolute(directory) &&
      path.resolve(directory) === directory &&
      directory !== path.parse(directory).root,
    "exclusive absolute staging directory required"
  );
  assert.equal(
    fs.realpathSync(path.dirname(directory)),
    path.dirname(directory),
    "real staging parent required"
  );
  // Runtime import avoids the publication adapter's reverse dependency on this collector.
  const defaults = require("./release-publication-io.cjs");
  const read = io.request || defaults.request;
  const list = io.list || defaults.list;
  const snapshots = [];
  async function complete(endpoint, key) {
    let total;
    const items = await list(endpoint, key, async (page) => {
      const result = await read(page);
      assert(
        Number.isSafeInteger(result.total_count) &&
          result.total_count > 0 &&
          result.total_count <= 1000,
        "bounded positive listing total required"
      );
      if (total === undefined) total = result.total_count;
      assert.equal(result.total_count, total, "listing total changed during pagination");
      assert(Array.isArray(result[key]) && result[key].length <= 100);
      return result;
    });
    assert(Array.isArray(items) && items.length === total, "complete API listing required");
    assert.equal(new Set(items.map((item) => id(item.id))).size, total, "unique API IDs required");
    return { total_count: total, [key]: items };
  }
  async function tracked(endpoint, kind) {
    const load = () =>
      ["artifacts", "jobs"].includes(kind) ? complete(endpoint, kind) : read(endpoint);
    const value = await load();
    snapshots.push({ load, kind, value: structuredClone(snapshot(value, kind)) });
    return value;
  }
  async function trustedRun(runId, workflow) {
    const run = await tracked(`${prefix}/actions/runs/${runId}`, "run");
    assert.equal(id(run.id), runId);
    assert.equal(run.repository?.full_name, REPOSITORY);
    assert.equal(run.head_repository?.full_name, REPOSITORY);
    assert.equal(run.head_branch, "main");
    assert.equal(run.path, `.github/workflows/${workflow}.yml`);
    assert.equal(run.event, "workflow_dispatch");
    assert.equal(run.status, "completed");
    assert.equal(run.conclusion, "success");
    assert(typeof run.head_sha === "string" && /^[a-f0-9]{40}$/.test(run.head_sha));
    assert(Number.isSafeInteger(run.run_attempt) && run.run_attempt > 0);
    return run;
  }
  async function artifactMember(listing, listed) {
    const artifact = await tracked(`${prefix}/actions/artifacts/${id(listed.id)}`, "artifact");
    assert.deepEqual(artifact, listed, "individual artifact must exactly match listed membership");
    assert.equal(listing.artifacts.filter((a) => id(a.id) === id(artifact.id)).length, 1);
    return artifact;
  }
  async function candidateOrigin(runId, expectedApp, expectedVersion, attempt, pins) {
    const run = await trustedRun(runId, "macos-candidate");
    assert.equal(run.run_attempt, attempt, "selected candidate attempt changed");
    if (pins) assert.equal(run.head_sha, pins.toolingSha);
    const artifacts = await tracked(`${prefix}/actions/runs/${runId}/artifacts`, "artifacts");
    const jobs = await tracked(`${prefix}/actions/runs/${runId}/attempts/${attempt}/jobs`, "jobs");
    const origins = {};
    for (const arch of arches) {
      const matches = artifacts.artifacts.filter(
        (a) => a.name === `macos-candidate-${arch}-${runId}-${attempt}`
      );
      assert.equal(matches.length, 1, "one candidate artifact per native architecture required");
      const artifact = await artifactMember(artifacts, matches[0]);
      const expected = {
        repository: REPOSITORY,
        appSha: expectedApp,
        version: expectedVersion,
        toolingSha: run.head_sha,
        runId,
        arch
      };
      const origin = validateOrigin({ run, artifact, artifacts, jobs }, expected);
      if (pins) {
        assert.equal(id(artifact.id), String(pins.artifacts[arch].id));
        assert.equal(artifact.size_in_bytes, pins.artifacts[arch].bytes);
        assert.equal(artifact.digest, pins.artifacts[arch].digest);
      }
      origins[arch] = { origin, expected };
    }
    return { run, origins };
  }
  const upgrade = await trustedRun(upgradeRunId, "macos-upgrade");
  const candidate = await candidateOrigin(
    candidateRunId,
    appSha,
    version,
    receipt.candidate.runAttempt
  );
  await candidateOrigin(frozen.runId, frozen.appSha, frozen.version, frozen.runAttempt, frozen);
  const upgradeArtifacts = await tracked(
    `${prefix}/actions/runs/${upgradeRunId}/artifacts`,
    "artifacts"
  );
  const jobsByAttempt = new Map();
  async function producingJobs(attempt) {
    if (!jobsByAttempt.has(attempt))
      jobsByAttempt.set(
        attempt,
        await tracked(`${prefix}/actions/runs/${upgradeRunId}/attempts/${attempt}/jobs`, "jobs")
      );
    return jobsByAttempt.get(attempt).jobs;
  }
  await producingJobs(upgrade.run_attempt);
  const selected = [];
  for (const arch of arches)
    for (const scenario of scenarios) {
      const name = `macos-upgrade-${scenario}-${arch}-${upgradeRunId}-`;
      const matches = upgradeArtifacts.artifacts.filter((a) => {
        const attempt = a.name?.startsWith(name) ? a.name.slice(name.length) : "";
        return positiveId(attempt) && Number(attempt) <= upgrade.run_attempt;
      });
      assert(matches.length > 0, "all six upgrade cells required");
      assert.equal(
        new Set(matches.map((a) => a.name)).size,
        matches.length,
        "duplicate original cell attempt"
      );
      const latest = matches.reduce((a, b) =>
        Number(a.name.slice(name.length)) > Number(b.name.slice(name.length)) ? a : b
      );
      const artifact = await artifactMember(upgradeArtifacts, latest);
      assert.equal(artifact.expired, false);
      assert.equal(id(artifact.workflow_run?.id), upgradeRunId);
      assert.equal(artifact.workflow_run?.head_sha, upgrade.head_sha);
      assert(
        Number.isSafeInteger(artifact.size_in_bytes) &&
          artifact.size_in_bytes > 0 &&
          artifact.size_in_bytes <= 2 * MiB
      );
      assert(typeof artifact.digest === "string" && /^sha256:[a-f0-9]{64}$/.test(artifact.digest));
      const attempt = Number(artifact.name.slice(name.length));
      selected.push({ arch, scenario, artifact, jobs: await producingJobs(attempt) });
    }
  fs.mkdirSync(directory, { mode: 0o700 });
  const inputs = path.join(directory, "inputs");
  fs.mkdirSync(inputs, { mode: 0o700 });
  const staged = {};
  for (const arch of arches) {
    const { origin, expected } = candidate.origins[arch];
    const bytes = await read(`${prefix}/actions/artifacts/${id(origin.artifact.id)}/zip`, {
      binary: true,
      limit: origin.artifact.size_in_bytes
    });
    staged[arch] = stageInput(origin, bytes, expected, inputs);
    staged[arch].provenanceBytes = fs.readFileSync(
      path.join(staged[arch].directory, "candidate-provenance.json")
    );
  }
  const cells = [];
  for (const { arch, scenario, artifact, jobs } of selected) {
    const bytes = await read(`${prefix}/actions/artifacts/${id(artifact.id)}/zip`, {
      binary: true,
      limit: artifact.size_in_bytes
    });
    assert(Buffer.isBuffer(bytes) && bytes.length === artifact.size_in_bytes);
    assert.equal(`sha256:${digest(bytes)}`, artifact.digest, "upgrade API archive digest mismatch");
    const files = upgradeFiles(bytes);
    const cell = await validateUpgradeEvidence(
      {
        reportBytes: files["upgrade-report.json"],
        originBytes: files["upgrade-origin.json"],
        run: upgrade,
        artifact,
        producingJobs: jobs,
        candidate: {
          runId: candidateRunId,
          runAttempt: candidate.run.run_attempt,
          toolingSha: candidate.run.head_sha,
          artifactId: staged[arch].artifactId,
          digest: staged[arch].artifactDigest,
          provenanceBytes: staged[arch].provenanceBytes
        }
      },
      { appSha, version, arch, scenario }
    );
    cells.push({
      ...cell,
      apiArtifactSha256: artifact.digest.slice(7),
      apiArtifactBytes: bytes.length
    });
  }
  const matrix = validateMatrix(cells);
  const candidatePair = { runId: candidateRunId, runAttempt: candidate.run.run_attempt };
  for (const arch of arches) {
    const cell = matrix.find((item) => item.arch === arch);
    candidatePair[arch] = {
      artifactId: cell.candidateArtifactId,
      digest: cell.candidateDigest,
      zipSha256: cell.candidateZipSha256,
      ...(arch === "arm64" ? { candidateAsarSha256: cell.candidateAsarSha256 } : {})
    };
  }
  const hardware = validateHardwareEvidence(receipt, candidatePair, { appSha, version });
  const payload = path.join(directory, "payload");
  fs.mkdirSync(payload, { mode: 0o700 });
  for (const arch of arches) {
    for (const file of staged[arch].provenance.files)
      if (file.name !== "latest-mac.yml")
        fs.copyFileSync(
          path.join(staged[arch].directory, file.name),
          path.join(payload, file.name),
          fs.constants.COPYFILE_EXCL
        );
    fs.writeFileSync(
      path.join(payload, `provenance-macos-${arch}.json`),
      staged[arch].provenanceBytes,
      { flag: "wx", mode: 0o600 }
    );
  }
  mergeMacMetadata(staged.arm64.directory, staged.x64.directory, payload, version);
  verifyMacMetadata(payload, version, arches);
  for (const before of snapshots)
    assert.deepEqual(
      snapshot(await before.load(), before.kind),
      before.value,
      "Mac qualification API origin changed during collection"
    );
  const files = fs
    .readdirSync(payload)
    .sort()
    .map((name) => fileRecord(payload, name));
  const qualification = {
    schema: "linka-macos-qualification-v1",
    repository: REPOSITORY,
    appSha,
    version,
    candidatePair,
    upgrade: { runId: upgradeRunId, runAttempt: upgrade.run_attempt, harnessSha: upgrade.head_sha },
    cells: matrix,
    hardware,
    hardwareEvidenceSha256: digest(Buffer.from(JSON.stringify(receipt))),
    files
  };
  fs.writeFileSync(
    path.join(payload, "macos-qualification.json"),
    JSON.stringify(qualification, null, 2) + "\n",
    { flag: "wx", mode: 0o600 }
  );
  return {
    directory: payload,
    qualification,
    files: [...files, fileRecord(payload, "macos-qualification.json")]
  };
}
module.exports = { qualifyMac };
