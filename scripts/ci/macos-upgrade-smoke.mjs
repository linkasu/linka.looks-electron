// Explicit disposable-VM diagnostic. Candidate JSON binds bytes, not GitHub origin.
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { execFileSync, spawn } from "node:child_process";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { inflateRawSync } from "node:zlib";
import AdmZip from "adm-zip";
import macArtifacts from "./macos-artifacts.cjs";
import compatibility from "./release-artifacts-mac-compat.cjs";
import bubbleBaseline from "./macos-bubble-baseline.cjs";
import {
  connectBubbleProbe,
  loadBubbleControl,
  observeBubbleExit,
  singleBubbleAgent
} from "./macos-upgrade-bubble.mjs";

const { pins } = compatibility;
const builderRequire = createRequire(import.meta.resolve("electron-builder"));
const asar = builderRequire("@electron/asar");
const MiB = 1024 ** 2;
const appName = "LINKa. смотри.app";
const unsafePathText = /[\\:]|\p{Cc}/u;
const diagnosticPhases = new Set([
  "validate-arguments",
  "validate-runner",
  "verify-inputs",
  "verify-bundles",
  "discover-profile",
  "stop-baseline-discovery",
  "prepare-fixtures",
  "interrupted-download",
  "verify-interruption",
  "observe-bubble-exit",
  "stop-interrupted-baseline",
  "update-handoff",
  "verify-replacement",
  "wait-relaunch",
  "verify-bubble-relaunch",
  "verify-bubble-independent",
  "stop-relaunched",
  "verify-calibration-handoff",
  "launch-candidate",
  "verify-candidate-ipc",
  "verify-preserved-media",
  "stop-candidate",
  "verify-preserved-data",
  "cleanup",
  "complete"
]);
const diagnosticCodes = new Set([
  "ERR_ASSERTION",
  "DEADLINE",
  "ETIMEDOUT",
  "ENOENT",
  "ENOTDIR",
  "EACCES",
  "EPERM",
  "EIO",
  "ECONNREFUSED",
  "ENOTEMPTY",
  "ENOMEM",
  "ABORT_ERR"
]);
const cleanupStages = [
  "validate",
  "census",
  "register",
  "signal-term",
  "wait-term",
  "signal-kill",
  "wait-kill",
  "verify-pending",
  "verify-empty"
];
const cleanupCategories = new Set([
  "ASSERTION",
  "SUBPROCESS",
  "UNICODE",
  "OS",
  "TYPE",
  "VALUE",
  "OTHER"
]);
export function failureDiagnostic(phase, error) {
  let python;
  if (
    error?.operation === "owned-process-cleanup" &&
    typeof error.stderr === "string" &&
    error.stderr.length <= MiB
  ) {
    const fields = error.stderr.trimEnd().split(/\r?\n/).at(-1).split(" ");
    const [marker, stage, category, errno, returnCode, assertion] = fields;
    if (
      fields.length === 6 &&
      marker === "LINKA_OWNED_CLEANUP" &&
      /^[0-8]$/.test(stage) &&
      cleanupCategories.has(category) &&
      /^(?:0|[1-9]\d{0,2})$/.test(errno) &&
      Number(errno) <= 255 &&
      /^-?(?:0|[1-9]\d{0,2})$/.test(returnCode) &&
      Number(returnCode) >= -64 &&
      Number(returnCode) <= 255 &&
      /^[0-2]$/.test(assertion)
    ) {
      python = {
        stage: cleanupStages[Number(stage)],
        category,
        errno: Number(errno) || null,
        returnCode: Number(returnCode) || null,
        assertion: [null, "owned process exit deadline", "owned processes survived"][
          Number(assertion)
        ]
      };
    }
  }
  return {
    phase: diagnosticPhases.has(phase) ? phase : "unknown",
    operation: [
      "bubble-control",
      "bubble-exit-witness",
      "owned-process-cleanup",
      "platform-command"
    ].includes(error?.operation)
      ? error.operation
      : null,
    code: diagnosticCodes.has(error?.code) ? error.code : "UNKNOWN",
    exitCode:
      Number.isInteger(error?.status) && error.status >= 0 && error.status <= 255
        ? error.status
        : null,
    signal: ["SIGTERM", "SIGKILL", "SIGABRT", "SIGSEGV", "SIGBUS"].includes(error?.signal)
      ? error.signal
      : null,
    ...(python ? { python } : {})
  };
}
export const digest = (bytes, algorithm = "sha256", encoding = "hex") =>
  createHash(algorithm).update(bytes).digest(encoding);

export function guardRunner(env, platform, nativeArch, requestedArch) {
  assert(
    env.GITHUB_ACTIONS === "true" &&
      env.RUNNER_ENVIRONMENT === "github-hosted" &&
      /^macos\d+(?:-arm64)?$/.test(env.ImageOS ?? "") &&
      platform === "darwin" &&
      ["arm64", "x64"].includes(requestedArch) &&
      nativeArch === requestedArch,
    "fresh GitHub-hosted native macOS runner required; local execution forbidden"
  );
}

export function parseArguments(args) {
  const keys = ["--baseline-zip", "--candidate-dir", "--expected-version", "--arch", "--report"];
  const options = {};
  for (let i = 0; i < args.length; i += 2) {
    assert(
      [...keys, "--scenario"].includes(args[i]) && args[i + 1] && !Object.hasOwn(options, args[i])
    );
    options[args[i]] = args[i + 1];
  }
  const scenario = options["--scenario"] ?? "legacy";
  delete options["--scenario"];
  assert.deepEqual(Object.keys(options).sort(), [...keys].sort(), "all explicit inputs required");
  for (const key of ["--baseline-zip", "--candidate-dir", "--report"])
    assert(path.isAbsolute(options[key]), "absolute paths required");
  assert(["arm64", "x64"].includes(options["--arch"]), "native architecture required");
  assert(/^[1-9]\d*\.\d+\.\d+$/.test(options["--expected-version"]));
  assert.notEqual(options["--expected-version"], "3.3.1");
  assert(["legacy", "bubble-off", "bubble-on"].includes(scenario), "unknown upgrade scenario");
  if (scenario !== "legacy") {
    const version = options["--expected-version"].split(".").map(Number);
    assert(version.every(Number.isSafeInteger));
    assert(
      version[0] > 4 ||
        (version[0] === 4 && (version[1] > 5 || (version[1] === 5 && version[2] > 0))),
      "Bubble upgrade requires a target newer than the frozen 4.5.0 baseline"
    );
  }
  options["--scenario"] = scenario;
  return options;
}

export function regularBytes(file, maximum = 1024 * MiB, allowEmpty = false) {
  const fd = fs.openSync(
    file,
    fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK
  );
  try {
    const stat = fs.fstatSync(fd);
    assert(
      stat.isFile() && (allowEmpty || stat.size > 0) && stat.size <= maximum,
      "bounded regular file required"
    );
    // Read a bounded snapshot even if another process grows the file after fstat.
    const bytes = Buffer.alloc(stat.size);
    let offset = 0;
    while (offset < bytes.length) {
      const read = fs.readSync(fd, bytes, offset, bytes.length - offset, offset);
      assert(read > 0, "input changed while reading");
      offset += read;
    }
    if (!allowEmpty) assert.equal(fs.fstatSync(fd).size, stat.size, "input changed while reading");
    return bytes;
  } finally {
    fs.closeSync(fd);
  }
}

export function verifyCalibration(profile, expected) {
  return Object.fromEntries(
    Object.entries(expected).map(([name, before]) => {
      const after = digest(regularBytes(path.join(profile, name), MiB));
      assert.equal(after, before, `calibration bytes changed: ${name}`);
      return [name, after];
    })
  );
}

