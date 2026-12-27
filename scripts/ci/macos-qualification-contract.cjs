// Qualification reads evidence, never upgrades or executes downloaded applications.
const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const frozen = require("./macos-bubble-baseline.cjs");
const {
  REPOSITORY,
  positiveId,
  MAC_HARDWARE_CHECKS,
  verifyHardwareChecks
} = require("./release-publication.cjs");
const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");
const hex = (value) => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
const arches = ["arm64", "x64"];
const scenarios = ["legacy", "bubble-off", "bubble-on"];
const HARDWARE_CHECKS = MAC_HARDWARE_CHECKS;
function keys(value, expected) {
  assert(value && typeof value === "object" && !Array.isArray(value));
  assert.deepEqual(
    Object.keys(value).sort(),
    [...expected].sort(),
    "exact evidence fields required"
  );
}
function parse(bytes, maximum) {
  assert(Buffer.isBuffer(bytes) && bytes.length > 0 && bytes.length <= maximum);
  return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
}
function id(value) {
  assert(positiveId(String(value)), "bounded canonical GitHub ID required");
  return String(value);
}
function same(value, expected) {
  for (const [key, wanted] of Object.entries(expected))
    assert.deepEqual(value[key], wanted, `Mac qualification mismatch: ${key}`);
}
function allTrue(value, required) {
  keys(value, required);
  assert(
    Object.values(value).every((flag) => flag === true),
    "every required check must PASS"
  );
}
function timestamp(value) {
  assert(typeof value === "string" && Number.isFinite(Date.parse(value)));
  return Date.parse(value);
}
async function validateUpgradeEvidence(input, expected) {
  const { reportBytes, originBytes, run, artifact, producingJobs, candidate } = input;
  assert(arches.includes(expected.arch) && scenarios.includes(expected.scenario));
  assert(/^[a-f0-9]{40}$/.test(expected.appSha));
  assert(/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(expected.version));
  const report = parse(reportBytes, 1024 ** 2);
  const origin = parse(originBytes, 64 * 1024);
  keys(origin, [
    "schema",
    "productionQualified",
    "hardwareQualified",
    "baselineVersion",
    "scenario",
    "baseline",
    "appSha",
    "version",
    "arch",
    "harnessSha",
    "runId",
    "runAttempt",
    "candidateRunId",
    "candidateAttempt",
    "candidateToolingSha",
    "candidateArtifactId",
    "digest",
    "provenanceSha256",
    "upgradeReportSha256"
  ]);
  same(origin, {
    schema: "linka-macos-upgrade-evidence-v2",
    productionQualified: false,
    hardwareQualified: false,
    ...expected,
    runId: id(run.id),
    harnessSha: run.head_sha,
    candidateRunId: candidate.runId,
    candidateAttempt: candidate.runAttempt,
    candidateToolingSha: candidate.toolingSha,
    candidateArtifactId: candidate.artifactId,
    digest: candidate.digest,
    provenanceSha256: sha(candidate.provenanceBytes),
    upgradeReportSha256: sha(reportBytes)
  });
  same(run, {
    head_branch: "main",
    path: ".github/workflows/macos-upgrade.yml",
    event: "workflow_dispatch",
    status: "completed",
    conclusion: "success"
  });
  assert.equal(run.repository?.full_name, REPOSITORY);
  assert.equal(run.head_repository?.full_name, REPOSITORY);
  assert(/^[a-f0-9]{40}$/.test(run.head_sha));
  assert(Number.isSafeInteger(run.run_attempt) && run.run_attempt > 0);
  assert(
    Number.isSafeInteger(origin.runAttempt) &&
      origin.runAttempt > 0 &&
      origin.runAttempt <= run.run_attempt,
    "original producing attempt required"
  );
  const { arch, scenario, version } = expected;
  const name = `upgrade-${scenario}-${arch}`;
  assert(Array.isArray(producingJobs) && producingJobs.length > 0 && producingJobs.length <= 1000);
  assert.equal(new Set(producingJobs.map((job) => id(job.id))).size, producingJobs.length);
  const matches = producingJobs.filter((job) => job.name === name);
  assert.equal(matches.length, 1, "one original producing job required");
  const [job] = matches;
  same(job, {
    run_attempt: origin.runAttempt,
    head_sha: run.head_sha,
    status: "completed",
    conclusion: "success"
  });
  assert.equal(id(job.run_id), id(run.id));
  id(job.runner_id);
  assert.deepEqual(
    job.labels,
    arch === "x64"
      ? ["macos-15-intel"]
      : job.labels?.[0] === "macos-26"
        ? ["macos-26"]
        : ["macos-15"],
    "only approved standard native runners qualify"
  );
  same(artifact, {
    name: `macos-upgrade-${scenario}-${arch}-${run.id}-${origin.runAttempt}`,
    expired: false
  });
  id(artifact.id);
  assert.equal(id(artifact.workflow_run?.id), id(run.id));
  assert.equal(artifact.workflow_run?.head_sha, run.head_sha);
  const created = timestamp(artifact.created_at);
  assert(
    timestamp(job.started_at) <= created && created <= timestamp(job.completed_at),
    "artifact must belong to the original producing job interval"
  );
  same(report, {
    schema: 1,
    status: "PASS",
    productionQualified: false,
    version,
    arch,
    scenario,
    phase: "complete",
    diagnostics: [],
    failure: null
  });
  const { newReport } = await import("./macos-upgrade-smoke.mjs");
  allTrue(report.tests, Object.keys(newReport(version, arch, scenario).tests));
  const provenance = parse(candidate.provenanceBytes, 64 * 1024);
  const files = provenance.files.filter(
    (file) => file.name === `linka.looks-${version}-mac-${arch}.zip`
  );
  assert.equal(files.length, 1);
  assert(hex(files[0].sha256));
  assert.deepEqual(report.candidate, {
    zipSha256: files[0].sha256,
    provenanceSha256: sha(candidate.provenanceBytes)
  });
  let baseline;
  if (scenario === "legacy") {
    const pin = require("./release-artifacts-mac-compat.cjs").pins.find(
      (p) => p.name === `linka.looks-3.3.1-mac-${arch}.zip`
    );
    baseline = { version: "3.3.1", zipSha256: pin.sha256 };
    assert.equal(report.bubble, null);
  } else {
    const pin = frozen.artifacts[arch];
    assert(hex(origin.baseline?.provenanceSha256));
    baseline = {
      version: frozen.version,
      appSha: frozen.appSha,
      toolingSha: frozen.toolingSha,
      runId: frozen.runId,
      runAttempt: frozen.runAttempt,
      artifactId: String(pin.id),
      digest: pin.digest,
      bytes: pin.bytes,
      zipSha256: pin.zip.sha256,
      provenanceSha256: origin.baseline.provenanceSha256
    };
    const bubble = report.bubble;
    for (const instance of [bubble?.beforeInstanceId, bubble?.afterInstanceId])
      assert(typeof instance === "string" && /^[a-f0-9-]{36}$/.test(instance));
    assert.notEqual(bubble.beforeInstanceId, bubble.afterInstanceId);
    keys(bubble.preferencesSha256, ["before", "afterHandoff", "afterClose"]);
    assert(hex(bubble.preferencesSha256.before));
    assert(
      Object.values(bubble.preferencesSha256).every(
        (hash) => hash === bubble.preferencesSha256.before
      )
    );
  }
  assert.deepEqual(origin.baseline, baseline);
  assert.equal(origin.baselineVersion, baseline.version);
  assert.deepEqual(report.fromTo, { from: baseline.version, to: version });
  assert.equal(report.digests.baselineZip, baseline.zipSha256);
  for (const key of [
    "candidateAsar",
    "installedAsar",
    "fixture",
    "media",
    "configBefore",
    "configAfter"
  ])
    assert(hex(report.digests[key]), `missing ${key} digest`);
  assert.equal(report.digests.candidateAsar, report.digests.installedAsar);
  keys(report.digests.calibration, ["before", "afterHandoff", "afterClose"]);
  const calibration = report.digests.calibration.before;
  keys(calibration, ["tobiifree-calibration.bin", "tobiifree-software-calibration.json"]);
  assert(Object.values(calibration).every(hex));
  assert.deepEqual(report.digests.calibration.afterHandoff, calibration);
  assert.deepEqual(report.digests.calibration.afterClose, calibration);
  return {
    ...expected,
    runId: id(run.id),
    currentAttempt: run.run_attempt,
    harnessSha: run.head_sha,
    producingAttempt: origin.runAttempt,
    producingJobId: id(job.id),
    artifactId: id(artifact.id),
    reportSha256: sha(reportBytes),
    originSha256: sha(originBytes),
    candidateRunId: candidate.runId,
    candidateAttempt: candidate.runAttempt,
    candidateToolingSha: candidate.toolingSha,
    candidateArtifactId: candidate.artifactId,
    candidateDigest: candidate.digest,
    candidateProvenanceSha256: sha(candidate.provenanceBytes),
    candidateZipSha256: files[0].sha256,
    candidateAsarSha256: report.digests.candidateAsar,
    requiredChecks: Object.keys(report.tests).sort()
  };
}
function validateMatrix(cells) {
  assert(Array.isArray(cells) && cells.length === 6, "six genuine upgrade cells required");
  const names = cells.map((cell) => `${cell.arch}/${cell.scenario}`).sort();
  assert.deepEqual(
    names,
    arches.flatMap((arch) => scenarios.map((scenario) => `${arch}/${scenario}`)).sort()
  );
  for (const cell of cells) {
    for (const key of [
      "appSha",
      "version",
      "runId",
      "currentAttempt",
      "harnessSha",
      "candidateRunId",
      "candidateAttempt",
      "candidateToolingSha"
    ])
      assert.equal(cell[key], cells[0][key], `mixed matrix ${key}`);
    const first = cells.find((other) => other.arch === cell.arch);
    for (const key of [
      "candidateArtifactId",
      "candidateDigest",
      "candidateProvenanceSha256",
      "candidateZipSha256",
      "candidateAsarSha256"
    ])
      assert.equal(cell[key], first[key], `mixed architecture payload ${key}`);
  }
  return [...cells].sort((a, b) =>
    `${a.arch}/${a.scenario}`.localeCompare(`${b.arch}/${b.scenario}`)
  );
}
function validateHardwareEvidence(receipt, candidatePair, expected) {
  keys(receipt, [
    "schema",
    "appSha",
    "version",
    "status",
    "device",
    "arch",
    "candidate",
    "checks",
    "evidence",
    ...(receipt?.status === "LIMITED_ACCEPTANCE" ? ["deferral"] : [])
  ]);
  same(receipt, {
    schema: "linka-macos-hardware-evidence-v1",
    ...expected,
    device: "ET5",
    arch: "arm64"
  });
  assert.deepEqual(
    receipt.candidate,
    candidatePair,
    "hardware must qualify the exact final native pair"
  );
  verifyHardwareChecks(receipt);
  assert(
    Array.isArray(receipt.evidence) && receipt.evidence.length > 0 && receipt.evidence.length <= 16
  );
  for (const file of receipt.evidence) {
    keys(file, ["name", "sha256"]);
    assert(
      typeof file.name === "string" && /^[A-Za-z0-9][A-Za-z0-9._-]{0,150}\.json$/.test(file.name)
    );
    assert(hex(file.sha256));
  }
  assert.equal(new Set(receipt.evidence.map((file) => file.name)).size, receipt.evidence.length);
  return receipt;
}
module.exports = {
  validateUpgradeEvidence,
  validateMatrix,
  validateHardwareEvidence,
  HARDWARE_CHECKS
};
