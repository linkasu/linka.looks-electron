// Computer control session in the lab main process (ТЗ ФТ-01…04, ФТ-09, ФТ-10, ML-09).
//
//   LabControl.exe ──gaze/elements──► filter ► engine (magnet + habits + dwell) ──► click/scroll
//                                                     │
//                                     overlay (frame, progress)  ·  panel (modes, pause, back)
//
// Started from «Смотри» with one action; the «Смотри» window is minimised while it runs and comes
// back with "В «Смотри»". Habits are learned locally (UsageStore, HMAC keys only).

import { app, BrowserWindow, globalShortcut, ipcMain, screen } from "electron";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import {
  appKey,
  dangerOf,
  targetKey,
  type KeyHasher,
  type Rect,
  type TargetKind
} from "../computerControl/target";
import type { UsageModel } from "../computerControl/usageModel";
import { UsageStore } from "../computerControl/usageStore";
import { ControlEngine, rectCenterOf, type ControlTarget, type PanelAction } from "./engine";
import { GazeFilter } from "./filter";
import { LabControlHelper, type HelperElement } from "./helper";
import {
  CHANNELS,
  PANEL_BUTTONS,
  type ClickMode,
  type GazeInput,
  type OverlayFrame,
  type PanelButtonLayout,
  type PanelState
} from "./view";

const TICK_MS = 16;
const PANEL_WIDTH = 132;
const KINDS: TargetKind[] = [
  "button",
  "link",
  "menuItem",
  "tab",
  "checkBox",
  "listItem",
  "treeItem",
  "edit",
  "comboBox",
  "other"
];

function helperPath(): string {
  return app.isPackaged
    ? join(process.resourcesPath, "extraResources", "lab-control", "LabControl.exe")
    : resolve(
        app.getAppPath(),
        "lab",
        "native",
        "LabControl",
        "dist",
        "bin",
        "Release",
        "LabControl.exe"
      );
}

function pageUrl(name: "overlay" | "panel"): string {
  return pathToFileURL(join(__dirname, "..", "dist", "lab", "control", `${name}.html`)).href;
}

export class ComputerControlSession {
  private helper: LabControlHelper | null = null;
  private overlay: BrowserWindow | null = null;
  private panel: BrowserWindow | null = null;
  private timer: NodeJS.Timeout | null = null;
  private saveTimer: NodeJS.Timeout | null = null;
  private readonly engine: ControlEngine;
  private readonly filter = new GazeFilter();
  private readonly store = new UsageStore(
    join(app.getPath("userData"), "computer-control", "usage.json")
  );
  private usage: UsageModel | null = null;
  private hash: KeyHasher | null = null;
  private mode: ClickMode = "left";
  private input: GazeInput = "tracker";
  private trackerStatus = "connecting";
  private gazeInFlight = false;
  private latestGaze: { x: number; y: number } | null = null;
  private nearInFlight = false;
  private lastNear: { x: number; y: number; at: number } | null = null;
  private elements: ControlTarget[] = [];
  private panelTargets: ControlTarget[] = [];
  private panelRect: Rect | null = null;
  private workPoint: { x: number; y: number } | null = null;
  private acting = false;
  private stopped = false;
  private readonly sigmaPx: number;

  constructor(
    private readonly looks: BrowserWindow,
    private readonly onStopped: () => void
  ) {
    const display = screen.getPrimaryDisplay();
    const physicalHeight = display.bounds.height * display.scaleFactor;
    this.sigmaPx = Math.max(28, Math.round(physicalHeight * 0.03));
    this.engine = new ControlEngine({ sigmaPx: this.sigmaPx });
  }

  isFor(window: BrowserWindow): boolean {
    return window === this.looks;
  }

