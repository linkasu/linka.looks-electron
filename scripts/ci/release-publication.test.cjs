const assert = require("node:assert/strict");
const { test } = require("node:test");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createHash } = require("node:crypto");
const {
  publish,
  inspectState,
  verifyPrepared,
  extractQualification,
  verifyNotes
} = require("./release-publication.cjs");
const { prepare, releaseApi, request } = require("./release-publication-io.cjs");
const hash = (b) => createHash("sha256").update(b).digest("hex");
test("IDs are canonical bounded safe integer strings", async () => {
  const { positiveId } = require("./release-publication.cjs");
  for (const id of ["1", "1234567890123456", "9007199254740991"]) assert(positiveId(id));
  for (const id of [
    1,
    "0",
    "01",
    "-1",
    "1e3",
    "9007199254740992",
    "9999999999999999",
    "10000000000000000"
  ]) {
    assert(!positiveId(id));
    await assert.rejects(
      prepare(id, "unused", {
        request: () => {
          assert.fail("invalid ID reached API");
        }
      })
    );
  }
});
test("write job gets tooling from exact trusted git SHA, never a prepared code artifact", () => {
  const workflow = require("yaml").parse(
    fs.readFileSync(path.join(__dirname, "../../.github/workflows/release.yml"), "utf8")
  );
  for (const name of ["prepare", "publish"]) {
    const steps = workflow.jobs[name].steps;
    const checkout = steps.find((step) => step.uses === "actions/checkout@v4");
    assert.equal(checkout.with.ref, "${{ github.sha }}");
    assert.equal(checkout.with["persist-credentials"], false);
    assert(
      steps.some((step) => step.run?.includes('test "$(git rev-parse HEAD)" = "$GITHUB_SHA"'))
    );
    assert(!steps.some((step) => step.with?.name?.startsWith("publisher-")));
  }
  const steps = workflow.jobs.publish.steps;
  const checkout = steps.find((step) => step.uses === "actions/checkout@v4");
  assert.equal(checkout.with["sparse-checkout-cone-mode"], false);
  assert.deepEqual(checkout.with["sparse-checkout"].trim().split("\n"), [
    "/scripts/ci/release-publication.cjs",
    "/scripts/ci/release-publication-io.cjs"
  ]);
  assert(!steps.some((step) => /npm|build|candidate-io/.test(step.run || "")));
});
test("combined Mac run IDs are explicit manual inputs, never supplied by a Windows-only event", () => {
  const workflow = require("yaml").parse(
    fs.readFileSync(path.join(__dirname, "../../.github/workflows/release.yml"), "utf8")
  );
  const prepare = workflow.jobs.prepare.steps.find((step) => step.id === "prepare");
  for (const [input, environment] of [
    ["macos_candidate_run_id", "MACOS_CANDIDATE_RUN_ID"],
    ["macos_upgrade_run_id", "MACOS_UPGRADE_RUN_ID"]
  ]) {
    assert.equal(workflow.on.workflow_dispatch.inputs[input].type, "string");
    assert.equal(workflow.on.workflow_dispatch.inputs[input].required, false);
    assert.equal(
      prepare.env[environment],
      `\${{ github.event_name == 'workflow_dispatch' && inputs.${input} || '' }}`
    );
  }
  assert.equal(prepare.env.HARDWARE_EVIDENCE, undefined);
});
test("only manual prerelease bypasses the stable switch, with trusted origins and production approval", () => {
  const w = require("yaml").parse(
    fs.readFileSync(path.join(__dirname, "../../.github/workflows/release.yml"), "utf8")
  );
  assert.equal(w.on.workflow_dispatch.inputs.prerelease.type, "boolean");
  assert.equal(w.on.workflow_dispatch.inputs.prerelease.default, false);
  assert.equal(w.jobs.publish.environment, "release-production");
  assert.equal(w.jobs.publish.permissions.contents, "write");
  assert.equal(w.permissions.contents, "read");
  assert.equal(w.jobs.prepare.permissions?.contents, undefined);
  assert.equal(w.jobs.publish.needs, "prepare");
  const prepareStep = w.jobs.prepare.steps.find((step) => step.id === "prepare");
  assert.equal(
    prepareStep.env.PUBLICATION_PRERELEASE,
    "${{ github.event_name == 'workflow_dispatch' && inputs.prerelease == true && 'true' || 'false' }}"
  );
  const verify = w.jobs.publish.steps.find((step) => step.id === "verify");
  assert(verify.run.includes("verifyPrepared"));
  assert(verify.run.includes('"prerelease="+m.prerelease'));
  assert.equal(w.jobs.publish.outputs.prerelease, "${{ steps.verify.outputs.prerelease }}");
  assert.equal(w.jobs.publish.env?.PUBLICATION_PRERELEASE, undefined);
  for (const enabled of ["false", "true"]) {
    for (const event of ["workflow_run", "workflow_dispatch"]) {
      for (const prerelease of [false, true]) {
        for (const trusted of [true, false]) {
          for (const success of [true, false]) {
            const github = {
              repository: "linkasu/linka.looks-electron",
              ref: trusted ? "refs/heads/main" : "refs/heads/other",
              event_name: event,
              event: {
                workflow_run: {
                  conclusion: success ? "success" : "failure",
                  head_repository: { full_name: "linkasu/linka.looks-electron" }
                }
              }
            };
            for (const name of ["prepare", "publish"]) {
              const allowed = new Function(
                "vars",
                "github",
                "inputs",
                `return (${w.jobs[name].if});`
              )({ CI_V2_RELEASE_ENABLED: enabled }, github, { prerelease });
              assert.equal(
                allowed,
                trusted &&
                  (event === "workflow_dispatch" || success) &&
                  (enabled === "true" || (event === "workflow_dispatch" && prerelease))
              );
              github.repository = "foreign/repo";
              assert.equal(
                new Function("vars", "github", "inputs", `return (${w.jobs[name].if});`)(
                  { CI_V2_RELEASE_ENABLED: enabled },
                  github,
                  { prerelease }
                ),
                false
              );
              github.repository = "linkasu/linka.looks-electron";
            }
          }
        }
      }
    }
    for (const mode of ["false", "true", ""]) {
      assert.equal(
        new Function("vars", "needs", `return (${w.jobs.mirror.if});`)(
          { CI_V2_RELEASE_ENABLED: enabled },
          { publish: { outputs: { prerelease: mode } } }
        ),
        enabled === "true" && mode === "false"
      );
    }
  }
});
function fixture(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "publication-"));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const bytes = Buffer.from("candidate exact bytes");
  fs.writeFileSync(path.join(directory, "installer.exe"), bytes);
  fs.writeFileSync(path.join(directory, "release-notes.md"), "# 4.1.0\nReviewed notes\n");
  const manifest = {
    schema: "linka-release-publication-v1",
    repository: "linkasu/linka.looks-electron",
    version: "4.1.0",
    tag: "v4.1.0",
    prerelease: false,
    appSha: "a".repeat(40),
    candidateId: "12",
    candidateSha256: "b".repeat(64),
    qualificationRunId: "34",
    qualificationRunAttempt: 1,
    qualificationArtifactId: "56",
    qualificationSha256: "c".repeat(64),
    notes: {
      name: "release-notes.md",
      bytes: fs.statSync(path.join(directory, "release-notes.md")).size,
      sha256: hash(fs.readFileSync(path.join(directory, "release-notes.md")))
    },
    files: [{ name: "installer.exe", bytes: bytes.length, sha256: hash(bytes) }]
  };
  fs.writeFileSync(path.join(directory, "publication.json"), JSON.stringify(manifest));
  return { directory, manifest };
}
function fakeApi(manifest, initial = null, notes = "# 4.1.0\nReviewed notes\n") {
  let release = initial;
  let tag = initial && !initial.draft ? manifest.appSha : null;
  const writes = [];
  const api = {
    async read() {
      return { release: release && structuredClone(release), tagSha: tag };
    },
    async createDraft() {
      writes.push("create");
      release = {
        id: 1,
        tag_name: manifest.tag,
        target_commitish: manifest.appSha,
        body: notes,
        draft: true,
        prerelease: manifest.prerelease,
        assets: []
      };
    },
    async upload(id, file) {
      writes.push(`upload:${file.name}`);
      release.assets.push({ name: file.name, size: file.bytes, digest: `sha256:${file.sha256}` });
    },
    async publish() {
      writes.push("publish");
      release.draft = false;
      tag = manifest.appSha;
    }
  };
  return {
    api,
    writes,
    get release() {
      return release;
    }
  };
}
test("publisher tooling loads from two exact source files without dependencies or side effects", (t) => {
  const f = fixture(t),
    directory = path.join(f.directory, "tooling");
  fs.mkdirSync(directory);
  for (const name of ["release-publication.cjs", "release-publication-io.cjs"])
    fs.copyFileSync(path.join(__dirname, name), path.join(directory, name));
  require("node:child_process").execFileSync(
    process.execPath,
    [
      "-e",
      'require("./release-publication.cjs").verifyNotes("# Release 4.1.0\\nReviewed", "4.1.0");require("./release-publication-io.cjs")'
    ],
    { cwd: directory, env: { ...process.env, NODE_PATH: "" }, timeout: 10000 }
  );
});
test("prepared subject IDs cannot lose precision or change type", (t) => {
  const f = fixture(t);
  for (const id of [12, "9007199254740992", "10000000000000000"]) {
    fs.writeFileSync(
      path.join(f.directory, "publication.json"),
      JSON.stringify({ ...f.manifest, candidateId: id })
    );
    assert.throws(() => verifyPrepared(f.directory));
  }
});
test("first publication creates draft, uploads exact bytes and only then publishes", async (t) => {
  const f = fixture(t),
    remote = fakeApi(f.manifest);
  assert.equal((await publish(f.directory, remote.api)).status, "PUBLISHED");
  assert.deepEqual(remote.writes, ["create", "upload:installer.exe", "publish"]);
  assert.equal((await publish(f.directory, remote.api)).status, "ALREADY_PUBLISHED");
  assert.equal(remote.writes.length, 3);
});
test("prerelease-only candidate notes block automatic stable publication before any write", async (t) => {
  const f = fixture(t);
  const notes = "# 4.1.0\n\n<!-- release-channel: prerelease -->\n\nTester build only.\n";
  fs.writeFileSync(path.join(f.directory, "release-notes.md"), notes);
  f.manifest.notes = {
    name: "release-notes.md",
    bytes: Buffer.byteLength(notes),
    sha256: hash(Buffer.from(notes))
  };
  fs.writeFileSync(path.join(f.directory, "publication.json"), JSON.stringify(f.manifest));
  const remote = fakeApi(f.manifest);
  await assert.rejects(publish(f.directory, remote.api), /stable publication is forbidden/);
  assert.deepEqual(remote.writes, []);
  f.manifest.prerelease = true;
  fs.writeFileSync(path.join(f.directory, "publication.json"), JSON.stringify(f.manifest));
  assert.equal(verifyPrepared(f.directory).prerelease, true);
});
test("publication mode is immutable for existing drafts and published releases", async (t) => {
  const f = fixture(t);
  for (const prerelease of [true, false]) {
    for (const draft of [false, true]) {
      const manifest = { ...f.manifest, prerelease };
      const remote = fakeApi(manifest, {
        id: 1,
        tag_name: manifest.tag,
        target_commitish: manifest.appSha,
        body: "# 4.1.0\nReviewed notes\n",
        draft,
        prerelease: !prerelease,
        assets: []
      });
      fs.writeFileSync(path.join(f.directory, "publication.json"), JSON.stringify(manifest));
      assert.throws(
        () =>
          inspectState(
            { release: remote.release, tagSha: manifest.appSha },
            manifest,
            remote.release.body
          ),
        /release mode mismatch/
      );
      await assert.rejects(publish(f.directory, remote.api), /release mode mismatch/);
      assert.deepEqual(remote.writes, []);
    }
  }
});
for (const prerelease of [false, true]) {
  test(`sealed prerelease=${prerelease} controls draft and publish API bodies, not environment`, async (t) => {
    const f = fixture(t);
    f.manifest.prerelease = prerelease;
    fs.writeFileSync(path.join(f.directory, "publication.json"), JSON.stringify(f.manifest));
    const remote = fakeApi(f.manifest);
    const bodies = [];
    const previous = process.env.PUBLICATION_PRERELEASE;
    process.env.PUBLICATION_PRERELEASE = String(!prerelease);
    t.after(() => {
      if (previous === undefined) delete process.env.PUBLICATION_PRERELEASE;
      else process.env.PUBLICATION_PRERELEASE = previous;
    });
    const createDraft = remote.api.createDraft;
    const publishRelease = remote.api.publish;
    const api = releaseApi(async (_, options) => {
      bodies.push(options.body);
      if (options.method === "POST") {
        await createDraft();
        return remote.release;
      } else await publishRelease();
    });
    remote.api.createDraft = api.createDraft;
    remote.api.publish = api.publish;
    assert.equal((await publish(f.directory, remote.api)).status, "PUBLISHED");
    assert.equal(bodies[0].draft, true);
    assert.equal(bodies[0].prerelease, prerelease);
    assert.equal(bodies[0].make_latest, "false");
    assert.deepEqual(bodies[1], {
      draft: false,
      prerelease,
      make_latest: prerelease ? "false" : "true"
    });
    assert.equal((await publish(f.directory, remote.api)).status, "ALREADY_PUBLISHED");
    assert.equal(bodies.length, 2);
  });
}
test("missing or invalid sealed publication mode fails before API read or writer", async (t) => {
  const f = fixture(t);
  for (const prerelease of [undefined, null, "true", "false", 0, 1]) {
    fs.writeFileSync(
      path.join(f.directory, "publication.json"),
      JSON.stringify({ ...f.manifest, prerelease })
    );
    await assert.rejects(
      publish(f.directory, { read: () => assert.fail("invalid mode reached API") }),
      /prerelease must be boolean/
    );
  }
});
test("prepare rejects non-boolean publication mode before API calls", async () => {
  for (const prerelease of [null, "true", "false", 0, 1])
    await assert.rejects(
      prepare("34", "unused", {
        prerelease,
        request: () => assert.fail("invalid mode reached API")
      }),
      /prerelease must be boolean/
    );
});
test("prepare CLI rejects invalid explicit prerelease environment before API access", () => {
  for (const value of ["", "TRUE", "1", "null"]) {
    const result = require("node:child_process").spawnSync(
      process.execPath,
      [path.join(__dirname, "release-publication.cjs"), "prepare", "34", "unused"],
      { env: { ...process.env, PUBLICATION_PRERELEASE: value }, timeout: 10000 }
    );
    assert.equal(result.status, 1);
    assert.equal(result.stderr.toString().trim(), "PUBLICATION_PRERELEASE must be true or false");
  }
});
test("matching draft resumes only missing assets without overwrites", async (t) => {
  const f = fixture(t),
    remote = fakeApi(f.manifest);
  await remote.api.createDraft();
  await remote.api.upload(1, f.manifest.files[0]);
  remote.writes.length = 0;
  await publish(f.directory, remote.api);
  assert.deepEqual(remote.writes, ["publish"]);
});
for (const [name, mutate] of [
  [
    "unknown draft asset",
    (r) => r.assets.push({ name: "unknown", size: 1, digest: `sha256:${"d".repeat(64)}` })
  ],
  [
    "asset collision",
    (r) => r.assets.push({ name: "installer.exe", size: 1, digest: `sha256:${"d".repeat(64)}` })
  ],
  [
    "wrong app",
    (r) => {
      r.target_commitish = "d".repeat(40);
    }
  ],
  [
    "wrong notes",
    (r) => {
      r.body = "invented notes";
    }
  ],
  [
    "published incomplete",
    (r) => {
      r.draft = false;
    }
  ]
])
  test(name + " stops before mutation", async (t) => {
    const f = fixture(t),
      remote = fakeApi(f.manifest);
    await remote.api.createDraft();
    mutate(remote.release);
    remote.writes.length = 0;
    await assert.rejects(publish(f.directory, remote.api));
    assert.deepEqual(remote.writes, []);
  });
