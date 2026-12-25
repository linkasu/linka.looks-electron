const assert = require("node:assert/strict");
const { test } = require("node:test");
const fs = require("node:fs");
const path = require("node:path");
const { createHash } = require("node:crypto");
const frozen = require("./macos-bubble-baseline.cjs");
const {
  validateUpgradeEvidence,
  validateHardwareEvidence,
  validateMatrix,
  HARDWARE_CHECKS
} = require("./macos-qualification-contract.cjs");
const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");
const encode = (value) => Buffer.from(JSON.stringify(value));

test("reviewed final-byte hardware receipt preserves the owner's monitor deferral", () => {
  const receipt = JSON.parse(
    fs.readFileSync(path.join(__dirname, "../../docs/release-evidence/macos-4.5.1-hardware.json"))
  );
  const expected = { appSha: "b8c174e52244b138ecc731e0688aaa8778fa05dd", version: "4.5.1" };
  validateHardwareEvidence(receipt, receipt.candidate, expected);
  assert.equal(receipt.candidate.runId, "51719909071");
  assert.equal(receipt.candidate.runAttempt, 3);
  assert.equal(receipt.status, "LIMITED_ACCEPTANCE");
  assert.equal(receipt.checks.primaryDisplayChanged, "NOT_TESTED");
  assert.equal(receipt.checks.primaryDisplayRestored, "NOT_TESTED");
});

async function fixture(arch = "arm64", scenario = "bubble-on", attempt = 1) {
  const { newReport } = await import("./macos-upgrade-smoke.mjs");
  const expected = { appSha: "a".repeat(40), version: "4.5.1", arch, scenario };
  const candidate = {
    runId: "20",
    runAttempt: 3,
    toolingSha: "b".repeat(40),
    artifactId: arch === "arm64" ? "21" : "22",
    digest: "sha256:" + "c".repeat(64),
    provenanceBytes: encode({
      files: [{ name: `linka.looks-4.5.1-mac-${arch}.zip`, sha256: "d".repeat(64) }]
    })
  };
  const report = newReport(expected.version, arch, scenario);
  Object.assign(report, { status: "PASS", phase: "complete" });
  for (const key of Object.keys(report.tests)) report.tests[key] = true;
  report.candidate = {
    zipSha256: "d".repeat(64),
    provenanceSha256: sha(candidate.provenanceBytes)
  };
  for (const key of [
    "candidateAsar",
    "installedAsar",
    "fixture",
    "media",
    "configBefore",
    "configAfter"
  ])
    report.digests[key] = "e".repeat(64);
  const calibration = {
    "tobiifree-calibration.bin": "e".repeat(64),
    "tobiifree-software-calibration.json": "f".repeat(64)
  };
  report.digests.calibration = {
    before: calibration,
    afterHandoff: calibration,
    afterClose: calibration
  };
  let baseline;
  if (scenario === "legacy") {
    const pin = require("./release-artifacts-mac-compat.cjs").pins.find((p) =>
      p.name.endsWith(`-${arch}.zip`)
    );
    baseline = { version: "3.3.1", zipSha256: pin.sha256 };
  } else {
    const pin = frozen.artifacts[arch];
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
      provenanceSha256: "f".repeat(64)
    };
    report.bubble.beforeInstanceId = "11111111-1111-4111-8111-111111111111";
    report.bubble.afterInstanceId = "22222222-2222-4222-8222-222222222222";
    for (const key of Object.keys(report.bubble.preferencesSha256))
      report.bubble.preferencesSha256[key] = "f".repeat(64);
  }
  report.digests.baselineZip = baseline.zipSha256;
  const origin = {
    schema: "linka-macos-upgrade-evidence-v2",
    productionQualified: false,
    hardwareQualified: false,
    baselineVersion: baseline.version,
    scenario,
    baseline,
    appSha: expected.appSha,
    version: expected.version,
    arch,
    harnessSha: "1".repeat(40),
    runId: "10",
    runAttempt: attempt,
    candidateRunId: candidate.runId,
    candidateAttempt: candidate.runAttempt,
    candidateToolingSha: candidate.toolingSha,
    candidateArtifactId: candidate.artifactId,
    digest: candidate.digest,
    provenanceSha256: report.candidate.provenanceSha256
  };
  const run = {
    id: 10,
    run_attempt: 2,
    head_sha: origin.harnessSha,
    head_branch: "main",
    repository: { full_name: "linkasu/linka.looks-electron" },
    head_repository: { full_name: "linkasu/linka.looks-electron" },
    path: ".github/workflows/macos-upgrade.yml",
    event: "workflow_dispatch",
    status: "completed",
    conclusion: "success"
  };
  const job = {
    id: 30,
    run_id: 10,
    run_attempt: attempt,
    head_sha: run.head_sha,
    name: `upgrade-${scenario}-${arch}`,
    status: "completed",
    conclusion: "success",
    runner_id: 100,
    labels: [arch === "arm64" ? "macos-15" : "macos-15-intel"],
    started_at: "2026-12-25T10:00:00Z",
    completed_at: "2026-12-25T10:05:00Z"
  };
  const artifact = {
    id: 40,
    name: `macos-upgrade-${scenario}-${arch}-10-${attempt}`,
    expired: false,
    workflow_run: { id: 10, head_sha: run.head_sha },
    created_at: "2026-12-25T10:04:00Z"
  };
  const input = { run, artifact, producingJobs: [job], candidate };
  const seal = () => {
    input.reportBytes = encode(report);
    origin.upgradeReportSha256 = sha(input.reportBytes);
    input.originBytes = encode(origin);
    return input;
  };
  return { expected, input, report, origin, job, candidate, seal };
}

