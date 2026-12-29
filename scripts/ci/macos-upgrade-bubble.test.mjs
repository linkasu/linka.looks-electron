import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { EventEmitter, once } from "node:events";
import childProcess, { spawn } from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
import { test } from "node:test";
import {
  connectBubbleProbe,
  loadBubbleControl,
  NATIVE_PROCESS_START_TIMEOUT_MS,
  observeBubbleExit,
  singleBubbleAgent
} from "./macos-upgrade-bubble.mjs";

function temporary(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "linka-bubble-upgrade-"));
  fs.chmodSync(root, 0o700);
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return fs.realpathSync(root);
}

test("Bubble probe compiles the production channel, retaining its private-directory guard", async (t) => {
  const root = temporary(t);
  const { connectBubbleControl } = loadBubbleControl(root);
  assert.equal(typeof connectBubbleControl, "function");
  if (process.platform === "win32") return;
  const directory = path.join(root, "public");
  fs.mkdirSync(directory, { mode: 0o755 });
  fs.chmodSync(directory, 0o755);
  await assert.rejects(
    connectBubbleControl(
      directory,
      "a".repeat(64),
      () => {},
      () => {}
    ),
    /INSECURE_PROFILE/
  );
});

test("Bubble census requires exactly one agent of the selected installation", () => {
  const executable = "/owned/App.app/Contents/MacOS/LINKa looks";
  const processes = [
    { pid: 101, executable },
    { pid: 102, executable },
    { pid: 103, executable: executable + " Helper" }
  ];
  const args = new Map([
    [101, executable],
    [102, executable + " --bubble-agent"],
    [103, executable + " Helper --bubble-agent"]
  ]);
  const read = (pid) => args.get(pid);
  assert.equal(singleBubbleAgent(processes, executable, read), 102);
  args.set(102, executable + " --bubble-resume");
  assert.equal(singleBubbleAgent(processes, executable, read), 102);
  args.set(101, executable + " --bubble-agent");
  assert.throws(() => singleBubbleAgent(processes, executable, read), /exactly one/);
  args.set(101, executable);
  args.set(102, executable + " --bubble-control");
  assert.throws(() => singleBubbleAgent(processes, executable, read), /exactly one/);
  args.set(102, "/other/App.app/Contents/MacOS/LINKa looks --bubble-agent");
  assert.throws(() => singleBubbleAgent(processes, executable, read), /command changed/);
});

test("Bubble probe keeps live prepare-update state and remote EOF, not a copied snapshot", async () => {
  let stateChanged, closed;
  const probe = await connectBubbleProbe(
    async (_directory, _identity, onState, onClose) => {
      stateChanged = onState;
      closed = onClose;
      return {
        request: async () => ({ ok: true, state: { instanceId: "initial", errorCode: null } }),
        close() {}
      };
    },
    "/private/profile",
    "a".repeat(64)
  );
  assert.equal(probe.closed, false);
  stateChanged({ instanceId: "initial", errorCode: "UPDATE_PREPARING" });
  closed();
  assert.equal(probe.state.errorCode, "UPDATE_PREPARING");
  assert.equal(probe.closed, true);
  assert.equal(probe.instanceId, "initial");
  let disposed = false;
  await assert.rejects(
    connectBubbleProbe(
      async () => ({
        request: async () => ({ ok: false }),
        close() {
          disposed = true;
        }
      }),
      "/private/profile",
      "a".repeat(64)
    ),
    /unavailable/
  );
  assert.equal(disposed, true);
});

function mockWitnessProcess(t) {
  const child = new EventEmitter();
  child.stdout = new EventEmitter();
  child.exitCode = null;
  child.signalCode = null;
  child.kill = t.mock.fn(() => true);
  const mocked = t.mock.method(childProcess, "spawn", () => child);
  syncBuiltinESMExports();
  t.after(() => {
    mocked.mock.restore();
    syncBuiltinESMExports();
  });
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const ready = observeBubbleExit({
    pid: 101,
    uid: 501,
    executable: "/owned/App.app/Contents/MacOS/fixture",
    bundle: "/owned/App.app",
    asarSha256: "a".repeat(64)
  });
  void ready.catch(() => undefined);
  return { child, ready };
}

