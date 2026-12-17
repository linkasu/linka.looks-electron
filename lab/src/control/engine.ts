// Gaze → selection → action, first version (ТЗ ФТ-03, ФТ-04, ФТ-09, ML-02, ML-03, ML-09).
// Pure logic, no Electron: fed with filtered gaze and candidate targets, tells what is selected,
// how far the dwell has progressed and when to act. Tested by replaying sequences.
//
// - candidates come from Windows UI Automation (buttons, links, …) and from our own panel;
// - the Bayesian magnet with habit priors picks the target (computerControl/magnet.ts);
// - dwell time adapts to confidence and danger (computerControl/dwell.ts, pattern P3);
// - where Windows reports nothing, a steady fixation can become a point target (pattern P1).
//   Off by default: reading a paragraph would otherwise click into it ("Midas touch");
// - after an action the gaze has to leave the target before it can fire again (except repeaters
//   such as scroll); short tracker dropouts (blinks) do not reset the dwell.

import { adaptiveDwellMs } from "../computerControl/dwell";
import { rankTargets } from "../computerControl/magnet";
import type { Danger, Point, Rect, TargetKind } from "../computerControl/target";

export type PanelAction =
  | "mode-left"
  | "mode-right"
  | "mode-double"
  | "mode-drag"
  | "mode-hold"
  | "release"
  | "cancel-hold"
  | "keyboard"
  | "key"
  | "ring"
  | "style"
  | "favorites"
  | "fav"
  | "scroll-up"
  | "scroll-down"
  | "pause"
  | "source"
  | "record"
  | "home";

export type ControlTarget = {
  /** Stable identity: hashed UIA key, `panel:<action>` or `point:<x>,<y>`. */
  key: string;
  /** Physical screen pixels. */
  rect: Rect;
  kind: TargetKind;
  danger: Danger;
  source: "uia" | "panel" | "point";
  panelAction?: PanelAction;
  /** May fire again while the gaze stays on it (scroll buttons). */
  repeat?: boolean;
  /** Habit probability among the candidates (UsageModel.predict). */
  usage?: number;
  /** Own dwell time, e.g. the short glance that picks a sector of the gaze ring. */
  dwellMs?: number;
  /** Extra data the caller needs back when the target fires. */
  meta?: Record<string, string>;
};

export type EngineOptions = {
  sigmaPx: number;
  baseDwellMs: number;
  panelDwellMs: number;
  pointDwellMs: number;
  cooldownMs: number;
  switchMs: number;
  blinkGraceMs: number;
  pointRadiusPx: number;
  /** Magnet "looking at nothing clickable" score; see MagnetOptions.background. */
  background: number;
  /** How much habits weigh in the magnet; see MagnetOptions.usageWeight. */
  usageWeight: number;
  /** Dwell on empty places clicks the point. Off until a safer fallback (zoom, ФТ-08) exists. */
  pointTargets: boolean;
};

export const DEFAULT_ENGINE_OPTIONS: EngineOptions = {
  sigmaPx: 32,
  baseDwellMs: 1000,
  panelDwellMs: 800,
  pointDwellMs: 1300,
  cooldownMs: 600,
  switchMs: 120,
  blinkGraceMs: 300,
  pointRadiusPx: 40,
  // A button whose edge is ~1σ away still wins; a small icon 1.5σ away does not.
  background: 0.2,
  usageWeight: 0.5,
  pointTargets: false
};

export type EngineFrame = {
  gaze: Point | null;
  target: ControlTarget | null;
  /** 0…1 of the dwell for the current target. */
  progress: number;
  requiredMs: number;
  confidence: number;
  paused: boolean;
  /** Set on the frame where the dwell completes. */
  fired: ControlTarget | null;
};

/** Internal state of the engine (recordings started mid-session must replay exactly). */
export type EngineSnapshot = {
  paused: boolean;
  panelOnly: boolean;
  baseDwellMs: number;
  pointTargets: boolean;
  current: ControlTarget | null;
  elapsed: number;
  required: number;
  confidence: number;
  pending: { key: string; since: number } | null;
  leaveRequired: boolean;
  cooldownUntil: number;
  lastUpdate: number | null;
  /** null — no gaze yet (−∞; JSON has no infinities). */
  lastGazeAt: number | null;
  anchor: Point | null;
};

export class ControlEngine {
  paused = false;
  /** Only our panel answers (while a button is held down, nothing else may be clicked). */
  panelOnly = false;
  private readonly options: EngineOptions;
  private current: ControlTarget | null = null;
  private elapsed = 0;
  private required = 0;
  private confidence = 0;
  private pending: { key: string; since: number } | null = null;
  private leaveRequired = false;
  private cooldownUntil = 0;
  private lastUpdate: number | null = null;
  private lastGazeAt = -Infinity;
  private anchor: Point | null = null;

  constructor(options: Partial<EngineOptions> = {}) {
    this.options = { ...DEFAULT_ENGINE_OPTIONS, ...options };
  }

  /** Base dwell for UI targets: shorter when a dwell only locks the target (gaze ring). */
  setBaseDwell(ms: number): void {
    this.options.baseDwellMs = ms;
  }

  /** Any place on the screen may be chosen, e.g. where to drop a dragged object. */
  setPointTargets(on: boolean): void {
    this.options.pointTargets = on;
    this.anchor = null;
  }

  /** Current options, e.g. to describe a recording. */
  settings(): EngineOptions {
    return { ...this.options };
  }

