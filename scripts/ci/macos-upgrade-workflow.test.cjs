const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const yaml = require("yaml");
const vm = require("node:vm");
const os = require("node:os");
const { spawnSync } = require("node:child_process");

const source = fs.readFileSync(
  path.join(__dirname, "../../.github/workflows/macos-upgrade.yml"),
  "utf8"
);
const workflow = yaml.parse(source);
const job = workflow.jobs.upgrade;
const steps = job.steps;
const step = (name) => {
  const found = steps.find((entry) => entry.name === name);
  assert(found, `missing workflow step: ${name}`);
  return found;
};

test("upgrade evidence is own-main manual only with read-only permissions and no secrets", () => {
  assert.equal(workflow.name, "macOS genuine upgrade evidence");
  assert.deepEqual(Object.keys(workflow.on), ["workflow_dispatch"]);
  const inputs = workflow.on.workflow_dispatch.inputs;
  assert.deepEqual(Object.keys(inputs).sort(), ["app_sha", "candidate_run_id"]);
  for (const input of Object.values(inputs)) {
    assert.equal(input.required, true);
    assert.equal(input.type, "string");
  }
  assert.equal(
    job.if.replace(/\s+/g, " ").trim(),
    "github.event_name == 'workflow_dispatch' && " +
      "github.repository == 'linkasu/linka.looks-electron' && github.ref == 'refs/heads/main'"
  );
  assert.deepEqual(workflow.permissions, { contents: "read", actions: "read" });
  assert.equal(job.permissions, undefined);
  assert.equal(job.environment, undefined);
  assert.doesNotMatch(
    source,
    /secrets\.|contents: write|actions: write|gh release|gh api[^\n]*--method (?:POST|PATCH|PUT|DELETE)/
  );
  assert.doesNotMatch(
    source,
    /pull_request:|workflow_run:|schedule:|skipSigning|sudo|xattr|continue-on-error/
  );
  assert.doesNotMatch(source, /productionQualified:\s*true|hardwareQualified:\s*true/);
});

test("matrix is native hosted arm64 and Intel with immutable trusted tooling checkout", () => {
  assert.equal(job.name, "upgrade-${{ matrix.scenario }}-${{ matrix.arch }}");
  assert.equal(job["runs-on"], "${{ matrix.runner }}");
  assert.equal(job["timeout-minutes"], 45);
  assert.equal(job.strategy["fail-fast"], false);
  assert.deepEqual(job.strategy.matrix.arch, ["arm64", "x64"]);
  assert.deepEqual(job.strategy.matrix.scenario, ["legacy", "bubble-off", "bubble-on"]);
  assert.equal(job.strategy["max-parallel"], 1, "do not request competing free Mac leases");
  assert.deepEqual(job.strategy.matrix.include, [
    { runner: "macos-15", arch: "arm64" },
    { runner: "macos-15-intel", arch: "x64" }
  ]);
  const checkouts = steps.filter((entry) => entry.uses === "actions/checkout@v4");
  assert.equal(checkouts.length, 1);
  assert.deepEqual(checkouts[0].with, {
    ref: "${{ github.sha }}",
    "fetch-depth": 0,
    "persist-credentials": false
  });
  assert.equal(
    steps.find((entry) => entry.uses === "actions/setup-node@v4").with["node-version"],
    "22.22.2"
  );
  const validation = step("Validate trusted source, native runner and selected app version").run;
  assert.match(validation, /git rev-parse HEAD/);
  assert.match(validation, /process\.arch, process\.env\.EXPECTED_ARCH/);
  assert.match(validation, /process\.platform, "darwin"/);
  assert.match(validation, /RUNNER_ENVIRONMENT, "github-hosted"/);
  assert.match(validation, /\^\[a-f0-9\]\{40\}/);
  assert.match(validation, /Number\.isSafeInteger\(Number\(process\.env\.CANDIDATE_RUN_ID\)\)/);
  assert.match(validation, /git merge-base --is-ancestor "\$APP_SHA" "\$GITHUB_SHA"/);
});

