import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { once } from "node:events";
import { spawn, spawnSync } from "node:child_process";
import AdmZip from "adm-zip";
import { NATIVE_PROCESS_START_TIMEOUT_MS } from "./macos-upgrade-bubble.mjs";
import {
  baselineDefaultProfile,
  command,
  createFeedServer,
  digest,
  failureDiagnostic,
  guardRunner,
  main,
  newReport,
  parseArguments,
  regularBytes,
  stopProcessesPython,
  validateAppArchive,
  verifyBaseline,
  verifyCalibration,
  verifyCandidate,
  waitForChange
} from "./macos-upgrade-smoke.mjs";

const appName = "LINKa. смотри.app";
const args = (root) => [
  "--baseline-zip",
  path.join(root, "baseline.zip"),
  "--candidate-dir",
  path.join(root, "candidate"),
  "--expected-version",
  "4.5.1",
  "--arch",
  "arm64",
  "--report",
  path.join(root, "report.json")
];
function temporary(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "linka-upgrade-unit-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}
function appZip(additional = []) {
  const zip = new AdmZip();
  zip.addFile(`${appName}/Contents/Info.plist`, Buffer.from("synthetic plist"));
  for (const [name, data, mode = 0x81a4] of additional) {
    zip.addFile(name, Buffer.from(data));
    zip.getEntry(name).attr = (mode << 16) >>> 0;
  }
  return zip.toBuffer();
}
function candidate(t, transform = (value) => value) {
  const root = temporary(t);
  const stem = "linka.looks-4.5.1-mac-arm64";
  const files = new Map([
    [`${stem}.zip`, appZip()],
    [`${stem}.dmg`, Buffer.from("synthetic DMG")],
    [`${stem}.dmg.blockmap`, Buffer.from("synthetic blockmap")]
  ]);
  const feed = {
    version: "4.5.1",
    minimumSystemVersion: "12.0",
    releaseDate: "2026-12-24T10:00:00.000Z",
    files: [".zip", ".dmg"].map((extension) => {
      const name = stem + extension;
      return {
        url: name,
        size: files.get(name).length,
        sha512: digest(files.get(name), "sha512", "base64")
      };
    }),
    path: `${stem}.zip`,
    sha512: digest(files.get(`${stem}.zip`), "sha512", "base64"),
    size: files.get(`${stem}.zip`).length
  };
  files.set("latest-mac.yml", Buffer.from(JSON.stringify(feed)));
  const provenance = transform({
    version: "4.5.1",
    target: "darwin-arm64",
    productionQualified: false,
    genuineUpgradeQualified: false,
    hardwareQualified: false,
    published: false,
    files: [...files].map(([name, bytes]) => ({ name, bytes: bytes.length, sha256: digest(bytes) }))
  });
  for (const [name, bytes] of files) fs.writeFileSync(path.join(root, name), bytes);
  fs.writeFileSync(path.join(root, "candidate-provenance.json"), JSON.stringify(provenance));
  return { root, files, provenance, feed };
}
function rewriteFeed({ root, feed, provenance }) {
  const bytes = Buffer.from(JSON.stringify(feed));
  fs.writeFileSync(path.join(root, "latest-mac.yml"), bytes);
  const record = provenance.files.find((file) => file.name === "latest-mac.yml");
  Object.assign(record, { bytes: bytes.length, sha256: digest(bytes) });
  fs.writeFileSync(path.join(root, "candidate-provenance.json"), JSON.stringify(provenance));
}
function request(server, target, headers = {}, method = "GET") {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: "127.0.0.1",
        port: server.address().port,
        path: target,
        method,
        headers,
        signal: AbortSignal.timeout(5000)
      },
      (response) => {
        const chunks = [];
        response.on("data", (chunk) => chunks.push(chunk));
        response.on("error", (error) =>
          reject(
            Object.assign(error, {
              receivedBytes: Buffer.concat(chunks).length,
              expectedBytes: Number(response.headers["content-length"])
            })
          )
        );
        response.on("end", () =>
          resolve({
            status: response.statusCode,
            headers: response.headers,
            bytes: Buffer.concat(chunks)
          })
        );
      }
    );
    req.on("error", reject);
    req.end();
  });
}

