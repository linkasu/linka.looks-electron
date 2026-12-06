// Selection logic of a computer control session, without Electron (ТЗ ФТ-03…05, ФТ-09, P4, НТ-07).
//
//   raw gaze ─► filter ─► zone (panel / keyboard / favourites / screen) ─► candidates
//                                   │                                         │
//                                   └──── gaze ring, mouse mode, drag, hold ──┴─► engine ─► decision
//
// The session controller feeds it one step per tick and carries out the returned decision
// (clicks through LabControl, keys, favourites). Replay feeds the same steps from a recording, so
// everything that decides *what is selected and what happens* lives here, and nothing that talks
// to Windows or windows does.

import type { Point, Rect } from "../computerControl/target";
import {
  ControlEngine,
  rectCenterOf,
  type ControlTarget,
  type EngineFrame,
  type EngineOptions,
  type EngineSnapshot,
  type PanelAction
} from "./engine";
import { GazeFilter, type FilterSnapshot } from "./filter";
import { ringLayout } from "./ring";
import type { ClickMode, RingAction, SelectionStyle } from "./view";

/** Gaze ring: a short dwell only locks the target; a quick glance at a sector acts. */
export const RING_LOCK_BASE_MS = 600;
export const DWELL_BASE_MS = 1000;
export const RING_SECTOR_MS = 350;
export const RING_AWAY_MS = 400;
export const RING_TIMEOUT_MS = 4000;
/** "Отменить" a held button: move this far left before releasing, so messengers cancel. */
export const CANCEL_OFFSET_PX = 300;

export type Bounds = { x: number; y: number; width: number; height: number };

/** SelectorConfig with every value filled in (as written to a recording). */
export type ResolvedSelectorConfig = Required<Omit<SelectorConfig, "engine">> & {
  engine: Omit<EngineOptions, "baseDwellMs" | "pointTargets">;
};

export type SelectorConfig = {
  /** Tracker error in physical pixels. */
  sigmaPx: number;
  /** Primary screen in physical pixels, for the ring layout. */
  screen: Bounds;
  /** Size of a ring sector in physical pixels. */
  ringSectorPx: number;
  style?: SelectionStyle;
  /** Overrides of the engine defaults (replay with other parameters). */
  engine?: Partial<EngineOptions>;
  ringLockBaseMs?: number;
  dwellBaseMs?: number;
  ringSectorMs?: number;
};

/** Our own windows; null when the window is hidden. */
export type Zones = { panel: Rect | null; keyboard: Rect | null; favorites: Rect | null };

export type CandidateLists = {
  panel: readonly ControlTarget[];
  keyboard: readonly ControlTarget[];
  favorites: readonly ControlTarget[];
  /** Elements of Windows (UI Automation) near the gaze. */
  screen: readonly ControlTarget[];
};

export type Zone = "panel" | "keyboard" | "favorites" | "screen";

export type StepInput = {
  now: number;
  /** Gaze before filtering, physical pixels; null when lost. */
  raw: Point | null;
  zones: Zones;
  lists: CandidateLists;
  /** The previous action is still being carried out: a target that fires now is dropped. */
  busy: boolean;
};

/** `ring`: chosen in the gaze ring (the screen is then expected to change). */
export type Decision =
  | { kind: "panel"; action: PanelAction }
  | { kind: "key"; key: string }
  | { kind: "favorite"; key: string }
  | {
      kind: "click";
      target: ControlTarget;
      at: Point;
      button: "left" | "right";
      count: 1 | 2;
      ring: boolean;
    }
  | { kind: "drag-start"; target: ControlTarget; at: Point; ring: boolean }
  | { kind: "drop"; target: ControlTarget; from: Point; to: Point }
  | { kind: "hold"; target: ControlTarget; at: Point; ring: boolean };

export type RingView = { target: ControlTarget; sectors: ControlTarget[] };

export type StepResult = {
  /** Filtered gaze. */
  gaze: Point | null;
  zone: Zone | null;
  frame: EngineFrame;
  /** What the controller has to carry out on this step. */
  decision: Decision | null;
  /** A target fired but was dropped because the previous action was still running. */
  dropped: boolean;
  /** The ring opened or closed on this step. */
  ring: "opened" | "closed" | null;
};

