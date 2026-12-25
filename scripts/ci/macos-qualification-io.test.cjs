const assert = require("node:assert/strict");
const { test } = require("node:test");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createHash } = require("node:crypto");
const Zip = require("adm-zip");
const yaml = require("yaml");
const { qualifyMac } = require("./macos-qualification-io.cjs");
const { list } = require("./release-publication-io.cjs");
const { HARDWARE_CHECKS } = require("./macos-qualification-contract.cjs");
const frozen = require("./macos-bubble-baseline.cjs");
const repository = "linkasu/linka.looks-electron";
const prefix = `/repos/${repository}`;
const sha = (bytes, algorithm = "sha256", encoding = "hex") =>
  createHash(algorithm).update(bytes).digest(encoding);
const encode = (value) => Buffer.from(JSON.stringify(value));
const arches = ["arm64", "x64"];
const scenarios = ["legacy", "bubble-off", "bubble-on"];

// Entirely synthetic opaque applications; no fixture is real release or hardware evidence.
async function fixture(t) {
  const root = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), "mac-qualification-test-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const appSha = "a".repeat(40);
  const version = "4.5.1";
  const run = (id, attempt, workflow, toolingSha) => ({
    id,
    run_attempt: attempt,
    head_sha: toolingSha,
    head_branch: "main",
    repository: { full_name: repository },
    head_repository: { full_name: repository },
    path: `.github/workflows/${workflow}.yml`,
    event: "workflow_dispatch",
    status: "completed",
    conclusion: "success"
  });
  const candidateRun = run(123, 3, "macos-candidate", "b".repeat(40));
  const upgradeRun = run(456, 2, "macos-upgrade", "c".repeat(40));
  const baselineRun = run(Number(frozen.runId), 1, "macos-candidate", frozen.toolingSha);
  const job = (r, name, arch, index, attempt = r.run_attempt) => ({
    id: Number(r.id) + 1000 + index + 100 * attempt,
    run_id: r.id,
    run_attempt: attempt,
    head_sha: r.head_sha,
    name,
    status: "completed",
    conclusion: "success",
    runner_id: 100,
    labels: [arch === "arm64" ? "macos-15" : "macos-15-intel"],
    started_at: "2026-12-25T10:00:00Z",
    completed_at: "2026-12-25T10:05:00Z"
  });
  const candidateJobs = arches.map((arch, i) => job(candidateRun, `candidate-${arch}`, arch, i));
  const baselineJobs = arches.map((arch, i) => job(baselineRun, `candidate-${arch}`, arch, i));
  const artifact = (r, id, name) => ({
    id,
    name,
    expired: false,
    workflow_run: { id: r.id, head_sha: r.head_sha },
    created_at: "2026-12-25T10:04:00Z"
  });
  const candidates = {};
  const binaries = new Map();
  for (const [i, arch] of arches.entries()) {
    const stem = `linka.looks-${version}-mac-${arch}`;
    const payload = {
      [`${stem}.zip`]: Buffer.from(`opaque signed ${arch} application`),
      [`${stem}.dmg`]: Buffer.from(`opaque signed ${arch} DMG`),
      [`${stem}.dmg.blockmap`]: Buffer.from("block map")
    };
    const files = ["zip", "dmg"].map((extension) => {
      const url = `${stem}.${extension}`;
      return { url, size: payload[url].length, sha512: sha(payload[url], "sha512", "base64") };
    });
    payload["latest-mac.yml"] = Buffer.from(
      yaml.stringify({
        version,
        files,
        path: files[0].url,
        sha512: files[0].sha512,
        minimumSystemVersion: "12.0",
        releaseDate: "2026-12-24T11:00:00.000Z"
      })
    );
    const provenance = {
      appSha,
      target: `darwin-${arch}`,
      runtimeRunId: "98",
      runtimeRunAttempt: 1,
      artifactId: "99",
      artifactDigest: `sha256:${"d".repeat(64)}`,
      sourceSha: "ec07b2cd49c1c2c684e6643f0dab75cf5895ebca",
      runtimeSha256: "d".repeat(64),
      modelSha256: "b3e736c8b42f6b75f39c26076d13ac99a65e6d10ef43b92de13ac288953b430a",
      productionQualified: false,
      toolingSha: candidateRun.head_sha,
      candidateRunId: "123",
      candidateRunAttempt: "3",
      version,
      files: Object.entries(payload).map(([name, data]) => ({
        name,
        bytes: data.length,
        sha256: sha(data)
      })),
      genuineUpgradeQualified: false,
      hardwareQualified: false,
      published: false
    };
    const provenanceBytes = Buffer.from(JSON.stringify(provenance, null, 2) + "\n");
    const zip = new Zip();
    for (const [name, data] of Object.entries(payload)) zip.addFile(name, data);
    zip.addFile("candidate-provenance.json", provenanceBytes);
    const bytes = zip.toBuffer();
    const a = artifact(candidateRun, 21 + i, `macos-candidate-${arch}-123-3`);
    Object.assign(a, { size_in_bytes: bytes.length, digest: `sha256:${sha(bytes)}` });
    binaries.set(String(a.id), bytes);
    candidates[arch] = { artifact: a, provenance, provenanceBytes, payload };
  }
  const candidateArtifacts = arches.map((arch) => candidates[arch].artifact);
  const baselineArtifacts = arches.map((arch) =>
    Object.assign(
      artifact(baselineRun, frozen.artifacts[arch].id, `macos-candidate-${arch}-${frozen.runId}-1`),
      { size_in_bytes: frozen.artifacts[arch].bytes, digest: frozen.artifacts[arch].digest }
    )
  );
  const upgradeArtifacts = [];
  const upgradeJobs = { 1: [], 2: [] };
  const evidence = [];
  const { newReport } = await import("./macos-upgrade-smoke.mjs");
  for (const attempt of [1, 2])
    for (const [ai, arch] of arches.entries())
      for (const [si, scenario] of scenarios.entries()) {
        upgradeJobs[attempt].push(
          job(upgradeRun, `upgrade-${scenario}-${arch}`, arch, ai * 3 + si, attempt)
        );
        if (attempt === 2 && scenario === "legacy") continue;
        const c = candidates[arch];
        const report = newReport(version, arch, scenario);
        Object.assign(report, { status: "PASS", phase: "complete" });
        for (const key of Object.keys(report.tests)) report.tests[key] = true;
        report.candidate = {
          zipSha256: sha(c.payload[`linka.looks-${version}-mac-${arch}.zip`]),
          provenanceSha256: sha(c.provenanceBytes)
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
          appSha,
          version,
          arch,
          harnessSha: upgradeRun.head_sha,
          runId: "456",
          runAttempt: attempt,
          candidateRunId: "123",
          candidateAttempt: 3,
          candidateToolingSha: candidateRun.head_sha,
          candidateArtifactId: String(c.artifact.id),
          digest: c.artifact.digest,
          provenanceSha256: sha(c.provenanceBytes)
        };
        const a = artifact(
          upgradeRun,
          100 + evidence.length,
          `macos-upgrade-${scenario}-${arch}-456-${attempt}`
        );
        const record = { report, origin, artifact: a };
        record.seal = (change = () => {}) => {
          const reportBytes = encode(report);
          origin.upgradeReportSha256 = sha(reportBytes);
          const zip = new Zip();
          zip.addFile("upgrade-report.json", reportBytes);
          zip.addFile("upgrade-origin.json", encode(origin));
          change(zip);
          const bytes = zip.toBuffer();
          Object.assign(a, { size_in_bytes: bytes.length, digest: `sha256:${sha(bytes)}` });
          binaries.set(String(a.id), bytes);
        };
        record.seal();
        upgradeArtifacts.push(a);
        evidence.push(record);
      }
  const pair = { runId: "123", runAttempt: 3 };
  for (const arch of arches)
    pair[arch] = {
      artifactId: String(candidates[arch].artifact.id),
      digest: candidates[arch].artifact.digest,
      zipSha256: sha(candidates[arch].payload[`linka.looks-${version}-mac-${arch}.zip`]),
      ...(arch === "arm64" ? { candidateAsarSha256: "e".repeat(64) } : {})
    };
  const hardwareEvidence = {
    schema: "linka-macos-hardware-evidence-v1",
    appSha,
    version,
    status: "PASS",
    device: "ET5",
    arch: "arm64",
    candidate: pair,
    checks: Object.fromEntries(HARDWARE_CHECKS.map((key) => [key, true])),
    evidence: [{ name: "synthetic-manual-report.json", sha256: "1".repeat(64) }]
  };
  const api = new Map();
  for (const [r, artifacts, jobs] of [
    [candidateRun, candidateArtifacts, candidateJobs],
    [baselineRun, baselineArtifacts, baselineJobs],
    [upgradeRun, upgradeArtifacts, upgradeJobs[2]]
  ]) {
    api.set(`${prefix}/actions/runs/${r.id}`, r);
    api.set(`${prefix}/actions/runs/${r.id}/artifacts`, { artifacts });
    api.set(`${prefix}/actions/runs/${r.id}/attempts/${r.run_attempt}/jobs`, { jobs });
  }
  api.set(`${prefix}/actions/runs/456/attempts/1/jobs`, { jobs: upgradeJobs[1] });
  for (const a of [...candidateArtifacts, ...baselineArtifacts, ...upgradeArtifacts])
    api.set(`${prefix}/actions/artifacts/${a.id}`, a);
  const calls = [];
  const counts = new Map();
  const f = {
    params: {
      candidateRunId: "123",
      upgradeRunId: "456",
      appSha,
      version,
      hardwareEvidence,
      directory: path.join(root, "stage")
    },
    candidateRun,
    upgradeRun,
    baselineRun,
    candidateArtifacts,
    baselineArtifacts,
    upgradeArtifacts,
    candidateJobs,
    baselineJobs,
    upgradeJobs,
    candidates,
    evidence,
    api,
    binaries,
    calls,
    mutateResponse: (_endpoint, value) => value
  };
  f.io = {
    list,
    request: async (endpoint, options = {}) => {
      calls.push({ endpoint, ...options });
      assert(!options.method || options.method === "GET", "collector must be read-only");
      const url = new URL(endpoint, "https://api.github.com");
      const key = url.pathname;
      counts.set(key, (counts.get(key) || 0) + 1);
      if (options.binary) {
        assert(key.endsWith("/zip"));
        const bytes = binaries.get(key.split("/").at(-2));
        assert(bytes && bytes.length <= options.limit);
        return f.mutateResponse(endpoint, Buffer.from(bytes), counts.get(key));
      }
      let value = structuredClone(api.get(key));
      assert(value, `unexpected API read: ${endpoint}`);
      if (url.searchParams.has("page")) {
        const k = Object.hasOwn(value, "artifacts") ? "artifacts" : "jobs";
        const start = (Number(url.searchParams.get("page")) - 1) * 100;
        value = { total_count: value[k].length, [k]: value[k].slice(start, start + 100) };
      }
      return f.mutateResponse(endpoint, value, counts.get(key));
    }
  };
  return f;
}