test("native integration refuses an ordinary Mac; no local override argument exists", () => {
  assert.throws(() => guardRunner({}, "darwin", "arm64", "arm64"), /local execution forbidden/);
  const env = {
    GITHUB_ACTIONS: "true",
    RUNNER_ENVIRONMENT: "github-hosted",
    ImageOS: "macos15-arm64"
  };
  assert.doesNotThrow(() => guardRunner(env, "darwin", "arm64", "arm64"));
  assert.doesNotThrow(() => guardRunner({ ...env, ImageOS: "macos15" }, "darwin", "x64", "x64"));
  for (const invalid of [
    { ...env, GITHUB_ACTIONS: "false" },
    { ...env, RUNNER_ENVIRONMENT: "self-hosted" },
    { ...env, ImageOS: "ubuntu24" },
    { ...env, ImageOS: "macos15-arm64-extra" }
  ])
    assert.throws(() => guardRunner(invalid, "darwin", "arm64", "arm64"));
  assert.throws(() => guardRunner(env, "darwin", "x64", "arm64"));
  assert.throws(() => guardRunner(env, "linux", "arm64", "arm64"));
});

test("CLI requires every unique explicit absolute input and exact version/architecture", () => {
  const valid = args("/absolute");
  assert.equal(parseArguments(valid)["--arch"], "arm64");
  for (const invalid of [
    [],
    valid.slice(2),
    [...valid, "--local", "1"],
    [...valid, "--arch", "x64"],
    valid.map((value) => (value === "/absolute/baseline.zip" ? "relative.zip" : value)),
    valid.map((value) => (value === "arm64" ? "universal" : value)),
    valid.map((value) => (value === "4.5.1" ? "3.3.1" : value)),
    valid.map((value) => (value === "4.5.1" ? "4.5.1-beta.1" : value))
  ])
    assert.throws(() => parseArguments(invalid));
});

test("signed Bubble baseline scenarios are explicit and require a newer target", () => {
  for (const scenario of ["legacy", "bubble-off", "bubble-on"])
    assert.equal(
      parseArguments([...args("/absolute"), "--scenario", scenario])["--scenario"],
      scenario
    );
  assert.equal(parseArguments(args("/absolute"))["--scenario"], "legacy");
  assert.throws(() => parseArguments([...args("/absolute"), "--scenario", "automatic"]));
  for (const version of ["4.4.99", "4.5.0"])
    assert.throws(() =>
      parseArguments([
        ...args("/absolute").map((value) => (value === "4.5.1" ? version : value)),
        "--scenario",
        "bubble-on"
      ])
    );
  assert.throws(() => verifyBaseline("/missing", "arm64", "unknown"));
  for (const scenario of ["bubble-off", "bubble-on"]) {
    const report = newReport("4.5.1", "arm64", scenario);
    assert.equal(report.scenario, scenario);
    assert.deepEqual(report.fromTo, { from: "4.5.0", to: "4.5.1" });
    for (const name of [
      "bubbleConnected",
      "bubbleSurvivedInterruption",
      "bubbleIndependentBeforeRetry",
      "bubbleStoppedBeforeReplacement",
      "bubbleRestoredOnce",
      "bubbleIndependentAfterClose",
      "bubblePreferencesPreserved"
    ])
      assert.equal(report.tests[name], false);
  }
});

test("regular input rejects symlinks, directories, missing and oversized files", (t) => {
  const root = temporary(t);
  const file = path.join(root, "file");
  fs.writeFileSync(file, "bytes");
  fs.symlinkSync(file, path.join(root, "link"));
  assert.equal(regularBytes(file).toString(), "bytes");
  assert.throws(() => regularBytes(path.join(root, "link")));
  assert.throws(() => regularBytes(root));
  assert.throws(() => regularBytes(path.join(root, "missing")));
  assert.throws(() => regularBytes(file, 4));
  assert.throws(() => verifyBaseline(file, "arm64"), /baseline size mismatch/);
  assert.throws(() => verifyBaseline(file, "universal"));
});

