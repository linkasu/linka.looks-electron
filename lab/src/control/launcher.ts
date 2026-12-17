// Puts "Управление компьютером" into the «Смотри» window of the lab without changing product
// files: a small button is injected into the page after it loads (ФТ-10, one action to switch).
import { app, BrowserWindow, ipcMain } from "electron";
import { ComputerControlSession } from "./controller";
import { CHANNELS } from "./view";

const BUTTON_CSS = `
#lab-control-launcher {
  position: fixed; right: 16px; bottom: 16px; z-index: 2147483000;
  padding: 14px 20px; border: 0; border-radius: 12px; cursor: pointer;
  font: 600 16px/1.2 system-ui, sans-serif; color: #fff; background: #2f6f9f;
  box-shadow: 0 4px 14px rgba(0, 0, 0, .25);
}
#lab-control-launcher:hover { background: #255a82; }`;

const BUTTON_SCRIPT = `(() => {
  if (document.getElementById("lab-control-launcher")) return;
  const button = document.createElement("button");
  button.id = "lab-control-launcher";
  button.type = "button";
  button.textContent = "🖱 Управление компьютером";
  button.title = "Лаборатория: управлять Windows взглядом (Ctrl+Alt+P — пауза, Ctrl+Alt+Q — выход)";
  button.addEventListener("click", () => require("electron").ipcRenderer.invoke("${CHANNELS.start}"));
  document.body.appendChild(button);
})();`;

let session: ComputerControlSession | null = null;

function isLooksWindow(window: BrowserWindow): boolean {
  const url = window.webContents.getURL();
  return (
    /[\\/]dist[\\/]index\.html(#.*)?$/.test(decodeURIComponent(url)) ||
    url.includes("/dist/index.html")
  );
}

function inject(window: BrowserWindow): void {
  if (window.isDestroyed() || !isLooksWindow(window)) return;
  void window.webContents.insertCSS(BUTTON_CSS).catch(() => undefined);
  void window.webContents.executeJavaScript(BUTTON_SCRIPT).catch(() => undefined);
}

export function registerComputerControlLauncher(): void {
  app.on("browser-window-created", (_event, window) => {
    window.webContents.on("did-finish-load", () => inject(window));
    window.once("closed", () => {
      if (session && !session.isFor(window)) return;
      void session?.stop();
    });
  });

  ipcMain.handle(CHANNELS.start, async (event) => {
    const looks = BrowserWindow.fromWebContents(event.sender);
    if (!looks || !isLooksWindow(looks) || session) return false;
    const current = new ComputerControlSession(looks, () => {
      if (session === current) session = null;
    });
    session = current;
    try {
      await current.start();
      return true;
    } catch {
      await current.stop();
      return false;
    }
  });

  app.on("before-quit", () => {
    void session?.stop();
  });
}