test("uncertain upload reconciles before retry, no duplicate upload", async (t) => {
  const f = fixture(t),
    remote = fakeApi(f.manifest);
  const upload = remote.api.upload;
  remote.api.upload = async (...args) => {
    await upload(...args);
    throw Object.assign(new Error("timeout"), { uncertain: true });
  };
  await publish(f.directory, remote.api);
  assert.deepEqual(remote.writes, ["create", "upload:installer.exe", "publish"]);
});
test("uncertain unchanged state retries only once; auth never retries", async (t) => {
  const f = fixture(t),
    remote = fakeApi(f.manifest);
  let calls = 0;
  remote.api.createDraft = async () => {
    calls++;
    throw Object.assign(new Error("timeout"), { uncertain: true });
  };
  await assert.rejects(publish(f.directory, remote.api));
  assert.equal(calls, 2);
  calls = 0;
  remote.api.createDraft = async () => {
    calls++;
    throw new Error("401");
  };
  await assert.rejects(publish(f.directory, remote.api));
  assert.equal(calls, 1);
});
test("altered prepared files cannot reach writer", async (t) => {
  const f = fixture(t),
    remote = fakeApi(f.manifest);
  fs.writeFileSync(path.join(f.directory, "installer.exe"), "changed");
  await assert.rejects(publish(f.directory, remote.api));
  assert.deepEqual(remote.writes, []);
  assert.throws(() => verifyPrepared(f.directory));
});
for (const kind of ["extra", "symlink"])
  test(`${kind} prepared file cannot reach writer`, async (t) => {
    const f = fixture(t),
      remote = fakeApi(f.manifest);
    if (kind === "extra") fs.writeFileSync(path.join(f.directory, "unexpected"), "unknown");
    else {
      fs.unlinkSync(path.join(f.directory, "installer.exe"));
      fs.symlinkSync(
        path.join(f.directory, "release-notes.md"),
        path.join(f.directory, "installer.exe")
      );
    }
    await assert.rejects(publish(f.directory, remote.api));
    assert.deepEqual(remote.writes, []);
  });