test("default profile comes from baseline ASAR package metadata, never a guessed product name", () => {
  const metadata = { name: "linka.looks", version: "3.3.1" };
  assert.equal(
    baselineDefaultProfile(metadata, "/Users/runner"),
    "/Users/runner/Library/Application Support/linka.looks"
  );
  assert.equal(
    baselineDefaultProfile({ ...metadata, productName: "LINKa. смотри" }, "/Users/runner"),
    "/Users/runner/Library/Application Support/LINKa. смотри"
  );
  for (const productName of ["..", "../outside", "/absolute", "bad\\name", "bad:name"])
    assert.throws(() => baselineDefaultProfile({ ...metadata, productName }, "/Users/runner"));
  assert.throws(() => baselineDefaultProfile({ ...metadata, version: "4.5.0" }, "/Users/runner"));
  assert.equal(
    baselineDefaultProfile({ ...metadata, version: "4.5.0" }, "/Users/runner", "4.5.0"),
    "/Users/runner/Library/Application Support/linka.looks"
  );
  assert.throws(() =>
    baselineDefaultProfile({ ...metadata, version: "4.5.1" }, "/Users/runner", "4.5.1")
  );
  assert.throws(() => baselineDefaultProfile(metadata, "relative"));
});

test("calibration preservation checks each file and rejects changed or missing bytes", (t) => {
  const profile = temporary(t);
  const files = {
    "tobiifree-calibration.bin": Buffer.from([0, 1, 2, 255]),
    "tobiifree-software-calibration.json": Buffer.from('{"version":2}\n')
  };
  const expected = Object.fromEntries(
    Object.entries(files).map(([name, bytes]) => [name, digest(bytes)])
  );
  for (const [name, bytes] of Object.entries(files))
    fs.writeFileSync(path.join(profile, name), bytes);
  fs.writeFileSync(path.join(profile, "unrelated-cache"), "not calibration");
  assert.deepEqual(verifyCalibration(profile, expected), expected);
  for (const [name, bytes] of Object.entries(files)) {
    const file = path.join(profile, name);
    const changed = Buffer.from(bytes);
    changed[0] ^= 1;
    fs.writeFileSync(file, changed);
    assert.throws(() => verifyCalibration(profile, expected), /calibration bytes changed/);
    fs.unlinkSync(file);
    assert.throws(() => verifyCalibration(profile, expected), { code: "ENOENT" });
    fs.writeFileSync(file, bytes);
    assert.deepEqual(verifyCalibration(profile, expected), expected);
  }
});

test("candidate bytes are bound locally; JSON does not grant production qualification", (t) => {
  const { root, files } = candidate(t);
  const verified = verifyCandidate(root, "4.5.1", "arm64");
  assert.deepEqual(verified.zip, files.get("linka.looks-4.5.1-mac-arm64.zip"));
  assert.equal(newReport("4.5.1", "arm64").productionQualified, false);
  for (const name of ["downloadInterrupted", "baselineSurvivedInterruption", "retrySucceeded"])
    assert.equal(newReport("4.5.1", "arm64").tests[name], false);
  fs.writeFileSync(path.join(root, "linka.looks-4.5.1-mac-arm64.dmg"), "wrong DMG len");
  assert.throws(() => verifyCandidate(root, "4.5.1", "arm64"), /mismatch/);
});

test("candidate rejects missing files, digest mismatch, mixed arch and unpinned extras", (t) => {
  for (const mutate of [
    (value) => {
      value.target = "darwin-x64";
    },
    (value) => {
      value.files[0].sha256 = "0".repeat(64);
    },
    (value) => {
      value.files[0].name = "linka.looks-4.5.1-mac-x64.zip";
    },
    (value) => {
      value.productionQualified = true;
    },
    (value) => {
      value.files.push(value.files[0]);
    }
  ]) {
    const { root } = candidate(t, (value) => {
      mutate(value);
      return value;
    });
    assert.throws(() => verifyCandidate(root, "4.5.1", "arm64"));
  }
  const missing = candidate(t);
  fs.unlinkSync(path.join(missing.root, "linka.looks-4.5.1-mac-arm64.dmg"));
  assert.throws(() => verifyCandidate(missing.root, "4.5.1", "arm64"));
  const extra = candidate(t);
  fs.writeFileSync(path.join(extra.root, "unlisted"), "x");
  assert.throws(() => verifyCandidate(extra.root, "4.5.1", "arm64"), /unexpected/);
});