  async start(): Promise<void> {
    const loaded = await this.store.load();
    this.usage = loaded.model;
    this.hash = loaded.hash;
    this.helper = new LabControlHelper(helperPath(), (reason) => {
      if (!this.stopped) {
        this.trackerStatus =
          reason === "HELPER_ALREADY_RUNNING" ? "already-running" : "helper-stopped";
      }
    });
    await this.helper.hello().catch(() => undefined);
    ipcMain.on(CHANNELS.panelLayout, this.onPanelLayout);
    ipcMain.on(CHANNELS.panelAction, this.onPanelAction);
    await this.createWindows();
    globalShortcut.register("Control+Alt+P", () => this.toggle("pause"));
    globalShortcut.register("Control+Alt+Q", () => void this.stop());
    if (!this.looks.isDestroyed()) this.looks.minimize();
    this.timer = setInterval(() => this.tick(), TICK_MS);
    this.saveTimer = setInterval(() => this.saveUsage(), 60_000);
  }

  async stop(): Promise<void> {
    if (this.stopped) return;
    this.stopped = true;
    if (this.timer) clearInterval(this.timer);
    if (this.saveTimer) clearInterval(this.saveTimer);
    globalShortcut.unregister("Control+Alt+P");
    globalShortcut.unregister("Control+Alt+Q");
    ipcMain.removeListener(CHANNELS.panelLayout, this.onPanelLayout);
    ipcMain.removeListener(CHANNELS.panelAction, this.onPanelAction);
    this.helper?.stop();
    for (const window of [this.overlay, this.panel])
      if (window && !window.isDestroyed()) window.destroy();
    await this.saveUsage();
    if (!this.looks.isDestroyed()) {
      this.looks.restore();
      this.looks.show();
      this.looks.focus();
    }
    this.onStopped();
  }

  private async createWindows(): Promise<void> {
    const display = screen.getPrimaryDisplay();
    const common = {
      show: false,
      frame: false,
      focusable: false,
      skipTaskbar: true,
      resizable: false,
      movable: false,
      hasShadow: false,
      alwaysOnTop: true,
      webPreferences: {
        nodeIntegration: true,
        contextIsolation: false,
        backgroundThrottling: false
      }
    };
    const work = display.workArea;
    this.panel = new BrowserWindow({
      ...common,
      x: work.x + work.width - PANEL_WIDTH,
      y: work.y,
      width: PANEL_WIDTH,
      height: work.height,
      backgroundColor: "#1f2933"
    });
    this.overlay = new BrowserWindow({ ...common, ...display.bounds, transparent: true });
    for (const window of [this.panel, this.overlay]) {
      window.setMenu(null);
      window.setAlwaysOnTop(true, "screen-saver");
      window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
      window.webContents.on("will-navigate", (event) => event.preventDefault());
    }
    this.overlay.setIgnoreMouseEvents(true);
    await Promise.all([
      this.panel.loadURL(pageUrl("panel")),
      this.overlay.loadURL(pageUrl("overlay"))
    ]);
    this.panel.showInactive();
    this.overlay.showInactive();
  }

  private readonly onPanelLayout = (event: Electron.IpcMainEvent, layout: PanelButtonLayout[]) => {
    const panel = this.panel;
    if (
      !panel ||
      panel.isDestroyed() ||
      event.sender !== panel.webContents ||
      !Array.isArray(layout)
    )
      return;
    const content = panel.getContentBounds();
    const toPhysical = (r: { left: number; top: number; width: number; height: number }) => {
      const rect = screen.dipToScreenRect(panel, {
        x: content.x + r.left,
        y: content.y + r.top,
        width: r.width,
        height: r.height
      });
      return { left: rect.x, top: rect.y, width: rect.width, height: rect.height };
    };
    this.panelRect = toPhysical({ left: 0, top: 0, width: content.width, height: content.height });
    this.panelTargets = layout
      .filter((item) => PANEL_BUTTONS.some((button) => button.action === item.action))
      .map((item) => ({
        key: `panel:${item.action}`,
        rect: toPhysical(item),
        kind: "button" as const,
        // Leaving control is not harmful, but should not happen by a passing glance.
        danger: item.action === "home" ? ("caution" as const) : ("safe" as const),
        source: "panel" as const,
        panelAction: item.action,
        repeat: PANEL_BUTTONS.find((button) => button.action === item.action)?.repeat
      }));
  };

