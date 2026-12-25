import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

export const NATIVE_PROCESS_START_TIMEOUT_MS = 30000;

export function loadBubbleControl(root) {
  const require = createRequire(import.meta.url);
  const esbuild = createRequire(import.meta.resolve("vite"))("esbuild");
  const built = esbuild.buildSync({
    entryPoints: [
      fileURLToPath(new URL("../../src/electron/bubble/controlChannel.ts", import.meta.url))
    ],
    bundle: true,
    platform: "node",
    format: "cjs",
    write: false,
    logLevel: "silent"
  });
  const file = path.join(root, "bubble-control.cjs");
  fs.writeFileSync(file, built.outputFiles[0].contents, { flag: "wx", mode: 0o600 });
  return require(file);
}

export function singleBubbleAgent(processes, executable, readArguments) {
  const agents = processes.filter((item) => {
    if (item.executable !== executable) return false;
    const args = readArguments(item.pid).trim();
    assert(args === executable || args.startsWith(executable + " "), "agent command changed");
    const flags = args.slice(executable.length).trim().split(/\s+/);
    return flags.includes("--bubble-agent") || flags.includes("--bubble-resume");
  });
  assert.equal(agents.length, 1, "exactly one installed Bubble agent required");
  return agents[0].pid;
}

export async function connectBubbleProbe(connect, directory, installationId) {
  const probe = { connection: undefined, state: undefined, closed: false };
  try {
    probe.connection = await connect(
      directory,
      installationId,
      (state) => {
        probe.state = state;
      },
      () => {
        probe.closed = true;
      }
    );
    const result = await probe.connection.request("watch");
    assert.equal(result.ok, true, "installed Bubble state unavailable");
    assert(result.state?.instanceId);
    return Object.assign(probe, { state: result.state, instanceId: result.state.instanceId });
  } catch (error) {
    probe.connection?.close();
    throw error;
  }
}

// Read-only witness: observe OS exit, then prove the installation still contains the OLD ASAR.
export const bubbleExitPython = `
import contextlib, hashlib, os, re, select, stat, subprocess, sys
sys.excepthook = lambda *args: print("LINKA_BUBBLE_EXIT_FAILED", file=sys.stderr, flush=True)
root, executable, pid, uid, expected = sys.argv[1:]
pid, uid = int(pid), int(uid)
assert uid == os.getuid() and os.path.isabs(root) and root != "/" and pid > 1
assert executable.startswith(root + "/Contents/MacOS/") and re.fullmatch("[a-f0-9]{64}", expected)
with contextlib.closing(select.kqueue()) as kq:
    kq.control([select.kevent(pid, filter=select.KQ_FILTER_PROC,
        flags=select.KQ_EV_ADD | select.KQ_EV_ONESHOT, fflags=select.KQ_NOTE_EXIT)], 0, 0)
    row = os.fsdecode(subprocess.check_output(
        ["/bin/ps", "-p", str(pid), "-o", "uid=,comm="], stderr=subprocess.PIPE)).strip().split(None, 1)
    assert len(row) == 2 and int(row[0]) == uid and row[1] == executable
    print("LINKA_BUBBLE_EXIT_READY", flush=True)
    events = kq.control(None, 1, 360)
    assert len(events) == 1 and events[0].ident == pid and events[0].fflags & select.KQ_NOTE_EXIT
    fd = os.open(root + "/Contents/Resources/app.asar", os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    with os.fdopen(fd, "rb") as source:
        info = os.fstat(source.fileno())
        assert stat.S_ISREG(info.st_mode) and 0 < info.st_size <= 1024 ** 3
        sha = hashlib.sha256()
        remaining = info.st_size
        while remaining:
            data = source.read(min(1024 ** 2, remaining))
            assert data
            sha.update(data)
            remaining -= len(data)
        assert sha.hexdigest() == expected
    print("LINKA_BUBBLE_EXIT_OLD_ASAR", flush=True)
`;

export async function observeBubbleExit({ pid, uid, executable, bundle, asarSha256 }) {
  const child = spawn(
    "/usr/bin/python3",
    ["-c", bubbleExitPython, bundle, executable, String(pid), String(uid), asarSha256],
    { stdio: ["ignore", "pipe", "ignore"] }
  );
  let resolveReady, rejectReady, resolveExit, rejectExit;
  const ready = new Promise((resolve, reject) => {
    resolveReady = resolve;
    rejectReady = reject;
  });
  const exited = new Promise((resolve, reject) => {
    resolveExit = resolve;
    rejectExit = reject;
  });
  // Exit may fail while the updater is still completing its own handoff.
  void exited.catch(() => undefined);
  let output = "";
  let finished = false;
  let phase = "startup";
  const fail = (status = null, signal = null) => {
    if (finished) return;
    finished = true;
    clearTimeout(startDeadline);
    clearTimeout(exitDeadline);
    const error = Object.assign(new Error("Bubble exit witness failed"), {
      operation: "bubble-exit-witness",
      phase,
      status,
      signal
    });
    rejectReady(error);
    rejectExit(error);
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGTERM");
  };
  const startDeadline = setTimeout(fail, NATIVE_PROCESS_START_TIMEOUT_MS);
  const exitDeadline = setTimeout(fail, 365000);
  child.once("error", () => fail());
  child.stdout.on("data", (bytes) => {
    output += bytes.toString("utf8");
    if (output.length > 128) return fail();
    if (output.startsWith("LINKA_BUBBLE_EXIT_READY\n")) {
      phase = "exit";
      clearTimeout(startDeadline);
      resolveReady();
    }
  });
  child.once("close", (status, signal) => {
    if (status !== 0 || output !== "LINKA_BUBBLE_EXIT_READY\nLINKA_BUBBLE_EXIT_OLD_ASAR\n")
      return fail(status, signal);
    finished = true;
    clearTimeout(startDeadline);
    clearTimeout(exitDeadline);
    resolveExit();
  });
  await ready;
  return { exited, cancel: () => fail() };
}
