"use strict";
import { app, BrowserWindow, ipcMain } from "electron";
import { BackWatch } from "@linkasu/tobii-electron/main";
import installExtension, { VUEJS_DEVTOOLS } from "electron-devtools-installer";
import { CardsStorage } from "./services/card-storage-service";
import { autoUpdater } from "electron-updater";
import Store from "electron-store";
import { appendFileSync } from "fs";
import { join } from "path";
import { pathToFileURL } from "node:url";
import { resolveExtraResource } from "./utils/resolveExtraResource";
import { TelemetryController } from "./telemetry/controller";
import { createLooksTelemetry } from "./telemetry";
import { registerTelemetryIpc } from "./telemetry/ipc";
import { TelemetryPreferenceStore } from "./telemetry/preference";
import { registerTtsIpc } from "./tts";
import { registerTypingIpc } from "./typingIpc";
import { prepareBubbleUpdate, registerBubbleClient } from "./bubble/client";
import { registerUnsavedChanges } from "./unsavedChanges";
import { receiveOpenedFiles } from "./openedFiles";
import type { RuntimeProfile } from "./runtimeProfile";

Store.initRenderer();

const cardStorage = new CardsStorage();
app.on("will-quit", () => cardStorage.removeAllTemps());

const isDevelopment = process.env.NODE_ENV !== "production";
const isUpdateTestMode = process.env.UPDATE_TEST_MODE === "1";
const updateFeedUrl = process.env.UPDATE_FEED_URL;
const updateLogPath = process.env.UPDATE_LOG_PATH;
const updateStore = new Store({ name: "updater" });
const UPDATE_RESTART_COOLDOWN_MS = 5 * 60 * 1000;
let mainWindow: BrowserWindow | null = null;
const pendingArguments: string[][] = [];
app.on("second-instance", (_event, argv) => deliverArguments(argv));

function deliverArguments(argv: string[]): void {
  pendingArguments.push(argv);
  // At startup the first window is still to come and will pick the arguments up.
  if (!mainWindow) return;
  if (mainWindow.isDestroyed()) {
    void createWindow();
    return;
  }
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
  if (!mainWindow.webContents.isLoading()) sendPendingArguments(mainWindow);
}

function sendPendingArguments(win: BrowserWindow): void {
  for (const argv of pendingArguments.splice(0)) win.webContents.send("app:second-instance", argv);
}
let autoUpdaterInitialized = false;
let isDownloadingUpdate = false;
let isQuittingForUpdate = false;
let downloadedVersion: string | null = null;
const updateState = {
  available: false,
  downloaded: false,
  error: "",
  percent: 0
};

ipcMain.handle("app_version", () => ({
  version: app.getVersion(),
  platform: process.platform,
  isPackaged: app.isPackaged
}));
ipcMain.handle("updater:getState", () => updateState);

function logUpdate(message: string, payload?: unknown): void {
  if (!updateLogPath) {
    return;
  }
  const safePayload = payload ? ` ${JSON.stringify(payload)}` : "";
  const line = `[${new Date().toISOString()}] ${message}${safePayload}\n`;
  try {
    appendFileSync(updateLogPath, line);
  } catch (error) {
    console.warn("Failed to write update log:", error);
  }
}
function sendToRenderer(channel: string, payload?: unknown): void {
  if (!mainWindow || mainWindow.isDestroyed()) {
    return;
  }
  mainWindow.webContents.send(channel, payload);
}

function recordUpdateInstallAttempt(version: string | null): void {
  updateStore.set("lastAttemptAt", Date.now());
  if (version) {
    updateStore.set("lastAttemptVersion", version);
  }
}

function clearUpdateAttemptIfSucceeded(): void {
  const lastAttemptVersion = updateStore.get("lastAttemptVersion");
  if (
    typeof lastAttemptVersion === "string" &&
    lastAttemptVersion &&
    lastAttemptVersion === app.getVersion()
  ) {
    updateStore.delete("lastAttemptAt");
    updateStore.delete("lastAttemptVersion");
  }
}

function shouldSkipUpdateCheck(): boolean {
  if (isUpdateTestMode) {
    return false;
  }
  const lastAttemptAt = updateStore.get("lastAttemptAt");
  if (typeof lastAttemptAt !== "number") {
    return false;
  }
  const elapsed = Date.now() - lastAttemptAt;
  return elapsed < UPDATE_RESTART_COOLDOWN_MS;
}

async function installDownloadedUpdate(silent = false): Promise<void> {
  if (isQuittingForUpdate || !downloadedVersion || !updateState.downloaded) return;
  isQuittingForUpdate = true;
  try {
    if (process.platform === "darwin")
      await prepareBubbleUpdate(join(app.getPath("userData"), "bubble-agent"));
    recordUpdateInstallAttempt(downloadedVersion);
    logUpdate(silent ? "update_test_quit_and_install" : "restart_app");
    if (silent) autoUpdater.quitAndInstall(true, false);
    else autoUpdater.quitAndInstall();
  } catch {
    isQuittingForUpdate = false;
    updateState.error = "Не удалось завершить Bubble. Закройте Bubble и повторите обновление.";
    logUpdate("update_prepare_failed");
    sendToRenderer("update_error", updateState.error);
  }
}