  snapshot(): EngineSnapshot {
    return {
      paused: this.paused,
      panelOnly: this.panelOnly,
      baseDwellMs: this.options.baseDwellMs,
      pointTargets: this.options.pointTargets,
      current: this.current,
      elapsed: this.elapsed,
      required: this.required,
      confidence: this.confidence,
      pending: this.pending ? { ...this.pending } : null,
      leaveRequired: this.leaveRequired,
      cooldownUntil: this.cooldownUntil,
      lastUpdate: this.lastUpdate,
      lastGazeAt: Number.isFinite(this.lastGazeAt) ? this.lastGazeAt : null,
      anchor: this.anchor ? { ...this.anchor } : null
    };
  }

  restore(state: EngineSnapshot): void {
    this.paused = state.paused;
    this.panelOnly = state.panelOnly;
    this.options.baseDwellMs = state.baseDwellMs;
    this.options.pointTargets = state.pointTargets;
    this.current = state.current;
    this.elapsed = state.elapsed;
    this.required = state.required;
    this.confidence = state.confidence;
    this.pending = state.pending ? { ...state.pending } : null;
    this.leaveRequired = state.leaveRequired;
    this.cooldownUntil = state.cooldownUntil;
    this.lastUpdate = state.lastUpdate;
    this.lastGazeAt = state.lastGazeAt ?? -Infinity;
    this.anchor = state.anchor ? { ...state.anchor } : null;
  }

  reset(): void {
    this.current = null;
    this.elapsed = 0;
    this.pending = null;
    this.leaveRequired = false;
    this.anchor = null;
  }

  update(now: number, gaze: Point | null, candidates: readonly ControlTarget[]): EngineFrame {
    const dt = this.lastUpdate === null ? 0 : Math.min(100, Math.max(0, now - this.lastUpdate));
    this.lastUpdate = now;
    if (!gaze) {
      // Blink or short loss: keep the selection frozen, then let it go.
      if (now - this.lastGazeAt > this.options.blinkGraceMs) this.reset();
      return this.frame(null, null);
    }
    this.lastGazeAt = now;

    const allowed =
      this.paused || this.panelOnly ? candidates.filter((c) => c.source === "panel") : candidates;
    const ranking = rankTargets(
      gaze,
      allowed.map((c) => ({ rect: c.rect, kind: c.kind, usage: c.usage })),
      {
        sigmaPx: this.options.sigmaPx,
        background: this.options.background,
        usageWeight: this.options.usageWeight,
        // Our own buttons (panel, keyboard, ring) are large and packed edge to edge: they answer
        // only to a look at them, never pull a look at the space between or beside them.
        cutoffSigma: allowed.length > 0 && allowed.every((c) => c.source === "panel") ? 0.25 : 3
      }
    );
    let best: ControlTarget | null = ranking.best === null ? null : allowed[ranking.best];
    let confidence = ranking.confidence;
    if (best) this.anchor = null;
    else if (!this.paused && !this.panelOnly && this.options.pointTargets) {
      best = this.pointTarget(gaze);
      confidence = 0.5;
    } else this.anchor = null;

    if (!best) {
      this.reset();
      return this.frame(gaze, null);
    }
    if (!this.current || best.key === this.current.key) {
      if (!this.current) this.start(best);
      this.pending = null;
      this.current = best; // fresher rect/usage for the same target
      if (!this.leaveRequired) this.elapsed += dt;
    } else if (this.pending?.key === best.key) {
      if (now - this.pending.since >= this.options.switchMs) this.start(best);
    } else {
      this.pending = { key: best.key, since: now };
    }
    this.confidence = confidence;
    this.required = this.requiredFor(this.current!, confidence);

    if (!this.leaveRequired && this.elapsed >= this.required && now >= this.cooldownUntil) {
      const fired = this.current!;
      this.elapsed = 0;
      this.cooldownUntil = now + this.options.cooldownMs;
      if (!fired.repeat) this.leaveRequired = true;
      return this.frame(gaze, fired);
    }
    return this.frame(gaze, null);
  }

  private start(target: ControlTarget): void {
    this.current = target;
    this.elapsed = 0;
    this.pending = null;
    this.leaveRequired = false;
  }

  private pointTarget(gaze: Point): ControlTarget {
    const r = this.options.pointRadiusPx;
    if (!this.anchor || Math.hypot(gaze.x - this.anchor.x, gaze.y - this.anchor.y) > r)
      this.anchor = { ...gaze };
    const { x, y } = this.anchor;
    return {
      key: `point:${Math.round(x)},${Math.round(y)}`,
      rect: { left: x - r / 2, top: y - r / 2, width: r, height: r },
      kind: "other",
      danger: "safe",
      source: "point"
    };
  }

  private requiredFor(target: ControlTarget, confidence: number): number {
    if (target.dwellMs !== undefined) return target.dwellMs;
    if (target.source === "panel")
      return target.danger === "safe" ? this.options.panelDwellMs : this.options.panelDwellMs * 1.5;
    if (target.source === "point") return this.options.pointDwellMs;
    return adaptiveDwellMs(confidence, target.danger, { baseMs: this.options.baseDwellMs });
  }

  private frame(gaze: Point | null, fired: ControlTarget | null): EngineFrame {
    return {
      gaze,
      target: this.current,
      progress:
        fired || !this.current || this.leaveRequired || this.required <= 0
          ? fired
            ? 1
            : 0
          : Math.min(1, this.elapsed / this.required),
      requiredMs: this.required,
      confidence: this.confidence,
      paused: this.paused,
      fired
    };
  }
}

export function rectCenterOf(rect: Rect): Point {
  return { x: Math.round(rect.left + rect.width / 2), y: Math.round(rect.top + rect.height / 2) };
}
