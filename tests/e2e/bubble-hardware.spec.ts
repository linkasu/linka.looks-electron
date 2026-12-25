import { expect, test, type ElectronApplication } from "@playwright/test";
import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import {
  copyFileSync,
  lstatSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  unlinkSync,
  writeFileSync
} from "node:fs";
import { createConnection } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { connectBubbleControl } from "../../src/electron/bubble/controlChannel";
import {
  cleanupE2EContext,
  createE2EContext,
  firstTestWindow,
  launchTestElectron,
  readTestBubbleState,
  type E2EContext
} from "./helpers";

type HelperIdentity = {
  uid: number;
  executable: string;
  helper: string;
  socket: string;
};

function matchesOwnedHelper(
  snapshot: { uid: string; comm: string; args: string },
  identity: HelperIdentity
): boolean {
  return (
    snapshot.uid.trim() === String(identity.uid) &&
    snapshot.comm.trim() === identity.executable &&
    snapshot.args.trim() ===
      `${identity.executable} ${identity.helper} --service --socket ${identity.socket}`
  );
}

const ownershipError = () => new Error("TOBII_HELPER_CLEANUP_OWNERSHIP_BLOCKED");

function ownedSocket(context: E2EContext) {
  try {
    const root = lstatSync(context.root);
    const uid = process.getuid?.();
    if (
      uid === undefined ||
      !root.isDirectory() ||
      root.uid !== uid ||
      (root.mode & 0o077) !== 0 ||
      realpathSync(context.root) !== context.root
    ) {
      throw ownershipError();
    }
    let socket;
    try {
      socket = lstatSync(join(context.root, "tracker.sock"));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
      throw error;
    }
    if (!socket.isSocket() || socket.uid !== uid) throw ownershipError();
    return socket;
  } catch {
    throw ownershipError();
  }
}

async function readHelperPid(context: E2EContext): Promise<number | undefined> {
  const before = ownedSocket(context);
  if (!before) return undefined;
  return new Promise((finished, rejected) => {
    const client = createConnection({
      path: join(context.root, "tracker.sock"),
      signal: AbortSignal.timeout(5000)
    });
    let settled = false;
    let received = 0;
    let pending = "";
    const finish = (pid?: number, blocked = false) => {
      if (settled) return;
      settled = true;
      client.destroy();
      if (blocked) rejected(ownershipError());
      else finished(pid);
    };
    client.setEncoding("utf8");
    client.on("data", (chunk: string) => {
      received += Buffer.byteLength(chunk, "utf8");
      if (received > 64 * 1024) return finish(undefined, true);
      pending += chunk;
      for (let newline; (newline = pending.indexOf("\n")) !== -1;) {
        const line = pending.slice(0, newline);
        pending = pending.slice(newline + 1);
        let status;
        try {
          status = JSON.parse(line);
        } catch {
          continue;
        }
        if (status?.type !== "status") continue;
        const pid: unknown = status.servicePid;
        if (typeof pid !== "number" || !Number.isSafeInteger(pid) || pid <= 0) {
          return finish(undefined, true);
        }
        try {
          const current = ownedSocket(context);
          if (!current || current.ino !== before.ino || current.dev !== before.dev) {
            return finish(undefined, true);
          }
        } catch {
          return finish(undefined, true);
        }
        return finish(pid);
      }
    });
    client.once("error", (error: NodeJS.ErrnoException) => {
      finish(undefined, !["ENOENT", "ECONNREFUSED"].includes(error.code || ""));
    });
    client.once("close", () => finish(undefined, true));
  });
}

function processGone(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return false;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ESRCH") return true;
    throw ownershipError();
  }
}

function signalOwnedHelper(pid: number, signal: "SIGTERM" | "SIGKILL", identity: HelperIdentity) {
  if (!Number.isSafeInteger(pid) || pid <= 0) throw ownershipError();
  if (processGone(pid)) return;
  try {
    const field = (column: string) =>
      execFileSync("/bin/ps", ["-ww", "-p", String(pid), "-o", `${column}=`], {
        encoding: "utf8",
        env: { ...process.env, LC_ALL: "en_US.UTF-8" },
        stdio: ["ignore", "pipe", "pipe"],
        timeout: 1000,
        maxBuffer: 64 * 1024
      });
    const snapshot = { uid: field("uid"), comm: field("comm"), args: field("args") };
    if (!matchesOwnedHelper(snapshot, identity)) throw ownershipError();
    process.kill(pid, signal);
  } catch {
    if (!processGone(pid)) throw ownershipError();
  }
}