test("feed metadata cannot redirect updater off loopback or mix versions/architectures", (t) => {
  const item = candidate(t);
  item.feed.files[0].url = "https://example.invalid/candidate.zip";
  rewriteFeed(item);
  assert.throws(() => verifyCandidate(item.root, "4.5.1", "arm64"), /Mac updater URLs/);
});

test("candidate feed requires minimum macOS 12.0 and verifies optional primary ZIP size", (t) => {
  for (const minimum of [undefined, "11.0", "13.0", 12]) {
    const item = candidate(t);
    item.feed.minimumSystemVersion = minimum;
    rewriteFeed(item);
    assert.throws(
      () => verifyCandidate(item.root, "4.5.1", "arm64"),
      /Mac updater OS floor mismatch/
    );
  }
  const wrongSize = candidate(t);
  wrongSize.feed.size++;
  rewriteFeed(wrongSize);
  assert.throws(() => verifyCandidate(wrongSize.root, "4.5.1", "arm64"), /primary size mismatch/);
  const optionalSize = candidate(t);
  delete optionalSize.feed.size;
  rewriteFeed(optionalSize);
  assert.doesNotThrow(() => verifyCandidate(optionalSize.root, "4.5.1", "arm64"));
});

test("app ZIP checks local/central names and allows contained framework symlinks", () => {
  const framework = `${appName}/Contents/Frameworks/Example.framework`;
  const bytes = appZip([
    [`${framework}/Versions/A/Resources/data`, "x"],
    [`${framework}/Versions/Current`, "A", 0xa1ff],
    [`${framework}/Resources`, "Versions/Current/Resources", 0xa1ff]
  ]);
  assert.equal(validateAppArchive(bytes), appName);
  const mismatch = Buffer.from(appZip());
  mismatch[30] ^= 1;
  assert.throws(() => validateAppArchive(mismatch));
});

test("path validation rejects control characters but retains decomposed Cyrillic filenames", () => {
  const base = `${appName}/Contents`;
  for (const code of [...Array(32).keys(), 0x7f, 0x85]) {
    const text = `bad${String.fromCodePoint(code)}name`;
    assert.throws(() => baselineDefaultProfile({ name: text, version: "3.3.1" }, "/Users/runner"));
    assert.throws(() => validateAppArchive(appZip([[`${base}/${text}`, "x"]])));
    assert.throws(() => validateAppArchive(appZip([[`${base}/link`, text, 0xa1ff]])));
  }
  for (const filename of ["И\u0306.txt", "Е\u0308.txt"])
    assert.equal(validateAppArchive(appZip([[`${base}/${filename}`, "x"]])), appName);
});

test("app ZIP rejects traversal, symlink escapes/chains, aliases and foreign trees", () => {
  const base = `${appName}/Contents`;
  for (const entries of [
    [["../outside", "x"]],
    [[`${base}/../../outside`, "x"]],
    [["Other.app/Contents/Info.plist", "x"]],
    [[`${base}/link`, "/tmp/outside", 0xa1ff]],
    [[`${base}/link`, "../../../outside", 0xa1ff]],
    [[`${base}/link`, ".\u200c./outside", 0xa1ff]],
    [
      [`${base}/a`, "b", 0xa1ff],
      [`${base}/b`, "../../outside", 0xa1ff]
    ],
    [
      [`${base}/a`, "b", 0xa1ff],
      [`${base}/b`, "a", 0xa1ff]
    ],
    [
      [`${base}/a`, "target", 0xa1ff],
      [`${base}/a/file`, "x"]
    ],
    [
      [`${base}/File`, "x"],
      [`${base}/file`, "y"]
    ],
    [[`${base}/socket`, "x", 0xc1ff]]
  ])
    assert.throws(() => validateAppArchive(appZip(entries)), JSON.stringify(entries));
  const oversized = Buffer.from(appZip());
  const directory = oversized.readUInt32LE(oversized.length - 6);
  oversized.writeUInt32LE(512 * 1024 ** 2, directory + 24);
  assert.throws(() => validateAppArchive(oversized));
});