export function verifyBaseline(file, arch, scenario = "legacy") {
  assert(["legacy", "bubble-off", "bubble-on"].includes(scenario));
  const pin =
    scenario === "legacy"
      ? pins.find((item) => item.name === `linka.looks-3.3.1-mac-${arch}.zip`)
      : bubbleBaseline.artifacts[arch]?.zip;
  assert(pin, "published baseline architecture required");
  const bytes = regularBytes(file, pin.size);
  assert.equal(bytes.length, pin.size, "baseline size mismatch");
  assert.equal(digest(bytes), pin.sha256, "baseline digest mismatch");
  return { bytes, sha256: pin.sha256 };
}

export function verifyCandidate(directory, version, arch) {
  assert(fs.lstatSync(directory).isDirectory(), "candidate directory must not be a symlink");
  const receipt = regularBytes(path.join(directory, "candidate-provenance.json"), MiB);
  const provenance = JSON.parse(receipt);
  assert.equal(provenance.version, version);
  assert.equal(provenance.target, `darwin-${arch}`);
  for (const key of [
    "productionQualified",
    "genuineUpgradeQualified",
    "hardwareQualified",
    "published"
  ])
    assert.equal(provenance[key], false);
  const stem = `linka.looks-${version}-mac-${arch}`;
  const required = [`${stem}.zip`, `${stem}.dmg`, `${stem}.dmg.blockmap`, "latest-mac.yml"];
  const allowed = [...required, `${stem}.zip.blockmap`];
  assert(Array.isArray(provenance.files) && provenance.files.length >= required.length);
  const files = new Map();
  let total = 0;
  for (const item of provenance.files) {
    assert.deepEqual(Object.keys(item).sort(), ["bytes", "name", "sha256"]);
    assert(allowed.includes(item.name) && !files.has(item.name), "mixed/duplicate candidate files");
    assert(Number.isSafeInteger(item.bytes) && item.bytes > 0 && item.bytes <= 1024 * MiB);
    assert(/^[a-f0-9]{64}$/.test(item.sha256));
    total += item.bytes;
    assert(total <= 1536 * MiB, "candidate file set exceeds bound");
    const bytes = regularBytes(
      path.join(directory, item.name),
      item.name === "latest-mac.yml" ? 128 * 1024 : item.bytes
    );
    assert.equal(bytes.length, item.bytes, "candidate size mismatch");
    assert.equal(digest(bytes), item.sha256, "candidate digest mismatch");
    files.set(item.name, bytes);
  }
  assert(
    required.every((name) => files.has(name)),
    "incomplete candidate"
  );
  assert.deepEqual(
    fs.readdirSync(directory).sort(),
    [...files.keys(), "candidate-provenance.json"].sort(),
    "unexpected candidate directory contents"
  );
  macArtifacts.verifyMacMetadata(directory, version, [arch]);
  return { files, zip: files.get(`${stem}.zip`), provenanceSha256: digest(receipt) };
}

export function baselineDefaultProfile(packageJson, home, version = "3.3.1") {
  assert(["3.3.1", bubbleBaseline.version].includes(version), "pinned baseline version required");
  assert.equal(packageJson.version, version, "only the pinned historical baseline is supported");
  const name = packageJson.productName || packageJson.name;
  assert(
    typeof name === "string" &&
      name &&
      name !== "." &&
      name !== ".." &&
      !name.includes("/") &&
      !unsafePathText.test(name),
    "valid Electron application name required"
  );
  assert(path.isAbsolute(home));
  // Electron's default on macOS: appData/(package.productName || package.name).
  // Pinned v3.3.1 main does not override this without IS_TEST, which we never pass.
  return path.join(home, "Library/Application Support", name);
}