test("Bubble witness startup accepts readiness after the former five-second deadline", async (t) => {
  const { child, ready } = mockWitnessProcess(t);
  t.mock.timers.tick(6000);
  child.stdout.emit("data", Buffer.from("LINKA_BUBBLE_EXIT_READY\n"));
  const witness = await ready;
  t.mock.timers.tick(24000);
  assert.equal(child.kill.mock.callCount(), 0);
  child.stdout.emit("data", Buffer.from("LINKA_BUBBLE_EXIT_OLD_ASAR\n"));
  child.emit("close", 0, null);
  await witness.exited;
});

test("Bubble witness startup fails only at the thirty-second deadline without readiness", async (t) => {
  const { child, ready } = mockWitnessProcess(t);
  t.mock.timers.tick(29999);
  assert.equal(child.kill.mock.callCount(), 0);
  t.mock.timers.tick(1);
  await assert.rejects(ready, {
    message: "Bubble exit witness failed",
    operation: "bubble-exit-witness",
    phase: "startup",
    status: null,
    signal: null
  });
  assert.equal(child.kill.mock.callCount(), 1);
});

test("Bubble witness startup readiness preserves exit failure and its deadline", async (t) => {
  const { child, ready } = mockWitnessProcess(t);
  child.stdout.emit("data", Buffer.from("LINKA_BUBBLE_EXIT_READY\n"));
  const witness = await ready;
  t.mock.timers.tick(364999);
  assert.equal(child.kill.mock.callCount(), 0);
  t.mock.timers.tick(1);
  await assert.rejects(witness.exited, {
    message: "Bubble exit witness failed",
    operation: "bubble-exit-witness",
    phase: "exit",
    status: null,
    signal: null
  });
  assert.equal(child.kill.mock.callCount(), 1);
});

for (const changed of [false, true]) {
  test(
    `native Bubble exit witness ${changed ? "rejects premature replacement" : "proves exit before replacement"}`,
    { skip: process.platform !== "darwin", timeout: 3 * NATIVE_PROCESS_START_TIMEOUT_MS + 20000 },
    async (t) => {
      const root = temporary(t);
      const bundle = path.join(root, "Fixture.app");
      const executable = path.join(bundle, "Contents/MacOS/fixture-node");
      const asar = path.join(bundle, "Contents/Resources/app.asar");
      fs.mkdirSync(path.dirname(executable), { recursive: true });
      fs.mkdirSync(path.dirname(asar));
      fs.copyFileSync(process.execPath, executable);
      fs.chmodSync(executable, 0o700);
      const old = Buffer.from("old signed application fixture");
      fs.writeFileSync(asar, old);
      const child = spawn(
        executable,
        ["-e", 'process.stdout.write("ready"); process.stdin.resume();', "--", "--bubble-agent"],
        { stdio: ["pipe", "pipe", "ignore"] }
      );
      const exited = once(child, "exit", {
        signal: AbortSignal.timeout(3 * NATIVE_PROCESS_START_TIMEOUT_MS + 15000)
      });
      let witness;
      try {
        assert.equal(
          (
            await once(child.stdout, "data", {
              signal: AbortSignal.timeout(NATIVE_PROCESS_START_TIMEOUT_MS)
            })
          )[0].toString(),
          "ready"
        );
        await assert.rejects(
          observeBubbleExit({
            pid: child.pid,
            uid: process.getuid() + 1,
            executable,
            bundle,
            asarSha256: createHash("sha256").update(old).digest("hex")
          }),
          /witness/
        );
        assert.equal(child.exitCode, null, "read-only witness must not stop the fixture");
        witness = await observeBubbleExit({
          pid: child.pid,
          uid: process.getuid(),
          executable,
          bundle,
          asarSha256: createHash("sha256").update(old).digest("hex")
        });
        if (changed) fs.writeFileSync(asar, "premature replacement");
        child.stdin.end();
        await exited;
        if (changed) await assert.rejects(witness.exited, /witness/);
        else await witness.exited;
      } finally {
        witness?.cancel();
        child.stdin.end();
        await exited;
      }
    }
  );
}
