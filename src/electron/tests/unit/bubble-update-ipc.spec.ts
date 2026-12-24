import { EventEmitter } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { BrowserWindow } from "electron";
import { afterEach, describe, expect, it, vi } from "vitest";
import { bubbleInstallationId, registerBubbleClient } from "../../bubble/client";
import { serveBubbleControl } from "../../bubble/controlChannel";
import { BubbleController } from "../../bubble/controller";
import { DEFAULT_BUBBLE_PREFERENCES } from "../../../common/bubble/contract";

const mocks = vi.hoisted(() => ({
  profile: "",
  quit: vi.fn(),
  handle: vi.fn(),
  removeHandler: vi.fn()
}));
vi.mock("electron", () => ({
  app: {
    getPath: () => mocks.profile,
    getAppPath: () => "/fixture/app.asar",
    quit: mocks.quit
  },
  ipcMain: { handle: mocks.handle, removeHandler: mocks.removeHandler }
}));

describe("Bubble coordinated installation", () => {
  const cleanup: (() => Promise<unknown> | void)[] = [];
  afterEach(async () => {
    for (const close of cleanup.reverse()) await close();
    cleanup.length = 0;
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  it.each([false, true])(
    "quits for external installation, but preserves its own updater (installing=%s)",
    async (installing) => {
      if (process.platform === "linux")
        vi.stubGlobal("process", { ...process, platform: "darwin" });
      mocks.profile = await mkdtemp(
        join(process.platform === "win32" ? process.env.APPDATA! : tmpdir(), "bubble-update-")
      );
      cleanup.push(() => rm(mocks.profile, { recursive: true, force: true }));
      const controller = new BubbleController(
        { load: async () => ({ ...DEFAULT_BUBBLE_PREFERENCES }), save: async () => {} },
        () => {}
      );
      await controller.initialize();
      cleanup.push(
        await serveBubbleControl(
          join(mocks.profile, "bubble-agent"),
          bubbleInstallationId(),
          controller,
          async () => {}
        )
      );
      const frame = { url: "http://127.0.0.1:5174/#/settings" };
      const owner = Object.assign(new EventEmitter(), {
        isDestroyed: () => false,
        webContents: { mainFrame: frame, send: vi.fn() }
      });
      cleanup.push(() => {
        owner.emit("closed");
      });
      registerBubbleClient(
        owner as unknown as BrowserWindow,
        "http://127.0.0.1:5174",
        () => installing
      );
      const read = mocks.handle.mock.calls.find(([channel]) => channel === "bubble:getState")![1];
      await read({ sender: owner.webContents, senderFrame: frame });
      controller.runtime("unavailable", false, "UPDATE_PREPARING");
      await vi.waitFor(() =>
        expect(owner.webContents.send).toHaveBeenLastCalledWith(
          "bubble:state",
          expect.objectContaining({ errorCode: "UPDATE_PREPARING" })
        )
      );
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(mocks.quit).toHaveBeenCalledTimes(installing ? 0 : 1);
    },
    30000
  );
});