// shortcut: non-ZIP64 ASCII/Cyrillic .app paths only; review wider formats before accepting them.
export function validateAppArchive(bytes) {
  assert(bytes.length >= 22 && bytes.length <= 1024 * MiB);
  const end = bytes.length - 22;
  assert.equal(bytes.readUInt32LE(end), 0x06054b50, "ZIP comment/ZIP64 forbidden");
  assert.equal(bytes.readUInt32LE(end + 4), 0, "multi-disk ZIP forbidden");
  assert.equal(bytes.readUInt16LE(end + 20), 0);
  const count = bytes.readUInt16LE(end + 10);
  assert(count > 0 && count < 65535 && count === bytes.readUInt16LE(end + 8));
  const directory = bytes.readUInt32LE(end + 16);
  assert.equal(directory + bytes.readUInt32LE(end + 12), end);
  assert(end - directory <= 32 * MiB, "ZIP directory exceeds bound");
  const entries = new Map();
  const intervals = [];
  const keyOf = (name) => name.normalize("NFD").toUpperCase().toLowerCase().normalize("NFD");
  const allowedPath = /^(?:[\x20-\x7e\u0401\u0410-\u044f\u0451]|\u0306|\u0308)+$/u;
  const extra = (start, finish) => {
    while (start < finish) {
      assert(start + 4 <= finish);
      // Other fields may override names, sizes or symlink targets in ditto.
      assert(
        [0x5455, 0x7875, 0x000a].includes(bytes.readUInt16LE(start)),
        "unsupported ZIP metadata"
      );
      start += 4 + bytes.readUInt16LE(start + 2);
      assert(start <= finish);
    }
  };
  let offset = directory;
  let expanded = 0;
  for (let i = 0; i < count; i++) {
    assert(offset + 46 <= end && bytes.readUInt32LE(offset) === 0x02014b50);
    const flags = bytes.readUInt16LE(offset + 8);
    const method = bytes.readUInt16LE(offset + 10);
    const compressed = bytes.readUInt32LE(offset + 20);
    const size = bytes.readUInt32LE(offset + 24);
    const nameLength = bytes.readUInt16LE(offset + 28);
    const extraLength = bytes.readUInt16LE(offset + 30);
    const finish = offset + 46 + nameLength + extraLength + bytes.readUInt16LE(offset + 32);
    const local = bytes.readUInt32LE(offset + 42);
    assert(finish <= end && bytes.readUInt16LE(offset + 34) === 0);
    assert([0, 8].includes(method) && (flags & ~0x80e) === 0, "unsupported ZIP encoding");
    assert(bytes.readUInt16LE(offset + 6) < 45 && size < 512 * MiB);
    expanded += size;
    assert(expanded <= 4 * 1024 * MiB, "expanded ZIP exceeds bound");
    const rawName = bytes.subarray(offset + 46, offset + 46 + nameLength);
    const name = new TextDecoder("utf-8", { fatal: true }).decode(rawName);
    assert(name && name.length <= 1024 && !unsafePathText.test(name));
    assert(allowedPath.test(name), "unsupported ZIP path alphabet");
    assert(flags & 0x800 || rawName.every((byte) => byte < 128), "ambiguous ZIP filename encoding");
    const parts = name.replace(/\/$/, "").split("/");
    assert(parts[0] === appName && parts.every((part) => part && part !== "." && part !== ".."));
    assert(parts.length === 1 || parts[1] === "Contents", "only one .app tree permitted");
    const key = keyOf(parts.join("/"));
    assert(!entries.has(key), "duplicate/case-aliased ZIP path");
    extra(offset + 46 + nameLength, offset + 46 + nameLength + extraLength);
    assert(local + 30 <= directory && bytes.readUInt32LE(local) === 0x04034b50);
    assert(bytes.readUInt16LE(local + 4) < 45);
    assert.equal(bytes.readUInt16LE(local + 6), flags);
    assert.equal(bytes.readUInt16LE(local + 8), method);
    const localNameLength = bytes.readUInt16LE(local + 26);
    const dataStart = local + 30 + localNameLength + bytes.readUInt16LE(local + 28);
    assert(dataStart + compressed <= directory);
    assert(rawName.equals(bytes.subarray(local + 30, local + 30 + localNameLength)));
    extra(local + 30 + localNameLength, dataStart);
    if (!(flags & 8)) {
      assert.equal(bytes.readUInt32LE(local + 18), compressed);
      assert.equal(bytes.readUInt32LE(local + 22), size);
      assert.equal(bytes.readUInt32LE(local + 14), bytes.readUInt32LE(offset + 16));
    } else {
      assert([0, compressed].includes(bytes.readUInt32LE(local + 18)));
      assert([0, size].includes(bytes.readUInt32LE(local + 22)));
      assert([0, bytes.readUInt32LE(offset + 16)].includes(bytes.readUInt32LE(local + 14)));
    }
    let dataEnd = dataStart + compressed;
    if (flags & 8) {
      assert(dataEnd + 12 <= directory);
      const descriptor = dataEnd + (bytes.readUInt32LE(dataEnd) === 0x08074b50 ? 4 : 0);
      assert(descriptor + 12 <= directory);
      assert.equal(bytes.readUInt32LE(descriptor), bytes.readUInt32LE(offset + 16));
      assert.equal(bytes.readUInt32LE(descriptor + 4), compressed);
      assert.equal(bytes.readUInt32LE(descriptor + 8), size);
      dataEnd = descriptor + 12;
    }
    intervals.push([local, dataEnd]);
    const mode = (bytes.readUInt32LE(offset + 38) >>> 16) & 0xf000;
    assert([0, 0x8000, 0x4000, 0xa000].includes(mode), "special ZIP file forbidden");
    assert(mode !== 0x4000 || name.endsWith("/"));
    assert(!name.endsWith("/") || (size === 0 && [0, 0x4000].includes(mode)));
    const compressedBytes = bytes.subarray(dataStart, dataStart + compressed);
    const data =
      method === 0
        ? compressedBytes
        : inflateRawSync(compressedBytes, { maxOutputLength: size + 1 });
    assert.equal(data.length, size, "expanded member size mismatch");
    entries.set(key, {
      name: parts.join("/"),
      directory: name.endsWith("/"),
      symlink: mode === 0xa000,
      target: mode === 0xa000 ? new TextDecoder("utf-8", { fatal: true }).decode(data) : null
    });
    offset = finish;
  }
  assert.equal(offset, end);
  intervals.sort((a, b) => a[0] - b[0]);
  assert.equal(intervals[0][0], 0, "ZIP preamble forbidden");
  for (let i = 1; i < intervals.length; i++)
    assert.equal(intervals[i - 1][1], intervals[i][0], "overlapping/hidden ZIP local records");
  assert.equal(intervals.at(-1)[1], directory);
  for (const entry of entries.values()) {
    const parts = entry.name.split("/");
    for (let i = 1; i < parts.length; i++) {
      const ancestor = entries.get(keyOf(parts.slice(0, i).join("/")));
      assert(!ancestor || ancestor.directory, "member beneath symlink/non-directory forbidden");
    }
    if (!entry.symlink) continue;
    assert(entry.target && !unsafePathText.test(entry.target));
    assert(allowedPath.test(entry.target), "unsupported symlink target alphabet");
    assert(!path.posix.isAbsolute(entry.target), "absolute symlink forbidden");
    let target = path.posix.normalize(
      path.posix.join(path.posix.dirname(entry.name), entry.target)
    );
    const visited = new Set([keyOf(entry.name)]);
    for (let depth = 0; ; depth++) {
      assert(target.startsWith(`${appName}/Contents/`), "escaping symlink forbidden");
      assert(depth < 40 && !visited.has(keyOf(target)), "symlink cycle");
      visited.add(keyOf(target));
      const parts = target.split("/");
      let changed = false;
      for (let i = 1; i <= parts.length; i++) {
        const link = entries.get(keyOf(parts.slice(0, i).join("/")));
        if (!link?.symlink) continue;
        target = path.posix.normalize(
          path.posix.join(path.posix.dirname(link.name), link.target, ...parts.slice(i))
        );
        changed = true;
        break;
      }
      if (!changed) break;
    }
  }
  assert(entries.has(keyOf(`${appName}/Contents/Info.plist`)), "app Info.plist required");
  return appName;
}

export function createFeedServer(files) {
  const served = new Set();
  const interrupted = new Set();
  let enabled = false;
  let interruptingDownloads = false;
  const server = http.createServer((request, response) => {
    const raw = request.url?.split("?")[0];
    const bytes = enabled && raw?.startsWith("/") ? files.get(raw.slice(1)) : undefined;
    if (!["GET", "HEAD"].includes(request.method) || !bytes) {
      response.writeHead(404).end();
      return;
    }
    let start = 0;
    let end = bytes.length - 1;
    if (request.headers.range) {
      const match = /^bytes=(\d*)-(\d*)$/.exec(request.headers.range);
      if (
        !match ||
        (!match[1] && !match[2]) ||
        match.slice(1).some((value) => value && !Number.isSafeInteger(Number(value)))
      ) {
        response.writeHead(416, { "Content-Range": `bytes */${bytes.length}` }).end();
        return;
      }
      if (!match[1]) start = Math.max(0, bytes.length - Number(match[2]));
      else {
        start = Number(match[1]);
        if (match[2]) end = Math.min(end, Number(match[2]));
      }
      if (start > end || start < 0) {
        response.writeHead(416, { "Content-Range": `bytes */${bytes.length}` }).end();
        return;
      }
    }
    const truncate =
      interruptingDownloads && request.method === "GET" && raw.endsWith(".zip") && end > start;
    if (truncate) interrupted.add(raw.slice(1));
    response.writeHead(request.headers.range ? 206 : 200, {
      "Content-Type": raw.endsWith(".yml") ? "application/yaml" : "application/octet-stream",
      "Content-Length": end - start + 1,
      "Accept-Ranges": "bytes",
      "Cache-Control": "no-store",
      ...(truncate ? { Connection: "close" } : {}),
      ...(request.headers.range ? { "Content-Range": `bytes ${start}-${end}/${bytes.length}` } : {})
    });
    response.on("error", () => response.destroy());
    response.once("finish", () => {
      if (request.method === "GET" && !truncate) served.add(raw.slice(1));
    });
    if (request.method === "HEAD") response.end();
    else {
      const bodyEnd = truncate
        ? start + Math.min(64 * 1024, Math.floor((end - start + 1) / 2))
        : end + 1;
      response.end(bytes.subarray(start, bodyEnd));
    }
  });
  server.requestTimeout = 15000;
  server.headersTimeout = 10000;
  server.setTimeout(15000, (socket) => socket.destroy());
  server.maxRequestsPerSocket = 100;
  server.maxConnections = 16;
  server.maxHeadersCount = 32;
  server.on("clientError", (_error, socket) => socket.destroy());
  return {
    server,
    served,
    interrupted,
    interruptDownloads: () => {
      interruptingDownloads = true;
    },
    resumeDownloads: () => {
      interruptingDownloads = false;
    },
    enable: () => {
      enabled = true;
    }
  };
}