test("existing different tag stops before draft creation", async (t) => {
  const f = fixture(t),
    remote = fakeApi(f.manifest);
  remote.api.read = async () => ({ tagSha: "f".repeat(40), release: null });
  await assert.rejects(publish(f.directory, remote.api));
  assert.deepEqual(remote.writes, []);
});
test("notes must explicitly describe the selected version", () => {
  assert.throws(() => verifyNotes("# 4.0.0 notes", "4.1.0"));
  assert.equal(verifyNotes("# Release 4.1.0\nChanges", "4.1.0"), "# Release 4.1.0\nChanges");
});
test("qualification ZIP rejects corrupt, duplicate, nested and unexpected entries on real FS", (t) => {
  const Zip = require("adm-zip"),
    f = fixture(t);
  assert.throws(() => extractQualification(Buffer.from("corrupt"), path.join(f.directory, "bad")));
  for (const name of ["nested/qualification.json", "evil.txt"]) {
    const zip = new Zip();
    zip.addFile(name, Buffer.from("{}"));
    assert.throws(() =>
      extractQualification(zip.toBuffer(), path.join(f.directory, name.replaceAll("/", "-")))
    );
  }
});

function qualificationFixture(t, change = {}) {
  const f = fixture(t);
  const q = {
    schema: "linka-windows-qualification-v1",
    repository: f.manifest.repository,
    candidateId: "12",
    candidateSha256: "b".repeat(64),
    version: change.version || "4.1.0",
    appSha: "a".repeat(40),
    buildToolingSha: "a".repeat(40),
    installerSha256: hash(fs.readFileSync(path.join(f.directory, "installer.exe"))),
    harnessSha: "a".repeat(40),
    runId: "34",
    runAttempt: 1,
    mode: "release",
    status: "PASS",
    gates: {},
    reports: []
  };
  const reports = {};
  for (const suite of ["software", "packaged", "security", "upgrade"]) {
    const report = {
      schema: "linka-ci-gate-v1",
      suite,
      mode: q.mode,
      status: "PASS",
      candidateId: q.candidateId,
      candidateSha256: q.candidateSha256,
      installerSha256: q.installerSha256,
      harnessSha: q.harnessSha,
      runId: q.runId,
      runAttempt: 1,
      job: { software: "software", packaged: "windows", security: "security", upgrade: "windows" }[
        suite
      ],
      data: { claimed: true }
    };
    change.data?.(report, q);
    const bytes = Buffer.from(JSON.stringify(report));
    reports[`${suite}.json`] = bytes;
    q.gates[suite] = { status: "PASS", report: `${suite}.json` };
    q.reports.push({ name: `${suite}.json`, bytes: bytes.length, sha256: hash(bytes) });
  }
  change.q?.(q);
  change.reports?.(reports);
  const Zip = require("adm-zip"),
    zip = new Zip();
  zip.addFile("qualification.json", Buffer.from(JSON.stringify(q)));
  for (const [name, bytes] of Object.entries(reports)) zip.addFile(name, bytes);
  const archive = zip.toBuffer();
  const run = {
    id: 34,
    run_attempt: 1,
    repository: { full_name: q.repository },
    head_repository: { full_name: q.repository },
    head_branch: "main",
    path: ".github/workflows/windows-qualification.yml",
    head_sha: q.harnessSha,
    event: "workflow_dispatch",
    status: "completed",
    conclusion: "success",
    ...change.run
  };
  const artifact = {
    id: 56,
    name: "qualification-34-1",
    expired: false,
    size_in_bytes: archive.length,
    digest: `sha256:${hash(archive)}`,
    workflow_run: { id: 34, head_sha: q.harnessSha },
    ...change.artifact
  };
  const jobs = ["software", "windows", "security", "ready"].map((name) => ({
    name,
    run_id: 34,
    run_attempt: 1,
    head_sha: q.harnessSha,
    status: "completed",
    conclusion: "success"
  }));
  const candidate = {
    repository: q.repository,
    version: q.version,
    appSha: q.appSha,
    buildToolingSha: q.buildToolingSha,
    installer: { sha256: q.installerSha256 }
  };
  const calls = [];
  const options = {
    request: async (endpoint) => {
      calls.push(endpoint);
      if (endpoint.endsWith("/actions/runs/34")) return run;
      if (endpoint.includes("/artifacts?")) return { artifacts: [artifact] };
      if (endpoint.endsWith("/zip")) return archive;
      if (endpoint.includes("/jobs?")) return { jobs };
      throw new Error(`Unexpected endpoint: ${endpoint}`);
    },
    candidateIo: {
      resolveCandidate: async () => {
        calls.push("resolveCandidate");
        return { candidate, candidateId: "12", candidateSha256: q.candidateSha256 };
      },
      downloadCandidatePart: async () => {
        calls.push("download");
        throw new Error("test cannot publish");
      }
    }
  };
  return { ...f, q, archive, options, calls, candidate, jobs, run, artifact };
}
for (const version of ["4.5.1", "4.6.0", "5.0.0"])
  for (const prerelease of [false, true])
    test(`Windows qualification alone cannot prepare ${version}, prerelease=${prerelease}`, async (t) => {
      const f = qualificationFixture(t);
      f.candidate.version = version;
      f.options.prerelease = prerelease;
      await assert.rejects(
        prepare("34", path.join(f.directory, "out"), f.options),
        /requires combined Windows\/macOS qualification/
      );
      assert(!f.calls.includes("download"));
      assert(!fs.existsSync(path.join(f.directory, "out")));
    });

