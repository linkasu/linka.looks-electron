import { EventEmitter } from "node:events";
import type { BrowserWindow } from "electron";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { registerUnsavedChanges } from "../../unsavedChanges";

const mocks = vi.hoisted(() => ({
  ask: vi.fn(),
  handle: vi.fn(),
  removeHandler: vi.fn()
}));
vi.mock("electron", () => ({
  dialog: { showMessageBoxSync: mocks.ask },
  ipcMain: { handle: mocks.handle, removeHandler: mocks.removeHandler }
}));

function setup(updating = false) {
  const webContents = new EventEmitter();
  const win = { webContents } as unknown as BrowserWindow;
  registerUnsavedChanges(win, () => updating);
  return {
    close() {
      const event = { preventDefault: vi.fn() };
      webContents.emit("will-prevent-unload", event);
      return event.preventDefault.mock.calls.length === 1;
    }
  };
}

describe("unsaved changes question", () => {
  beforeEach(() => vi.stubEnv("IS_TEST", ""));
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.clearAllMocks();
  });

  it("closes the window only when the user agrees to lose changes", () => {
    const { close } = setup();
    mocks.ask.mockReturnValueOnce(0).mockReturnValueOnce(1);
    expect(close()).toBe(false);
    expect(close()).toBe(true);
    const options = mocks.ask.mock.calls[0][1];
    expect(options.message).toBe("Выйти без сохранения?");
    expect(options.buttons[options.cancelId]).toBe("Продолжить редактирование");
    expect(options.buttons[options.defaultId]).toBe("Продолжить редактирование");
  });

  it("does not ask again while an update is being installed", () => {
    expect(setup(true).close()).toBe(true);
    expect(mocks.ask).not.toHaveBeenCalled();
  });

  it("answers the renderer and can be registered for a new window", () => {
    setup();
    setup();
    expect(mocks.removeHandler).toHaveBeenCalledTimes(2);
    const [channel, handler] = mocks.handle.mock.calls[1];
    expect(channel).toBe("editor:confirmLeave");
    mocks.ask.mockReturnValueOnce(0).mockReturnValueOnce(1);
    expect(handler()).toBe(false);
    expect(handler()).toBe(true);
  });
});