export function waitForChange(directory, predicate, milliseconds) {
  return new Promise((resolve, reject) => {
    let busy = false;
    let again = false;
    let done = false;
    const finish = (error, value) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      watcher.close();
      if (error) reject(error);
      else resolve(value);
    };
    const check = async () => {
      if (busy) {
        again = true;
        return;
      }
      busy = true;
      try {
        do {
          again = false;
          const value = await predicate();
          if (value) return finish(null, value);
        } while (again && !done);
      } catch (error) {
        finish(error);
      } finally {
        busy = false;
      }
    };
    const watcher = fs.watch(directory, { recursive: process.platform === "darwin" }, check);
    watcher.on("error", (error) => finish(error));
    const timer = setTimeout(
      () => finish(Object.assign(new Error("criterion deadline exceeded"), { code: "DEADLINE" })),
      milliseconds
    );
    void check();
  });
}

export function command(file, args, options = {}) {
  try {
    return execFileSync(file, args, {
      encoding: "utf8",
      timeout: 30000,
      maxBuffer: MiB,
      stdio: ["ignore", "pipe", "pipe"],
      ...options
    });
  } catch (error) {
    error.operation =
      args[0] === "--bubble-control"
        ? "bubble-control"
        : file === "/usr/bin/python3" && args[1] === stopProcessesPython
          ? "owned-process-cleanup"
          : "platform-command";
    throw error;
  }
}

function installedProcesses(bundle) {
  const rows = command("/bin/ps", ["-axww", "-o", "pid=,uid=,comm="]);
  return rows.split("\n").flatMap((row) => {
    const match = /^\s*(\d+)\s+(\d+)\s+(.+)$/.exec(row);
    return match && Number(match[2]) === process.getuid() && match[3].startsWith(bundle + path.sep)
      ? [{ pid: Number(match[1]), executable: match[3] }]
      : [];
  });
}

function verifyBundle(bundle, version, arch) {
  const plist = path.join(bundle, "Contents/Info.plist");
  const value = (key) => command("/usr/libexec/PlistBuddy", ["-c", `Print :${key}`, plist]).trim();
  assert.equal(value("CFBundleIdentifier"), "su.linka.looks");
  assert.equal(value("CFBundleShortVersionString"), version);
  const name = value("CFBundleExecutable");
  assert(name && !name.includes("/") && !name.includes("\\"));
  const executable = path.join(bundle, "Contents/MacOS", name);
  assert.equal(
    command("/usr/bin/lipo", ["-archs", executable]).trim(),
    arch === "x64" ? "x86_64" : arch
  );
  command("/usr/bin/codesign", ["--verify", "--deep", "--strict", bundle]);
  command("/usr/bin/codesign", [
    "--verify",
    "--strict",
    "-R",
    '=identifier "su.linka.looks" and anchor apple generic and certificate leaf[subject.OU] = "29HEQ626X2"',
    bundle
  ]);
  command("/usr/sbin/spctl", ["--assess", "--type", "execute", bundle]);
  return {
    executable,
    asar: digest(regularBytes(path.join(bundle, "Contents/Resources/app.asar")))
  };
}

// kqueue observes non-child ShipIt-relaunched processes without sleep/poll loops.
// Each signal is limited to current UID + fresh OS-reported executable path in our installation.
export const stopProcessesPython = `
import contextlib, os, select, signal, subprocess, sys, time
cleanup_stage = 0
def cleanup_failure(kind, error, trace):
    category = "OTHER"
    for cls, name in ((AssertionError, "ASSERTION"), (subprocess.CalledProcessError, "SUBPROCESS"),
                      (UnicodeError, "UNICODE"), (OSError, "OS"), (TypeError, "TYPE"), (ValueError, "VALUE")):
        if isinstance(error, cls):
            category = name
            break
    errno = getattr(error, "errno", None)
    if type(errno) is not int or not 1 <= errno <= 255: errno = 0
    code = error.returncode if isinstance(error, subprocess.CalledProcessError) else 0
    if type(code) is not int or not -64 <= code <= 255: code = 0
    check = 0
    if isinstance(error, AssertionError):
        if error.args == ("owned process exit deadline",): check = 1
        elif error.args == ("owned processes survived",): check = 2
    print("LINKA_OWNED_CLEANUP", cleanup_stage, category, errno, code, check, file=sys.stderr, flush=True)
sys.excepthook = cleanup_failure
root, uid = sys.argv[1], int(sys.argv[2])
assert uid == os.getuid() and os.path.isabs(root) and root != "/"
def owned():
    global cleanup_stage
    cleanup_stage = 1
    rows = os.fsdecode(subprocess.check_output(["/bin/ps", "-axww", "-o", "pid=,uid=,comm="], stderr=subprocess.PIPE))
    result = {}
    for row in rows.splitlines():
        fields = row.strip().split(None, 2)
        if len(fields) == 3 and fields[0].isdigit() and fields[1].isdigit():
            pid, user, executable = int(fields[0]), int(fields[1]), fields[2]
            if user == uid and executable.startswith(root + "/"):
                result[pid] = executable
    return result
def wait(kq, pending, seconds):
    deadline = time.monotonic() + seconds
    while pending:
        remaining = deadline - time.monotonic()
        if remaining <= 0: return
        for event in kq.control(None, len(pending), remaining):
            pending.discard(event.ident)
for wave in range(3):
    processes = owned()
    if not processes: break
    cleanup_stage = 2
    with contextlib.closing(select.kqueue()) as kq:
        pending = set()
        for pid, executable in processes.items():
            try:
                cleanup_stage = 2
                kq.control([select.kevent(pid, filter=select.KQ_FILTER_PROC,
                    flags=select.KQ_EV_ADD | select.KQ_EV_ONESHOT,
                    fflags=select.KQ_NOTE_EXIT)], 0, 0)
                pending.add(pid)
                if owned().get(pid) == executable:
                    cleanup_stage = 3
                    os.kill(pid, signal.SIGTERM)
            except ProcessLookupError:
                pending.discard(pid)
        cleanup_stage = 4
        wait(kq, pending, 8)
        for pid in pending.copy():
            try:
                if owned().get(pid) == processes[pid]:
                    cleanup_stage = 5
                    os.kill(pid, signal.SIGKILL)
            except ProcessLookupError:
                pending.discard(pid)
        cleanup_stage = 6
        wait(kq, pending, 4)
        cleanup_stage = 7
        assert not pending, "owned process exit deadline"
remaining = owned()
cleanup_stage = 8
assert not remaining, "owned processes survived"
`;

function stopInstalled(bundle, environment, candidateExecutable) {
  let failure;
  if (candidateExecutable) {
    try {
      command(candidateExecutable, ["--bubble-control"], { env: environment, timeout: 20000 });
    } catch (error) {
      failure = error;
    }
  }
  command("/usr/bin/python3", ["-c", stopProcessesPython, bundle, String(process.getuid())], {
    env: environment,
    timeout: 45000
  });
  // Catch a startup agent that became ready between the first control call and main termination.
  if (candidateExecutable) {
    command(candidateExecutable, ["--bubble-control"], { env: environment, timeout: 20000 });
    command("/usr/bin/python3", ["-c", stopProcessesPython, bundle, String(process.getuid())], {
      env: environment,
      timeout: 45000
    });
  }
  if (failure) throw failure;
}

async function bounded(promise, milliseconds) {
  let timer;
  try {
    return await Promise.race([
      promise,
      new Promise((_, reject) => {
        timer = setTimeout(
          () => reject(Object.assign(new Error("operation deadline"), { code: "DEADLINE" })),
          milliseconds
        );
      })
    ]);
  } finally {
    clearTimeout(timer);
  }
}

async function exitOwned(child) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  await bounded(new Promise((resolve) => child.once("exit", resolve)), 30000);
}