export type SelectorState = {
  mode: ClickMode;
  style: SelectionStyle;
  paused: boolean;
  ring: RingView | null;
  dragFrom: Point | null;
  held: Point | null;
};

type Ring = RingView & {
  center: Point;
  reach: number;
  openedAt: number;
  awaySince: number | null;
};

/** Everything the Selector remembers between steps: a recording starts from it. */
export type SelectorSnapshot = {
  mode: ClickMode;
  style: SelectionStyle;
  ring: Ring | null;
  lastRing: { key: string; rect: Rect; left: boolean } | null;
  dragFrom: Point | null;
  held: Point | null;
  engine: EngineSnapshot;
  filter: FilterSnapshot;
};

export class Selector {
  private readonly engine: ControlEngine;
  private readonly filter = new GazeFilter();
  private readonly lockMs: number;
  private readonly dwellMs: number;
  private readonly sectorMs: number;
  private style: SelectionStyle;
  private mode: ClickMode = "left";
  private ring: Ring | null = null;
  /** The last ring's target: it cannot be locked again until the gaze has left it. */
  private lastRing: { key: string; rect: Rect; left: boolean } | null = null;
  private dragFrom: Point | null = null;
  private held: Point | null = null;

  constructor(private readonly config_: SelectorConfig) {
    const config = config_;
    this.style = config.style ?? "ring";
    this.lockMs = config.ringLockBaseMs ?? RING_LOCK_BASE_MS;
    this.dwellMs = config.dwellBaseMs ?? DWELL_BASE_MS;
    this.sectorMs = config.ringSectorMs ?? RING_SECTOR_MS;
    this.engine = new ControlEngine({
      sigmaPx: config.sigmaPx,
      ...config.engine,
      baseDwellMs: this.baseDwell()
    });
  }

  state(): SelectorState {
    return {
      mode: this.mode,
      style: this.style,
      paused: this.engine.paused,
      ring: this.ring ? { target: this.ring.target, sectors: this.ring.sectors } : null,
      dragFrom: this.dragFrom,
      held: this.held
    };
  }

  /** The full configuration in effect, enough to build the same Selector again (replay). */
  config(): ResolvedSelectorConfig {
    // Base dwell follows the style and point targets the drag state: both are rebuilt, not copied.
    const engine: Partial<EngineOptions> = this.engine.settings();
    delete engine.baseDwellMs;
    delete engine.pointTargets;
    return {
      sigmaPx: this.config_.sigmaPx,
      screen: { ...this.config_.screen },
      ringSectorPx: this.config_.ringSectorPx,
      style: this.style,
      ringLockBaseMs: this.lockMs,
      dwellBaseMs: this.dwellMs,
      ringSectorMs: this.sectorMs,
      engine: engine as ResolvedSelectorConfig["engine"]
    };
  }

  snapshot(): SelectorSnapshot {
    const ring = this.ring;
    return {
      mode: this.mode,
      style: this.style,
      ring: ring ? { ...ring, center: { ...ring.center }, sectors: [...ring.sectors] } : null,
      lastRing: this.lastRing ? { ...this.lastRing } : null,
      dragFrom: this.dragFrom ? { ...this.dragFrom } : null,
      held: this.held ? { ...this.held } : null,
      engine: this.engine.snapshot(),
      filter: this.filter.snapshot()
    };
  }

  /**
   * Continues from a snapshot. Modes, ring and dwell progress come from the snapshot; the
   * configuration (σ, base dwell of each style, sector dwell, engine options) stays as constructed,
   * so a replay may try other parameters from the same starting point. With the recorded
   * configuration both agree.
   */
  restore(state: SelectorSnapshot): void {
    this.mode = state.mode;
    this.style = state.style;
    this.ring = state.ring
      ? { ...state.ring, center: { ...state.ring.center }, sectors: [...state.ring.sectors] }
      : null;
    this.lastRing = state.lastRing ? { ...state.lastRing } : null;
    this.dragFrom = state.dragFrom ? { ...state.dragFrom } : null;
    this.held = state.held ? { ...state.held } : null;
    this.engine.restore(state.engine);
    this.engine.setBaseDwell(this.baseDwell());
    this.filter.restore(state.filter);
  }