test("selected version is read with git show and both lock contracts, not checked-out app code", () => {
  const validation = step("Validate trusted source, native runner and selected app version").run;
  assert.match(validation, /"show", `\$\{process\.env\.APP_SHA\}:\$\{name\}`/);
  assert.match(validation, /show\("package\.json"\)/);
  assert.match(validation, /show\("package-lock\.json"\)/);
  assert.match(validation, /pkg\.version, lock\.version/);
  assert.match(validation, /pkg\.version, lock\.packages\[""\]\.version/);
  assert.match(validation, /assert\.notEqual\(pkg\.version, "3\.3\.1"\)/);
  assert.match(validation, /EXPECTED_VERSION=\$\{pkg\.version\}\\n/);
  assert.doesNotMatch(validation, /npm|checkout|--work-tree|writeFileSync/);
  const installs = steps.filter((entry) => entry.run?.includes("npm ci"));
  assert.equal(installs.length, 1);
  assert.equal(installs[0].run, "npm ci --ignore-scripts");
  assert.equal(installs[0]["working-directory"], undefined);
  assert.doesNotMatch(source, /electron\/install\.js|npm run|npx playwright|ELECTRON_RUN_AS_NODE/);
});

test("native owned-process regression runs before any candidate download", () => {
  const probe = step("Verify owned-process cleanup on the native runner");
  assert.equal(
    probe.run,
    'node --test --test-name-pattern="owned-process cleanup|native Bubble exit witness" scripts/ci/macos-upgrade-smoke.test.mjs scripts/ci/macos-upgrade-bubble.test.mjs'
  );
  assert.equal(probe.if, undefined);
  assert.equal(probe["continue-on-error"], undefined);
  assert(
    steps.indexOf(probe) >
      steps.indexOf(step("Install trusted root dependencies without lifecycle scripts"))
  );
  assert(steps.indexOf(probe) < steps.indexOf(step("Prepare bounded read-only metadata fetcher")));
});

test("complete metadata pagination is bounded, duplicate-free and selects the exact attempt", () => {
  const fetcher = step("Prepare bounded read-only metadata fetcher").run;
  assert.match(fetcher, /page <= 10/);
  assert.match(fetcher, /per_page=100&page=\$\{page\}/);
  assert.match(fetcher, /result\.total_count <= 1000/);
  assert.match(fetcher, /items\.length === count/);
  assert.match(fetcher, /new Set\(items\.map\(\(item\) => String\(item\.id\)\)\)\.size, count/);
  assert.match(fetcher, /filter=latest&/);
  assert.match(
    fetcher,
    /macos-candidate-\$\{process\.env\.EXPECTED_ARCH\}-\$\{runId\}-\$\{run\.run_attempt\}/
  );
  assert.match(fetcher, /matches\.length, 1/);
  assert.match(fetcher, /const artifact = read\(`\$\{base\}\/artifacts\/\$\{artifactId\}`\)/);
  assert.match(fetcher, /save\("artifact\.json", artifact\)/);
  assert.match(fetcher, /"GET"/);
  assert.match(fetcher, /flag: "wx"/);
});