test("loopback feed serves exact bytes with bounded ranges, never traversal or arbitrary paths", async (t) => {
  const feed = createFeedServer(new Map([["asset.zip", Buffer.from("0123456789")]]));
  await new Promise((resolve) => feed.server.listen(0, "127.0.0.1", resolve));
  t.after(() => {
    feed.server.closeAllConnections();
    return new Promise((resolve) => feed.server.close(resolve));
  });
  assert.equal(feed.server.address().address, "127.0.0.1");
  assert.equal((await request(feed.server, "/asset.zip")).status, 404);
  feed.enable();
  assert.equal((await request(feed.server, "/asset.zip?noCache=1")).bytes.toString(), "0123456789");
  for (const [range, expected] of [
    ["bytes=2-4", "234"],
    ["bytes=8-", "89"],
    ["bytes=-3", "789"]
  ]) {
    const response = await request(feed.server, "/asset.zip", { Range: range });
    assert.equal(response.status, 206);
    assert.equal(response.bytes.toString(), expected);
  }
  for (const range of [
    "bytes=10-",
    "bytes=-0",
    "bytes=4-2",
    "bytes=1-2,4-5",
    "bytes=-",
    "bytes=-999999999999999999"
  ]) {
    assert.equal((await request(feed.server, "/asset.zip", { Range: range })).status, 416);
  }
  for (const target of [
    "/../asset.zip",
    "/%2e%2e/asset.zip",
    "/%61sset.zip",
    "//asset.zip",
    "/etc/passwd"
  ]) {
    assert.equal((await request(feed.server, target)).status, 404);
  }
  assert.equal((await request(feed.server, "/asset.zip", {}, "POST")).status, 404);
  assert.equal((await request(feed.server, "/asset.zip", {}, "HEAD")).bytes.length, 0);
});

test("loopback ZIP interruption persists until explicit retry and never counts a complete download", async (t) => {
  const zip = Buffer.from("0123456789");
  const feed = createFeedServer(
    new Map([
      ["asset.zip", zip],
      ["latest-mac.yml", Buffer.from("metadata")],
      ["asset.dmg", Buffer.from("disk image")]
    ])
  );
  await new Promise((resolve) => feed.server.listen(0, "127.0.0.1", resolve));
  t.after(() => {
    feed.server.closeAllConnections();
    return new Promise((resolve) => feed.server.close(resolve));
  });
  feed.enable();
  feed.interruptDownloads();
  assert.equal((await request(feed.server, "/asset.zip", {}, "HEAD")).bytes.length, 0);
  assert.equal(
    (await request(feed.server, "/asset.zip", { Range: "bytes=0-0" })).bytes.toString(),
    "0"
  );
  assert.equal(feed.interrupted.size, 0);
  assert.equal((await request(feed.server, "/latest-mac.yml")).bytes.toString(), "metadata");
  assert.equal((await request(feed.server, "/asset.dmg")).bytes.toString(), "disk image");
  feed.served.clear();
  for (const headers of [{}, {}, { Range: "bytes=2-5" }]) {
    await assert.rejects(request(feed.server, "/asset.zip", headers), (error) => {
      assert.equal(error.code, "ECONNRESET");
      assert.equal(error.expectedBytes, headers.Range ? 4 : zip.length);
      assert.equal(error.receivedBytes, error.expectedBytes / 2);
      return true;
    });
    assert.equal(feed.served.has("asset.zip"), false);
    assert.equal(feed.interrupted.has("asset.zip"), true);
  }
  feed.resumeDownloads();
  assert.deepEqual((await request(feed.server, "/asset.zip")).bytes, zip);
  assert.equal(feed.served.has("asset.zip"), true);
});

test("event-driven wait has success, finite timeout and immediate predicate failure", async (t) => {
  const root = temporary(t);
  const file = path.join(root, "done");
  const waiting = waitForChange(root, () => fs.existsSync(file), 1000);
  fs.writeFileSync(file, "done");
  assert.equal(await waiting, true);
  await assert.rejects(
    waitForChange(root, () => false, 20),
    { code: "DEADLINE" }
  );
  await assert.rejects(
    waitForChange(
      root,
      () => {
        throw new Error("predicate");
      },
      1000
    ),
    /predicate/
  );
});