function setupAutoUpdater(): void {
  if (autoUpdaterInitialized || !app.isPackaged) {
    return;
  }
  autoUpdaterInitialized = true;

  if (updateFeedUrl) {
    autoUpdater.setFeedURL({ provider: "generic", url: updateFeedUrl });
    logUpdate("update_feed_url", { url: updateFeedUrl });
  }

  clearUpdateAttemptIfSucceeded();
  if (shouldSkipUpdateCheck()) {
    console.warn("Skipping update check to avoid restart loop.");
    logUpdate("update_check_skipped");
    return;
  }

  autoUpdater.autoDownload = false;
  autoUpdater.autoInstallOnAppQuit = false;

  autoUpdater.on("error", (error) => {
    isDownloadingUpdate = false;
    const message = error instanceof Error ? error.message : String(error);
    updateState.error = message;
    updateState.available = false;
    updateState.downloaded = false;
    logUpdate("update_error", { message });
    sendToRenderer("update_error", message);
  });

  autoUpdater.on("update-available", (info) => {
    if (isDownloadingUpdate) {
      return;
    }
    isDownloadingUpdate = true;
    downloadedVersion = info.version;
    updateState.available = true;
    updateState.downloaded = false;
    updateState.error = "";
    logUpdate("update_available", info);
    sendToRenderer("update_available", info);
    autoUpdater.downloadUpdate().catch((error) => {
      isDownloadingUpdate = false;
      const message = error instanceof Error ? error.message : String(error);
      logUpdate("update_download_error", { message });
      sendToRenderer("update_error", message);
    });
  });

  autoUpdater.on("update-not-available", () => {
    isDownloadingUpdate = false;
    updateState.available = false;
    logUpdate("update_not_available");
  });

  autoUpdater.on("download-progress", (info) => {
    updateState.percent = info.percent;
    logUpdate("download_progress", info);
    sendToRenderer("update_info", info);
  });

  autoUpdater.on("update-downloaded", (info) => {
    isDownloadingUpdate = false;
    downloadedVersion = info.version;
    updateState.available = false;
    updateState.downloaded = true;
    updateState.error = "";
    logUpdate("update_downloaded", info);
    sendToRenderer("update_downloaded", info);
    if (isUpdateTestMode) void installDownloadedUpdate(true);
  });

  ipcMain.removeAllListeners("restart_app");
  ipcMain.on("restart_app", () => {
    void installDownloadedUpdate();
  });

  autoUpdater.checkForUpdates().catch((error) => {
    const message = error instanceof Error ? error.message : String(error);
    updateState.error = message;
    updateState.available = false;
    updateState.downloaded = false;
    logUpdate("update_check_error", { message });
    sendToRenderer("update_error", message);
  });
}

async function createWindow() {
  // Create the browser window.
  const win = new BrowserWindow({
    width: 800,
    height: 600,
    webPreferences: {
      nodeIntegration: true,
      contextIsolation: false
    }
  });

  mainWindow = win;
  const backWatch = new BackWatch(win, {
    resolveExtraResource,
    socketName: "su.linka.looks.tobiifree"
  });
  // Moving the native window changes screen-space targets without changing the DOM.
  const refreshGeometry = () => {
    if (backWatch.data) ipcMain.emit("eye-elements", undefined, backWatch.data);
  };
  win.on("move", refreshGeometry);
  win.on("resize", refreshGeometry);
  const rendererUrl =
    process.env.VITE_DEV_SERVER_URL || pathToFileURL(join(__dirname, "../dist/index.html")).href;
  registerTypingIpc(win, rendererUrl);
  registerBubbleClient(win, rendererUrl, () => isQuittingForUpdate);
  registerUnsavedChanges(win, () => isQuittingForUpdate);
  win.maximize();
  const openBubble = process.argv.includes("--bubble-settings");
  await win.loadURL(rendererUrl + (openBubble ? "#/settings?section=bubble" : ""));
  sendPendingArguments(win);
  if (process.env.VITE_DEV_SERVER_URL && !process.env.IS_TEST) win.webContents.openDevTools();
  setupAutoUpdater();
}

receiveOpenedFiles((path) => deliverArguments([path]));

// Quit when all windows are closed.
app.on("window-all-closed", () => {
  // On macOS it is common for applications and their menu bar
  // to stay active until the user quits explicitly with Cmd + Q
  if (process.platform !== "darwin") {
    app.quit();
  }
});

app.on("activate", () => {
  // On macOS it's common to re-create a window in the app when the
  // dock icon is clicked and there are no other windows open.
  if (BrowserWindow.getAllWindows().length === 0) createWindow();
});

// This method will be called when Electron has finished
// initialization and is ready to create browser windows.
// Some APIs can only be used after this event occurs.
export function initializeLooksMain(profile: RuntimeProfile): void {
  const { kind, setsPath, syntheticIdentity } = profile;
  ipcMain.handle("app:runtimeProfile", () => ({ kind, setsPath, syntheticIdentity }));
  void app.whenReady().then(async () => {
    if (isDevelopment && !process.env.IS_TEST) {
      // Install Vue Devtools
      try {
        await installExtension(VUEJS_DEVTOOLS);
      } catch (e) {
        console.error("Vue Devtools failed to install:", (e as Error).toString());
      }
    }
    const telemetryController = new TelemetryController(
      new TelemetryPreferenceStore(app.getPath("userData")),
      kind === "development" ? () => undefined : createLooksTelemetry
    );
    await telemetryController.initialize();
    registerTelemetryIpc(telemetryController);
    if (process.env.TTS_INSTALLATION_TOKENS_ENABLED === "true") registerTtsIpc();
    await createWindow();
  });
}

// Exit cleanly on request from parent process in development mode.
if (isDevelopment) {
  if (process.platform === "win32") {
    process.on("message", (data) => {
      if (data === "graceful-exit") {
        app.quit();
      }
    });
  } else {
    process.on("SIGTERM", () => {
      app.quit();
    });
  }
}