test("the write boundary also refuses a legacy sealed manifest for 4.5.1", (t) => {
  const f = fixture(t);
  f.manifest.version = "4.5.1";
  f.manifest.tag = "v4.5.1";
  fs.writeFileSync(path.join(f.directory, "publication.json"), JSON.stringify(f.manifest));
  assert.throws(
    () => verifyPrepared(f.directory),
    /requires combined Windows\/macOS qualification/
  );
});
for (const [name, change] of [
  ["cancelled actual producer", { run: { conclusion: "cancelled" } }],
  ["false workflow origin", { run: { path: ".github/workflows/evil.yml" } }],
  ["foreign origin", { run: { head_repository: { full_name: "foreign/repo" } } }],
  [
    "diagnostic JSON PASS",
    {
      q: (q) => {
        q.mode = "diagnostic";
      }
    }
  ],
  [
    "missing upgrade",
    {
      q: (q) => {
        delete q.gates.upgrade;
      }
    }
  ],
  [
    "report mismatch",
    {
      reports: (r) => {
        r["security.json"] = Buffer.from("{}");
      }
    }
  ],
  ["wrong artifact ZIP hash", { artifact: { digest: `sha256:${"f".repeat(64)}` } }]
])
  for (const prerelease of [false, true])
    test(`prepare prerelease=${prerelease} rejects ${name} before payload download or writer`, async (t) => {
      const f = qualificationFixture(t, change);
      f.options.prerelease = prerelease;
      await assert.rejects(prepare("34", path.join(f.directory, "out"), f.options));
      assert(!f.calls.includes("download"));
      assert(!fs.existsSync(path.join(f.directory, "out")));
    });
test("API-confirmed missing successful job cannot be replaced by JSON PASS", async (t) => {
  const f = qualificationFixture(t);
  f.jobs.pop();
  await assert.rejects(prepare("34", path.join(f.directory, "out"), f.options));
  assert(!f.calls.includes("download"));
});
test("qualification extraction checks full raw report map", (t) => {
  const f = qualificationFixture(t);
  const location = path.join(f.directory, "receipt");
  assert.equal(extractQualification(f.archive, location).runId, "34");
  assert.equal(fs.readdirSync(location).length, 5);
});
test("qualification ZIP rejects CRC corruption, symlinks, duplicates and oversized headers", (t) => {
  const f = qualificationFixture(t),
    Zip = require("adm-zip");
  for (const [name, mutate] of [
    [
      "symlink",
      (zip) => {
        zip.getEntry("software.json").attr = (0xa1ff << 16) >>> 0;
      }
    ],
    [
      "duplicate",
      (zip) => {
        zip.getEntry("packaged.json").entryName = "software.json";
      }
    ],
    [
      "oversized",
      (zip) => {
        zip.getEntry("software.json").header.size = 9 * 1024 ** 2;
      }
    ]
  ]) {
    const zip = new Zip(f.archive);
    mutate(zip);
    assert.throws(() => extractQualification(zip.toBuffer(), path.join(f.directory, name)));
  }
  const corrupt = Buffer.from(f.archive),
    zip = new Zip(corrupt);
  const entry = zip.getEntry("software.json");
  const offset = entry.header.offset;
  const start = offset + 30 + corrupt.readUInt16LE(offset + 26) + corrupt.readUInt16LE(offset + 28);
  corrupt[start] ^= 0xff;
  assert.throws(() => extractQualification(corrupt, path.join(f.directory, "crc")));
});
test("release API resolves annotated tag and independently lists assets", async () => {
  const calls = [];
  const api = releaseApi(async (endpoint) => {
    calls.push(endpoint);
    if (endpoint.includes("/git/ref/")) return { object: { type: "tag", sha: "b".repeat(40) } };
    if (endpoint.includes("/git/tags/")) return { object: { type: "commit", sha: "a".repeat(40) } };
    if (endpoint.includes("/assets?")) return [{ name: "actual" }];
    return [{ id: 45, tag_name: "v4.1.0", assets: [{ name: "stale embedded list" }] }];
  });
  const state = await api.read({ tag: "v4.1.0" });
  assert.equal(state.tagSha, "a".repeat(40));
  assert.equal(state.release.assets[0].name, "actual");
  assert.equal(calls.length, 4);
});
function laggingReleaseApi(f, change = {}) {
  let release = null;
  let assets = [];
  let staleAssets = false;
  const calls = [];
  const api = releaseApi((endpoint, options = {}) =>
    request(endpoint, {
      ...options,
      fetchImpl: async (url, init) => {
        const route = new URL(url).pathname;
        calls.push({ route, method: init.method });
        let result;
        if (init.method === "POST" && route.endsWith("/releases")) {
          release = { id: 45, ...JSON.parse(init.body) };
          result = { ...release, ...change.created };
        } else if (init.method === "POST") {
          const file = f.manifest.files[0];
          assets = [{ name: file.name, size: file.bytes, digest: `sha256:${file.sha256}` }];
          staleAssets = true;
          result = assets[0];
        } else if (init.method === "PATCH") {
          release.draft = false;
          result = release;
        } else if (route.includes("/git/ref/")) {
          if (!release || release.draft) return new Response(null, { status: 404 });
          result = { object: { type: "commit", sha: f.manifest.appSha } };
        } else if (route.endsWith("/releases")) {
          result = release ? change.listed || [] : [];
        } else if (route.endsWith("/assets")) {
          result = staleAssets ? [] : assets;
          staleAssets = false;
        } else if (route.endsWith("/releases/45")) {
          if (change.missing) return new Response(null, { status: 404 });
          result = { ...release, ...change.verified };
        } else assert.fail(`unexpected mock route: ${route}`);
        return Response.json(result, { status: init.method === "POST" ? 201 : 200 });
      }
    })
  );
  return { api, calls };
}
for (const prerelease of [false, true])
  test(`acknowledged create prerelease=${prerelease} anchors GET despite stale LIST; stale assets never reupload`, async (t) => {
    const f = fixture(t);
    f.manifest.prerelease = prerelease;
    fs.writeFileSync(path.join(f.directory, "publication.json"), JSON.stringify(f.manifest));
    const remote = laggingReleaseApi(f);
    assert.equal((await publish(f.directory, remote.api)).status, "PUBLISHED");
    assert.deepEqual(
      remote.calls.filter((c) => c.method !== "GET").map((c) => c.method),
      ["POST", "POST", "PATCH"]
    );
    assert(remote.calls.some((c) => c.route.endsWith("/releases/45") && c.method === "GET"));
    const before = remote.calls.length;
    assert.equal((await remote.api.read({ tag: "v9.9.9" })).release, null);
    assert(!remote.calls.slice(before).some((c) => c.route.endsWith("/releases/45")));
  });
