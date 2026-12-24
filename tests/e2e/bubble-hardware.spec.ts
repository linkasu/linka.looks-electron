import { expect, test, type ElectronApplication } from "@playwright/test";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { connectBubbleControl } from "../../src/electron/bubble/controlChannel";
import {
  cleanupE2EContext,
  createE2EContext,
  firstTestWindow,
  launchTestElectron,
  readTestBubbleState
} from "./helpers";

test("real Tobii feeds cards and independent macOS Bubble without recording coordinates", async () => {
  test.skip(
    process.platform !== "darwin" || process.env.TOBII_HARDWARE_ACCEPTANCE !== "1",
    "Manual macOS hardware gate: connect Tobii and explicitly enable acceptance"
  );
  test.setTimeout(90000);
  const context = createE2EContext();
  const socket = join(context.root, "tracker.sock");
  const helper = spawn(
    resolve("node_modules/electron/dist/Electron.app/Contents/MacOS/Electron"),
    [
      resolve("node_modules/@linkasu/tobii-electron/tools/tobiifree-helper/index.mjs"),
      "--service",
      "--socket",
      socket
    ],
    { env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" }, stdio: "ignore" }
  );
  const helperExited = new Promise<void>((finished) => {
    helper.once("exit", () => finished());
    helper.once("error", () => finished());
  });
  let app: ElectronApplication | undefined;
  let control: Awaited<ReturnType<typeof connectBubbleControl>> | undefined;
  try {
    await expect.poll(() => existsSync(socket), { timeout: 15000 }).toBe(true);
    app = await launchTestElectron(context, true);
    const page = await firstTestWindow(app);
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
    app = await launchTestElectron(context, true);
    await firstTestWindow(app);
    const reattached = await readTestBubbleState(app);
    expect(reattached.state?.instanceId).toBe(initial.state?.instanceId);
    expect(reattached.state?.preferences.enabled).toBe(true);
  } finally {
    try {
      await app?.close();
    } finally {
      control?.close();
      const deadline = setTimeout(() => helper.kill("SIGKILL"), 5000);
      if (helper.exitCode === null && helper.signalCode === null) helper.kill("SIGTERM");
      await helperExited;
      clearTimeout(deadline);
      cleanupE2EContext(context);
    }
  }
});