test("collects synthetic native pair and six original-attempt cells without executing payloads", async (t) => {
  const f = await fixture(t);
  const result = await qualifyMac(f.params, f.io);
  assert.equal(result.directory, path.join(f.params.directory, "payload"));
  assert.equal(result.qualification.schema, "linka-macos-qualification-v1");
  assert.deepEqual(result.qualification.candidatePair, f.params.hardwareEvidence.candidate);
  assert.equal(result.qualification.cells.length, 6);
  assert.deepEqual(
    new Set(result.qualification.cells.map((c) => c.producingAttempt)),
    new Set([1, 2])
  );
  assert.equal(result.qualification.hardwareEvidenceSha256, sha(encode(f.params.hardwareEvidence)));
  assert.equal(result.files.length, 10);
  assert.equal(result.qualification.files.length, 9);
  for (const arch of arches) {
    assert(
      fs
        .readFileSync(path.join(result.directory, `provenance-macos-${arch}.json`))
        .equals(f.candidates[arch].provenanceBytes)
    );
    for (const [name, bytes] of Object.entries(f.candidates[arch].payload))
      if (name !== "latest-mac.yml")
        assert(fs.readFileSync(path.join(result.directory, name)).equals(bytes));
  }
  require("./macos-artifacts.cjs").verifyMacMetadata(result.directory, f.params.version, arches);
  assert.deepEqual(
    JSON.parse(fs.readFileSync(path.join(result.directory, "macos-qualification.json"))),
    result.qualification
  );
  assert(f.calls.some((c) => c.endpoint.includes("/attempts/1/jobs")));
  assert(
    !f.calls.some(
      (c) =>
        c.binary && f.baselineArtifacts.some((a) => c.endpoint.endsWith(`/artifacts/${a.id}/zip`))
    )
  );
});