  private readonly onPanelAction = (event: Electron.IpcMainEvent, action: PanelAction) => {
    if (this.panel && event.sender === this.panel.webContents) void this.panelAction(action);
  };

  private tick(): void {
    if (this.stopped) return;
    const now = performance.now();
    const raw = this.readGaze();
    const gaze = raw ? this.filter.filter(raw, now) : null;
    if (!raw) this.filter.reset();
    if (gaze && !this.inPanel(gaze)) {
      this.workPoint = gaze;
      this.queryElements(gaze, now);
    }
    // The panel and the rest of the screen never compete: otherwise the magnet pulls a look at the
    // taskbar under the panel onto "В «Смотри»" while UI Automation is still answering.
    const candidates = gaze && this.inPanel(gaze) ? this.panelTargets : this.elements;
    const frame = this.engine.update(now, gaze, candidates);
    if (frame.fired && !this.acting) void this.act(frame.fired);
    this.render(frame.gaze, frame.target?.rect ?? null, frame.progress, frame.target);
  }

  private readGaze(): { x: number; y: number } | null {
    if (this.input === "mouse") {
      const cursor = screen.dipToScreenPoint(screen.getCursorScreenPoint());
      return { x: cursor.x, y: cursor.y };
    }
    if (!this.gazeInFlight && this.helper) {
      this.gazeInFlight = true;
      this.helper
        .gaze()
        .then((reply) => {
          this.trackerStatus = reply.status;
          this.latestGaze = reply.sample && reply.sample.ageMs < 150 ? reply.sample : null;
        })
        .catch(() => {
          this.latestGaze = null;
        })
        .finally(() => {
          this.gazeInFlight = false;
        });
    }
    return this.latestGaze;
  }

  private queryElements(gaze: { x: number; y: number }, now: number): void {
    if (this.nearInFlight || !this.helper) return;
    const last = this.lastNear;
    if (
      last &&
      Math.hypot(gaze.x - last.x, gaze.y - last.y) < this.sigmaPx * 0.75 &&
      now - last.at < 500
    )
      return;
    this.nearInFlight = true;
    this.lastNear = { ...gaze, at: now };
    this.helper
      .near(gaze.x, gaze.y, this.sigmaPx * 2, process.pid)
      .then((elements) => {
        this.elements = this.toTargets(elements);
      })
      .catch(() => undefined)
      .finally(() => {
        this.nearInFlight = false;
      });
  }

  private toTargets(elements: HelperElement[]): ControlTarget[] {
    const hash = this.hash;
    const usage = this.usage;
    if (!hash || !usage) return [];
    const targets: ControlTarget[] = elements.map((element) => {
      const kind = KINDS.includes(element.kind as TargetKind)
        ? (element.kind as TargetKind)
        : "other";
      const descriptor = {
        processName: element.processName,
        kind,
        automationId: element.automationId,
        name: element.name,
        windowClass: element.className
      };
      return {
        key: targetKey(descriptor, hash),
        rect: {
          left: element.left,
          top: element.top,
          width: element.width,
          height: element.height
        },
        kind,
        danger: dangerOf(descriptor),
        source: "uia",
        meta: { app: appKey(element.processName, hash) }
      };
    });
    if (targets.length) {
      const app = targets[0].meta?.app ?? null;
      const probabilities = usage.predict(
        targets.map((target) => target.key),
        app,
        Date.now()
      );
      targets.forEach((target, index) => (target.usage = probabilities[index]));
    }
    return targets;
  }

