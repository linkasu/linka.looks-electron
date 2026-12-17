// The lab never updates itself: a real updater would download the product installer and
// install it over the user's «LINKa. смотри». This stub keeps the product code unchanged.
import { EventEmitter } from "node:events";

class LabUpdater extends EventEmitter {
  autoDownload = false;
  autoInstallOnAppQuit = false;
  setFeedURL(): void {}
  checkForUpdates(): Promise<null> {
    return Promise.resolve(null);
  }
  downloadUpdate(): Promise<string[]> {
    return Promise.resolve([]);
  }
  quitAndInstall(): void {}
}

export const autoUpdater = new LabUpdater();