export function newReport(version = null, arch = null, scenario = "legacy") {
  return {
    schema: 1,
    status: "FAIL",
    productionQualified: false,
    version,
    arch,
    scenario,
    phase: "validate-arguments",
    diagnostics: [],
    candidate: { zipSha256: null, provenanceSha256: null },
    fromTo: { from: scenario === "legacy" ? "3.3.1" : bubbleBaseline.version, to: version },
    bubble:
      scenario === "legacy"
        ? null
        : {
            beforeInstanceId: null,
            afterInstanceId: null,
            preferencesSha256: { before: null, afterHandoff: null, afterClose: null }
          },
    tests: {
      hostedRunner: false,
      inputs: false,
      nativeArchitecture: false,
      signedBundles: false,
      defaultProfile: false,
      telemetryDisabled: false,
      loopbackFeed: false,
      downloadInterrupted: false,
      baselineSurvivedInterruption: false,
      updateAvailable: false,
      updateDownloaded: false,
      quitAndInstall: false,
      oldExited: false,
      samePathReplacement: false,
      packagedIpc: false,
      fixtureVisible: false,
      mediaVisible: false,
      noAutospeech: false,
      calibrationPreserved: false,
      dataPreserved: false,
      retrySucceeded: false,
      cleanup: false,
      ...(scenario === "legacy"
        ? {}
        : {
            bubbleConnected: false,
            bubbleSurvivedInterruption: false,
            bubbleIndependentBeforeRetry: false,
            bubbleStoppedBeforeReplacement: false,
            bubbleRestoredOnce: false,
            bubbleIndependentAfterClose: false,
            bubblePreferencesPreserved: false
          })
    },
    digests: {
      baselineZip: null,
      candidateAsar: null,
      installedAsar: null,
      fixture: null,
      media: null,
      calibration: { before: null, afterHandoff: null, afterClose: null },
      configBefore: null,
      configAfter: null
    },
    failure: null
  };
}