test("owner-approved monitor deferral stays NOT_TESTED in collected qualification", async (t) => {
  const f = await fixture(t);
  const hardware = f.params.hardwareEvidence;
  hardware.status = "LIMITED_ACCEPTANCE";
  hardware.checks.primaryDisplayChanged = "NOT_TESTED";
  hardware.checks.primaryDisplayRestored = "NOT_TESTED";
  hardware.deferral = {
    checks: ["primaryDisplayChanged", "primaryDisplayRestored"],
    approvedBy: "release-owner",
    recordedAt: "2026-12-25T13:00:00.000Z",
    disclosure: require("./release-publication.cjs").MAC_HARDWARE_LIMITATION
  };
  const result = await qualifyMac(f.params, f.io);
  assert.equal(result.qualification.hardware.status, "LIMITED_ACCEPTANCE");
  assert.equal(result.qualification.hardware.checks.primaryDisplayChanged, "NOT_TESTED");
  assert.equal(result.qualification.hardware.checks.primaryDisplayRestored, "NOT_TESTED");
  assert.equal(result.qualification.hardware.checks.signatureUnchanged, true);
});

for (const [label, change] of [
  [
    "cancelled hardware",
    (f) => {
      f.params.hardwareEvidence.status = "CANCELLED";
    }
  ],
  [
    "missing monitor check",
    (f) => {
      delete f.params.hardwareEvidence.checks.primaryDisplayChanged;
    }
  ],
  [
    "false monitor check",
    (f) => {
      f.params.hardwareEvidence.checks.primaryDisplayRestored = false;
    }
  ],
  [
    "wrong hardware run",
    (f) => {
      f.params.candidateRunId = "124";
    }
  ],
  [
    "unsafe input ID",
    (f) => {
      f.params.upgradeRunId = "../456";
    }
  ]
])
  test(`blocks ${label} before any API read or staging`, async (t) => {
    const f = await fixture(t);
    change(f);
    await assert.rejects(() => qualifyMac(f.params, f.io));
    assert.equal(f.calls.length, 0);
    assert(!fs.existsSync(f.params.directory));
  });