test("failure diagnostic retains only fixed phase, operation, code, status and signal", () => {
  const error = Object.assign(new Error("private message"), {
    code: "ERR_ASSERTION",
    operation: "bubble-control",
    status: 2,
    signal: "SIGTERM",
    stderr: "private stderr",
    stack: "private stack",
    path: "/private/profile",
    spawnargs: ["--token", "private token"]
  });
  assert.deepEqual(failureDiagnostic("stop-relaunched", error), {
    phase: "stop-relaunched",
    operation: "bubble-control",
    code: "ERR_ASSERTION",
    exitCode: 2,
    signal: "SIGTERM"
  });
  assert.deepEqual(
    failureDiagnostic("cleanup", {
      operation: "owned-process-cleanup",
      code: "ETIMEDOUT",
      status: null,
      signal: "SIGKILL"
    }),
    {
      phase: "cleanup",
      operation: "owned-process-cleanup",
      code: "ETIMEDOUT",
      exitCode: null,
      signal: "SIGKILL"
    }
  );
});

test("failure diagnostic cannot expose unknown values or raw subprocess output", () => {
  const secret = "PRIVATE_DO_NOT_EMIT";
  for (const status of [-1, 256, 1.5, NaN, secret, null, undefined]) {
    const error = {
      code: secret,
      operation: secret,
      status,
      signal: secret,
      message: secret,
      stdout: secret,
      stderr: secret,
      stack: secret
    };
    const diagnostic = failureDiagnostic(secret, error);
    assert.deepEqual(diagnostic, {
      phase: "unknown",
      operation: null,
      code: "UNKNOWN",
      exitCode: null,
      signal: null
    });
    assert(!JSON.stringify(diagnostic).includes(secret));
  }
  assert.equal(
    failureDiagnostic("verify-calibration-handoff", {}).phase,
    "verify-calibration-handoff"
  );
  assert.equal(failureDiagnostic("verify-calibration-handoff", {}).code, "UNKNOWN");
});

test("real subprocess failure exposes its exit status but never stderr or arguments", () => {
  const secret = "PRIVATE_CHILD_OUTPUT";
  let error;
  try {
    command(process.execPath, ["-e", `process.stderr.write("${secret}"); process.exit(2);`]);
  } catch (caught) {
    error = caught;
  }
  assert(error);
  assert.deepEqual(failureDiagnostic("stop-relaunched", error), {
    phase: "stop-relaunched",
    operation: "platform-command",
    code: "UNKNOWN",
    exitCode: 2,
    signal: null
  });
  assert(!JSON.stringify(failureDiagnostic("stop-relaunched", error)).includes(secret));
});

test("Python cleanup diagnostics decode fixed markers without copying raw errors", () => {
  const secret = "PRIVATE_PYTHON_PATH_AND_MESSAGE";
  for (const [marker, expected] of [
    [
      "1 SUBPROCESS 0 1 0",
      { stage: "census", category: "SUBPROCESS", errno: null, returnCode: 1, assertion: null }
    ],
    [
      "2 OS 3 0 0",
      { stage: "register", category: "OS", errno: 3, returnCode: null, assertion: null }
    ],
    [
      "4 OS 255 0 0",
      { stage: "wait-term", category: "OS", errno: 255, returnCode: null, assertion: null }
    ],
    [
      "1 SUBPROCESS 0 -64 0",
      { stage: "census", category: "SUBPROCESS", errno: null, returnCode: -64, assertion: null }
    ],
    [
      "7 ASSERTION 0 0 1",
      {
        stage: "verify-pending",
        category: "ASSERTION",
        errno: null,
        returnCode: null,
        assertion: "owned process exit deadline"
      }
    ],
    [
      "8 ASSERTION 0 0 2",
      {
        stage: "verify-empty",
        category: "ASSERTION",
        errno: null,
        returnCode: null,
        assertion: "owned processes survived"
      }
    ]
  ]) {
    const diagnostic = failureDiagnostic("stop-relaunched", {
      operation: "owned-process-cleanup",
      status: 1,
      stderr: `ignored ${secret}\nLINKA_OWNED_CLEANUP ${marker}\r\n`
    });
    assert.deepEqual(diagnostic.python, expected);
    assert(!JSON.stringify(diagnostic).includes(secret));
  }
});