test("the shared origin verifier and tooling ancestry run before any artifact ZIP download", () => {
  const fetch = step(
    "Verify candidate origin before binary download and stage exact API bytes"
  ).run;
  assert.match(fetch, /fetch-metadata\.cjs" "\$UPGRADE_ROOT\/initial"/);
  assert.match(fetch, /git merge-base --is-ancestor "\$candidate_tooling_sha" "\$GITHUB_SHA"/);
  for (const flag of [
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
  ])
    assert(fetch.includes(flag), `missing origin argument ${flag}`);
  assert.match(fetch, /macos-candidate-input\.cjs "\$\{args\[@\]\}" --origin-only true/);
  const origin = fetch.indexOf("--origin-only true");
  const download = fetch.indexOf('"$base/artifacts/$validated_id/zip"');
  const staging = fetch.indexOf("--zip");
  assert(origin > 0 && download > origin && staging > download);
  assert.match(fetch, /test "\$artifact_id" = "\$validated_id"/);
  assert.match(fetch, /--output-parent "\$UPGRADE_ROOT\/staged"/);
  assert.doesNotMatch(fetch, /export CANDIDATE_DIR="\$\(/);
  assert.match(fetch, /fs\.realpathSync\(directory\)/);
  assert.equal((source.match(/--origin-only true/g) || []).length, 4);
});

test("only pinned published baseline and the guarded native MJS exercise the genuine updater", () => {
  const baseline = step("Download exact published historical baseline").run;
  assert.equal(
    step("Download exact published historical baseline").if,
    "matrix.scenario == 'legacy'"
  );
  assert.match(baseline, /curl --fail --location/);
  assert.match(
    baseline,
    /https:\/\/github\.com\/linkasu\/linka\.looks-electron\/releases\/download\/v3\.3\.1\/linka\.looks-3\.3\.1-mac-\$EXPECTED_ARCH\.zip/
  );
  const smoke = step("Exercise genuine updater on fresh hosted default profile").run;
  assert.match(smoke, /node scripts\/ci\/macos-upgrade-smoke\.mjs/);
  for (const flag of [
    "--baseline-zip",
    "--candidate-dir",
    "--expected-version",
    "--arch",
    "--scenario",
    "--report"
  ])
    assert(smoke.includes(flag));
  assert.match(smoke, /"\$UPGRADE_ROOT\/evidence\/upgrade-report\.json"/);
  assert.match(smoke, /--baseline-zip "\$BASELINE_ZIP"/);
  assert.match(smoke, /--scenario "\$SCENARIO"/);
  assert.doesNotMatch(
    source,
    /IS_TEST|TEST_USER_DATA_DIR|LINKA_HOME_DIR|--local|--skip|quarantine/
  );
});

test("Bubble baseline is the frozen signed artifact with independent origin checks before and after", () => {
  const baseline = require("./macos-bubble-baseline.cjs");
  assert.equal(baseline.runId, "51646493220");
  assert.equal(baseline.runAttempt, 1);
  assert.equal(baseline.appSha, "0d8eb2502007182f3ad69f68b1c4ef666d6e293f");
  assert.equal(baseline.toolingSha, "3043bdacb7bdc33352c912ecb3d77c60d961dc67");
  assert.equal(baseline.version, "4.5.0");
  assert.deepEqual(Object.keys(baseline.artifacts).sort(), ["arm64", "x64"]);
  const fetcher = step("Prepare bounded read-only metadata fetcher").run;
  for (const expression of [
    "baseline.runAttempt",
    "baseline.toolingSha",
    "pinned.id",
    "pinned.bytes",
    "pinned.digest"
  ])
    assert(fetcher.includes(expression), `missing frozen baseline check: ${expression}`);
  const stage = step("Verify frozen signed Bubble baseline origin and stage exact API bytes");
  assert.equal(stage.if, "matrix.scenario != 'legacy'");
  assert.match(stage.run, /git merge-base --is-ancestor "\$BASELINE_TOOLING_SHA" "\$GITHUB_SHA"/);
  assert.match(stage.run, /--app-sha "\$BASELINE_APP_SHA"/);
  assert.match(stage.run, /--tooling-sha "\$BASELINE_TOOLING_SHA"/);
  assert.match(stage.run, /--run-id "\$BASELINE_RUN_ID"/);
  const origin = stage.run.indexOf("--origin-only true");
  const download = stage.run.indexOf('/artifacts/$validated_id/zip"');
  assert(origin > 0 && download > origin);
  assert.match(stage.run, /--zip "\$UPGRADE_ROOT\/baseline-api\.zip"/);
  assert.match(stage.run, /BASELINE_ZIP=/);
  const recheck = step("Recheck frozen Bubble baseline after PASS");
  assert.equal(recheck.if, "success() && matrix.scenario != 'legacy'");
  assert.match(recheck.run, /fetch-metadata\.cjs" "\$UPGRADE_ROOT\/baseline-rechecked"/);
  assert.match(recheck.run, /--origin-only true/);
  assert.doesNotMatch(recheck.run, /\/zip/);
});

test("the actual metadata fetcher rejects every mutable frozen-baseline identity field", () => {
  const baseline = require("./macos-bubble-baseline.cjs");
  const program = step("Prepare bounded read-only metadata fetcher").run.match(
    /<<'NODE'\n([\s\S]*?)\nNODE/
  )[1];
  for (const arch of ["arm64", "x64"]) {
    const pinned = baseline.artifacts[arch];
    const original = {
      run: { id: Number(baseline.runId), run_attempt: 1, head_sha: baseline.toolingSha },
      artifact: {
        id: pinned.id,
        name: `macos-candidate-${arch}-${baseline.runId}-1`,
        size_in_bytes: pinned.bytes,
        digest: pinned.digest
      }
    };
    const execute = (mutate) => {
      const fixture = structuredClone(original);
      fixture.listed = structuredClone(fixture.artifact);
      mutate(fixture);
      const saved = new Map();
      const read = (endpoint) => {
        if (endpoint.endsWith(`/runs/${baseline.runId}`)) return fixture.run;
        if (endpoint.includes("/artifacts?"))
          return { total_count: 1, artifacts: [fixture.listed] };
        if (endpoint.includes("/jobs?")) return { total_count: 1, jobs: [{ id: 1 }] };
        if (endpoint.endsWith(`/artifacts/${fixture.listed.id}`)) return fixture.artifact;
        throw new Error("unexpected metadata endpoint");
      };
      vm.runInNewContext(program, {
        require(name) {
          if (name.endsWith("/macos-bubble-baseline.cjs")) return baseline;
          if (name === "node:fs")
            return {
              mkdirSync() {},
              writeFileSync(file, value) {
                saved.set(path.basename(file), value);
              }
            };
          if (name === "node:child_process")
            return {
              execFileSync(binary, args) {
                assert.equal(binary, "gh");
                assert.deepEqual(Array.from(args.slice(0, 5)), [
                  "api",
                  "--hostname",
                  "github.com",
                  "--method",
                  "GET"
                ]);
                return JSON.stringify(read(args[5]));
              }
            };
          return require(name);
        },
        process: {
          argv: ["node", "/metadata.cjs", "/upgrade/baseline-initial"],
          env: {
            UPGRADE_ROOT: "/upgrade",
            EXPECTED_ARCH: arch,
            GITHUB_REPOSITORY: "linkasu/linka.looks-electron"
          },
          cwd: () => path.resolve(__dirname, "../..")
        }
      });
      assert.equal(saved.get("selected-id"), String(pinned.id));
    };
    execute(() => {});
    for (const mutate of [
      (f) => {
        f.run.run_attempt++;
      },
      (f) => {
        f.run.head_sha = "b".repeat(40);
      },
      (f) => {
        f.run.id++;
      },
      (f) => {
        f.listed.id++;
      },
      (f) => {
        f.listed.size_in_bytes++;
      },
      (f) => {
        f.listed.digest = "sha256:" + "a".repeat(64);
      },
      (f) => {
        f.artifact.id++;
      },
      (f) => {
        f.artifact.size_in_bytes++;
      },
      (f) => {
        f.artifact.digest = "sha256:" + "a".repeat(64);
      }
    ])
      assert.throws(() => execute(mutate));
  }
});

test("the actual receipt writer accepts every scenario and refuses missing required Bubble checks", async (t) => {
  const { newReport } = await import("./macos-upgrade-smoke.mjs");
  const { createHash } = require("node:crypto");
  const frozen = require("./macos-bubble-baseline.cjs");
  const program = step(
    "Recheck current attempt after PASS and write diagnostic origin receipt"
  ).run.match(/<<'NODE'\n([\s\S]*?)\nNODE/)[1];
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "linka-upgrade-receipt-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
  const execute = (scenario, mutate = () => {}) => {
    const directory = fs.mkdtempSync(path.join(root, "case-"));
    const save = (name, value) =>
      fs.writeFileSync(path.join(directory, name), JSON.stringify(value));
    for (const name of [
      "initial",
      "rechecked",
      "baseline-initial",
      "baseline-rechecked",
      "evidence",
      "candidate",
      "baseline"
    ])
      fs.mkdirSync(path.join(directory, name));
    const report = newReport("4.5.1", "arm64", scenario);
    report.status = "PASS";
    report.phase = "complete";
    for (const key of Object.keys(report.tests)) report.tests[key] = true;
    const provenance = {
      files: [{ name: "linka.looks-4.5.1-mac-arm64.zip", sha256: "c".repeat(64) }]
    };
    save("candidate/candidate-provenance.json", provenance);
    report.candidate.provenanceSha256 = sha256(Buffer.from(JSON.stringify(provenance)));
    report.candidate.zipSha256 = "c".repeat(64);
    report.digests.baselineZip =
      scenario === "legacy"
        ? require("./release-artifacts-mac-compat.cjs").pins.find((p) =>
            p.name.endsWith("-arm64.zip")
          ).sha256
        : frozen.artifacts.arm64.zip.sha256;
    if (report.bubble) {
      report.bubble.beforeInstanceId = "old";
      report.bubble.afterInstanceId = "new";
      for (const key of Object.keys(report.bubble.preferencesSha256))
        report.bubble.preferencesSha256[key] = "d".repeat(64);
    }
    for (const prefix of ["initial", "rechecked", "baseline-initial", "baseline-rechecked"]) {
      const isBaseline = prefix.startsWith("baseline");
      save(`${prefix}/run.json`, {
        id: isBaseline ? Number(frozen.runId) : 99,
        head_sha: isBaseline ? frozen.toolingSha : "e".repeat(40),
        run_attempt: 1
      });
      save(`${prefix}/artifact.json`, {
        id: isBaseline ? frozen.artifacts.arm64.id : 98,
        digest: isBaseline ? frozen.artifacts.arm64.digest : "sha256:" + "f".repeat(64),
        size_in_bytes: isBaseline ? frozen.artifacts.arm64.bytes : 10
      });
    }
    save("baseline/candidate-provenance.json", {});
    mutate(report);
    save("evidence/upgrade-report.json", report);
    const result = spawnSync(process.execPath, ["-e", program], {
      cwd: path.resolve(__dirname, "../.."),
      env: {
        PATH: process.env.PATH,
        SYSTEMROOT: process.env.SYSTEMROOT,
        UPGRADE_ROOT: directory,
        CANDIDATE_DIR: path.join(directory, "candidate"),
        BASELINE_DIR: path.join(directory, "baseline"),
        EXPECTED_VERSION: "4.5.1",
        EXPECTED_ARCH: "arm64",
        APP_SHA: "a".repeat(40),
        GITHUB_SHA: "b".repeat(40),
        GITHUB_RUN_ID: "100",
        GITHUB_RUN_ATTEMPT: "1",
        SCENARIO: scenario
      },
      timeout: 10000,
      stdio: ["ignore", "pipe", "pipe"]
    });
    assert.equal(result.error, undefined);
    const file = path.join(directory, "evidence/upgrade-origin.json");
    if (result.status !== 0) {
      assert.equal(fs.existsSync(file), false);
      return false;
    }
    const receipt = JSON.parse(fs.readFileSync(file));
    assert.equal(receipt.scenario, scenario);
    assert.equal(receipt.upgradeReportSha256, sha256(Buffer.from(JSON.stringify(report))));
    assert.equal(receipt.productionQualified, false);
    assert.equal(receipt.hardwareQualified, false);
    return true;
  };
  for (const scenario of ["legacy", "bubble-off", "bubble-on"])
    assert.equal(execute(scenario), true);
  assert.equal(
    execute("bubble-on", (report) => {
      delete report.tests.bubbleStoppedBeforeReplacement;
    }),
    false
  );
  assert.equal(
    execute("bubble-off", (report) => {
      report.tests.bubbleRestoredOnce = false;
    }),
    false
  );
  assert.equal(
    execute("bubble-on", (report) => {
      report.bubble.preferencesSha256.afterHandoff = "0".repeat(64);
    }),
    false
  );
  assert.equal(
    execute("bubble-on", (report) => {
      report.bubble.preferencesSha256 = {};
    }),
    false
  );
});

test("post-PASS origin is re-fetched into new files and every rerun-sensitive field is compared", () => {
  const recheck = step("Recheck current attempt after PASS and write diagnostic origin receipt");
  assert.equal(recheck.if, "success()");
  assert(
    steps.indexOf(recheck) >
      steps.indexOf(step("Exercise genuine updater on fresh hosted default profile"))
  );
  assert.match(recheck.run, /fetch-metadata\.cjs" "\$UPGRADE_ROOT\/rechecked"/);
  assert.match(recheck.run, /--run "\$UPGRADE_ROOT\/rechecked\/run\.json"/);
  assert.match(recheck.run, /--artifacts "\$UPGRADE_ROOT\/rechecked\/artifacts\.json"/);
  assert.match(recheck.run, /--jobs "\$UPGRADE_ROOT\/rechecked\/jobs\.json"/);
  assert.match(recheck.run, /--origin-only true/);
  assert.match(recheck.run, /test "\$rechecked_id" = "\$CANDIDATE_ARTIFACT_ID"/);
  assert.match(recheck.run, /assert\.deepEqual\(snapshot\("rechecked"\), initial/);
  for (const field of [
    "run.id",
    "run.head_sha",
    "run.run_attempt",
    "artifact.id",
    "artifact.digest",
    "artifact.size_in_bytes"
  ])
    assert(recheck.run.includes(field), `uncompared API field ${field}`);
  assert.doesNotMatch(recheck.run, /\/zip|\/initial\/[^"\s]+["\s]*>/);
});

test("receipt binds PASS, all boolean tests and byte digests but makes no production/hardware claim", () => {
  const receipt = step(
    "Recheck current attempt after PASS and write diagnostic origin receipt"
  ).run;
  assert.match(receipt, /report\.status, "PASS"/);
  assert.match(receipt, /report\.productionQualified, false/);
  assert.match(
    receipt,
    /Object\.values\(report\.tests\)\.every\(\(value\) => typeof value === "boolean" && value === true\)/
  );
  assert.match(receipt, /report\.tests\.nativeArchitecture, true/);
  assert.match(receipt, /schema: "linka-macos-upgrade-evidence-v2"/);
  assert.match(receipt, /productionQualified: false, hardwareQualified: false/);
  for (const field of [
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
  ])
    assert(receipt.includes(field), `missing receipt field ${field}`);
  assert.match(receipt, /report\.candidate\.provenanceSha256, provenanceSha256/);
  assert.match(receipt, /upgradeReportSha256: sha256\(reportBytes\)/);
  assert.match(receipt, /snapshot\("baseline-rechecked"\), snapshot\("baseline-initial"\)/);
  assert.match(receipt, /newReport\(report.version, report.arch, report.scenario\).tests/);
  const literal = receipt.match(/const receipt = \{([\s\S]*?)\n\};/)[1];
  assert.doesNotMatch(literal, /\.\.\./);
  const fields = [...literal.matchAll(/\b([A-Za-z]\w*)\s*:/g)].map((match) => match[1]);
  // Shorthand fields are locally validated values, never API/profile object spreading.
  assert.match(literal, /, provenanceSha256,/);
  assert.match(literal, /, baseline,/);
  assert.match(literal, /baselineVersion, scenario:/);
  fields.push("provenanceSha256", "baseline", "baselineVersion");
  assert.deepEqual(
    fields.sort(),
    [
      "schema",
      "productionQualified",
      "hardwareQualified",
      "baselineVersion",
      "baseline",
      "scenario",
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
    ].sort()
  );
});

test("embedded Node programs parse without running metadata fetches or native applications", () => {
  let count = 0;
  for (const entry of steps) {
    for (const match of (entry.run ?? "").matchAll(/<<'NODE'\n([\s\S]*?)\nNODE(?:\n|$)/g)) {
      assert.doesNotThrow(() => new vm.Script(match[1], { filename: entry.name }));
      count++;
    }
  }
  assert.equal(count, 5);
});

test("success and failure uploads cannot publish raw logs, API metadata or mixed diagnostic receipts", () => {
  const uploads = steps.filter((entry) => entry.uses === "actions/upload-artifact@v4");
  assert.equal(uploads.length, 2);
  const [success, failure] = uploads;
  assert.equal(success.if, "success()");
  assert.equal(
    success.with.name,
    "macos-upgrade-${{ matrix.scenario }}-${{ matrix.arch }}-${{ github.run_id }}-${{ github.run_attempt }}"
  );
  assert.deepEqual(success.with.path.trim().split("\n"), [
    "${{ runner.temp }}/macos-upgrade/evidence/upgrade-report.json",
    "${{ runner.temp }}/macos-upgrade/evidence/upgrade-origin.json"
  ]);
  assert.equal(success.with["if-no-files-found"], "error");
  assert.equal(failure.if, "failure()");
  assert.equal(
    failure.with.name,
    "macos-upgrade-failed-${{ matrix.scenario }}-${{ matrix.arch }}-${{ github.run_id }}-${{ github.run_attempt }}"
  );
  assert.equal(failure.with.path, "${{ runner.temp }}/macos-upgrade/evidence/upgrade-report.json");
  assert.equal(failure.with["if-no-files-found"], "warn");
  for (const upload of uploads) {
    assert.equal(upload.with["retention-days"], 7);
    assert.doesNotMatch(upload.with.path, /\*|\.log|initial|rechecked|candidate-provenance/);
  }
});