test("startup discovery rejects duplicate drafts without any write", async () => {
  const api = releaseApi(async (endpoint) => {
    if (endpoint.includes("/git/ref/")) return null;
    assert(endpoint.includes("/releases?"));
    return [
      { id: 45, tag_name: "v4.1.0" },
      { id: 46, tag_name: "v4.1.0" }
    ];
  });
  await assert.rejects(api.read({ tag: "v4.1.0" }), /ambiguous existing/);
});
for (const [name, change] of [
  ["malformed response ID", { created: { id: "01" } }],
  ["wrong verified ID", { verified: { id: 46 } }],
  ["wrong verified tag", { verified: { tag_name: "v9.9.9" } }],
  ["wrong verified mode", { verified: { prerelease: true } }],
  ["wrong verified body", { verified: { body: "other" } }],
  ["wrong verified target", { verified: { target_commitish: "d".repeat(40) } }],
  ["conflicting listed ID", { listed: [{ id: 46, tag_name: "v4.1.0" }] }],
  [
    "duplicate listed releases",
    {
      listed: [
        { id: 45, tag_name: "v4.1.0" },
        { id: 46, tag_name: "v4.1.0" }
      ]
    }
  ],
  ["missing GET verification", { missing: true }]
])
  test(`acknowledged create rejects ${name} without another write`, async (t) => {
    const f = fixture(t);
    const remote = laggingReleaseApi(f, change);
    await assert.rejects(publish(f.directory, remote.api));
    assert.equal(remote.calls.filter((c) => c.method !== "GET").length, 1);
  });
test("acknowledged write stops at convergence deadline without retrying the write", async (t) => {
  const f = fixture(t);
  const remote = fakeApi(f.manifest);
  await remote.api.createDraft();
  remote.writes.length = 0;
  t.mock.timers.enable({ apis: ["Date"], now: 1000 });
  let reads = 0;
  const read = remote.api.read;
  remote.api.read = async () => {
    reads++;
    if (reads > 1) t.mock.timers.tick(15000);
    return read();
  };
  remote.api.upload = async () => remote.writes.push("upload:installer.exe");
  await assert.rejects(publish(f.directory, remote.api), /expected verified state/);
  assert.equal(reads, 3);
  assert.deepEqual(remote.writes, ["upload:installer.exe"]);
});
for (const [name, mutate] of [
  [
    "unknown asset",
    (asset) => {
      asset.name = "unknown";
    }
  ],
  [
    "wrong digest",
    (asset) => {
      asset.digest = `sha256:${"d".repeat(64)}`;
    }
  ]
])
  test(`acknowledged upload rejects ${name} immediately rather than polling it away`, async (t) => {
    const f = fixture(t);
    const remote = fakeApi(f.manifest);
    await remote.api.createDraft();
    remote.writes.length = 0;
    const upload = remote.api.upload;
    remote.api.upload = async (...args) => {
      await upload(...args);
      mutate(remote.release.assets[0]);
    };
    let reads = 0;
    const read = remote.api.read;
    remote.api.read = () => {
      reads++;
      return read();
    };
    await assert.rejects(publish(f.directory, remote.api), /unknown existing|digest mismatch/);
    assert.equal(reads, 2);
    assert.deepEqual(remote.writes, ["upload:installer.exe"]);
  });
