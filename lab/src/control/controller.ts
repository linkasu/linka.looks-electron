// Computer control session in the lab main process (ТЗ ФТ-01…04, ФТ-09, ФТ-10, ML-09).
//
//   LabControl.exe ──gaze/elements──► filter ► engine (magnet + habits + dwell) ──► click/scroll
//                                                     │
//                                     overlay (frame, progress)  ·  panel (modes, pause, back)
//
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
import { ControlEngine, rectCenterOf, type ControlTarget, type PanelAction } from "./engine";
import { FavoritesStore, FAVORITE_SECTIONS, type FavoriteItem } from "./favorites";
import { GazeFilter } from "./filter";
import { ringLayout } from "./ring";
import { LabControlHelper, type HelperElement, type HelperFocus } from "./helper";
import {
  CHANNELS,
  PANEL_BUTTONS,
  type ClickMode,
  type GazeInput,
  type KeyboardKeyLayout,
  type KeyboardOutput,
  type OverlayFrame,
  type PanelButtonLayout,
  type RingAction,
  type SelectionStyle,
  type PanelState
} from "./view";

const TICK_MS = 16;
/** Gaze ring: a short dwell only locks the target; a quick glance at a sector acts. */
const RING_LOCK_BASE_MS = 600;
const DWELL_BASE_MS = 1000;
const RING_SECTOR_MS = 350;
/** How long an element stays a candidate after UI Automation last reported it. */
const ELEMENT_MEMORY_MS = 800;
const RING_AWAY_MS = 400;
const RING_TIMEOUT_MS = 4000;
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
  private style: SelectionStyle = "ring";
  private ring: {
    target: ControlTarget;
    center: { x: number; y: number };
    sectors: ControlTarget[];
    reach: number;
    openedAt: number;
    awaySince: number | null;
  } | null = null;
  /** The last ring's target: it cannot be locked again until the gaze has left it. */
  private lastRing: { key: string; rect: Rect; left: boolean } | null = null;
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
  /** Recently seen elements: one empty answer from UI Automation must not drop a target. */
  private seen = new Map<string, { target: ControlTarget; at: number }>();
  private panelTargets: ControlTarget[] = [];
  private panelRect: Rect | null = null;
  private workPoint: { x: number; y: number } | null = null;
  private acting = false;
  private stopped = false;
  /** Drag in progress: where the object was picked up, until the drop place is chosen. */
  private dragFrom: { x: number; y: number } | null = null;
  /** A button held down (voice message), released only from the panel or on stop. */
  private held: { x: number; y: number } | null = null;
  private readonly sigmaPx: number;

  constructor(
    private readonly looks: BrowserWindow,
    private readonly onStopped: () => void
  ) {
    const display = screen.getPrimaryDisplay();
    const physicalHeight = display.bounds.height * display.scaleFactor;
    this.sigmaPx = Math.max(28, Math.round(physicalHeight * 0.03));
    this.engine = new ControlEngine({ sigmaPx: this.sigmaPx, baseDwellMs: RING_LOCK_BASE_MS });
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
    ipcMain.on(CHANNELS.keyboardLayout, this.onKeyboardLayout);
    ipcMain.on(CHANNELS.keyboardOutput, this.onKeyboardOutput);
    await this.favoriteStore.load();
    this.registerFavorites();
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
    ipcMain.removeListener(CHANNELS.keyboardLayout, this.onKeyboardLayout);
    ipcMain.removeListener(CHANNELS.keyboardOutput, this.onKeyboardOutput);
    this.unregisterFavorites();
    // Never leave a mouse button pressed behind us.
    if (this.held) await this.helper?.up(this.held.x, this.held.y).catch(() => undefined);
    this.held = null;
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
        // Leaving control is not harmful, but should not happen by a passing glance.
        danger: item.action === "home" ? ("caution" as const) : ("safe" as const),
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
      this.closeRing();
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
    if (value?.kind === "text" && typeof value.text === "string" && value.text.length <= 8)
      void this.helper.type(value.text).catch(() => undefined);
    else if (
      value?.kind === "key" &&
      ["backspace", "enter", "tab", "left", "right"].includes(value.name)
    )
      void this.helper.key(value.name).catch(() => undefined);
    else if (value?.kind === "collapse") {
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
    if (this.held || this.dragFrom) want = false;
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
    if (this.panel && event.sender === this.panel.webContents) void this.panelAction(action);
  };

  private tick(): void {
    if (this.stopped) return;
    const now = performance.now();
    const raw = this.readGaze();
    const gaze = raw ? this.filter.filter(raw, now) : null;
    if (!raw) this.filter.reset();
    const onPanel = !!gaze && inside(this.panelRect, gaze);
    const onKeyboard = !!gaze && this.keyboardVisible && inside(this.keyboardRect, gaze);
    const onFavorites = !!gaze && this.favoritesVisible && inside(this.favoritesRect, gaze);
    if (gaze && !onPanel && !onKeyboard && !onFavorites) {
      this.workPoint = gaze;
      this.queryElements(gaze, now);
    }
    this.watchFocus(now);
    // After an action people keep looking at the button they used: lock it again only after the
    // gaze has been away from it (by more than the tracker error).
    const recent = this.lastRing;
    if (recent && !recent.left && gaze) {
      const r = recent.rect;
      const margin = this.sigmaPx;
      recent.left =
        gaze.x < r.left - margin ||
        gaze.x > r.left + r.width + margin ||
        gaze.y < r.top - margin ||
        gaze.y > r.top + r.height + margin;
    }
    // The panel, the keyboard and the rest of the screen never compete: otherwise the magnet pulls
    // a look at the taskbar under the panel onto "В «Смотри»" while UI Automation is answering.
    let candidates = onPanel
      ? this.panelTargets
      : onFavorites
        ? this.favoriteTargets
        : onKeyboard
          ? this.keyboardTargets
          : this.elements;
    const ring = this.ring;
    if (ring) {
      candidates = onPanel ? this.panelTargets : ring.sectors;
      const away = !gaze || Math.hypot(gaze.x - ring.center.x, gaze.y - ring.center.y) > ring.reach;
      if (away) ring.awaySince ??= now;
      else ring.awaySince = null;
      if (
        (ring.awaySince !== null && now - ring.awaySince > RING_AWAY_MS) ||
        now - ring.openedAt > RING_TIMEOUT_MS
      )
        this.closeRing();
    }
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

  private async act(target: ControlTarget): Promise<void> {
    if (target.panelAction === "fav") {
      if (target.meta?.key && this.favorites && !this.favorites.isDestroyed())
        this.favorites.webContents.send(CHANNELS.favPress, target.meta.key);
      return;
    }
    if (target.panelAction === "key") {
      if (target.meta?.key && this.keyboard && !this.keyboard.isDestroyed())
        this.keyboard.webContents.send(CHANNELS.keyboardPress, target.meta.key);
      return;
    }
    if (target.panelAction === "ring") {
      await this.ringAction(target.meta?.action as RingAction);
      return;
    }
    if (target.source === "panel" && target.panelAction) {
      await this.panelAction(target.panelAction);
      return;
    }
    const helper = this.helper;
    if (!helper) return;
    if (
      this.style === "ring" &&
      this.mode === "left" &&
      !this.dragFrom &&
      target.source === "uia"
    ) {
      const recent = this.lastRing;
      if (!recent || recent.key !== target.key || recent.left) this.openRing(target);
      return;
    }
    this.acting = true;
    try {
      const point = rectCenterOf(target.rect);
      if (this.mode === "drag") {
        if (!this.dragFrom) {
          // Step 1: what to drag. Step 2 (next selection): where to drop — any place counts.
          this.dragFrom = point;
          this.engine.setPointTargets(true);
          this.observe(target);
          return;
        }
        await helper.drag(this.dragFrom, point);
        this.endDrag();
      } else if (this.mode === "hold") {
        await helper.down(point.x, point.y);
        this.held = point;
        this.engine.panelOnly = true;
        this.observe(target);
        return;
      } else if (this.mode === "right") await helper.click(point.x, point.y, "right", 1);
      else await helper.click(point.x, point.y, "left", this.mode === "double" ? 2 : 1);
      this.observe(target);
      this.mode = "left"; // right/double/drag are one-shot, like OptiKey's modes
      this.lastNear = null; // the screen probably changed
      this.seen.clear();
    } catch {
      /* a failed click is visible to the person; nothing else to undo */
    } finally {
      this.acting = false;
    }
  }

  private openRing(target: ControlTarget): void {
    const display = screen.getPrimaryDisplay();
    const layout = ringLayout(
      target.rect,
      Math.round(84 * display.scaleFactor),
      screen.dipToScreenRect(null, display.bounds)
    );
    const sectors: ControlTarget[] = layout.sectors.map((sector) => ({
      key: `ring:${sector.action}`,
      rect: sector.rect,
      kind: "button",
      danger: "safe",
      source: "panel",
      panelAction: "ring",
      dwellMs: RING_SECTOR_MS,
      meta: { action: sector.action, icon: sector.icon }
    }));
    this.ring = {
      target,
      center: layout.center,
      sectors,
      reach: layout.reach,
      openedAt: performance.now(),
      awaySince: null
    };
    this.engine.panelOnly = true;
  }

  private closeRing(): void {
    if (!this.ring) return;
    this.lastRing = { key: this.ring.target.key, rect: this.ring.target.rect, left: false };
    this.ring = null;
    this.engine.panelOnly = !!this.held;
  }

  private async ringAction(action: RingAction): Promise<void> {
    const ring = this.ring;
    const helper = this.helper;
    if (!ring || !helper) return;
    const target = ring.target;
    this.closeRing();
    const point = rectCenterOf(target.rect);
    this.acting = true;
    try {
      switch (action) {
        case "click":
          await helper.click(point.x, point.y, "left", 1);
          break;
        case "double":
          await helper.click(point.x, point.y, "left", 2);
          break;
        case "menu":
          await helper.click(point.x, point.y, "right", 1);
          break;
        case "drag":
          this.mode = "drag";
          this.dragFrom = point;
          this.engine.setPointTargets(true);
          break;
        case "hold":
          await helper.down(point.x, point.y);
          this.held = point;
          this.engine.panelOnly = true;
          break;
      }
      this.observe(target);
      this.lastNear = null;
      this.seen.clear();
    } catch {
      /* visible to the person; nothing to undo */
    } finally {
      this.acting = false;
    }
  }

  private observe(target: ControlTarget): void {
    if (target.source === "uia" && target.meta?.app)
      this.usage?.observe(target.key, target.meta.app, Date.now());
  }

  private endDrag(): void {
    this.dragFrom = null;
    this.engine.setPointTargets(false);
    this.mode = "left";
  }

  private setMode(mode: ClickMode): void {
    if (this.dragFrom) this.endDrag();
    // Choosing the active mode again switches back to a plain click.
    this.mode = this.mode === mode && mode !== "left" ? "left" : mode;
  }

  private async release(cancel: boolean): Promise<void> {
    const held = this.held;
    if (!held) return;
    // Messengers send a voice message when the button is released over it and cancel when the
    // pointer leaves first (experimental: check per messenger, plan step 7).
    const at = cancel ? { x: held.x - 300, y: held.y } : held;
    await this.helper?.up(at.x, at.y).catch(() => undefined);
    this.held = null;
    this.engine.panelOnly = false;
    this.mode = "left";
    this.lastNear = null;
  }

  private async panelAction(action: PanelAction): Promise<void> {
    switch (action) {
      case "mode-left":
        this.setMode("left");
        break;
      case "mode-right":
        this.setMode("right");
        break;
      case "mode-double":
        this.setMode("double");
        break;
      case "mode-drag":
        this.setMode("drag");
        break;
      case "mode-hold":
        this.setMode("hold");
        break;
      case "release":
        await this.release(false);
        break;
      case "cancel-hold":
        await this.release(true);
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
      case "style":
        this.style = this.style === "ring" ? "dwell" : "ring";
        this.closeRing();
        this.engine.setBaseDwell(this.style === "ring" ? RING_LOCK_BASE_MS : DWELL_BASE_MS);
        this.engine.reset();
        break;
      case "favorites":
        this.showFavorites(!this.favoritesVisible);
        break;
      case "keyboard":
        this.keyboardManual = !this.keyboardVisible;
        if (this.keyboardManual) this.collapsedFor = null;
        this.updateKeyboard();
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

  private screenCenter(): { x: number; y: number } {
    const display = screen.getPrimaryDisplay();
    return screen.dipToScreenPoint({
      x: display.bounds.x + display.bounds.width / 2,
      y: display.bounds.y + display.bounds.height / 2
    });
  }

  private statusText(): string {
    if (this.held) return "Кнопка зажата";
    if (this.engine.paused) return "Пауза";
    if (this.ring) return "Выберите действие";
    if (this.dragFrom) return "Куда отпустить?";
    if (this.mode === "drag") return "Что перетащить?";
    if (this.mode === "hold") return "Что удерживать?";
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
      const toPoint = (p: { x: number; y: number }) => {
        const r = toView({ left: p.x, top: p.y, width: 0, height: 0 });
        return { x: r.left, y: r.top };
      };
      const frame: OverlayFrame = {
        gaze: gaze ? toPoint(gaze) : null,
        target: target && current?.source !== "panel" ? toView(target) : null,
        progress,
        paused: this.engine.paused,
        dragFrom: this.dragFrom ? toPoint(this.dragFrom) : null,
        held: this.held ? toPoint(this.held) : null,
        ring: this.ring
          ? {
              target: toView(this.ring.target.rect),
              sectors: this.ring.sectors.map((sector) => {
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
        mode: this.mode,
        paused: this.engine.paused,
        input: this.input,
        status: this.statusText(),
        holding: !!this.held,
        keyboard: this.keyboardVisible,
        favorites: this.favoritesVisible,
        style: this.style,
        active: current?.source === "panel" ? (current.panelAction ?? null) : null,
        progress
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

function inside(r: Rect | null, p: { x: number; y: number }): boolean {
  return !!r && p.x >= r.left && p.x < r.left + r.width && p.y >= r.top && p.y < r.top + r.height;
}