for (const [label, change] of [
  [
    "foreign repository",
    (f) => {
      f.upgradeRun.repository.full_name = "fork/repo";
    }
  ],
  [
    "foreign head repository",
    (f) => {
      f.candidateRun.head_repository.full_name = "fork/repo";
    }
  ],
  [
    "wrong ref",
    (f) => {
      f.upgradeRun.head_branch = "feature";
    }
  ],
  [
    "wrong workflow",
    (f) => {
      f.upgradeRun.path = ".github/workflows/other.yml";
    }
  ],
  [
    "failed run",
    (f) => {
      f.upgradeRun.conclusion = "failure";
    }
  ],
  [
    "non-dispatch run",
    (f) => {
      f.upgradeRun.event = "push";
    }
  ],
  [
    "mixed candidate attempt",
    (f) => {
      f.candidateRun.run_attempt = 4;
    }
  ],
  [
    "missing architecture",
    (f) => {
      f.candidateArtifacts.pop();
    }
  ],
  [
    "failed native candidate",
    (f) => {
      f.candidateJobs[1].conclusion = "failure";
    }
  ],
  [
    "expired candidate",
    (f) => {
      f.candidateArtifacts[0].expired = true;
    }
  ],
  [
    "expired upgrade evidence",
    (f) => {
      f.upgradeArtifacts[0].expired = true;
    }
  ],
  [
    "missing cell",
    (f) => {
      f.upgradeArtifacts.splice(
        0,
        f.upgradeArtifacts.length,
        ...f.upgradeArtifacts.filter((a) => !a.name.includes("bubble-on-x64"))
      );
    }
  ],
  [
    "duplicate cell attempt",
    (f) => {
      f.upgradeArtifacts.push({ ...f.upgradeArtifacts[0], id: 9999 });
    }
  ],
  [
    "changed frozen digest",
    (f) => {
      f.baselineArtifacts[0].digest = `sha256:${"0".repeat(64)}`;
    }
  ],
  [
    "failed frozen native job",
    (f) => {
      f.baselineJobs[1].conclusion = "failure";
    }
  ]
])
  test(`blocks ${label} before binary downloads`, async (t) => {
    const f = await fixture(t);
    change(f);
    await assert.rejects(() => qualifyMac(f.params, f.io));
    assert(!f.calls.some((c) => c.binary));
  });