test("GitHub artifact ZIP requests negotiate JSON media type but return exact bytes", async () => {
  const endpoint = "/repos/linkasu/linka.looks-electron/actions/artifacts/13344045411/zip";
  const bytes = Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x00, 0xff]);
  const result = await request(endpoint, {
    binary: true,
    fetchImpl: async (url, { headers }) => {
      assert.equal(String(url), `https://api.github.com${endpoint}`);
      if (headers.Accept === "application/octet-stream") return new Response(null, { status: 415 });
      assert.equal(headers.Accept, "application/vnd.github+json");
      assert.equal(headers["Cache-Control"], "no-cache");
      return new Response(bytes);
    }
  });
  assert(Buffer.isBuffer(result));
  assert.deepEqual(result, bytes);
});
test("GitHub adapter never follows writes or leaks token on redirected artifact requests", async (t) => {
  const original = process.env.GH_TOKEN;
  process.env.GH_TOKEN = "test-only-token";
  t.after(() => {
    if (original === undefined) delete process.env.GH_TOKEN;
    else process.env.GH_TOKEN = original;
  });
  const calls = [];
  const fetchImpl = async (url, options) => {
    calls.push({ url: String(url), options });
    if (calls.length === 1)
      return new Response(null, {
        status: 302,
        headers: { location: "https://release-assets.githubusercontent.com/asset" }
      });
    return new Response(Buffer.from("zip"));
  };
  await request("/repos/linkasu/linka.looks-electron/actions/artifacts/1/zip", {
    binary: true,
    fetchImpl
  });
  assert.equal(calls[0].options.headers.Authorization, "Bearer test-only-token");
  assert(!calls[1].options.headers.Authorization);
  calls.length = 0;
  await assert.rejects(
    request("/repos/linkasu/linka.looks-electron/releases", { method: "POST", body: {}, fetchImpl })
  );
  assert.equal(calls.length, 1);
});
function completeFixture(t, change = {}) {
  const version = change.version || "4.1.0";
  const name = `linka.looks-${version}-win-x64.exe`;
  const base = require("./candidate-contract.test.cjs").fixture().candidate;
  const material = (q) => {
    const packages = {
      "": { version: q.version },
      "node_modules/vue": { version: "3.5.44" },
      "node_modules/@vue/server-renderer": { version: "3.5.44" },
      "node_modules/@linkasu/tobii-electron": {
        version: "0.2.20",
        resolved:
          "https://github.com/linkasu/linka-tobii-electron/releases/download/v0.2.20/linkasu-tobii-electron-0.2.20.tgz",
        integrity:
          "sha512-yufRSOOczxIdcYAornz3TytKRfCQf+FbD8ZuqrS9qj02sPJrr1xs8hy2pMtUphwP9s+gVqLXEXoDxACmGbeg0w=="
      }
    };
    const lock = Buffer.from(JSON.stringify({ packages }));
    const inventory = {
      schema: 1,
      builder: "26.16.1",
      app: q.appSha,
      tooling: q.buildToolingSha,
      lockSha256: hash(lock),
      installers: [{ name, sha256: q.installerSha256 }],
      pins: Object.entries(packages).map(([path, pkg]) => ({ path, ...pkg })),
      packaged: [
        {
          target: "dist/win-unpacked/resources",
          asarSha256: "d".repeat(64),
          packages: [{ path: "package.json", version: q.version }]
        }
      ]
    };
    const provenance = {
      schema: 1,
      version: q.version,
      platform: "windows",
      signing: "unsigned",
      app: q.appSha,
      tooling: q.buildToolingSha,
      run: "78",
      files: [{ name, size: Buffer.byteLength("candidate exact bytes"), sha256: q.installerSha256 }]
    };
    const audit = {
      auditReportVersion: 2,
      vulnerabilities: {},
      metadata: { vulnerabilities: { total: 0 } }
    };
    const reviewed = require("./release-security-audit.cjs").verify({
      inventory,
      provenance,
      audit,
      lock
    });
    const bindings = {
      inventorySha256: hash(Buffer.from(JSON.stringify(inventory))),
      auditSha256: hash(Buffer.from(JSON.stringify(audit)))
    };
    return { lock, inventory, provenance, audit, reviewed, bindings };
  };
  const f = qualificationFixture(t, {
    ...change,
    data(report, q) {
      if (report.suite === "software")
        report.data = {
          workflowRunId: "91",
          checkRunId: "92",
          appSha: q.appSha,
          conclusion: "success"
        };
      if (report.suite === "packaged")
        report.data = {
          installedExecutable: "d".repeat(64),
          model: {
            "model.lpk": { sha256: "e".repeat(64), size: 2 },
            "lp-electron.exe": { sha256: "f".repeat(64), size: 2 }
          },
          resources: { modelSha256: "e".repeat(64), runtimeSha256: "f".repeat(64) },
          hardware: "NOT_TESTED",
          assertions: ["version", "reader", "editor", "model", "draft"]
        };
      if (report.suite === "security")
        report.data = {
          ...material(q).reviewed,
          ...material(q).bindings,
          candidateInstallerSha256: q.installerSha256
        };
      if (report.suite === "upgrade")
        report.data = {
          status: "PASS",
          oldVersion: "4.0.0",
          newVersion: q.version,
          oldProcessExited: true,
          settingsPreserved: true,
          archivePreserved: true,
          mediaPreserved: true,
          unknownFieldsPreserved: true,
          draftPreserved: true,
          nsisRestartResponsive: true,
          stages: require("./real-upgrade-contract.cjs").UPGRADE_STAGES,
          oldProcessExit: { exitCode: 0, signalCode: null },
          restart: { automaticNSISRestart: true, responding: true },
          baseline: {
            version: base.baseline.version,
            source: base.baseline.sourceSha,
            url: base.baseline.installer.url,
            size: base.baseline.installer.bytes,
            sha256: base.baseline.installer.sha256
          }
        };
      change.data?.(report, q);
    }
  });
  const payload = fs.readFileSync(path.join(f.directory, "installer.exe"));
  const record = (name, bytes) => ({ name, bytes: bytes.length, sha256: hash(bytes) });
  const c = f.candidate;
  Object.assign(c, {
    ...base,
    version: f.q.version,
    appSha: f.q.appSha,
    buildToolingSha: f.q.buildToolingSha,
    buildRunId: "78",
    buildRunAttempt: 1,
    resources: { modelSha256: "e".repeat(64), runtimeSha256: "f".repeat(64) },
    installer: {
      ...record(name, payload),
      sha512: createHash("sha512").update(payload).digest("base64")
    },
    artifacts: {}
  });
  const inputs = {
    windows: {
      [name]: payload,
      [`${name}.blockmap`]: Buffer.from("blockmap"),
      "latest.yml": Buffer.from(
        JSON.stringify({
          version: c.version,
          path: name,
          sha512: c.installer.sha512,
          files: [{ url: name, sha512: c.installer.sha512, size: payload.length }]
        })
      ),
      "provenance-windows.json": Buffer.from(JSON.stringify(material(f.q).provenance))
    },
    sources: {
      [`source-notices-windows-${version}.tar.gz`]: Buffer.from("source archive exact bytes"),
      "release-notes.md": Buffer.from(`# Release ${version}\nReviewed selected app notes\n`)
    },
    security: {
      "package-lock.json": material(f.q).lock,
      "inventory.json": Buffer.from(JSON.stringify(material(f.q).inventory)),
      "audit.json": Buffer.from(JSON.stringify(material(f.q).audit)),
      "security-signoff.json": Buffer.from(
        JSON.stringify({
          ...material(f.q).reviewed,
          ...material(f.q).bindings,
          provenanceSha256: hash(Buffer.from(JSON.stringify(material(f.q).provenance)))
        })
      )
    }
  };
  for (const [kind, files] of Object.entries(inputs))
    c.artifacts[kind] = {
      id: String(Object.keys(c.artifacts).length + 100),
      name: require("./candidate-contract.cjs").partName(kind, c.buildRunId, c.buildRunAttempt),
      bytes: 1,
      sha256: "d".repeat(64),
      files: Object.entries(files).map(([n, b]) => record(n, b))
    };
  f.options.candidateIo.resolveCandidate = async () => ({
    candidate: c,
    candidateId: "12",
    candidateSha256: f.q.candidateSha256,
    run: { id: 78, head_sha: c.buildToolingSha }
  });
  f.options.candidateIo.downloadCandidatePart = async (_, kind, directory) => {
    f.calls.push(`download:${kind}`);
    fs.mkdirSync(directory);
    for (const [name, bytes] of Object.entries(inputs[kind]))
      fs.writeFileSync(path.join(directory, name), bytes);
    require("./candidate-contract.cjs").verifyCandidateFiles(c, kind, directory);
  };
  f.options.macCompatibility = {
    download: async (directory) => {
      f.calls.push("mac-download");
      fs.writeFileSync(path.join(directory, "pinned-mac-compatibility.bin"), "unchanged fixture");
    }
  };
  const output = path.join(f.directory, "prepared");
  return { ...f, c, inputs, output };
}
test("valid qualification seals candidate source, notes and sanitized provenance without builds", async (t) => {
  const f = completeFixture(t),
    { output } = f;
  assert.equal((await prepare("34", output, f.options)).status, "PREPARED");
  const manifest = verifyPrepared(output);
  assert.equal(manifest.prerelease, false);
  assert(manifest.files.some((file) => file.name === "release-provenance.json"));
  assert(
    !manifest.files.some((file) =>
      ["security.json", "upgrade.json", "audit.json"].includes(file.name)
    )
  );
  const provenance = JSON.parse(fs.readFileSync(path.join(output, "release-provenance.json")));
  assert.deepEqual(provenance.resources, f.c.resources);
  assert.equal(provenance.scope.hardware, "NOT_TESTED");
  assert(!provenance.files.some((file) => file.name === "release-provenance.json"));
});
test("full release qualification can seal a prerelease without changing qualification mode", async (t) => {
  const f = completeFixture(t);
  f.options.prerelease = true;
  assert.equal((await prepare("34", f.output, f.options)).status, "PREPARED");
  assert.equal(f.q.mode, "release");
  assert.equal(verifyPrepared(f.output).prerelease, true);
});
test("automatic preparation honors the prerelease-only channel of exact candidate notes", async (t) => {
  const f = completeFixture(t);
  const notes = Buffer.from(
    "# Release 4.1.0\n\n<!-- release-channel: prerelease -->\n\nTester only.\n"
  );
  f.inputs.sources["release-notes.md"] = notes;
  Object.assign(
    f.c.artifacts.sources.files.find((file) => file.name === "release-notes.md"),
    {
      bytes: notes.length,
      sha256: hash(notes)
    }
  );
  f.options.prerelease = false;
  assert.equal((await prepare("34", f.output, f.options)).status, "PREPARED");
  const manifest = verifyPrepared(f.output);
  assert.equal(manifest.prerelease, true);
  assert.equal(manifest.notes.sha256, hash(notes));
  assert.equal(f.q.mode, "release");
});
function reusedFixture(t, reused = ["security"]) {
  const f = completeFixture(t, {
    q: (q) => {
      q.runAttempt = 2;
    },
    run: { run_attempt: 2 },
    artifact: { name: "qualification-34-2" },
    data: (report) => {
      report.runAttempt = reused.includes(report.job) ? 1 : 2;
    }
  });
  for (const [index, job] of f.jobs.entries())
    Object.assign(job, {
      id: 126672617680 + index,
      run_attempt: 2,
      started_at: "2026-11-04T15:14:17Z",
      completed_at: "2026-11-04T15:14:55Z"
    });
  const originalJobs = f.jobs
    .filter((job) => reused.includes(job.name))
    .map((job) => ({
      ...job,
      id: job.name === "security" ? 126663304113 : 126663304114,
      run_attempt: 1
    }));
  const read = f.options.request;
  f.options.request = async (endpoint, options) => {
    if (endpoint.includes("/attempts/1/jobs?")) {
      f.calls.push(endpoint);
      return { jobs: originalJobs };
    }
    return read(endpoint, options);
  };
  return { ...f, originalJobs };
}
test("successful original security remains eligible when latest API projects it onto attempt two", async (t) => {
  const f = reusedFixture(t);
  assert.notEqual(f.jobs.find((job) => job.name === "security").id, f.originalJobs[0].id);
  assert.equal((await prepare("34", f.output, f.options)).status, "PREPARED");
  assert.equal(f.calls.filter((call) => call.includes("/attempts/1/jobs?")).length, 1);
});
test("older producing-job API is cached across reused security and two Windows gate reports", async (t) => {
  const f = reusedFixture(t, ["security", "windows"]);
  assert.equal((await prepare("34", f.output, f.options)).status, "PREPARED");
  assert.equal(f.calls.filter((call) => call.includes("/attempts/1/jobs?")).length, 1);
});
for (const [name, mutate] of [
  [
    "missing original",
    (f) => {
      f.originalJobs.length = 0;
    }
  ],
  [
    "wrong original head",
    (f) => {
      f.originalJobs[0].head_sha = "0".repeat(40);
    }
  ],
  [
    "wrong original run",
    (f) => {
      f.originalJobs[0].run_id = 35;
    }
  ],
  [
    "wrong original attempt",
    (f) => {
      f.originalJobs[0].run_attempt = 2;
    }
  ],
  [
    "wrong original name",
    (f) => {
      f.originalJobs[0].name = "other";
    }
  ],
  [
    "cancelled original",
    (f) => {
      f.originalJobs[0].conclusion = "cancelled";
    }
  ],
  [
    "failed original",
    (f) => {
      f.originalJobs[0].conclusion = "failure";
    }
  ],
  [
    "different start time",
    (f) => {
      f.originalJobs[0].started_at = "2026-11-04T15:13:17Z";
    }
  ],
  [
    "different finish time",
    (f) => {
      f.originalJobs[0].completed_at = "2026-11-04T15:15:55Z";
    }
  ],
  [
    "missing timestamp proof",
    (f) => {
      delete f.originalJobs[0].started_at;
    }
  ],
  [
    "failed root qualification",
    (f) => {
      f.run.conclusion = "failure";
    }
  ]
])
  test(`reused gate rejects ${name} before any payload download`, async (t) => {
    const f = reusedFixture(t);
    mutate(f);
    await assert.rejects(prepare("34", f.output, f.options));
    assert(!f.calls.some((call) => call.startsWith("download:")));
    assert(!fs.existsSync(f.output));
  });