export async function runSmoke(options, report) {
  const arch = options["--arch"];
  const withBubble = options["--scenario"] !== "legacy";
  const baselineVersion = withBubble ? bubbleBaseline.version : "3.3.1";
  report.phase = "validate-runner";
  guardRunner(process.env, process.platform, process.arch, arch);
  report.tests.hostedRunner = true;
  // hw.optional.arm64 remains 1 under Rosetta, unlike uname/process.arch.
  const armFlag = command("/usr/sbin/sysctl", ["-in", "hw.optional.arm64"]).trim();
  assert(["", "0", "1"].includes(armFlag));
  const armHardware = armFlag === "1";
  assert.equal(armHardware, arch === "arm64", "Intel must run on Intel, not under Rosetta");
  report.tests.nativeArchitecture = true;
  report.phase = "verify-inputs";
  const baseline = verifyBaseline(options["--baseline-zip"], arch, options["--scenario"]);
  const candidate = verifyCandidate(options["--candidate-dir"], report.version, arch);
  validateAppArchive(baseline.bytes);
  validateAppArchive(candidate.zip);
  report.tests.inputs = true;
  report.digests.baselineZip = baseline.sha256;
  report.candidate.zipSha256 = digest(candidate.zip);
  report.candidate.provenanceSha256 = candidate.provenanceSha256;
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "linka-macos-upgrade-")));
  fs.chmodSync(root, 0o700);
  let application;
  let child;
  let installed;
  let executable;
  let old;
  let feed;
  let bubbleProbe;
  let exitWitness;
  let candidateInstalled = false;
  let failure;
  const environment = {};
  for (const name of ["HOME", "USER", "LOGNAME", "TMPDIR", "LANG", "LC_ALL"])
    if (process.env[name]) environment[name] = process.env[name];
  Object.assign(environment, {
    PATH: "/usr/bin:/bin:/usr/sbin:/sbin",
    NODE_ENV: "production",
    UPDATE_TEST_MODE: "1",
    TOBIIFREE_HELPER_COMMAND: "/usr/bin/false"
  });
  try {
    for (const name of ["Applications", "install", "candidate"])
      fs.mkdirSync(path.join(root, name), { mode: 0o700 });
    const extract = (bytes, name, destination) => {
      const archive = path.join(root, name);
      fs.writeFileSync(archive, bytes, { flag: "wx", mode: 0o600 });
      command("/usr/bin/ditto", ["-x", "-k", archive, destination], { timeout: 120000 });
      return path.join(destination, appName);
    };
    installed = extract(baseline.bytes, "baseline.zip", path.join(root, "Applications"));
    const reference = extract(candidate.zip, "candidate.zip", path.join(root, "candidate"));
    report.phase = "verify-bundles";
    old = verifyBundle(installed, baselineVersion, arch);
    const expected = verifyBundle(reference, report.version, arch);
    executable = path.join(installed, path.relative(reference, expected.executable));
    report.tests.signedBundles = true;
    report.digests.candidateAsar = expected.asar;
    report.phase = "discover-profile";
    const packageJson = JSON.parse(
      asar.extractFile(path.join(installed, "Contents/Resources/app.asar"), "package.json")
    );
    const profile = baselineDefaultProfile(packageJson, os.homedir(), baselineVersion);
    // Exclusive leaf claim rejects any pre-existing default profile before launching code.
    fs.mkdirSync(path.dirname(profile), { recursive: true });
    fs.mkdirSync(profile, { mode: 0o700 });
    const bubbleDirectory = path.join(profile, "bubble-agent");
    const bubblePreferencesFile = path.join(bubbleDirectory, "preferences.json");
    const bubblePreferences = {
      enabled: options["--scenario"] === "bubble-on",
      diameter: 62,
      brightness: 37,
      smoothness: 83
    };
    let bubblePreferencesSha256;
    const control = withBubble ? loadBubbleControl(root) : undefined;
    const agentPid = () =>
      singleBubbleAgent(installedProcesses(installed), executable, (pid) =>
        command("/bin/ps", ["-p", String(pid), "-o", "args="])
      );
    const connectInstalledBubble = () =>
      waitForChange(
        profile,
        async () => {
          let probe;
          try {
            probe = await connectBubbleProbe(
              control.connectBubbleControl,
              bubbleDirectory,
              digest(Buffer.from(path.join(installed, "Contents/Resources/app.asar")))
            );
            assert.deepEqual(probe.state.preferences, bubblePreferences);
            assert.notEqual(probe.state.errorCode, "SETTINGS_UNREADABLE");
            assert.notEqual(probe.state.errorCode, "UPDATE_PREPARING");
            if (!bubblePreferences.enabled) assert.equal(probe.state.tracker, "not-requested");
            assert.equal(probe.state.displayed, false, "hosted runner must not display gaze");
            probe.pid = agentPid();
            return probe;
          } catch (error) {
            probe?.connection.close();
            if (["ENOENT", "ECONNREFUSED"].includes(error.code)) return false;
            throw error;
          }
        },
        45000
      );
    const verifyLiveBubble = async (probe) => {
      assert.equal(probe.closed, false);
      const result = await probe.connection.request("watch");
      assert.equal(result.ok, true);
      assert.equal(result.state.instanceId, probe.instanceId);
      assert.deepEqual(result.state.preferences, bubblePreferences);
      assert.equal(agentPid(), probe.pid);
      assert.equal(digest(regularBytes(bubblePreferencesFile, MiB)), bubblePreferencesSha256);
      return result.state;
    };
    const preferenceFile = path.join(profile, "telemetry-preference-v3.json");
    fs.writeFileSync(preferenceFile, JSON.stringify({ schemaVersion: 3, preference: "disabled" }), {
      flag: "wx",
      mode: 0o600
    });
    const seededPreference = digest(regularBytes(preferenceFile));
    // v3.3.1 initialize() only reads consent; read() neither creates nor writes this file.
    // Even unknown creates no telemetry client, but we seed disabled before discovery as well.
    feed = createFeedServer(candidate.files);
    await bounded(
      new Promise((resolve, reject) => {
        feed.server.once("error", reject);
        feed.server.listen(0, "127.0.0.1", resolve);
      }),
      10000
    );
    environment.UPDATE_FEED_URL = `http://127.0.0.1:${feed.server.address().port}/`;
    environment.UPDATE_LOG_PATH = path.join(root, "discovery.log");
    const { _electron: electron, expect } = await import("@playwright/test");
    application = await electron.launch({
      executablePath: old.executable,
      env: environment,
      timeout: 45000
    });
    const discovered = await bounded(
      application.evaluate(({ app }) => ({
        profile: app.getPath("userData"),
        home: app.getPath("home"),
        app: app.getAppPath(),
        packaged: app.isPackaged,
        version: app.getVersion()
      })),
      30000
    );
    assert(discovered.packaged && discovered.version === baselineVersion);
    assert.equal(discovered.app, path.join(installed, "Contents/Resources/app.asar"));
    assert.equal(discovered.home, os.homedir());
    assert.equal(discovered.profile, profile, "Electron default profile contract changed");
    assert.equal(
      path.dirname(discovered.profile),
      path.join(discovered.home, "Library/Application Support")
    );
    assert(fs.lstatSync(discovered.profile).isDirectory());
    const discoveryPage = await application.firstWindow({ timeout: 45000 });
    const discoveryConsent = await bounded(
      discoveryPage.evaluate(() =>
        globalThis.require("electron").ipcRenderer.invoke("telemetry:preference:get")
      ),
      30000
    );
    assert.equal(discoveryConsent, "disabled");
    assert.equal(digest(regularBytes(preferenceFile)), seededPreference);
    report.tests.telemetryDisabled = true;
    if (withBubble) {
      const changed = await bounded(
        discoveryPage.evaluate(async (preferences) => {
          const ipc = globalThis.require("electron").ipcRenderer;
          const initial = await ipc.invoke("bubble:getState");
          if (!initial.ok || !initial.state) throw new Error("baseline Bubble unavailable");
          return ipc.invoke("bubble:change", { ...initial.state, patch: preferences });
        }, bubblePreferences),
        30000
      );
      assert.equal(changed.ok, true);
      assert.deepEqual(changed.state.preferences, bubblePreferences);
      assert.deepEqual(JSON.parse(regularBytes(bubblePreferencesFile, MiB)), {
        schema: 1,
        preferences: bubblePreferences
      });
      bubblePreferencesSha256 = digest(regularBytes(bubblePreferencesFile, MiB));
      report.bubble.preferencesSha256.before = bubblePreferencesSha256;
    }
    report.phase = "stop-baseline-discovery";
    await bounded(application.close(), 20000);
    application = undefined;
    stopInstalled(installed, environment, withBubble ? old.executable : undefined);
    report.phase = "prepare-fixtures";
    // CardsStorage uses os.homedir()/Documents/LINKa, not Electron's localized documents path.
    const sets = path.join(discovered.home, "Documents/LINKa");
    assert(fs.lstatSync(sets).isDirectory());
    report.tests.defaultProfile = true;
    const settings = {
      pcHash: "test",
      telemetryConsent: "disabled",
      first_calibrate: true,
      defaultSetsDownloaded: 1,
      colors_primary: "#123456",
      button_timeout: 1730,
      button_clickSound: false,
      layoutSettings_fontSize: 29,
      futureUnknownV9: { unicode: "Не удалять 😀", nested: [1, { untouched: true }] }
    };
    const configFile = path.join(discovered.profile, "config.json");
    if (fs.existsSync(configFile)) regularBytes(configFile, MiB);
    fs.writeFileSync(configFile, JSON.stringify(settings), {
      flag:
        fs.constants.O_WRONLY |
        fs.constants.O_CREAT |
        fs.constants.O_TRUNC |
        fs.constants.O_NOFOLLOW,
      mode: 0o600
    });
    // Synthetic v2 software calibration; no real gaze samples or display coordinates.
    const rect = { x: 0, y: 0, width: 1000, height: 800 };
    const calibration = {
      "tobiifree-calibration.bin": Buffer.from("synthetic Tobii calibration\0\x01\xff", "latin1"),
      "tobiifree-software-calibration.json": Buffer.from(
        JSON.stringify({
          version: 2,
          x: { a: 1, b: 0 },
          y: { a: 1, b: 0 },
          samples: [
            { raw: { x: 0.25, y: 0.25 }, target: { x: 0.25, y: 0.25 } },
            { raw: { x: 0.75, y: 0.75 }, target: { x: 0.75, y: 0.75 } }
          ],
          context: {
            display: { bounds: rect, workArea: rect, scaleFactor: 1 },
            screenRect: rect
          }
        })
      )
    };
    for (const [name, bytes] of Object.entries(calibration))
      fs.writeFileSync(path.join(discovered.profile, name), bytes, { flag: "wx", mode: 0o600 });
    report.digests.calibration.before = Object.fromEntries(
      Object.entries(calibration).map(([name, bytes]) => [name, digest(bytes)])
    );
    const media = Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=",
      "base64"
    );
    const fixture = new AdmZip();
    fixture.addFile(
      "config.json",
      Buffer.from(
        JSON.stringify({
          version: "3.0",
          withoutSpace: false,
          directSet: false,
          pages: [
            {
              id: "upgrade-page",
              mode: "standard",
              rows: 1,
              columns: 1,
              cards: [
                {
                  id: "upgrade-card",
                  cardType: 0,
                  title: "Upgrade fixture — кот",
                  imagePath: "media/cat.png",
                  audioPath: ""
                }
              ]
            }
          ]
        })
      )
    );
    fixture.addFile("media/cat.png", media);
    const setFile = path.join(sets, "Upgrade fixture.linka");
    fs.writeFileSync(setFile, fixture.toBuffer(), { flag: "wx" });
    const originalSet = digest(regularBytes(setFile));
    const originalPreference = digest(regularBytes(preferenceFile));
    report.digests.fixture = originalSet;
    report.digests.media = digest(media);
    report.digests.configBefore = digest(regularBytes(configFile));
    const verifyPreservedData = () => {
      assert.equal(digest(regularBytes(setFile)), originalSet, "original set bytes changed");
      assert.equal(digest(new AdmZip(setFile).readFile("media/cat.png")), digest(media));
      assert.equal(digest(regularBytes(preferenceFile)), originalPreference);
      const configBytes = regularBytes(configFile);
      const config = JSON.parse(configBytes);
      for (const [key, value] of Object.entries(settings)) assert.deepEqual(config[key], value);
      if (withBubble)
        assert.equal(digest(regularBytes(bubblePreferencesFile, MiB)), bubblePreferencesSha256);
      return {
        configSha256: digest(configBytes),
        calibration: verifyCalibration(discovered.profile, report.digests.calibration.before)
      };
    };
    let launchError;
    const startBaseline = (log) => {
      fs.writeFileSync(log, "", { flag: "wx" });
      environment.UPDATE_LOG_PATH = log;
      launchError = undefined;
      child = spawn(old.executable, [], { env: environment, stdio: "ignore" });
      child.once("error", (error) => {
        launchError = error;
      });
    };
    const interruptedLog = path.join(root, "interrupted.log");
    const prematureInstall = /\] update_(?:downloaded|test_quit_and_install)\b/;
    report.phase = "interrupted-download";
    feed.enable();
    feed.interruptDownloads();
    startBaseline(interruptedLog);
    await waitForChange(
      root,
      () => {
        if (launchError) throw launchError;
        const text = regularBytes(interruptedLog, 8 * MiB, true).toString("utf8");
        assert(!prematureInstall.test(text), "interrupted download reached installation");
        assert.equal(child.exitCode, null, "baseline exited during interrupted download");
        assert.equal(child.signalCode, null, "baseline terminated during interrupted download");
        const available = text.search(/\] update_available\b/);
        const failed = text.search(/\] update_(?:error|download_error)\b/);
        if (failed >= 0)
          assert(
            available >= 0 && failed > available,
            "download failed before update was available"
          );
        assert(!/\] update_(?:check_error|prepare_failed)\b/.test(text));
        report.tests.downloadInterrupted =
          failed > available &&
          available >= 0 &&
          feed.interrupted.has(`linka.looks-${report.version}-mac-${arch}.zip`);
        return report.tests.downloadInterrupted;
      },
      240000
    );
    report.phase = "verify-interruption";
    assert(
      installedProcesses(installed).some(
        (item) => item.pid === child.pid && item.executable === old.executable
      ),
      "baseline is not running after interrupted download"
    );
    assert.equal(
      digest(regularBytes(path.join(installed, "Contents/Resources/app.asar"))),
      old.asar
    );
    if (withBubble) {
      bubbleProbe = await connectInstalledBubble();
      await verifyLiveBubble(bubbleProbe);
      report.bubble.beforeInstanceId = bubbleProbe.instanceId;
      report.tests.bubbleConnected = true;
      report.tests.bubbleSurvivedInterruption = true;
    }
    report.phase = "stop-interrupted-baseline";
    if (withBubble) child.kill("SIGTERM");
    else stopInstalled(installed, environment);
    await exitOwned(child);
    report.phase = "verify-interruption";
    assert(!prematureInstall.test(regularBytes(interruptedLog, 8 * MiB).toString("utf8")));
    assert.equal(verifyBundle(installed, baselineVersion, arch).asar, old.asar);
    verifyPreservedData();
    report.tests.baselineSurvivedInterruption = true;
    if (withBubble) {
      await verifyLiveBubble(bubbleProbe);
      report.tests.bubbleIndependentBeforeRetry = true;
      report.phase = "observe-bubble-exit";
      exitWitness = await observeBubbleExit({
        pid: bubbleProbe.pid,
        uid: process.getuid(),
        executable,
        bundle: installed,
        asarSha256: old.asar
      });
    }
    feed.resumeDownloads();
    feed.served.clear();
    const log = path.join(root, "updater.log");
    report.phase = "update-handoff";
    startBaseline(log);
    await waitForChange(
      root,
      () => {
        if (launchError) throw launchError;
        const text = regularBytes(log, 8 * MiB, true).toString("utf8");
        assert(!/\] update_(?:error|download_error|check_error|prepare_failed)\b/.test(text));
        const available = text.search(/\] update_available\b/);
        const downloaded = text.search(/\] update_downloaded\b/);
        const handoff = text.search(/\] update_test_quit_and_install\b/);
        report.tests.updateAvailable = available >= 0;
        report.tests.updateDownloaded = downloaded > available && available >= 0;
        report.tests.quitAndInstall =
          handoff > downloaded && downloaded > available && available >= 0;
        if (child.exitCode !== null || child.signalCode !== null)
          assert(report.tests.quitAndInstall, "baseline exited without genuine updater handoff");
        return report.tests.quitAndInstall;
      },
      240000
    );
    await exitOwned(child);
    report.tests.oldExited = true;
    if (withBubble) {
      report.phase = "observe-bubble-exit";
      await exitWitness.exited;
      assert.equal(bubbleProbe.closed, true, "old Bubble control did not reach EOF");
      assert.equal(bubbleProbe.state.errorCode, "UPDATE_PREPARING");
      report.tests.bubbleStoppedBeforeReplacement = true;
      bubbleProbe.connection.close();
      bubbleProbe = undefined;
    }
    report.phase = "verify-replacement";
    await waitForChange(
      path.dirname(installed),
      () => {
        try {
          const file = path.join(installed, "Contents/Resources/app.asar");
          if (!fs.existsSync(file) || digest(regularBytes(file)) !== expected.asar) return false;
          const after = verifyBundle(installed, report.version, arch);
          assert.equal(after.asar, expected.asar);
          report.digests.installedAsar = after.asar;
          return true;
        } catch (error) {
          if (["ENOENT", "ENOTDIR"].includes(error.code)) return false;
          throw error;
        }
      },
      120000
    );
    candidateInstalled = true;
    report.tests.samePathReplacement = true;
    report.phase = "wait-relaunch";
    await waitForChange(
      discovered.profile,
      () => installedProcesses(installed).some((item) => item.executable === executable),
      45000
    );
    assert(feed.served.has("latest-mac.yml"));
    assert(feed.served.has(`linka.looks-${report.version}-mac-${arch}.zip`));
    report.tests.loopbackFeed = true;
    if (withBubble) {
      report.phase = "verify-bubble-relaunch";
      bubbleProbe = await connectInstalledBubble();
      assert.notEqual(bubbleProbe.instanceId, report.bubble.beforeInstanceId);
      assert.equal(bubbleProbe.state.revision, 0, "new agent must reload persisted preferences");
      await waitForChange(
        bubbleDirectory,
        () => !fs.existsSync(path.join(bubbleDirectory, "resume-after-update.json")),
        10000
      );
      await verifyLiveBubble(bubbleProbe);
      report.bubble.afterInstanceId = bubbleProbe.instanceId;
      report.bubble.preferencesSha256.afterHandoff = digest(
        regularBytes(bubblePreferencesFile, MiB)
      );
      report.tests.bubbleRestoredOnce = true;
      bubbleProbe.connection.close();
      bubbleProbe = undefined;
    }
    report.phase = "stop-relaunched";
    stopInstalled(installed, environment, executable);
    report.phase = "verify-calibration-handoff";
    report.digests.calibration.afterHandoff = verifyCalibration(
      discovered.profile,
      report.digests.calibration.before
    );
    report.phase = "launch-candidate";
    application = await electron.launch({
      executablePath: executable,
      env: environment,
      timeout: 45000
    });
    const page = await application.firstWindow({ timeout: 45000 });
    page.setDefaultTimeout(30000);
    report.phase = "verify-candidate-ipc";
    const identity = await bounded(
      page.evaluate(() => globalThis.require("electron").ipcRenderer.invoke("app_version")),
      30000
    );
    assert.deepEqual(identity, { version: report.version, platform: "darwin", isPackaged: true });
    const actualPaths = await bounded(
      application.evaluate(({ app }) => ({
        profile: app.getPath("userData"),
        app: app.getAppPath()
      })),
      30000
    );
    assert.equal(actualPaths.profile, discovered.profile);
    assert.equal(actualPaths.app, discovered.app);
    report.tests.packagedIpc = true;
    // Await normal startup; the diagnostic probe never starts an agent.
    const candidateBubble = await bounded(
      page.evaluate(() => globalThis.require("electron").ipcRenderer.invoke("bubble:getState")),
      30000
    );
    if (withBubble) {
      assert.equal(candidateBubble.ok, true);
      assert.deepEqual(candidateBubble.state.preferences, bubblePreferences);
      bubbleProbe = await connectInstalledBubble();
      assert.equal(bubbleProbe.instanceId, candidateBubble.state.instanceId);
    }
    report.phase = "verify-preserved-media";
    await bounded(
      page.evaluate(() => {
        const activity = { count: 0 };
        const ipc = globalThis.require("electron").ipcRenderer;
        for (const method of ["invoke", "send"]) {
          const original = ipc[method].bind(ipc);
          ipc[method] = (channel, ...args) => {
            if (/tts|speak|speech|audio/i.test(channel)) {
              activity.count++;
              if (method === "invoke") return Promise.reject(new Error("smoke blocks speech"));
              return;
            }
            return original(channel, ...args);
          };
        }
        // Observe AND block generation/playback: a regression must not make a production POST.
        for (const protocol of ["http", "https"]) {
          const client = globalThis.require(protocol);
          const request = client.request;
          client.request = function (...args) {
            const options = args.find(
              (value) => value && typeof value === "object" && value.method
            );
            if (options && !["GET", "HEAD"].includes(String(options.method).toUpperCase())) {
              activity.count++;
              throw new Error("smoke blocks network writes");
            }
            return request.apply(this, args);
          };
        }
        const open = XMLHttpRequest.prototype.open;
        XMLHttpRequest.prototype.open = function (method, ...args) {
          if (!["GET", "HEAD"].includes(String(method).toUpperCase())) {
            activity.count++;
            throw new Error("smoke blocks network writes");
          }
          return open.call(this, method, ...args);
        };
        const fetch = window.fetch.bind(window);
        window.fetch = (...args) => {
          const method = args[1]?.method ?? args[0]?.method ?? "GET";
          if (!["GET", "HEAD"].includes(String(method).toUpperCase())) {
            activity.count++;
            return Promise.reject(new Error("smoke blocks network writes"));
          }
          return fetch(...args);
        };
        HTMLMediaElement.prototype.play = function () {
          activity.count++;
          return Promise.reject(new Error("smoke blocks audio playback"));
        };
        if (window.speechSynthesis) {
          window.speechSynthesis.speak = () => {
            activity.count++;
          };
        }
        globalThis.__upgradeSmokeSpeech = activity;
        // Existing internal router: never click remote notification contents or the fixture card.
        location.hash = "/set/" + encodeURIComponent("§§Upgrade fixture.linka");
      }),
      30000
    );
    const card = page.locator(".root").getByRole("button", {
      name: "Upgrade fixture — кот",
      exact: true
    });
    await expect(card).toBeVisible({ timeout: 30000 });
    await expect(card.locator(".img")).toHaveCSS("background-image", /blob:/, { timeout: 30000 });
    report.tests.mediaVisible = true;
    await bounded(
      page.evaluate(
        () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
      ),
      30000
    );
    report.tests.fixtureVisible = true;
    assert.equal(
      await bounded(
        page.evaluate(() => globalThis.__upgradeSmokeSpeech.count),
        30000
      ),
      0
    );
    report.tests.noAutospeech = true;
    report.phase = "stop-candidate";
    try {
      await bounded(application.close(), 20000);
    } finally {
      application = undefined;
    }
    if (withBubble) {
      report.phase = "verify-bubble-independent";
      await verifyLiveBubble(bubbleProbe);
      report.tests.bubbleIndependentAfterClose = true;
      bubbleProbe.connection.close();
      bubbleProbe = undefined;
    }
    stopInstalled(installed, environment, executable);
    report.phase = "verify-preserved-data";
    const preserved = verifyPreservedData();
    report.digests.configAfter = preserved.configSha256;
    report.digests.calibration.afterClose = preserved.calibration;
    report.tests.calibrationPreserved = true;
    report.tests.dataPreserved = true;
    report.tests.retrySucceeded = true;
    if (withBubble) {
      report.bubble.preferencesSha256.afterClose = digest(regularBytes(bubblePreferencesFile, MiB));
      assert.equal(report.bubble.preferencesSha256.afterClose, bubblePreferencesSha256);
      report.tests.bubblePreferencesPreserved = true;
    }
  } catch (error) {
    failure = error;
    report.diagnostics.push(failureDiagnostic(report.phase, error));
  }
  report.phase = "cleanup";
  bubbleProbe?.connection.close();
  exitWitness?.cancel();
  try {
    let cleanupError;
    try {
      if (application) await bounded(application.close(), 20000);
    } catch (error) {
      cleanupError = error;
    }
    try {
      if (installed) {
        // A failure during replacement must not execute a partially replaced candidate.
        if (
          !candidateInstalled &&
          fs.existsSync(path.join(installed, "Contents/Resources/app.asar"))
        ) {
          const current = digest(regularBytes(path.join(installed, "Contents/Resources/app.asar")));
          if (current === report.digests.candidateAsar) {
            verifyBundle(installed, report.version, arch);
            candidateInstalled = true;
          }
        }
      }
    } catch (error) {
      cleanupError = error;
    }
    try {
      let cleanupExecutable = candidateInstalled ? executable : undefined;
      if (!cleanupExecutable && withBubble && old && installed) {
        const asarFile = path.join(installed, "Contents/Resources/app.asar");
        if (fs.existsSync(asarFile) && digest(regularBytes(asarFile)) === old.asar) {
          verifyBundle(installed, baselineVersion, arch);
          cleanupExecutable = old.executable;
        }
      }
      if (installed) stopInstalled(installed, environment, cleanupExecutable);
    } catch (error) {
      cleanupError = error;
    }
    if (child && child.exitCode === null && child.signalCode === null) {
      child.kill("SIGTERM");
      try {
        await exitOwned(child);
      } catch {
        child.kill("SIGKILL");
        try {
          await exitOwned(child);
        } catch (error) {
          cleanupError = error;
        }
      }
    }
    if (feed) {
      feed.server.closeAllConnections();
      await bounded(new Promise((resolve) => feed.server.close(resolve)), 10000);
    }
    // Default profile is left for VM teardown. Only our unique temp tree can be removed.
    if (!cleanupError && report.tests.dataPreserved) {
      try {
        fs.rmSync(root, { recursive: true });
      } catch (error) {
        cleanupError = error;
      }
    }
    report.tests.cleanup = !cleanupError;
    if (cleanupError) throw cleanupError;
  } catch (error) {
    report.diagnostics.push(failureDiagnostic("cleanup", error));
    failure = failure ? new AggregateError([failure, error], "Upgrade and cleanup failed") : error;
  }
  if (failure) throw failure;
}

export async function main(args) {
  let report = newReport();
  let fd;
  try {
    const options = parseArguments(args);
    report = newReport(options["--expected-version"], options["--arch"], options["--scenario"]);
    fd = fs.openSync(options["--report"], "wx", 0o600);
    await runSmoke(options, report);
    assert(Object.values(report.tests).every((value) => value === true));
    report.phase = "complete";
    report.status = "PASS";
  } catch (error) {
    if (report.diagnostics.length === 0)
      report.diagnostics.push(failureDiagnostic(report.phase, error));
    report.failure = error.code === "DEADLINE" ? "DEADLINE" : "VALIDATION_OR_EXECUTION_FAILED";
  } finally {
    if (fd !== undefined) {
      fs.writeFileSync(fd, JSON.stringify(report, null, 2) + "\n");
      fs.closeSync(fd);
    }
  }
  return report;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const report = await main(process.argv.slice(2));
  console.log(
    JSON.stringify({
      status: report.status,
      productionQualified: false,
      failure: report.failure,
      diagnostics: report.diagnostics
    })
  );
  if (report.status !== "PASS") process.exitCode = 1;
}
