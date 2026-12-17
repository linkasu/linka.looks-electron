// Computer control session in the lab main process (ТЗ ФТ-01…04, ФТ-09, ФТ-10, ML-09).
//
//   LabControl.exe ──gaze/elements──► Selector (filter, zones, ring, engine) ──► decision
//                                                     │                              │
//                                     overlay (frame, progress)  ·  panel     click/keys/favourites
//
// What is selected and what happens is decided by the pure Selector (selector.ts), so a recorded
// session can be replayed through the same logic; this class only talks to Windows and windows.
// Started from «Смотри» with one action; the «Смотри» window is minimised while it runs and comes
// back with "В «Смотри»". Habits are learned locally (UsageStore, HMAC keys only).

import { app, BrowserWindow, clipboard, globalShortcut, ipcMain, screen } from "electron";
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
import type { ControlTarget, PanelAction } from "./engine";
import { FavoritesStore, FAVORITE_SECTIONS, type FavoriteItem } from "./favorites";
import { LabControlHelper, type HelperElement, type HelperFocus } from "./helper";
import { Selector, type Decision, type StepInput } from "./selector";
import type { SelectorOp, StopReason } from "../research/format";
import { recordingsBase, SessionRecorder } from "../research/recorder";
import { RecordingTap, type UiState } from "../research/tap";
import {
  CHANNELS,
  PANEL_BUTTONS,
  panelDanger,
  type GazeInput,
  type KeyboardKeyLayout,
  type KeyboardOutput,
  type OverlayFrame,
  type PanelButtonLayout,
  type RingAction,
  type PanelState
} from "./view";

const TICK_MS = 16;
/** How long a mark of the assistant is confirmed in the overlay. */
const MARK_SHOWN_MS = 1500;
/** A gaze sample older than this means the tracker lost the eyes. */
const GAZE_MAX_AGE_MS = 150;
/** How long an element stays a candidate after UI Automation last reported it. */
const ELEMENT_MEMORY_MS = 800;
const PANEL_WIDTH = 132;
/** Size of a gaze ring sector in CSS pixels (× display scale). */
const RING_SECTOR_CSS = 84;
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

function pageUrl(name: "overlay" | "panel" | "keyboard" | "favorites"): string {
  return pathToFileURL(join(__dirname, "..", "dist", "lab", "control", `${name}.html`)).href;
}

export class ComputerControlSession {
  private helper: LabControlHelper | null = null;
  private overlay: BrowserWindow | null = null;
  private panel: BrowserWindow | null = null;
  private keyboard: BrowserWindow | null = null;
  private favorites: BrowserWindow | null = null;
  private favoritesVisible = false;
  private favoriteKeys: KeyboardKeyLayout[] = [];
  private favoriteTargets: ControlTarget[] = [];
  private favoritesRect: Rect | null = null;
  private readonly favoriteStore = new FavoritesStore(
    join(app.getPath("userData"), "computer-control", "favorites.json")
  );
  private keyboardTargets: ControlTarget[] = [];
  /** Key layout in CSS pixels of the keyboard window, to rebuild targets when it moves. */
  private keyboardKeys: KeyboardKeyLayout[] = [];
  private keyboardRect: Rect | null = null;
  private keyboardVisible = false;
  private keyboardAtTop: boolean | null = null;
  /** Panel button decides until the focus moves to another field. */
  private keyboardManual: boolean | null = null;
  /** The field the person collapsed the keyboard in; it stays closed there. */
  private collapsedFor: string | null = null;
  private focus: HelperFocus | null = null;
  private focusInFlight = false;
  private focusAt = 0;
  private timer: NodeJS.Timeout | null = null;
  private saveTimer: NodeJS.Timeout | null = null;
  private readonly selector: Selector;
  private readonly store = new UsageStore(
    join(app.getPath("userData"), "computer-control", "usage.json")
  );
  private usage: UsageModel | null = null;
  private hash: KeyHasher | null = null;
  private input: GazeInput = "tracker";
  private trackerStatus = "connecting";
  private gazeInFlight = false;
  /** Latest tracker sample and when it was received, on the performance.now() clock. */
  private latestGaze: { x: number; y: number; at: number } | null = null;
  /** Sequence numbers already taken from the helper's sample buffer. */
  private gazeAfter = 0;
  private headAfter = 0;
  private nearInFlight = false;
  private lastNear: { x: number; y: number; at: number } | null = null;
  private elements: ControlTarget[] = [];
  /** Recently seen elements: one empty answer from UI Automation must not drop a target. */
  private seen = new Map<string, { target: ControlTarget; at: number }>();
  private panelTargets: ControlTarget[] = [];
  private panelRect: Rect | null = null;
  private workPoint: { x: number; y: number } | null = null;
  private acting = false;
  private stopped = false;
  private readonly sigmaPx: number;
  /** Session clock origin: the Selector and recordings count time from here. */
  private readonly epoch = performance.now();
  /** Research recording (ФТ-12): off unless the assistant turns it on. */
  private recorder: SessionRecorder | null = null;
  private tap: RecordingTap | null = null;
  private recordingStarting = false;
  /** Why the last recording stopped by itself or could not start; shown on the panel. */
  private recordingNote: string | null = null;
  /** Candidate list id of the screen in the recording, for the habit model in replays. */
  private screenListId = 0;
  /** Last mark of the assistant, briefly confirmed in the overlay. */
  private lastMark: { value: "error" | "ok"; at: number } | null = null;