async function combinedFixture(t) {
  const f = completeFixture(t, { version: "4.5.1" });
  const { fileRecord } = require("./release-publication.cjs");
  const { HARDWARE_CHECKS } = require("./macos-qualification-contract.cjs");
  const directory = path.join(f.directory, "mac-payload");
  fs.mkdirSync(directory);
  for (const arch of ["arm64", "x64"]) {
    for (const extension of ["zip", "dmg", "dmg.blockmap"])
      fs.writeFileSync(
        path.join(directory, `linka.looks-4.5.1-mac-${arch}.${extension}`),
        `${arch}/${extension}`
      );
    fs.writeFileSync(path.join(directory, `provenance-macos-${arch}.json`), "{}\n");
  }
  fs.writeFileSync(path.join(directory, "latest-mac.yml"), "version: 4.5.1\n");
  const candidatePair = {
    runId: "20",
    runAttempt: 3,
    arm64: {
      artifactId: "21",
      digest: "sha256:" + "c".repeat(64),
      zipSha256: hash(Buffer.from("arm64/zip")),
      candidateAsarSha256: "e".repeat(64)
    },
    x64: {
      artifactId: "22",
      digest: "sha256:" + "d".repeat(64),
      zipSha256: hash(Buffer.from("x64/zip"))
    }
  };
  const hardware = {
    schema: "linka-macos-hardware-evidence-v1",
    appSha: f.c.appSha,
    version: f.c.version,
    status: "PASS",
    device: "ET5",
    arch: "arm64",
    candidate: candidatePair,
    checks: Object.fromEntries(HARDWARE_CHECKS.map((key) => [key, true])),
    evidence: [{ name: "manual-report.json", sha256: "f".repeat(64) }]
  };
  const cells = [];
  const { newReport } = await import("./macos-upgrade-smoke.mjs");
  for (const arch of ["arm64", "x64"])
    for (const scenario of ["legacy", "bubble-off", "bubble-on"])
      cells.push({
        arch,
        scenario,
        appSha: f.c.appSha,
        version: f.c.version,
        runId: "30",
        currentAttempt: 2,
        producingAttempt: 1,
        producingJobId: String(100 + cells.length),
        artifactId: String(200 + cells.length),
        harnessSha: "1".repeat(40),
        reportSha256: "2".repeat(64),
        originSha256: "3".repeat(64),
        candidateRunId: "20",
        candidateAttempt: 3,
        candidateToolingSha: f.c.appSha,
        candidateArtifactId: candidatePair[arch].artifactId,
        candidateDigest: candidatePair[arch].digest,
        candidateZipSha256: candidatePair[arch].zipSha256,
        candidateAsarSha256: "e".repeat(64),
        candidateProvenanceSha256: hash(Buffer.from("{}\n")),
        requiredChecks: Object.keys(newReport("4.5.1", arch, scenario).tests).sort()
      });
  const qualification = {
    schema: "linka-macos-qualification-v1",
    repository: f.c.repository,
    appSha: f.c.appSha,
    version: f.c.version,
    candidatePair,
    upgrade: { runId: "30", runAttempt: 2, harnessSha: "1".repeat(40) },
    cells,
    hardware,
    hardwareEvidenceSha256: hash(Buffer.from(JSON.stringify(hardware))),
    files: fs
      .readdirSync(directory)
      .sort()
      .map((name) => fileRecord(directory, name))
  };
  const seal = () =>
    fs.writeFileSync(
      path.join(directory, "macos-qualification.json"),
      JSON.stringify(qualification, null, 2) + "\n"
    );
  seal();
  f.options.macCandidateRunId = "20";
  f.options.macUpgradeRunId = "30";
  f.options.hardwareEvidence = hardware;
  f.options.macIo = {
    qualifyMac: async (params) => {
      f.calls.push("mac-qualify");
      assert.equal(fs.existsSync(f.output), false);
      assert.equal(params.appSha, f.c.appSha);
      assert.equal(params.candidateRunId, "20");
      assert.equal(params.upgradeRunId, "30");
      return {
        directory,
        qualification,
        files: fs
          .readdirSync(directory)
          .sort()
          .map((name) => fileRecord(directory, name))
      };
    }
  };
  const request = f.options.request;
  f.options.request = async (endpoint, options) => {
    if (endpoint.endsWith("/actions/runs/20"))
      return {
        id: 20,
        run_attempt: 3,
        head_sha: f.c.appSha,
        status: "completed",
        conclusion: "success"
      };
    if (endpoint.endsWith("/actions/runs/30"))
      return {
        id: 30,
        run_attempt: 2,
        head_sha: "1".repeat(40),
        status: "completed",
        conclusion: "success"
      };
    return request(endpoint, options);
  };
  return { ...f, macDirectory: directory, macQualification: qualification, sealMac: seal };
}

test("combined publication seals both native architectures without legacy carry-forward", async (t) => {
  const f = await combinedFixture(t);
  assert.equal((await prepare("34", f.output, f.options)).status, "PREPARED");
  const manifest = verifyPrepared(f.output);
  assert.equal(manifest.schema, "linka-release-publication-v2");
  assert.equal(manifest.macOS.candidateRunId, "20");
  assert.equal(manifest.macOS.candidateRunAttempt, 3);
  assert.equal(manifest.macOS.upgradeRunId, "30");
  assert(!f.calls.includes("mac-download"));
  for (const arch of ["arm64", "x64"])
    assert(manifest.files.some((file) => file.name === `linka.looks-4.5.1-mac-${arch}.zip`));
  assert(!manifest.files.some((file) => file.name.includes("3.3.1")));
});