for (const [label, change] of [
  [
    "candidate ZIP digest",
    (f) => {
      f.binaries.get("21")[0] ^= 1;
    }
  ],
  [
    "upgrade ZIP digest",
    (f) => {
      f.binaries.get("100")[0] ^= 1;
    }
  ],
  [
    "mixed report attempt",
    (f) => {
      f.evidence[0].origin.candidateAttempt = 2;
      f.evidence[0].seal();
    }
  ],
  [
    "paid native label",
    (f) => {
      f.upgradeJobs[1][0].labels = ["macos-15-large"];
    }
  ],
  [
    "third evidence member",
    (f) => {
      f.evidence[0].seal((zip) => zip.addFile("extra.json", Buffer.from("{}")));
    }
  ],
  [
    "oversized report header",
    (f) => {
      f.evidence[0].seal((zip) =>
        zip.addFile("upgrade-report.json", Buffer.alloc(1024 ** 2 + 1, 32))
      );
    }
  ],
  [
    "hardware payload substitution",
    (f) => {
      f.params.hardwareEvidence.candidate.arm64.zipSha256 = "0".repeat(64);
    }
  ]
])
  test(`rejects ${label} without qualification output`, async (t) => {
    const f = await fixture(t);
    change(f);
    await assert.rejects(() => qualifyMac(f.params, f.io));
    assert(!fs.existsSync(path.join(f.params.directory, "payload", "macos-qualification.json")));
  });

for (const [label, mutate] of [
  [
    "partial listing",
    (endpoint, value) => {
      if (endpoint.includes("per_page=")) value.total_count++;
    }
  ],
  [
    "duplicate listing ID",
    (endpoint, value) => {
      if (endpoint.includes("/runs/123/artifacts?")) value.artifacts[1].id = value.artifacts[0].id;
    }
  ],
  [
    "individual membership mismatch",
    (endpoint, value) => {
      if (endpoint.endsWith("/artifacts/21")) value.digest = `sha256:${"0".repeat(64)}`;
    }
  ],
  [
    "candidate rerun race",
    (endpoint, value, count) => {
      if (endpoint.endsWith("/runs/123") && count === 2) value.run_attempt++;
    }
  ],
  [
    "upgrade artifact race",
    (endpoint, value, count) => {
      if (endpoint.includes("/runs/456/artifacts?") && count === 2)
        value.artifacts[0].digest = `sha256:${"0".repeat(64)}`;
    }
  ],
  [
    "individual artifact race",
    (endpoint, value, count) => {
      if (endpoint.endsWith("/artifacts/21") && count === 2)
        value.digest = `sha256:${"0".repeat(64)}`;
    }
  ],
  [
    "original producing job race",
    (endpoint, value, count) => {
      if (endpoint.includes("/runs/456/attempts/1/jobs?") && count === 2) value.jobs[0].runner_id++;
    }
  ],
  [
    "frozen origin race",
    (endpoint, value, count) => {
      if (endpoint.endsWith(`/runs/${frozen.runId}`) && count === 2)
        value.head_sha = "0".repeat(40);
    }
  ]
])
  test(`fails closed on ${label}`, async (t) => {
    const f = await fixture(t);
    f.mutateResponse = (endpoint, value, count) => {
      mutate(endpoint, value, count);
      return value;
    };
    await assert.rejects(() => qualifyMac(f.params, f.io));
    assert(!fs.existsSync(path.join(f.params.directory, "payload", "macos-qualification.json")));
  });

test("ignores unrelated mutable API fields but rechecks every origin", async (t) => {
  const f = await fixture(t);
  f.mutateResponse = (endpoint, value, count) => {
    if (endpoint.endsWith("/runs/123") && count === 2) value.repository.stargazers_count = 999;
    return value;
  };
  assert.equal((await qualifyMac(f.params, f.io)).qualification.cells.length, 6);
});

for (const changedTotal of [false, true])
  test(`paginated diagnostics never qualify; changing page total=${changedTotal}`, async (t) => {
    const f = await fixture(t);
    for (let index = 0; index < 100; index++)
      f.upgradeArtifacts.push({
        id: 10000 + index,
        name: `failed-macos-upgrade-diagnostic-${index}`
      });
    f.mutateResponse = (endpoint, value) => {
      if (changedTotal && endpoint.includes("/runs/456/artifacts?") && endpoint.endsWith("page=2"))
        value.total_count++;
      return value;
    };
    if (changedTotal) {
      await assert.rejects(() => qualifyMac(f.params, f.io));
      assert(!f.calls.some((c) => c.binary));
    } else {
      assert.equal((await qualifyMac(f.params, f.io)).qualification.cells.length, 6);
      assert.equal(f.calls.filter((c) => c.binary).length, 8);
    }
  });