async function stopOwnedHelper(
  context: E2EContext,
  pid: number | undefined,
  identity: HelperIdentity
) {
  ownedSocket(context);
  if (pid === undefined) throw ownershipError();
  signalOwnedHelper(pid, "SIGTERM", identity);
  let stopped = false;
  try {
    await expect
      .poll(() => processGone(pid) && !ownedSocket(context), { timeout: 5000 })
      .toBe(true);
    stopped = true;
  } catch {
    // Escalation still requires a fresh exact OS identity; a timeout alone grants no ownership.
  }
  if (stopped) return;
  ownedSocket(context);
  if (!processGone(pid)) {
    signalOwnedHelper(pid, "SIGKILL", identity);
    await expect.poll(() => processGone(pid), { timeout: 5000 }).toBe(true);
  }
  const stale = ownedSocket(context);
  if (stale) {
    if ((await readHelperPid(context)) !== undefined) throw ownershipError();
    const current = ownedSocket(context);
    if (
      !processGone(pid) ||
      (current && (current.ino !== stale.ino || current.dev !== stale.dev))
    ) {
      throw ownershipError();
    }
    if (current) unlinkSync(identity.socket);
  }
  await expect.poll(() => processGone(pid) && !ownedSocket(context), { timeout: 5000 }).toBe(true);
}

test("helper cleanup matches only the exact owned process identity (synthetic)", () => {
  const identity: HelperIdentity = {
    uid: 501,
    executable: "/Applications/LINKa. смотри.app/Contents/MacOS/LINKa. смотри",
    helper: resolve(
      "/Applications/LINKa. смотри.app/Contents",
      "Resources/extraResources/bin/tobiifree-helper/index.mjs"
    ),
    socket: "/private/tmp/owned-hardware-test/tracker.sock"
  };
  const snapshot = {
    uid: " 501\n",
    comm: identity.executable + "\n",
    args: `${identity.executable} ${identity.helper} --service --socket ${identity.socket}\n`
  };
  expect(matchesOwnedHelper(snapshot, identity)).toBe(true);
  for (const other of [
    { ...snapshot, uid: "502" },
    { ...snapshot, comm: "/usr/bin/node" },
    { ...snapshot, comm: "LINKa. смотри" },
    { ...snapshot, args: snapshot.args.replace(identity.executable, "/usr/bin/node") },
    { ...snapshot, args: snapshot.args.replace(identity.helper, "/other/index.mjs") },
    { ...snapshot, args: snapshot.args.replace(identity.socket, "/other/tracker.sock") },
    { ...snapshot, args: snapshot.args.trim() + " --other" }
  ]) {
    expect(matchesOwnedHelper(other, identity)).toBe(false);
  }
});

test("native helper cleanup preserves non-ASCII identity under C locale", async () => {
  test.skip(process.platform !== "darwin", "Native macOS ps locale regression");
  const root = mkdtempSync(join(tmpdir(), "linka-helper-кириллица-"));
  const executable = join(root, "node");
  const helper = join(root, "helper.mjs");
  copyFileSync(process.execPath, executable);
  writeFileSync(helper, 'process.stdout.write("ready\\n"); process.stdin.resume();');
  const child = spawn(executable, [helper, "--service", "--socket", join(root, "tracker.sock")], {
    stdio: "pipe"
  });
  const previous = process.env.LC_ALL;
  let exited: Promise<unknown[]> | undefined;
  try {
    await once(child, "spawn", { signal: AbortSignal.timeout(5000) });
    const [ready] = await once(child.stdout, "data", { signal: AbortSignal.timeout(5000) });
    expect(ready.toString()).toBe("ready\n");
    const uid = process.getuid?.();
    expect(uid).toBeDefined();
    if (uid === undefined || child.pid === undefined) throw ownershipError();
    process.env.LC_ALL = "C";
    exited = once(child, "exit", { signal: AbortSignal.timeout(5000) });
    signalOwnedHelper(child.pid, "SIGTERM", {
      uid,
      executable,
      helper,
      socket: join(root, "tracker.sock")
    });
    expect(await exited).toEqual([null, "SIGTERM"]);
  } finally {
    if (previous === undefined) delete process.env.LC_ALL;
    else process.env.LC_ALL = previous;
    if (child.pid !== undefined && child.exitCode === null && child.signalCode === null) {
      const stopped = once(child, "exit", { signal: AbortSignal.timeout(5000) });
      child.kill("SIGKILL");
      await stopped;
    }
    await exited?.catch(() => undefined);
    rmSync(root, { force: true, recursive: true });
  }
});