  step(input: StepInput): StepResult {
    const { now } = input;
    const gaze = input.raw ? this.filter.filter(input.raw, now) : null;
    if (!input.raw) this.filter.reset();
    const zone: Zone | null = !gaze
      ? null
      : inside(input.zones.panel, gaze)
        ? "panel"
        : inside(input.zones.favorites, gaze)
          ? "favorites"
          : inside(input.zones.keyboard, gaze)
            ? "keyboard"
            : "screen";

    // After an action people keep looking at what they used: lock it again only after the gaze
    // has been away from it by more than the tracker error.
    const recent = this.lastRing;
    if (recent && !recent.left && gaze) {
      const r = recent.rect;
      const m = this.config_.sigmaPx;
      recent.left =
        gaze.x < r.left - m ||
        gaze.x > r.left + r.width + m ||
        gaze.y < r.top - m ||
        gaze.y > r.top + r.height + m;
    }

    // The panel, the keyboard, favourites and the rest of the screen never compete.
    let candidates: readonly ControlTarget[] =
      zone === "panel"
        ? input.lists.panel
        : zone === "favorites"
          ? input.lists.favorites
          : zone === "keyboard"
            ? input.lists.keyboard
            : input.lists.screen;
    let ringChange: StepResult["ring"] = null;
    const ring = this.ring;
    if (ring) {
      candidates = zone === "panel" ? input.lists.panel : ring.sectors;
      const away = !gaze || Math.hypot(gaze.x - ring.center.x, gaze.y - ring.center.y) > ring.reach;
      if (away) ring.awaySince ??= now;
      else ring.awaySince = null;
      if (
        (ring.awaySince !== null && now - ring.awaySince > RING_AWAY_MS) ||
        now - ring.openedAt > RING_TIMEOUT_MS
      ) {
        this.closeRing();
        ringChange = "closed";
      }
    }

    const frame = this.engine.update(now, gaze, candidates);
    let decision: Decision | null = null;
    let dropped = false;
    if (frame.fired) {
      if (input.busy) dropped = true;
      else {
        const wasOpen = !!this.ring;
        decision = this.fire(frame.fired, now);
        if (!wasOpen && this.ring) ringChange = "opened";
        else if (wasOpen && !this.ring) ringChange = "closed";
      }
    }
    return { gaze, zone, frame, decision, dropped, ring: ringChange };
  }

  /**
   * Selection part of a panel action (mode, pause, style, release). Returns the point where a held
   * button must be released, for "release" and "cancel-hold". Other actions are the controller's.
   */
  panel(action: PanelAction): { releaseAt: Point } | null {
    switch (action) {
      case "mode-left":
        this.setMode("left");
        return null;
      case "mode-right":
        this.setMode("right");
        return null;
      case "mode-double":
        this.setMode("double");
        return null;
      case "mode-drag":
        this.setMode("drag");
        return null;
      case "mode-hold":
        this.setMode("hold");
        return null;
      case "release":
      case "cancel-hold":
        return this.release(action === "cancel-hold");
      case "pause":
        this.togglePause();
        return null;
      case "style":
        this.setStyle(this.style === "ring" ? "dwell" : "ring");
        return null;
      case "source":
        this.resetGaze();
        return null;
      default:
        return null;
    }
  }

  togglePause(): void {
    this.engine.paused = !this.engine.paused;
    this.engine.reset();
  }

  setStyle(style: SelectionStyle): void {
    this.style = style;
    this.closeRing();
    this.engine.setBaseDwell(this.baseDwell());
    this.engine.reset();
  }

  /** Another gaze source (tracker ↔ mouse): start the filter and the dwell afresh. */
  resetGaze(): void {
    this.filter.reset();
    this.engine.reset();
  }

  /** Favourites opened over the screen: a ring under it makes no sense. */
  closeRingIfOpen(): boolean {
    if (!this.ring) return false;
    this.closeRing();
    return true;
  }

