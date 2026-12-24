const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { spawnSync } = require("node:child_process");
const Zip = require("adm-zip");
const yaml = require("yaml");
const { validateOrigin, validateArchive, stageInput } = require("./macos-candidate-input.cjs");

const MiB = 1024 ** 2;
const digest = (data, algorithm = "sha256", encoding = "hex") =>
  createHash(algorithm).update(data).digest(encoding);
function fixture(arch = "arm64", optional = false) {
  const expected = {
    repository: "linkasu/linka.looks-electron",
    runId: "123",
    toolingSha: "a".repeat(40),
    appSha: "b".repeat(40),
    version: "4.5.1",
    arch
  };
  const stem = `linka.looks-${expected.version}-mac-${arch}`;
  const payload = {
    [`${stem}.zip`]: Buffer.from("opaque signed application ZIP"),
    [`${stem}.dmg`]: Buffer.from("opaque signed disk image"),
    [`${stem}.dmg.blockmap`]: Buffer.from("block map")
  };
  if (optional) payload[`${stem}.zip.blockmap`] = Buffer.from("optional ZIP block map");
  const files = ["zip", "dmg"].map((extension) => {
    const url = `${stem}.${extension}`;
    return {
      url,
      size: payload[url].length,
      sha512: digest(payload[url], "sha512", "base64")
    };
  });
  payload["latest-mac.yml"] = Buffer.from(
    yaml.stringify({
      version: expected.version,
      files,
      path: files[0].url,
      sha512: files[0].sha512,
      minimumSystemVersion: "12.0",
      releaseDate: "2026-12-24T11:00:00.000Z"
    })
  );
  const provenance = {
    appSha: expected.appSha,
    target: `darwin-${arch}`,
    runtimeRunId: "98",
    runtimeRunAttempt: 1,
    artifactId: "99",
    artifactDigest: `sha256:${"c".repeat(64)}`,
    sourceSha: "ec07b2cd49c1c2c684e6643f0dab75cf5895ebca",
    runtimeSha256: "d".repeat(64),
    modelSha256: "b3e736c8b42f6b75f39c26076d13ac99a65e6d10ef43b92de13ac288953b430a",
    productionQualified: false,
    toolingSha: expected.toolingSha,
    candidateRunId: "123",
    candidateRunAttempt: "2",
    version: expected.version,
    files: [],
    genuineUpgradeQualified: false,
    hardwareQualified: false,
    published: false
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
    path: ".github/workflows/macos-candidate.yml",
    head_sha: expected.toolingSha
  };
  const artifact = {
    id: 456,
    name: `macos-candidate-${arch}-123-2`,
    expired: false,
    workflow_run: { id: 123, head_sha: expected.toolingSha }
  };
  const jobs = {
    total_count: 2,
    jobs: ["arm64", "x64"].map((jobArch, index) => ({
      id: 10 + index,
      name: `candidate-${jobArch}`,
      run_id: 123,
      run_attempt: 2,
      head_sha: expected.toolingSha,
      status: "completed",
      conclusion: "success"
    }))
  };
  const metadata = { run, artifact, artifacts: { total_count: 1, artifacts: [] }, jobs };
  const f = { expected, metadata, provenance, payload, stem };
  f.archive = (change = () => {}, serialize = (value) => JSON.stringify(value, null, 2) + "\n") => {
    const bytesByName = { ...payload };
    const receipt = structuredClone(provenance);
    receipt.files = Object.entries(bytesByName).map(([name, data]) => ({
      name,
      bytes: data.length,
      sha256: digest(data)
    }));
    change(bytesByName, receipt);
    const zip = new Zip();
    for (const [name, data] of Object.entries(bytesByName)) zip.addFile(name, data);
    zip.addFile("candidate-provenance.json", Buffer.from(serialize(receipt)));
    return f.seal(zip.toBuffer());
  };
  f.seal = (bytes) => {
    metadata.artifact.size_in_bytes = bytes.length;
    metadata.artifact.digest = `sha256:${digest(bytes)}`;
    metadata.artifacts.artifacts = [structuredClone(metadata.artifact)];
    return { bytes, origin: validateOrigin(metadata, expected) };
  };
  return f;
}
function parentDirectory(t) {
  const directory = fs.mkdtempSync(
    path.join(fs.realpathSync(os.tmpdir()), "mac-candidate-input-test-")
  );
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  return directory;
}
for (const arch of ["arm64", "x64"]) {
  for (const optional of [false, true]) {
    test(`validates exact ${arch} candidate archive, optional map=${optional}`, () => {
      const f = fixture(arch, optional);
      const { bytes, origin } = f.archive();
      const verified = validateArchive(bytes, origin, f.expected);
      assert.equal(verified.entries.length, optional ? 6 : 5);
      assert.equal(verified.provenance.appSha, f.expected.appSha);
      assert.equal(verified.provenance.toolingSha, origin.run.head_sha);
      assert(verified.entries.every((entry) => Buffer.isBuffer(entry.bytes)));
    });
  }
}
for (const [label, change] of [
  [
    "PR",
    (f) => {
      f.metadata.run.event = "pull_request";
    }
  ],
  [
    "fork",
    (f) => {
      f.metadata.run.head_repository.full_name = "fork/repo";
    }
  ],
  [
    "foreign repository",
    (f) => {
      f.metadata.run.repository.full_name = "foreign/repo";
    }
  ],
  [
    "wrong expected repository",
    (f) => {
      f.expected.repository = "foreign/repo";
    }
  ],
  [
    "branch",
    (f) => {
      f.metadata.run.head_branch = "feature";
    }
  ],
  [
    "workflow",
    (f) => {
      f.metadata.run.path += "@main";
    }
  ],
  [
    "tooling SHA",
    (f) => {
      f.metadata.run.head_sha = f.expected.appSha;
    }
  ],
  [
    "run ID",
    (f) => {
      f.metadata.run.id++;
    }
  ],
  [
    "cancelled",
    (f) => {
      f.metadata.run.conclusion = "cancelled";
    }
  ],
  [
    "nonterminal",
    (f) => {
      f.metadata.run.status = "in_progress";
    }
  ],
  [
    "zero attempt",
    (f) => {
      f.metadata.run.run_attempt = 0;
    }
  ],
  [
    "stale attempt",
    (f) => {
      f.metadata.jobs.jobs[0].run_attempt--;
    }
  ],
  [
    "failed other architecture",
    (f) => {
      f.metadata.jobs.jobs[1].conclusion = "failure";
    }
  ],
  [
    "job run",
    (f) => {
      f.metadata.jobs.jobs[0].run_id++;
    }
  ],
  [
    "job SHA",
    (f) => {
      f.metadata.jobs.jobs[0].head_sha = f.expected.appSha;
    }
  ],
  [
    "missing job",
    (f) => {
      f.metadata.jobs.jobs.pop();
      f.metadata.jobs.total_count--;
    }
  ],
  [
    "duplicate job name",
    (f) => {
      f.metadata.jobs.jobs[1].name = "candidate-arm64";
    }
  ],
  [
    "incomplete jobs",
    (f) => {
      f.metadata.jobs.total_count++;
    }
  ],
  [
    "duplicate listing ID",
    (f) => {
      f.metadata.jobs.jobs[1].id = 10;
    }
  ],
  [
    "expired",
    (f) => {
      f.metadata.artifact.expired = true;
    }
  ],
  [
    "artifact workflow run",
    (f) => {
      f.metadata.artifact.workflow_run.id++;
    }
  ],
  [
    "artifact workflow SHA",
    (f) => {
      f.metadata.artifact.workflow_run.head_sha = f.expected.appSha;
    }
  ],
  [
    "artifact architecture",
    (f) => {
      f.metadata.artifact.name = "macos-candidate-x64-123-2";
    }
  ],
  [
    "artifact stale attempt",
    (f) => {
      f.metadata.artifact.name = "macos-candidate-arm64-123-1";
    }
  ],
  [
    "missing membership",
    (f) => {
      f.metadata.artifacts.artifacts[0].id++;
    }
  ],
  [
    "incomplete artifacts",
    (f) => {
      f.metadata.artifacts.total_count++;
    }
  ],
  [
    "duplicate artifact name",
    (f) => {
      f.metadata.artifacts.artifacts.push({ ...f.metadata.artifact, id: 457 });
      f.metadata.artifacts.total_count++;
    }
  ],
  [
    "oversized listing",
    (f) => {
      f.metadata.artifacts.total_count = 1001;
    }
  ],
  [
    "unsafe ID",
    (f) => {
      f.expected.runId = "123/zip";
    }
  ],
  [
    "unsafe numeric ID",
    (f) => {
      f.metadata.artifact.id = Number.MAX_SAFE_INTEGER + 1;
    }
  ],
  [
    "oversized API archive",
    (f) => {
      f.metadata.artifact.size_in_bytes = 1024 * MiB + 1;
    }
  ],
  [
    "invalid API digest",
    (f) => {
      f.metadata.artifact.digest = "sha256:bad";
    }
  ],
  [
    "unstable version",
    (f) => {
      f.expected.version = "4.5.1-beta.1";
    }
  ],
  [
    "legacy version",
    (f) => {
      f.expected.version = "3.3.1";
    }
  ],
  [
    "unsupported architecture",
    (f) => {
      f.expected.arch = "universal";
    }
  ],
  [
    "short app SHA",
    (f) => {
      f.expected.appSha = "abc";
    }
  ],
  [
    "short tooling SHA",
    (f) => {
      f.expected.toolingSha = "abc";
    }
  ],
  [
    "oversized flat filename",
    (f) => {
      f.expected.version = `${"9".repeat(90)}.1.1`;
    }
  ]
]) {
  test(`origin rejects ${label} before archive validation`, () => {
    const f = fixture();
    f.archive();
    change(f);
    let originError;
    try {
      validateOrigin(f.metadata, f.expected);
    } catch (error) {
      originError = error;
    }
    assert(originError);
    assert.throws(
      () =>
        validateArchive(
          Buffer.from("not a ZIP"),
          {
            ...f.metadata,
            arch: f.expected.arch
          },
          f.expected
        ),
      (error) => error.message === originError.message
    );
  });
}
for (const [label, change] of [
  [
    "app SHA",
    (_, p) => {
      p.appSha = "e".repeat(40);
    }
  ],
  [
    "tooling SHA",
    (_, p) => {
      p.toolingSha = p.appSha;
    }
  ],
  [
    "run ID",
    (_, p) => {
      p.candidateRunId = "124";
    }
  ],
  [
    "attempt",
    (_, p) => {
      p.candidateRunAttempt = "1";
    }
  ],
  [
    "numeric attempt",
    (_, p) => {
      p.candidateRunAttempt = 2;
    }
  ],
  [
    "target",
    (_, p) => {
      p.target = "darwin-x64";
    }
  ],
  [
    "version",
    (_, p) => {
      p.version = "4.5.0";
    }
  ],
  [
    "source",
    (_, p) => {
      p.sourceSha = "e".repeat(40);
    }
  ],
  [
    "model",
    (_, p) => {
      p.modelSha256 = "e".repeat(64);
    }
  ],
  [
    "runtime hash",
    (_, p) => {
      p.runtimeSha256 = "E".repeat(64);
    }
  ],
  [
    "runtime ID",
    (_, p) => {
      p.runtimeRunId = "0";
    }
  ],
  [
    "runtime attempt",
    (_, p) => {
      p.runtimeRunAttempt = 0;
    }
  ],
  [
    "runtime artifact ID",
    (_, p) => {
      p.artifactId = "../99";
    }
  ],
  [
    "runtime artifact digest",
    (_, p) => {
      p.artifactDigest = "bad";
    }
  ],
  [
    "file hash",
    (_, p) => {
      p.files[0].sha256 = "e".repeat(64);
    }
  ],
  [
    "file size",
    (_, p) => {
      p.files[0].bytes++;
    }
  ],
  [
    "binary size",
    (_, p) => {
      p.files[0].bytes = 512 * MiB + 1;
    }
  ],
  [
    "expanded total",
    (_, p) => {
      p.files[0].bytes = 512 * MiB;
      p.files[1].bytes = 512 * MiB;
    }
  ],
  [
    "duplicate file",
    (_, p) => {
      p.files[1] = { ...p.files[0] };
    }
  ],
  [
    "path",
    (_, p) => {
      p.files[0].name = "../app.zip";
    }
  ],
  [
    "foreign architecture",
    (_, p) => {
      p.files[0].name = p.files[0].name.replace("arm64", "x64");
    }
  ],
  [
    "extra receipt key",
    (_, p) => {
      p.files[0].url = p.files[0].name;
    }
  ],
  [
    "missing qualification flag",
    (_, p) => {
      delete p.productionQualified;
    }
  ],
  [
    "missing mandatory map",
    (files, p) => {
      delete files[p.files[2].name];
      p.files.splice(2, 1);
    }
  ],
  [
    "unknown ZIP extra",
    (files) => {
      files["unknown.txt"] = Buffer.from("extra");
    }
  ]
]) {
  test(`archive rejects ${label}`, () => {
    const f = fixture();
    const { bytes, origin } = f.archive(change);
    assert.throws(() => validateArchive(bytes, origin, f.expected));
  });
}
for (const flag of [
  "productionQualified",
  "genuineUpgradeQualified",
  "hardwareQualified",
  "published"
]) {
  test(`rejects receipt claim ${flag}`, () => {
    const f = fixture();
    const { bytes, origin } = f.archive((_, receipt) => {
      receipt[flag] = true;
    });
    assert.throws(() => validateArchive(bytes, origin, f.expected));
  });
}
test("rejects API byte/digest disagreement and noncanonical JSON", () => {
  const f = fixture();
  const { bytes, origin } = f.archive();
  assert.throws(() => validateArchive(bytes.subarray(1), origin, f.expected));
  const corrupted = Buffer.from(bytes);
  corrupted[10] ^= 1;
  assert.throws(() => validateArchive(corrupted, origin, f.expected), /digest/);
  for (const serialize of [
    (p) => JSON.stringify(p),
    (p) => "\ufeff" + JSON.stringify(p, null, 2) + "\n",
    (p) =>
      JSON.stringify(p, null, 2).replace('"appSha":', '"published": false,\n  "appSha":') + "\n",
    (p) => JSON.stringify({ ...p, padding: "x".repeat(65536) }, null, 2) + "\n"
  ]) {
    const invalid = f.archive(() => {}, serialize);
    assert.throws(() => validateArchive(invalid.bytes, invalid.origin, f.expected));
  }
});
test("rejects unsafe ZIP headers and symlinks without payload inflation", () => {
  const f = fixture();
  const good = f.archive();
  for (const change of [
    (zip) => {
      zip.getEntry("candidate-provenance.json").attr = (0xa1ff << 16) >>> 0;
    },
    (zip) => {
      zip.getEntry(`${f.stem}.zip`).attr = (0xa1ff << 16) >>> 0;
    },
    (zip) => {
      zip.getEntry(`${f.stem}.zip`).entryName = "x/application.zip";
    },
    (zip) => {
      zip.getEntry(`${f.stem}.zip`).entryName = "latest-mac.yml";
    },
    (zip) => {
      zip.getEntry(`${f.stem}.zip`).entryName = "candidate-provenance.json";
    },
    (zip) => {
      zip.getEntry(`${f.stem}.zip`).comment = "not a CI member";
    }
  ]) {
    const zip = new Zip(good.bytes);
    change(zip);
    const invalid = f.seal(zip.toBuffer());
    assert.throws(() => validateArchive(invalid.bytes, invalid.origin, f.expected));
  }
  for (const mutate of [
    (bytes) => {
      bytes.writeUInt16LE(1, bytes.length - 18);
    },
    (bytes) => {
      bytes.writeUInt16LE(0xffff, bytes.length - 12);
    },
    (bytes) => {
      bytes.writeUInt32LE(65536, bytes.length - 10);
    },
    (bytes) => {
      bytes.writeUInt16LE(1, bytes.length - 2);
    },
    (bytes) => {
      const central = bytes.readUInt32LE(bytes.length - 6);
      bytes.writeUInt32LE(512 * MiB + 1, central + 24);
    },
    (bytes) => {
      const directory = bytes.readUInt32LE(bytes.length - 6);
      const central = bytes.indexOf(Buffer.from(`${f.stem}.zip`), directory) - 46;
      assert.equal(bytes.readUInt32LE(central), 0x02014b50);
      bytes.writeUInt32LE(512 * MiB + 1, central + 24);
    },
    (bytes) => {
      const central = bytes.readUInt32LE(bytes.length - 6);
      bytes.writeUInt16LE(45, central + 6);
    },
    (bytes) => {
      const central = bytes.readUInt32LE(bytes.length - 6);
      bytes.writeUInt32LE(65537, central + 20);
    },
    (bytes) => {
      const central = bytes.readUInt32LE(bytes.length - 6);
      bytes.writeUInt16LE(bytes.readUInt16LE(central + 8) | 1, central + 8);
    }
  ]) {
    const bytes = Buffer.from(good.bytes);
    mutate(bytes);
    const invalid = f.seal(bytes);
    assert.throws(() => validateArchive(invalid.bytes, invalid.origin, f.expected));
  }
});
test("stages exclusively with mode 600 and never unpacks the application", (t) => {
  const parent = parentDirectory(t);
  const f = fixture("x64", true);
  const { bytes } = f.archive();
  const first = stageInput(f.metadata, bytes, f.expected, parent);
  const second = stageInput(f.metadata, bytes, f.expected, parent);
  assert.notEqual(first.directory, second.directory);
  assert.equal(first.artifactId, "456");
  assert.equal(first.artifactDigest, f.metadata.artifact.digest);
  assert.equal(first.provenance.appSha, f.expected.appSha);
  assert.equal(fs.readdirSync(first.directory).length, 6);
  for (const name of fs.readdirSync(first.directory)) {
    assert(fs.lstatSync(path.join(first.directory, name)).isFile());
    assert.equal(fs.statSync(path.join(first.directory, name)).mode & 0o777, 0o600);
  }
  assert.deepEqual(
    fs.readFileSync(path.join(first.directory, `${f.stem}.zip`)),
    f.payload[`${f.stem}.zip`]
  );
});
test("bad feed cleans only the newly owned directory; untrusted parent is rejected", (t) => {
  const parent = parentDirectory(t);
  fs.writeFileSync(path.join(parent, "preserve.txt"), "user bytes");
  const f = fixture();
  for (const change of [
    (feed) => {
      feed.files[0].sha512 = "bad";
    },
    (feed) => {
      feed.files[0].url = feed.files[0].url.replace("arm64", "x64");
    },
    (feed) => {
      feed.version = "4.5.0";
    },
    (feed) => {
      feed.minimumSystemVersion = "11.0";
    }
  ]) {
    const invalid = f.archive((files, receipt) => {
      const feed = yaml.parse(files["latest-mac.yml"].toString());
      change(feed);
      files["latest-mac.yml"] = Buffer.from(yaml.stringify(feed));
      const item = receipt.files.find((file) => file.name === "latest-mac.yml");
      item.bytes = files["latest-mac.yml"].length;
      item.sha256 = digest(files["latest-mac.yml"]);
    });
    assert.throws(() => stageInput(f.metadata, invalid.bytes, f.expected, parent));
    assert.deepEqual(fs.readdirSync(parent), ["preserve.txt"]);
  }
  const good = f.archive();
  const link = path.join(parent, "link");
  fs.symlinkSync(parent, link);
  for (const directory of [".", link, path.join(parent, "missing")]) {
    assert.throws(() => stageInput(f.metadata, good.bytes, f.expected, directory));
  }
  assert.equal(fs.readFileSync(path.join(parent, "preserve.txt"), "utf8"), "user bytes");
});
test("CLI has explicit bounded file inputs and secret-free output", (t) => {
  const parent = parentDirectory(t);
  const f = fixture();
  const { bytes } = f.archive();
  const args = [];
  for (const [key, value] of Object.entries(f.metadata)) {
    const file = path.join(parent, `${key}.json`);
    fs.writeFileSync(file, JSON.stringify(value));
    args.push(`--${key}`, file);
  }
  for (const [key, value] of [
    ["app-sha", f.expected.appSha],
    ["tooling-sha", f.expected.toolingSha],
    ["version", f.expected.version],
    ["arch", f.expected.arch],
    ["repository", f.expected.repository],
    ["run-id", f.expected.runId]
  ])
    args.push(`--${key}`, value);
  const script = path.join(__dirname, "macos-candidate-input.cjs");
  const run = (extra, base = args) =>
    spawnSync(process.execPath, [script, ...base, ...extra], { encoding: "utf8" });
  const originOnly = run(["--origin-only", "true"]);
  assert.equal(originOnly.status, 0, originOnly.stderr);
  assert.equal(originOnly.stdout, "456\n");
  const zip = path.join(parent, "candidate.zip");
  fs.writeFileSync(zip, bytes);
  const normal = run(["--zip", zip, "--output-parent", parent]);
  assert.equal(normal.status, 0, normal.stderr);
  assert(fs.statSync(path.join(normal.stdout.trim(), "candidate-provenance.json")).isFile());
  for (const extra of [
    ["--origin-only", "true", "--zip", zip],
    ["--origin-only", "true", "--output-parent", parent],
    ["--origin-only", "false"],
    ["--zip", zip],
    ["--token", "do-not-log-this-secret"],
    ["--arch", "x64"]
  ]) {
    const rejected = run(extra);
    assert.notEqual(rejected.status, 0);
    assert.equal(rejected.stdout, "");
    assert.match(rejected.stderr, /BLOCKED/);
    assert.doesNotMatch(rejected.stderr, /do-not-log|Error:| at /);
  }
  fs.unlinkSync(path.join(parent, "run.json"));
  fs.symlinkSync(path.join(parent, "artifact.json"), path.join(parent, "run.json"));
  assert.notEqual(run(["--origin-only", "true"]).status, 0);
  fs.unlinkSync(path.join(parent, "run.json"));
  fs.writeFileSync(path.join(parent, "run.json"), "");
  fs.truncateSync(path.join(parent, "run.json"), 16 * MiB + 1);
  assert.notEqual(run(["--origin-only", "true"]).status, 0);
});