  constructor(
    private readonly looks: BrowserWindow,
    private readonly onStopped: () => void
  ) {
    const display = screen.getPrimaryDisplay();
    const physicalHeight = display.bounds.height * display.scaleFactor;
    this.sigmaPx = Math.max(28, Math.round(physicalHeight * 0.03));
    const bounds = screen.dipToScreenRect(null, display.bounds);
    this.selector = new Selector({
      sigmaPx: this.sigmaPx,
      screen: { x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height },
      ringSectorPx: Math.round(RING_SECTOR_CSS * display.scaleFactor)
    });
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
        this.tap?.trackerStatus(this.clock(), this.trackerStatus);
      }
    });
    await this.helper.hello().catch(() => undefined);
    ipcMain.on(CHANNELS.panelLayout, this.onPanelLayout);
    ipcMain.on(CHANNELS.panelAction, this.onPanelAction);
    ipcMain.on(CHANNELS.keyboardLayout, this.onKeyboardLayout);
    ipcMain.on(CHANNELS.keyboardOutput, this.onKeyboardOutput);
    await this.favoriteStore.load();
    this.registerFavorites();
    await this.createWindows();
    globalShortcut.register("Control+Alt+P", () => {
      this.selector.togglePause();
      this.recordOp({ op: "pause" }, "external");
    });
    globalShortcut.register("Control+Alt+Q", () => void this.stop());
    // Research recording and the assistant's marks (ФТ-12).
    globalShortcut.register("Control+Alt+R", () => this.toggleRecording());
    globalShortcut.register("Control+Alt+M", () => this.mark("error"));
    globalShortcut.register("Control+Alt+N", () => this.mark("ok"));
    if (!this.looks.isDestroyed()) this.looks.minimize();
    this.timer = setInterval(() => this.tick(), TICK_MS);
    this.saveTimer = setInterval(() => this.saveUsage(), 60_000);
  }

  async stop(): Promise<void> {
    if (this.stopped) return;
    this.stopped = true;
    if (this.timer) clearInterval(this.timer);
    if (this.saveTimer) clearInterval(this.saveTimer);
    for (const accelerator of [
      "Control+Alt+P",
      "Control+Alt+Q",
      "Control+Alt+R",
      "Control+Alt+M",
      "Control+Alt+N"
    ])
      globalShortcut.unregister(accelerator);
    await this.stopRecording();
    ipcMain.removeListener(CHANNELS.panelLayout, this.onPanelLayout);
    ipcMain.removeListener(CHANNELS.panelAction, this.onPanelAction);
    ipcMain.removeListener(CHANNELS.keyboardLayout, this.onKeyboardLayout);
    ipcMain.removeListener(CHANNELS.keyboardOutput, this.onKeyboardOutput);
    this.unregisterFavorites();
    // Never leave a mouse button pressed behind us.
    const held = this.selector.heldPoint();
    if (held) await this.helper?.up(held.x, held.y).catch(() => undefined);
    this.helper?.stop();
    for (const window of [this.overlay, this.panel, this.keyboard, this.favorites])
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
    this.keyboard = new BrowserWindow({
      ...common,
      x: work.x,
      y: work.y + work.height - Math.round(work.height * 0.4),
      width: work.width - PANEL_WIDTH,
      height: Math.round(work.height * 0.4),
      backgroundColor: "#1f2933"
    });
    const inset = Math.round(work.height * 0.04);
    this.favorites = new BrowserWindow({
      ...common,
      x: work.x + inset,
      y: work.y + inset,
      width: work.width - PANEL_WIDTH - inset * 2,
      height: work.height - inset * 2,
      backgroundColor: "#1f2933"
    });
    this.overlay = new BrowserWindow({ ...common, ...display.bounds, transparent: true });
    for (const window of [this.panel, this.keyboard, this.favorites, this.overlay]) {
      window.setMenu(null);
      window.setAlwaysOnTop(true, "screen-saver");
      window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
      window.webContents.on("will-navigate", (event) => event.preventDefault());
    }
    this.overlay.setIgnoreMouseEvents(true);
    await Promise.all([
      this.panel.loadURL(pageUrl("panel")),
      this.keyboard.loadURL(pageUrl("keyboard")),
      this.favorites.loadURL(pageUrl("favorites")),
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
        danger: panelDanger(item.action),
        source: "panel" as const,
        panelAction: item.action,
        repeat: PANEL_BUTTONS.find((button) => button.action === item.action)?.repeat
      }));
  };

  private readonly onKeyboardLayout = (event: Electron.IpcMainEvent, keys: KeyboardKeyLayout[]) => {
    const keyboard = this.keyboard;
    if (!keyboard || keyboard.isDestroyed() || event.sender !== keyboard.webContents) return;
    if (!Array.isArray(keys)) return;
    this.keyboardKeys = keys.filter((item) => typeof item.key === "string" && item.key.length > 0);
    this.placeKeyboardTargets();
  };

  private showFavorites(show: boolean): void {
    const favorites = this.favorites;
    if (!favorites || favorites.isDestroyed()) return;
    this.favoritesVisible = show;
    if (show) {
      if (this.selector.closeRingIfOpen()) this.recordOp({ op: "close-ring" }, "external");
      favorites.webContents.send(CHANNELS.favShown);
      favorites.showInactive();
      this.overlay?.moveTop();
      this.placeFavoriteTargets();
    } else favorites.hide();
  }

  private placeFavoriteTargets(): void {
    const favorites = this.favorites;
    if (!favorites || favorites.isDestroyed()) return;
    this.favoritesRect = this.windowRect(favorites);
    this.favoriteTargets = this.favoriteKeys.map((item) => ({
      key: `fav:${item.key}`,
      rect: this.toPhysical(favorites, item),
      kind: "button" as const,
      danger: "safe" as const,
      source: "panel" as const,
      panelAction: "fav" as const,
      meta: { key: item.key }
    }));
  }

  private readonly onFavoritesLayout = (
    event: Electron.IpcMainEvent,
    keys: KeyboardKeyLayout[]
  ) => {
    if (!this.favorites || event.sender !== this.favorites.webContents || !Array.isArray(keys))
      return;
    this.favoriteKeys = keys.filter((item) => typeof item.key === "string" && item.key.length > 0);
    this.placeFavoriteTargets();
  };

  private readonly onFavoritesClose = (event: Electron.IpcMainEvent) => {
    if (this.favorites && event.sender === this.favorites.webContents) this.showFavorites(false);
  };

  private registerFavorites(): void {
    const store = this.favoriteStore;
    const fromFavorites = (event: Electron.IpcMainInvokeEvent) =>
      !!this.favorites && event.sender === this.favorites.webContents;
    const section = (value: unknown): FavoriteItem["section"] =>
      FAVORITE_SECTIONS.includes(value as FavoriteItem["section"])
        ? (value as FavoriteItem["section"])
        : "programs";
    ipcMain.on(CHANNELS.favLayout, this.onFavoritesLayout);
    ipcMain.on(CHANNELS.favClose, this.onFavoritesClose);
    ipcMain.handle(CHANNELS.favData, (event, value) =>
      fromFavorites(event) ? store.view(section(value)) : { favorites: [], frequent: [] }
    );
    ipcMain.handle(CHANNELS.favChoices, (event, value) =>
      fromFavorites(event) ? store.choices(section(value)) : []
    );
    ipcMain.handle(CHANNELS.favAdd, (event, item: FavoriteItem) =>
      fromFavorites(event) ? store.add(item) : undefined
    );
    ipcMain.handle(CHANNELS.favRemove, (event, id: string) =>
      fromFavorites(event) && typeof id === "string" ? store.remove(id) : undefined
    );
    ipcMain.handle(CHANNELS.favOpen, (event, item: FavoriteItem) =>
      fromFavorites(event) ? store.open(item) : false
    );
    ipcMain.handle(CHANNELS.favAddClipboard, async (event) => {
      if (!fromFavorites(event)) return false;
      const text = clipboard.readText().trim();
      let url: URL;
      try {
        url = new URL(/^https?:\/\//i.test(text) ? text : `https://${text}`);
      } catch {
        return false;
      }
      if (!/^https?:$/.test(url.protocol) || !url.hostname.includes(".")) return false;
      await store.add({
        section: "sites",
        name: url.hostname.replace(/^www\./, ""),
        target: url.href
      });
      return true;
    });
  }

  private unregisterFavorites(): void {
    ipcMain.removeListener(CHANNELS.favLayout, this.onFavoritesLayout);
    ipcMain.removeListener(CHANNELS.favClose, this.onFavoritesClose);
    for (const channel of [
      CHANNELS.favData,
      CHANNELS.favChoices,
      CHANNELS.favAdd,
      CHANNELS.favRemove,
      CHANNELS.favOpen,
      CHANNELS.favAddClipboard
    ])
      ipcMain.removeHandler(channel);
  }

  /** Screen positions of the keys: after every layout report and every move of the window. */
  private placeKeyboardTargets(): void {
    const keyboard = this.keyboard;
    if (!keyboard || keyboard.isDestroyed()) return;
    this.keyboardRect = this.windowRect(keyboard);
    this.keyboardTargets = this.keyboardKeys.map((item) => ({
      key: `key:${item.key}`,
      rect: this.toPhysical(keyboard, item),
      kind: "button" as const,
      danger: "safe" as const,
      source: "panel" as const,
      panelAction: "key" as const,
      // Backspace may be held by looking at it, like a held key.
      repeat: item.key === "backspace",
      meta: { key: item.key }
    }));
  }

  private readonly onKeyboardOutput = (event: Electron.IpcMainEvent, value: KeyboardOutput) => {
    const keyboard = this.keyboard;
    if (!keyboard || event.sender !== keyboard.webContents || !this.helper) return;
    if (value?.kind === "text" && typeof value.text === "string" && value.text.length <= 8) {
      this.tap?.key(this.clock(), value);
      void this.helper.type(value.text).catch(() => undefined);
    } else if (
      value?.kind === "key" &&
      ["backspace", "enter", "tab", "left", "right"].includes(value.name)
    ) {
      this.tap?.key(this.clock(), value);
      void this.helper.key(value.name).catch(() => undefined);
    } else if (value?.kind === "collapse") {
      this.tap?.key(this.clock(), value);
      this.collapsedFor = this.focus?.id ?? null;
      this.keyboardManual = null;
      this.updateKeyboard();
    }
  };

  private windowRect(window: BrowserWindow): Rect {
    const content = window.getContentBounds();
    return this.toPhysical(window, {
      left: 0,
      top: 0,
      width: content.width,
      height: content.height
    });
  }

  /** CSS pixels inside a window → physical screen pixels. */
  private toPhysical(
    window: BrowserWindow,
    r: { left: number; top: number; width: number; height: number }
  ): Rect {
    const content = window.getContentBounds();
    const rect = screen.dipToScreenRect(window, {
      x: content.x + r.left,
      y: content.y + r.top,
      width: r.width,
      height: r.height
    });
    return { left: rect.x, top: rect.y, width: rect.width, height: rect.height };
  }

  private watchFocus(now: number): void {
    if (this.focusInFlight || !this.helper || now - this.focusAt < 300) return;
    this.focusInFlight = true;
    this.focusAt = now;
    this.helper
      .focus(process.pid)
      .then((focus) => {
        if (focus?.id !== this.focus?.id) {
          // Another field: automatic behaviour again; a collapse stays with its own field.
          this.keyboardManual = null;
          if (focus?.id !== this.collapsedFor) this.collapsedFor = null;
        }
        this.focus = focus;
        this.tap?.focus(this.clock(), focus);
        this.updateKeyboard();
      })
      .catch(() => undefined)
      .finally(() => {
        this.focusInFlight = false;
      });
  }

  private updateKeyboard(): void {
    const keyboard = this.keyboard;
    if (!keyboard || keyboard.isDestroyed()) return;
    const focus = this.focus;
    let want = !!focus?.editable && focus.id !== this.collapsedFor;
    if (this.keyboardManual !== null) want = this.keyboardManual;
    const selection = this.selector.state();
    if (selection.held || selection.dragFrom) want = false;
    if (want) {
      // Messengers keep the input at the bottom: then the keyboard goes to the top, and back.
      const work = screen.getPrimaryDisplay().workArea;
      let top = false;
      if (focus && focus.height > 0) {
        const field = screen.screenToDipRect(null, {
          x: focus.left,
          y: focus.top,
          width: focus.width,
          height: focus.height
        });
        top = field.y + field.height / 2 > work.y + work.height / 2;
      }
      if (top !== this.keyboardAtTop || !this.keyboardVisible) {
        const height = Math.round(work.height * 0.4);
        keyboard.setBounds({
          x: work.x,
          y: top ? work.y : work.y + work.height - height,
          width: work.width - PANEL_WIDTH,
          height
        });
        this.keyboardAtTop = top;
        this.placeKeyboardTargets();
        keyboard.webContents.send(CHANNELS.keyboardHighlight, { key: null, progress: 0 });
      }
      if (!this.keyboardVisible) {
        keyboard.showInactive();
        this.overlay?.moveTop();
      }
    } else if (this.keyboardVisible) keyboard.hide();
    this.keyboardVisible = want;
  }

  private readonly onPanelAction = (event: Electron.IpcMainEvent, action: PanelAction) => {
    if (this.panel && event.sender === this.panel.webContents)
      void this.panelAction(action, "external");
  };

  private tick(): void {
    if (this.stopped) return;
    const now = this.clock();
    const input: StepInput = {
      now,
      raw: this.readGaze(),
      zones: {
        panel: this.panelRect,
        keyboard: this.keyboardVisible ? this.keyboardRect : null,
        favorites: this.favoritesVisible ? this.favoritesRect : null
      },
      lists: {
        panel: this.panelTargets,
        keyboard: this.keyboardTargets,
        favorites: this.favoriteTargets,
        screen: this.elements
      },
      busy: this.acting
    };
    const step = this.selector.step(input);
    if (this.tap) this.screenListId = this.tap.step(now, input, step, this.uiState());
    if (step.gaze && step.zone === "screen") {
      this.workPoint = step.gaze;
      this.queryElements(step.gaze, now);
    }
    this.watchFocus(now);
    if (step.decision) void this.carryOut(step.decision, this.screenListId);
    const frame = step.frame;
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
        .samples(this.gazeAfter, this.headAfter)
        .then((reply) => {
          const received = performance.now();
          this.trackerStatus = reply.status;
          const tap = this.tap;
          if (tap) {
            const seen = tap.samples(received - this.epoch, reply);
            if (seen.head) this.recorder?.sawHead();
            this.recorder?.addDropped(seen.dropped);
          }
          // A helper that started anew counts from 1 again: follow it instead of waiting forever.
          if (reply.last < this.gazeAfter) this.gazeAfter = 0;
          if (reply.headLast < this.headAfter) this.headAfter = 0;
          const last = reply.gaze[reply.gaze.length - 1];
          if (last) {
            this.gazeAfter = last.sequence;
            this.latestGaze = { x: last.x, y: last.y, at: received - last.ageMs };
          }
          const head = reply.head;
          if (head && head.length) this.headAfter = head[head.length - 1].sequence;
        })
        .catch(() => {
          this.latestGaze = null;
        })
        .finally(() => {
          this.gazeInFlight = false;
        });
    }
    const latest = this.latestGaze;
    return latest && performance.now() - latest.at < GAZE_MAX_AGE_MS
      ? { x: latest.x, y: latest.y }
      : null;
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
      .near(gaze.x, gaze.y, this.sigmaPx * 1.25, process.pid)
      .then((elements) => {
        this.elements = this.remember(this.toTargets(elements), performance.now());
      })
      .catch(() => undefined)
      .finally(() => {
        this.nearInFlight = false;
      });
  }

  private remember(fresh: ControlTarget[], now: number): ControlTarget[] {
    for (const target of fresh) this.seen.set(target.key, { target, at: now });
    for (const [key, item] of this.seen)
      if (now - item.at > ELEMENT_MEMORY_MS) this.seen.delete(key);
    return [...this.seen.values()].map((item) => item.target);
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

  /** Carries out what the Selector decided. */
  private async carryOut(decision: Decision, screenList: number): Promise<void> {
    const style = this.selector.state().style;
    switch (decision.kind) {
      case "favorite":
        this.tap?.act(this.clock(), decision, true, style, screenList);
        if (this.favorites && !this.favorites.isDestroyed())
          this.favorites.webContents.send(CHANNELS.favPress, decision.key);
        return;
      case "key":
        this.tap?.act(this.clock(), decision, true, style, screenList);
        if (this.keyboard && !this.keyboard.isDestroyed())
          this.keyboard.webContents.send(CHANNELS.keyboardPress, decision.key);
        return;
      case "panel":
        this.tap?.act(this.clock(), decision, true, style, screenList);
        await this.panelAction(decision.action, "gaze");
        return;
    }
    const helper = this.helper;
    if (!helper) return;
    this.acting = true;
    let ok = false;
    try {
      switch (decision.kind) {
        case "click":
          await helper.click(decision.at.x, decision.at.y, decision.button, decision.count);
          break;
        case "drop":
          await helper.drag(decision.from, decision.to);
          break;
        case "hold":
          try {
            await helper.down(decision.at.x, decision.at.y);
          } catch (error) {
            this.selector.holdFailed();
            this.recordOp({ op: "hold-failed" }, "external");
            throw error;
          }
          break;
        case "drag-start":
          break; // nothing is pressed until the drop place is chosen
      }
      ok = true;
      this.observe(decision.target);
      // The screen probably changed; picking up or holding directly keeps the elements around.
      if ((decision.kind !== "drag-start" && decision.kind !== "hold") || decision.ring) {
        this.lastNear = null;
        this.seen.clear();
      }
    } catch {
      /* a failed click is visible to the person; nothing else to undo */
    } finally {
      this.acting = false;
      this.tap?.act(this.clock(), decision, ok, style, screenList);
    }
  }

  private observe(target: ControlTarget): void {
    if (target.source === "uia" && target.meta?.app)
      this.usage?.observe(target.key, target.meta.app, Date.now());
  }

  /**
   * A panel action, chosen by gaze (a decision of the Selector) or from outside (a click on the
   * panel window). The Selector part is recorded with its origin: a replay repeats the gaze ones
   * from its own decisions and applies the external ones from the recording.
   */
  private async panelAction(action: PanelAction, origin: "gaze" | "external"): Promise<void> {
    switch (action) {
      case "mode-left":
      case "mode-right":
      case "mode-double":
      case "mode-drag":
      case "mode-hold":
      case "pause":
      case "style":
        this.selector.panel(action);
        this.recordOp({ op: "panel", action }, origin);
        break;
      case "release":
      case "cancel-hold": {
        // Messengers send a voice message on release over the button, cancel when moved away
        // first (experimental: check per messenger).
        const release = this.selector.panel(action);
        this.recordOp({ op: "panel", action }, origin);
        if (release) {
          await this.helper?.up(release.releaseAt.x, release.releaseAt.y).catch(() => undefined);
          this.lastNear = null;
        }
        break;
      }
      case "scroll-up":
      case "scroll-down": {
        const point = this.workPoint ?? this.screenCenter();
        await this.helper
          ?.scroll(point.x, point.y, action === "scroll-up" ? 3 : -3)
          .catch(() => undefined);
        this.lastNear = null;
        break;
      }
      case "source":
        this.input = this.input === "tracker" ? "mouse" : "tracker";
        this.selector.panel("source");
        this.recordOp({ op: "panel", action }, origin);
        break;
      case "favorites":
        this.showFavorites(!this.favoritesVisible);
        break;
      case "keyboard":
        this.keyboardManual = !this.keyboardVisible;
        if (this.keyboardManual) this.collapsedFor = null;
        this.updateKeyboard();
        break;
      case "record":
        this.toggleRecording();
        break;
      case "home":
        await this.stop();
        break;
    }
  }

  private clock(): number {
    return performance.now() - this.epoch;
  }

  private uiState(): UiState {
    const selection = this.selector.state();
    return {
      mode: selection.mode,
      style: selection.style,
      paused: selection.paused,
      input: this.input,
      keyboard: this.keyboardVisible,
      favorites: this.favoritesVisible
    };
  }

  private recordOp(op: SelectorOp, origin: "gaze" | "external"): void {
    this.tap?.op(this.clock(), op, origin);
  }

  private toggleRecording(): void {
    if (this.recorder) void this.stopRecording();
    else void this.startRecording();
  }

  private async startRecording(): Promise<void> {
    if (this.recorder || this.recordingStarting || this.stopped) return;
    this.recordingStarting = true;
    this.recordingNote = null;
    try {
      const display = screen.getPrimaryDisplay();
      const bounds = screen.dipToScreenRect(null, display.bounds);
      const selection = this.selector.state();
      const recorder: SessionRecorder = await SessionRecorder.start({
        base: recordingsBase(process.env, app.getPath("documents")),
        meta: {
          lab: app.getVersion(),
          startT: this.clock(),
          monitor: { ...bounds, scaleFactor: display.scaleFactor },
          sigmaPx: this.sigmaPx,
          selector: this.selector.config(),
          style: selection.style,
          input: this.input,
          tracker: this.trackerStatus
        },
        onStopped: (reason) => this.recordingStopped(recorder, reason)
      });
      if (this.stopped) {
        await recorder.stop();
        return;
      }
      // Everything from here on happens between two ticks: the snapshot is the state the next
      // recorded step starts from.
      const tap = new RecordingTap(recorder);
      tap.begin(this.clock(), this.selector.snapshot(), this.uiState(), this.trackerStatus);
      tap.focus(this.clock(), this.focus);
      this.recorder = recorder;
      this.tap = tap;
    } catch {
      this.recordingNote = "Запись не началась: нет доступа к папке";
    } finally {
      this.recordingStarting = false;
    }
  }

  private async stopRecording(): Promise<void> {
    const recorder = this.recorder;
    this.recorder = null;
    this.tap = null;
    this.lastMark = null;
    await recorder?.stop();
  }

  private recordingStopped(recorder: SessionRecorder, reason: StopReason | null): void {
    if (this.recorder === recorder) {
      this.recorder = null;
      this.tap = null;
    }
    if (reason)
      this.recordingNote =
        reason === "disk-error"
          ? "Запись остановлена: ошибка диска"
          : "Запись остановлена: диск не успевает";
  }

  /** The assistant's mark: the last selection was wrong ("error") or right ("ok"). */
  private mark(value: "error" | "ok"): void {
    if (!this.tap) return;
    this.tap.mark(this.clock(), value);
    this.lastMark = { value, at: performance.now() };
  }

  private screenCenter(): { x: number; y: number } {
    const display = screen.getPrimaryDisplay();
    return screen.dipToScreenPoint({
      x: display.bounds.x + display.bounds.width / 2,
      y: display.bounds.y + display.bounds.height / 2
    });
  }

  private statusText(): string {
    const selection = this.selector.state();
    if (selection.held) return "Кнопка зажата";
    if (selection.paused) return "Пауза";
    if (selection.ring) return "Выберите действие";
    if (selection.dragFrom) return "Куда отпустить?";
    if (selection.mode === "drag") return "Что перетащить?";
    if (selection.mode === "hold") return "Что удерживать?";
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
    const selection = this.selector.state();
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
      const toPoint = (p: { x: number; y: number }) => {
        const r = toView({ left: p.x, top: p.y, width: 0, height: 0 });
        return { x: r.left, y: r.top };
      };
      const frame: OverlayFrame = {
        gaze: gaze ? toPoint(gaze) : null,
        target: target && current?.source !== "panel" ? toView(target) : null,
        progress,
        paused: selection.paused,
        dragFrom: selection.dragFrom ? toPoint(selection.dragFrom) : null,
        held: selection.held ? toPoint(selection.held) : null,
        recording: !!this.recorder,
        mark:
          this.lastMark && performance.now() - this.lastMark.at < MARK_SHOWN_MS
            ? this.lastMark.value
            : null,
        ring: selection.ring
          ? {
              target: toView(selection.ring.target.rect),
              sectors: selection.ring.sectors.map((sector) => {
                const view = toView(sector.rect);
                return {
                  action: sector.meta?.action as RingAction,
                  icon: sector.meta?.icon ?? "",
                  x: view.left + view.width / 2,
                  y: view.top + view.height / 2,
                  size: view.width,
                  progress: current?.key === sector.key ? progress : 0
                };
              })
            }
          : null
      };
      overlay.webContents.send(CHANNELS.overlayFrame, frame);
    }
    const panel = this.panel;
    if (panel && !panel.isDestroyed()) {
      const state: PanelState = {
        mode: selection.mode,
        paused: selection.paused,
        input: this.input,
        status: this.statusText(),
        holding: !!selection.held,
        keyboard: this.keyboardVisible,
        favorites: this.favoritesVisible,
        style: selection.style,
        active: current?.source === "panel" ? (current.panelAction ?? null) : null,
        progress,
        recording: !!this.recorder,
        recordingStatus: this.recorder ? "Идёт запись" : this.recordingNote
      };
      panel.webContents.send(CHANNELS.panelState, state);
    }
    const favorites = this.favorites;
    if (favorites && !favorites.isDestroyed() && this.favoritesVisible) {
      favorites.webContents.send(CHANNELS.favHighlight, {
        key: current?.panelAction === "fav" ? (current.meta?.key ?? null) : null,
        progress
      });
    }
    const keyboard = this.keyboard;
    if (keyboard && !keyboard.isDestroyed() && this.keyboardVisible) {
      keyboard.webContents.send(CHANNELS.keyboardHighlight, {
        key: current?.panelAction === "key" ? (current.meta?.key ?? null) : null,
        progress
      });
    }
  }

  private async saveUsage(): Promise<void> {
    if (this.usage) await this.store.save(this.usage).catch(() => undefined);
  }
}