test("six native scenarios retain original producing attempts and require every flag", async () => {
  const cells = [];
  for (const arch of ["arm64", "x64"])
    for (const scenario of ["legacy", "bubble-off", "bubble-on"]) {
      const f = await fixture(arch, scenario);
      const cell = await validateUpgradeEvidence(f.seal(), f.expected);
      assert.equal(cell.producingAttempt, 1);
      assert.equal(cell.currentAttempt, 2);
      cells.push(cell);
    }
  assert.equal(validateMatrix(cells).length, 6);
  for (const mutate of [
    (x) => x.pop(),
    (x) => {
      x[5] = x[0];
    },
    (x) => {
      x[5].candidateAttempt++;
    },
    (x) => {
      x[5].runId = "11";
    },
    (x) => {
      x[0].candidateAsarSha256 = "0".repeat(64);
    }
  ]) {
    const copy = structuredClone(cells);
    mutate(copy);
    assert.throws(() => validateMatrix(copy));
  }
});

test("untrusted reports cannot supply their own checks, source, candidate or original producer", async () => {
  for (const mutate of [
    (f) => {
      f.origin.appSha = "0".repeat(40);
    },
    (f) => {
      f.report.version = "4.5.0";
    },
    (f) => {
      f.origin.arch = "x64";
    },
    (f) => {
      f.report.scenario = "unknown";
    },
    (f) => {
      delete f.report.tests.bubbleStoppedBeforeReplacement;
    },
    (f) => {
      f.report.tests.extra = true;
    },
    (f) => {
      f.report.tests.cleanup = false;
    },
    (f) => {
      f.origin.candidateAttempt = 2;
    },
    (f) => {
      f.job.run_attempt = 2;
    },
    (f) => {
      f.job.conclusion = "failure";
    },
    (f) => {
      f.job.runner_id = 0;
    },
    (f) => {
      f.job.labels = ["macos-15-large"];
    },
    (f) => {
      f.input.artifact.created_at = "2026-12-25T10:06:00Z";
    },
    (f) => {
      f.input.run.conclusion = "failure";
    },
    (f) => {
      f.origin.baseline.zipSha256 = "0".repeat(64);
    },
    (f) => {
      f.report.digests.installedAsar = "0".repeat(64);
    },
    (f) => {
      f.report.digests.calibration.afterClose = {};
    },
    (f) => {
      f.report.bubble.preferencesSha256.afterClose = "0".repeat(64);
    },
    (f) => {
      f.report.bubble.afterInstanceId = f.report.bubble.beforeInstanceId;
    }
  ]) {
    const f = await fixture();
    mutate(f);
    await assert.rejects(() => validateUpgradeEvidence(f.seal(), f.expected));
  }
  const f = await fixture();
  const input = f.seal();
  input.reportBytes = Buffer.concat([input.reportBytes, Buffer.from(" ")]);
  await assert.rejects(() => validateUpgradeEvidence(input, f.expected));
});

test("reviewed hardware attestation binds final bytes and cannot treat cancelled display checks as PASS", () => {
  const expected = { appSha: "a".repeat(40), version: "4.5.1" };
  const pair = {
    runId: "20",
    runAttempt: 3,
    arm64: {
      artifactId: "21",
      digest: "sha256:" + "c".repeat(64),
      zipSha256: "d".repeat(64),
      candidateAsarSha256: "e".repeat(64)
    },
    x64: { artifactId: "22", digest: "sha256:" + "f".repeat(64), zipSha256: "0".repeat(64) }
  };
  const receipt = {
    schema: "linka-macos-hardware-evidence-v1",
    ...expected,
    status: "PASS",
    device: "ET5",
    arch: "arm64",
    candidate: pair,
    checks: Object.fromEntries(HARDWARE_CHECKS.map((key) => [key, true])),
    evidence: [{ name: "manual-report.json", sha256: "1".repeat(64) }]
  };
  assert.equal(validateHardwareEvidence(receipt, pair, expected).status, "PASS");
  for (const mutate of [
    (r) => {
      r.status = "CANCELLED";
    },
    (r) => {
      delete r.checks.primaryDisplayChanged;
    },
    (r) => {
      r.checks.primaryDisplayRestored = false;
    },
    (r) => {
      r.candidate.runAttempt = 2;
    },
    (r) => {
      r.candidate.arm64.zipSha256 = "0".repeat(64);
    },
    (r) => {
      r.evidence[0].name = "/Users/private/document.json";
    }
  ]) {
    const copy = structuredClone(receipt);
    mutate(copy);
    assert.throws(() => validateHardwareEvidence(copy, pair, expected));
  }
  const limited = structuredClone(receipt);
  limited.status = "LIMITED_ACCEPTANCE";
  limited.checks.primaryDisplayChanged = "NOT_TESTED";
  limited.checks.primaryDisplayRestored = "NOT_TESTED";
  limited.deferral = {
    checks: ["primaryDisplayChanged", "primaryDisplayRestored"],
    approvedBy: "release-owner",
    recordedAt: "2026-12-25T13:00:00.000Z",
    disclosure: require("./release-publication.cjs").MAC_HARDWARE_LIMITATION
  };
  assert.equal(validateHardwareEvidence(limited, pair, expected).status, "LIMITED_ACCEPTANCE");
  for (const mutate of [
    (r) => {
      delete r.deferral;
    },
    (r) => {
      r.checks.signatureUnchanged = "NOT_TESTED";
    },
    (r) => {
      r.deferral.approvedBy = "automatic-ci";
    },
    (r) => {
      r.deferral.checks = ["signatureUnchanged"];
    },
    (r) => {
      r.deferral.disclosure = "all displays qualified";
    }
  ]) {
    const copy = structuredClone(limited);
    mutate(copy);
    assert.throws(() => validateHardwareEvidence(copy, pair, expected));
  }
});