test("Python cleanup diagnostics reject malformed or out-of-range markers", () => {
  const secret = "PRIVATE_PYTHON_OUTPUT";
  for (const marker of [
    "9 OS 1 0 0",
    "1 PRIVATE 1 0 0",
    "1 OS -1 0 0",
    "1 OS 256 0 0",
    "1 OS 1.5 0 0",
    "1 OS 01 0 0",
    "1 SUBPROCESS 0 -65 0",
    "1 SUBPROCESS 0 256 0",
    "1 ASSERTION 0 0 3",
    `1 OS 1 0 0 ${secret}`
  ]) {
    assert.equal(
      failureDiagnostic("cleanup", {
        operation: "owned-process-cleanup",
        stderr: `LINKA_OWNED_CLEANUP ${marker}`
      }).python,
      undefined
    );
  }
  for (const stderr of [
    secret,
    `PermissionError: [Errno 1] ${secret}`,
    `${secret} LINKA_OWNED_CLEANUP 1 OS 1 0 0`,
    `LINKA_OWNED_CLEANUP 1 OS 1 0 0\n${secret}`,
    secret.repeat(100000) + "\nLINKA_OWNED_CLEANUP 1 OS 1 0 0",
    Buffer.from("LINKA_OWNED_CLEANUP 1 OS 1 0 0")
  ]) {
    const diagnostic = failureDiagnostic("cleanup", {
      operation: "owned-process-cleanup",
      stderr
    });
    assert.equal(diagnostic.python, undefined);
    assert(!JSON.stringify(diagnostic).includes(secret));
  }
  assert.equal(
    failureDiagnostic("cleanup", {
      operation: "bubble-control",
      stderr: "LINKA_OWNED_CLEANUP 1 OS 1 0 0"
    }).python,
    undefined
  );
});

test(
  "owned-process cleanup reports Python failures without raw output",
  { skip: process.platform !== "darwin" },
  (t) => {
    const root = temporary(t);
    const secret = "PRIVATE_PYTHON_COMMAND_AND_MESSAGE";
    for (const [expression, expected] of [
      [
        `subprocess.CalledProcessError(1, ["${secret}"])`,
        { category: "SUBPROCESS", errno: null, returnCode: 1 }
      ],
      [`PermissionError(1, "${secret}")`, { category: "OS", errno: 1, returnCode: null }],
      [
        `UnicodeDecodeError("utf-8", b"\\xff", 0, 1, "${secret}")`,
        { category: "UNICODE", errno: null, returnCode: null }
      ]
    ]) {
      const inject = `import subprocess
def fail(*args, **kwargs):
    raise ${expression}
subprocess.check_output = fail
`;
      const result = spawnSync(
        "/usr/bin/python3",
        ["-c", inject + stopProcessesPython, root, String(process.getuid())],
        {
          encoding: "utf8",
          timeout: NATIVE_PROCESS_START_TIMEOUT_MS,
          stdio: ["ignore", "pipe", "pipe"]
        }
      );
      assert.equal(result.error, undefined);
      assert.equal(result.status, 1);
      assert.deepEqual(
        failureDiagnostic("cleanup", {
          operation: "owned-process-cleanup",
          status: result.status,
          stderr: result.stderr
        }).python,
        { stage: "census", ...expected, assertion: null }
      );
      assert(!(result.stdout + result.stderr).includes(secret));
    }
  }
);

test(
  "owned-process cleanup preserves undecodable bytes in foreign OS paths",
  { skip: process.platform !== "darwin" },
  (t) => {
    const root = temporary(t);
    const inject = String.raw`import os, select, subprocess, sys
original_check_output = subprocess.check_output
def foreign_ps(args, **kwargs):
    assert args == ["/bin/ps", "-axww", "-o", "pid=,uid=,comm="]
    producer = r'import os,sys; sys.stdout.buffer.write(b"2147483647 "+str(os.getuid()).encode("ascii")+b" "+os.fsencode(sys.argv[1])+b"\xff/fixture-node\n")'
    return original_check_output([sys.executable, "-c", producer, root], **kwargs)
def forbidden(*args, **kwargs):
    raise AssertionError("foreign OS path must never be claimed")
subprocess.check_output = foreign_ps
select.kqueue = forbidden
os.kill = forbidden
`;
    const result = spawnSync(
      "/usr/bin/python3",
      ["-c", inject + stopProcessesPython, root, String(process.getuid())],
      {
        encoding: "utf8",
        timeout: NATIVE_PROCESS_START_TIMEOUT_MS,
        stdio: ["ignore", "pipe", "pipe"]
      }
    );
    assert.equal(result.error, undefined);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, "");
  }
);