  private async act(target: ControlTarget): Promise<void> {
    if (target.source === "panel" && target.panelAction) {
      await this.panelAction(target.panelAction);
      return;
    }
    const helper = this.helper;
    if (!helper) return;
    this.acting = true;
    try {
      const point = rectCenterOf(target.rect);
      if (this.mode === "right") await helper.click(point.x, point.y, "right", 1);
      else await helper.click(point.x, point.y, "left", this.mode === "double" ? 2 : 1);
      if (target.source === "uia" && target.meta?.app)
        this.usage?.observe(target.key, target.meta.app, Date.now());
      this.mode = "left"; // right and double clicks are one-shot, like OptiKey's modes
      this.lastNear = null; // the screen probably changed
    } catch {
      /* a failed click is visible to the person; nothing else to undo */
    } finally {
      this.acting = false;
    }
  }

  private async panelAction(action: PanelAction): Promise<void> {
    switch (action) {
      case "mode-left":
        this.mode = "left";
        break;
      case "mode-right":
        this.mode = this.mode === "right" ? "left" : "right";
        break;
      case "mode-double":
        this.mode = this.mode === "double" ? "left" : "double";
        break;
      case "scroll-up":
      case "scroll-down": {
        const point = this.workPoint ?? this.screenCenter();
        await this.helper
          ?.scroll(point.x, point.y, action === "scroll-up" ? 3 : -3)
          .catch(() => undefined);
        this.lastNear = null;
        break;
      }
      case "pause":
        this.toggle("pause");
        break;
      case "source":
        this.input = this.input === "tracker" ? "mouse" : "tracker";
        this.filter.reset();
        this.engine.reset();
        break;
      case "home":
        await this.stop();
        break;
    }
  }

  private toggle(what: "pause"): void {
    if (what === "pause") {
      this.engine.paused = !this.engine.paused;
      this.engine.reset();
    }
  }

  private inPanel(point: { x: number; y: number }): boolean {
    const r = this.panelRect;
    return (
      !!r &&
      point.x >= r.left &&
      point.x < r.left + r.width &&
      point.y >= r.top &&
      point.y < r.top + r.height
    );
  }

  private screenCenter(): { x: number; y: number } {
    const display = screen.getPrimaryDisplay();
    return screen.dipToScreenPoint({
      x: display.bounds.x + display.bounds.width / 2,
      y: display.bounds.y + display.bounds.height / 2
    });
  }

  private statusText(): string {
    if (this.engine.paused) return "Пауза";
    if (this.input === "mouse") return "Мышь вместо взгляда";
    switch (this.trackerStatus) {
      case "tracking":
        return "Взгляд есть";
      case "already-running":
        return "Управление уже запущено";
      case "helper-stopped":
        return "Нет связи с трекером";
      case "unavailable":
        return "Трекер недоступен";
      default:
        return "Ищу взгляд…";
    }
  }

  private render(
    gaze: { x: number; y: number } | null,
    target: Rect | null,
    progress: number,
    current: ControlTarget | null
  ): void {
    const overlay = this.overlay;
    if (overlay && !overlay.isDestroyed()) {
      const origin = overlay.getContentBounds();
      const toView = (r: Rect) => {
        const dip = screen.screenToDipRect(null, {
          x: r.left,
          y: r.top,
          width: r.width,
          height: r.height
        });
        return {
          left: dip.x - origin.x,
          top: dip.y - origin.y,
          width: dip.width,
          height: dip.height
        };
      };
      const frame: OverlayFrame = {
        gaze: gaze
          ? (({ left, top }) => ({ x: left, y: top }))(
              toView({ left: gaze.x, top: gaze.y, width: 0, height: 0 })
            )
          : null,
        target: target && current?.source !== "panel" ? toView(target) : null,
        progress,
        paused: this.engine.paused
      };
      overlay.webContents.send(CHANNELS.overlayFrame, frame);
    }
    const panel = this.panel;
    if (panel && !panel.isDestroyed()) {
      const state: PanelState = {
        mode: this.mode,
        paused: this.engine.paused,
        input: this.input,
        status: this.statusText(),
        active: current?.source === "panel" ? (current.panelAction ?? null) : null,
        progress
      };
      panel.webContents.send(CHANNELS.panelState, state);
    }
  }

  private async saveUsage(): Promise<void> {
    if (this.usage) await this.store.save(this.usage).catch(() => undefined);
  }
}