test("real Tobii feeds cards and independent macOS Bubble without recording coordinates", async () => {
  test.skip(
    process.platform !== "darwin" || process.env.TOBII_HARDWARE_ACCEPTANCE !== "1",
    "Manual macOS hardware gate: connect Tobii and explicitly enable acceptance"
  );
  test.setTimeout(90000);
  const packaged = process.env.TOBII_ELECTRON_EXECUTABLE !== undefined;
  const expectedVersion = process.env.TOBII_EXPECTED_VERSION;
  if (packaged) {
    expect(
      typeof expectedVersion === "string" &&
        /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(expectedVersion)
    ).toBe(true);
  } else {
    test.info().annotations.push({
      type: "qualification",
      description: "Development runtime diagnostic only; not signed-byte hardware qualification"
    });
  }
  const executable =
    process.env.TOBII_ELECTRON_EXECUTABLE ??
    resolve("node_modules/electron/dist/Electron.app/Contents/MacOS/Electron");
  try {
    if (realpathSync(executable) !== executable) throw new Error();
  } catch {
    throw new Error("TOBII_EXECUTABLE_NOT_CANONICAL");
  }
  const context = createE2EContext();
  context.root = realpathSync(context.root);
  context.homeDir = join(context.root, "LINKa");
  context.userDataDir = join(context.root, "userData");
  const socket = join(context.root, "tracker.sock");
  const uid = process.getuid?.();
  if (uid === undefined) throw ownershipError();
  const identity: HelperIdentity = {
    uid,
    executable,
    helper: packaged
      ? resolve(dirname(executable), "../Resources/extraResources/bin/tobiifree-helper/index.mjs")
      : resolve("node_modules/@linkasu/tobii-electron/tools/tobiifree-helper/index.mjs"),
    socket
  };
  let servicePid: number | undefined;
  let app: ElectronApplication | undefined;
  let launchPending = false;
  let control: Awaited<ReturnType<typeof connectBubbleControl>> | undefined;
  const failures: unknown[] = [];
  try {
    expect(ownedSocket(context)).toBeUndefined();
    launchPending = true;
    app = await launchTestElectron(context, true);
    launchPending = false;
    await expect
      .poll(
        async () => {
          servicePid = await readHelperPid(context);
          return servicePid !== undefined;
        },
        { timeout: 15000 }
      )
      .toBe(true);
    const page = await firstTestWindow(app);
    const version = await page.evaluate(() =>
      globalThis.require("electron").ipcRenderer.invoke("app_version")
    );
    expect(version.isPackaged).toBe(packaged);
    if (packaged) expect(version.version).toBe(expectedVersion);
    expect(await app.evaluate(() => process.arch)).toBe(process.arch);
    try {
      await expect
        .poll(
          () =>
            page.evaluate(async () => {
              const diagnostics = await globalThis
                .require("electron")
                .ipcRenderer.invoke("tobii:diagnostics:get");
              return diagnostics.recentGaze.filter(
                (sample: { at: number; screen: { valid: boolean } }) =>
                  sample.screen.valid && Date.now() - sample.at < 300
              ).length;
            }),
          { timeout: 20000 }
        )
        .toBeGreaterThanOrEqual(3);
    } catch (error) {
      const state = await page.evaluate(async () => {
        const status = await globalThis.require("electron").ipcRenderer.invoke("tobii:status:get");
        return {
          state: status.state,
          deviceFound: status.deviceFound,
          lastGazeAgeMs: status.lastGazeAt ? Date.now() - status.lastGazeAt : null,
          lastError: status.lastError
        };
      });
      await test.info().attach("tracker-status", {
        body: JSON.stringify(state),
        contentType: "application/json"
      });
      throw error;
    }
    const initial = await readTestBubbleState(app);
    expect(initial.state?.preferences.enabled).toBe(false);
    const appRoot = await app.evaluate(({ app }) => app.getAppPath());
    control = await connectBubbleControl(
      join(context.userDataDir, "bubble-agent"),
      createHash("sha256").update(resolve(appRoot)).digest("hex"),
      () => {},
      () => {}
    );
    const connection = control;
    const change = async (enabled: boolean) => {
      const state = (await connection.request("watch")).state!;
      expect((await connection.request("change", { ...state, patch: { enabled } })).ok).toBe(true);
    };
    const visible = () => connection.request("watch").then((result) => result.state?.displayed);
    await change(true);
    await expect.poll(visible, { timeout: 15000 }).toBe(true);
    const exited = once(app.process(), "exit", { signal: AbortSignal.timeout(15000) });
    await app.evaluate(({ app }) => {
      setImmediate(() => app.quit());
    });
    await exited;
    // A new observer must receive new gaze after main exit, not reuse its old buffered frame.
    await change(false);
    await expect
      .poll(() => connection.request("watch").then((result) => result.state?.tracker))
      .toBe("not-requested");
    await change(true);
    await expect.poll(visible, { timeout: 15000 }).toBe(true);
    launchPending = true;
    app = await launchTestElectron(context, true);
    launchPending = false;
    await firstTestWindow(app);
    const reattached = await readTestBubbleState(app);
    expect(reattached.state?.instanceId).toBe(initial.state?.instanceId);
    expect(reattached.state?.preferences.enabled).toBe(true);
  } catch (error) {
    failures.push(error);
  }
  let closed = true;
  try {
    await app?.close();
  } catch (error) {
    closed = false;
    failures.push(error);
  }
  try {
    control?.close();
  } catch (error) {
    closed = false;
    failures.push(error);
  }
  try {
    if (servicePid === undefined) servicePid = await readHelperPid(context);
    if (!closed || launchPending) throw ownershipError();
    await stopOwnedHelper(context, servicePid, identity);
    cleanupE2EContext(context);
  } catch (error) {
    failures.push(error);
  }
  if (failures.length === 1) throw failures[0];
  if (failures.length > 1) {
    throw new AggregateError(failures, "TOBII_HARDWARE_TEST_OR_CLEANUP_FAILED");
  }
});