test("combined prepare refuses missing or failed Mac qualification before any output", async (t) => {
  const f = await combinedFixture(t);
  f.options.macIo.qualifyMac = async () => {
    throw new Error("Missing upgrade-bubble-on-arm64");
  };
  await assert.rejects(prepare("34", f.output, f.options), /Missing upgrade-bubble-on-arm64/);
  assert.equal(fs.existsSync(f.output), false);
});

test("combined write boundary rejects mixed source, incomplete cells, missing ARM and changed bytes", async (t) => {
  for (const mutate of [
    (f) => {
      f.macQualification.appSha = "0".repeat(40);
    },
    (f) => {
      f.macQualification.cells.pop();
    },
    (f) => {
      f.macQualification.hardware.checks.primaryDisplayChanged = false;
    },
    (f) => {
      f.macQualification.candidatePair.runAttempt = 2;
    },
    (f) => {
      const name = "linka.looks-4.5.1-mac-arm64.zip";
      fs.unlinkSync(path.join(f.macDirectory, name));
      f.macQualification.files = f.macQualification.files.filter((file) => file.name !== name);
    }
  ]) {
    const f = await combinedFixture(t);
    mutate(f);
    f.sealMac();
    await assert.rejects(prepare("34", f.output, f.options));
  }
  const f = await combinedFixture(t);
  await prepare("34", f.output, f.options);
  fs.appendFileSync(path.join(f.output, "linka.looks-4.5.1-mac-arm64.zip"), "changed");
  let writes = 0;
  await assert.rejects(
    publish(f.output, {
      read() {
        writes++;
      }
    })
  );
  assert.equal(writes, 0);
});

test("combined publisher remains dependency-free and reconciles every uncertain upload once", async (t) => {
  const f = await combinedFixture(t);
  await prepare("34", f.output, f.options);
  const manifest = verifyPrepared(f.output);
  const tooling = path.join(f.directory, "isolated-publisher");
  fs.mkdirSync(tooling);
  for (const name of ["release-publication.cjs", "release-publication-io.cjs"])
    fs.copyFileSync(path.join(__dirname, name), path.join(tooling, name));
  require("node:child_process").execFileSync(
    process.execPath,
    ["-e", 'require("./release-publication.cjs").verifyPrepared(process.argv[1])', f.output],
    { cwd: tooling, env: { ...process.env, NODE_PATH: "" }, timeout: 10000 }
  );
  const remote = fakeApi(
    manifest,
    null,
    fs.readFileSync(path.join(f.output, "release-notes.md"), "utf8")
  );
  const upload = remote.api.upload;
  remote.api.upload = async (...args) => {
    await upload(...args);
    throw Object.assign(new Error("uncertain upload"), { uncertain: true });
  };
  assert.equal((await publish(f.output, remote.api)).status, "PUBLISHED");
  assert.equal(remote.writes.length, manifest.files.length + 2);
  assert.equal(new Set(remote.writes).size, remote.writes.length);
  assert.equal((await publish(f.output, remote.api)).status, "ALREADY_PUBLISHED");
  assert.equal(remote.writes.length, manifest.files.length + 2);
});

test("combined prerelease keeps all gates and rejects a final Mac rerun race", async (t) => {
  const f = await combinedFixture(t);
  f.options.prerelease = true;
  await prepare("34", f.output, f.options);
  assert.equal(verifyPrepared(f.output).prerelease, true);
  const raced = await combinedFixture(t);
  const read = raced.options.request;
  raced.options.request = async (endpoint, options) => {
    const result = await read(endpoint, options);
    return endpoint.endsWith("/actions/runs/20") ? { ...result, run_attempt: 4 } : result;
  };
  await assert.rejects(prepare("34", raced.output, raced.options), /Mac rerun raced/);
  assert.equal(fs.existsSync(path.join(raced.output, "publication.json")), false);
  let writes = 0;
  await assert.rejects(
    publish(raced.output, {
      read() {
        writes++;
      }
    })
  );
  assert.equal(writes, 0);
});

test("owner-deferred monitors remain NOT_TESTED and their disclosure is mandatory in release notes", async (t) => {
  const f = await combinedFixture(t);
  const { MAC_HARDWARE_LIMITATION } = require("./release-publication.cjs");
  const hardware = f.macQualification.hardware;
  hardware.status = "LIMITED_ACCEPTANCE";
  hardware.checks.primaryDisplayChanged = "NOT_TESTED";
  hardware.checks.primaryDisplayRestored = "NOT_TESTED";
  hardware.deferral = {
    checks: ["primaryDisplayChanged", "primaryDisplayRestored"],
    approvedBy: "release-owner",
    recordedAt: "2026-12-25T13:00:00.000Z",
    disclosure: MAC_HARDWARE_LIMITATION
  };
  f.macQualification.hardwareEvidenceSha256 = hash(Buffer.from(JSON.stringify(hardware)));
  f.sealMac();
  await prepare("34", f.output, f.options);
  const manifest = verifyPrepared(f.output);
  const notes = fs.readFileSync(path.join(f.output, "release-notes.md"), "utf8");
  const original = fs.readFileSync(path.join(f.output, "candidate-release-notes.md"), "utf8");
  assert.equal(original, f.inputs.sources["release-notes.md"].toString());
  assert(notes.includes(MAC_HARDWARE_LIMITATION));
  assert.equal(hardware.checks.primaryDisplayChanged, "NOT_TESTED");
  assert(manifest.files.some((file) => file.name === "candidate-release-notes.md"));
  fs.writeFileSync(path.join(f.output, "release-notes.md"), original);
  manifest.notes = require("./release-publication.cjs").fileRecord(f.output, "release-notes.md");
  fs.writeFileSync(path.join(f.output, "publication.json"), JSON.stringify(manifest));
  assert.throws(() => verifyPrepared(f.output), /disclosure/);
});
test("a newer software PASS cannot authorize a report from the original failed software execution", async (t) => {
  const f = reusedFixture(t, ["software"]);
  Object.assign(f.originalJobs[0], {
    conclusion: "failure",
    started_at: "2026-11-04T15:10:17Z",
    completed_at: "2026-11-04T15:10:55Z"
  });
  await assert.rejects(prepare("34", f.output, f.options));
  assert(!f.calls.some((call) => call.startsWith("download:")));
});
for (const [name, change] of [
  [
    "missing corresponding source",
    (f) => {
      delete f.inputs.sources["source-notices-windows-4.1.0.tar.gz"];
    }
  ],
  [
    "source substitution",
    (f) => {
      f.inputs.sources["source-notices-windows-4.1.0.tar.gz"] = Buffer.from("different source");
    }
  ],
  [
    "missing reviewed notes",
    (f) => {
      delete f.inputs.sources["release-notes.md"];
    }
  ],
  [
    "changed baseline source",
    (f) => {
      f.c.baseline.sourceSha = "0".repeat(40);
    }
  ],
  [
    "changed resource approval",
    (f) => {
      f.c.resources.modelSha256 = "0".repeat(64);
    }
  ],
  [
    "changed runtime approval",
    (f) => {
      f.c.resources.runtimeSha256 = "0".repeat(64);
    }
  ],
  [
    "changed security inventory",
    (f) => {
      f.inputs.security["inventory.json"] = Buffer.from("{}");
    }
  ]
])
  test(`prepare blocks ${name} before output or Mac fetch`, async (t) => {
    const f = completeFixture(t);
    change(f);
    await assert.rejects(prepare("34", f.output, f.options));
    assert(!f.calls.includes("mac-download"));
    if (name.includes("approval") || name === "changed baseline source")
      assert(
        !f.calls.some((call) => call.startsWith("download:")),
        "candidate context mismatch must fail before payload downloads"
      );
    assert(!fs.existsSync(f.output));
  });