test(
  "owned-process cleanup terminates only its native fixture",
  {
    skip: process.platform !== "darwin",
    timeout: 2 * NATIVE_PROCESS_START_TIMEOUT_MS + 20000
  },
  async (t) => {
    const root = temporary(t);
    const children = [];
    const launch = async (directory) => {
      fs.mkdirSync(directory, { mode: 0o700 });
      const executable = path.join(directory, "fixture-node");
      fs.copyFileSync(process.execPath, executable);
      fs.chmodSync(executable, 0o700);
      const child = spawn(
        executable,
        ["-e", 'process.stdout.write("fixture-ready"); process.stdin.resume();'],
        { stdio: ["pipe", "pipe", "ignore"] }
      );
      const exited = once(child, "exit", {
        signal: AbortSignal.timeout(2 * NATIVE_PROCESS_START_TIMEOUT_MS + 15000)
      });
      children.push({ child, exited, executable });
      await once(child, "spawn");
      const ready = await Promise.race([
        once(child.stdout, "data", {
          signal: AbortSignal.timeout(NATIVE_PROCESS_START_TIMEOUT_MS)
        }),
        exited.then(() => {
          throw new Error("Native fixture exited before readiness");
        })
      ]);
      assert.equal(ready[0].toString(), "fixture-ready");
      return child;
    };
    try {
      const bundle = path.join(root, "Owned fixture");
      await launch(bundle);
      const unrelated = await launch(path.join(root, "Other fixture"));
      assert.throws(
        () =>
          command("/usr/bin/python3", [
            "-c",
            stopProcessesPython,
            bundle,
            String(process.getuid() + 1)
          ]),
        (error) => {
          assert.equal(error.status, 1);
          assert.deepEqual(failureDiagnostic("cleanup", error).python, {
            stage: "validate",
            category: "ASSERTION",
            errno: null,
            returnCode: null,
            assertion: null
          });
          return true;
        }
      );
      const stop = () => {
        const result = spawnSync(
          "/usr/bin/python3",
          ["-c", stopProcessesPython, bundle, String(process.getuid())],
          { encoding: "utf8", timeout: 20000, stdio: ["ignore", "pipe", "pipe"] }
        );
        assert.equal(result.error, undefined);
        assert.equal(result.status, 0, result.stderr);
      };
      stop();
      await children[0].exited;
      assert.equal(children[0].child.signalCode, "SIGTERM");
      stop();
      const census = spawnSync("/bin/ps", ["-p", String(unrelated.pid), "-o", "uid=,comm="], {
        encoding: "utf8",
        timeout: 5000
      });
      assert.equal(census.status, 0);
      const match = census.stdout.trim().match(/^(\d+)\s+(.+)$/);
      assert(match);
      assert.equal(Number(match[1]), process.getuid());
      assert.equal(match[2], children[1].executable);
    } finally {
      for (const { child, exited } of children) {
        child.stdin.destroy();
        await exited;
      }
    }
  }
);

test("refusal writes fixed secret-free failure receipt without launching native integration", async (t) => {
  const root = temporary(t);
  // Missing baseline prevents any native launch even if these unit tests run on hosted macOS.
  const report = await main(args(root));
  assert.equal(report.status, "FAIL");
  assert.equal(report.productionQualified, false);
  assert.equal(report.tests.inputs, false);
  assert.equal(report.diagnostics.length, 1);
  assert.equal(report.diagnostics[0].phase, report.phase);
  assert.equal(report.diagnostics[0].operation, null);
  const text = fs.readFileSync(path.join(root, "report.json"), "utf8");
  assert(!text.includes(root));
  assert.deepEqual(JSON.parse(text), report);
  const original = text;
  await main(args(root));
  assert.equal(fs.readFileSync(path.join(root, "report.json"), "utf8"), original);
});