  /** The button could not be pressed: nothing is held, the screen answers again. */
  holdFailed(): void {
    if (!this.held) return;
    this.held = null;
    this.engine.panelOnly = !!this.ring;
    this.mode = "left";
  }

  /** On stop: the held button, if any, must be released at this point. */
  heldPoint(): Point | null {
    return this.held;
  }

  private fire(target: ControlTarget, now: number): Decision | null {
    if (target.panelAction === "fav") return target.meta?.key ? favorite(target.meta.key) : null;
    if (target.panelAction === "key") return target.meta?.key ? key(target.meta.key) : null;
    if (target.panelAction === "ring") return this.ringAction(target.meta?.action as RingAction);
    if (target.source === "panel" && target.panelAction)
      return { kind: "panel", action: target.panelAction };

    if (
      this.style === "ring" &&
      this.mode === "left" &&
      !this.dragFrom &&
      target.source === "uia"
    ) {
      const recent = this.lastRing;
      if (!recent || recent.key !== target.key || recent.left) this.openRing(target, now);
      return null;
    }
    const at = rectCenterOf(target.rect);
    if (this.mode === "drag") {
      if (!this.dragFrom) {
        // Step 1: what to drag. Step 2 (next selection): where to drop — any place counts.
        this.dragFrom = at;
        this.engine.setPointTargets(true);
        return { kind: "drag-start", target, at, ring: false };
      }
      const from = this.dragFrom;
      this.endDrag();
      return { kind: "drop", target, from, to: at };
    }
    if (this.mode === "hold") {
      this.held = at;
      this.engine.panelOnly = true;
      return { kind: "hold", target, at, ring: false };
    }
    const mode = this.mode;
    this.mode = "left"; // right/double are one-shot, like OptiKey's modes
    return {
      kind: "click",
      target,
      at,
      button: mode === "right" ? "right" : "left",
      count: mode === "double" ? 2 : 1,
      ring: false
    };
  }

  private ringAction(action: RingAction): Decision | null {
    const ring = this.ring;
    if (!ring) return null;
    const target = ring.target;
    this.closeRing();
    const at = rectCenterOf(target.rect);
    switch (action) {
      case "click":
        return { kind: "click", target, at, button: "left", count: 1, ring: true };
      case "double":
        return { kind: "click", target, at, button: "left", count: 2, ring: true };
      case "menu":
        return { kind: "click", target, at, button: "right", count: 1, ring: true };
      case "drag":
        this.mode = "drag";
        this.dragFrom = at;
        this.engine.setPointTargets(true);
        return { kind: "drag-start", target, at, ring: true };
      case "hold":
        this.held = at;
        this.engine.panelOnly = true;
        return { kind: "hold", target, at, ring: true };
      default:
        return null;
    }
  }

  private openRing(target: ControlTarget, now: number): void {
    const layout = ringLayout(target.rect, this.config_.ringSectorPx, this.config_.screen);
    const sectors: ControlTarget[] = layout.sectors.map((sector) => ({
      key: `ring:${sector.action}`,
      rect: sector.rect,
      kind: "button",
      danger: "safe",
      source: "panel",
      panelAction: "ring",
      dwellMs: this.sectorMs,
      meta: { action: sector.action, icon: sector.icon }
    }));
    this.ring = {
      target,
      sectors,
      center: layout.center,
      reach: layout.reach,
      openedAt: now,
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

  private release(cancel: boolean): { releaseAt: Point } | null {
    const held = this.held;
    if (!held) return null;
    this.held = null;
    this.engine.panelOnly = false;
    this.mode = "left";
    // Messengers send a voice message when the button is released over it and cancel when the
    // pointer leaves first.
    return { releaseAt: cancel ? { x: held.x - CANCEL_OFFSET_PX, y: held.y } : held };
  }

  private baseDwell(): number {
    return this.style === "ring" ? this.lockMs : this.dwellMs;
  }
}

const favorite = (key: string): Decision => ({ kind: "favorite", key });
const key = (name: string): Decision => ({ kind: "key", key: name });

export function inside(r: Rect | null, p: Point): boolean {
  return !!r && p.x >= r.left && p.x < r.left + r.width && p.y >= r.top && p.y < r.top + r.height;
}
