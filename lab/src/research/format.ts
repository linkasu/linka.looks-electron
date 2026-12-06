// Research recording of a computer control session (ТЗ ФТ-12): file format, version 1.
//
//   <base>\<YYYY-MM-DD_HH-MM-SS>_<6 chars>\
//     meta.json      what, where, with which parameters; rewritten at the end with counts
//     session.jsonl  one event per line: {"t": <session ms>, "k": "<kind>", ...}
//
// "t" is the session clock — exactly the numbers the Selector was given, so a replay feeds the same
// values back and repeats every decision (see design.md, decision 3).
//
// Privacy (НТ-04): element and program names are never written, only the HMAC keys of the profile
// (the same as habits). Typed characters are never written: a key press is recorded as its kind,
// and keys of the on-screen keyboard are renamed (`key:letter7`). Gaze coordinates and key
// rectangles are written — that is the point of the recording — so text typed with the on-screen
// keyboard could still be reconstructed from where the person looked; recordings therefore stay on
// the computer, outside the repository, and are made only knowingly and visibly.

import type { ControlTarget, PanelAction } from "../control/engine";
import type { ResolvedSelectorConfig, SelectorSnapshot } from "../control/selector";
import type { ClickMode, GazeInput, KeyboardOutput, SelectionStyle } from "../control/view";

export const FORMAT_VERSION = 1;
export const META_FILE = "meta.json";
export const EVENTS_FILE = "session.jsonl";

export type Rect = { left: number; top: number; width: number; height: number };
export type XY = [number, number];

export type RecordingMeta = {
  format: typeof FORMAT_VERSION;
  /** Version of the lab application. */
  lab: string;
  startedAt: string;
  endedAt: string | null;
  /** Session clock ("t") when the recording started. */
  startT: number;
  /** Primary monitor in physical pixels and its scale factor. */
  monitor: { x: number; y: number; width: number; height: number; scaleFactor: number };
  sigmaPx: number;
  /** Everything the Selector was built with, to build the same one in a replay. */
  selector: ResolvedSelectorConfig;
  style: SelectionStyle;
  input: GazeInput;
  tracker: string;
  /** The tracker gave a head pose (known at the end; false until then). */
  head: boolean;
  counts: Partial<Record<EventKind, number>>;
  /** Gaze samples that left the helper's buffer before the session took them. */
  droppedSamples: number;
  /** Why the recording ended early, if it did. */
  stopped: StopReason | null;
};

export type StopReason = "disk-error" | "too-slow";

/** One element of a candidate list, as recorded. */
export type RecordedTarget = Pick<
  ControlTarget,
  "key" | "rect" | "kind" | "danger" | "source" | "panelAction" | "repeat" | "usage" | "dwellMs"
> & { meta?: Record<string, string> };

export type ListName = "panel" | "keyboard" | "favorites" | "screen";

export type KeyKind =
  "letter" | "digit" | "punct" | "space" | "backspace" | "enter" | "tab" | "arrow" | "service";

/** An operation on the Selector outside its step: from the panel, a hotkey or a window. */
export type SelectorOp =
  | { op: "panel"; action: PanelAction }
  | { op: "pause" }
  | { op: "reset-gaze" }
  | { op: "close-ring" }
  | { op: "hold-failed" };

export type RecordEvent =
  | { t: number; k: "init"; state: SelectorSnapshot }
  | { t: number; k: "gaze"; src: "tracker"; n: number; x: number; y: number; d: number }
  | { t: number; k: "gaze"; src: "mouse"; x: number; y: number }
  | {
      t: number;
      k: "head";
      n: number;
      x: number | null;
      y: number | null;
      z: number | null;
      pitch: number | null;
      yaw: number | null;
      roll: number | null;
      d: number;
    }
  | { t: number; k: "dropped"; n: number; head: number }
  | { t: number; k: "cands"; id: number; list: ListName; items: RecordedTarget[] }
  | {
      t: number;
      k: "zones";
      id: number;
      panel: Rect | null;
      keyboard: Rect | null;
      favorites: Rect | null;
    }
  | {
      t: number;
      k: "tick";
      /** Gaze given to the Selector (before filtering) and after filtering. */
      raw: XY | null;
      g: XY | null;
      /** Candidate list ids: panel, keyboard, favorites, screen. */
      c: [number, number, number, number];
      z: number;
      busy: boolean;
    }
  | {
      t: number;
      k: "fire";
      key: string;
      /** What the Selector decided; null when it only locked a target (ring) or dropped it. */
      d: string | null;
      ring: "opened" | "closed" | null;
      dropped: boolean;
    }
  | ({ t: number; k: "sel"; src: "gaze" | "external" } & SelectorOp)
  | {
      t: number;
      k: "act";
      d: string;
      key: string;
      /** Screen point of a mouse action; null for keys, favourites and panel actions. */
      at: XY | null;
      /** Chosen in the gaze ring or directly (dwell, or a mode from the panel). */
      via: "ring" | "direct";
      style: SelectionStyle;
      ok: boolean;
      /** Wall clock (ms) and program key, for the habit model. */
      w: number;
      app: string | null;
      /** Screen candidate list the target came from, for the habit model. */
      c: number;
    }
  | { t: number; k: "ring"; e: "opened" | "closed" }
  | {
      t: number;
      k: "ui";
      mode: ClickMode;
      style: SelectionStyle;
      paused: boolean;
      input: GazeInput;
      keyboard: boolean;
      favorites: boolean;
    }
  | {
      t: number;
      k: "focus";
      editable: boolean;
      password: boolean;
      control: string;
      rect: Rect | null;
    }
  | { t: number; k: "tracker"; status: string }
  | { t: number; k: "mark"; v: "error" | "ok" }
  | { t: number; k: "key"; v: KeyKind }
  | { t: number; k: "err"; what: string };

export type EventKind = RecordEvent["k"];

/** Kind of a key press of the on-screen keyboard: never the character itself. */
export function keyKindOf(output: KeyboardOutput): KeyKind {
  if (output.kind === "collapse") return "service";
  if (output.kind === "key")
    return output.name === "left" || output.name === "right" ? "arrow" : output.name;
  return charKind(output.text);
}

function charKind(text: string): KeyKind {
  if (text === " ") return "space";
  if (/^\p{L}+$/u.test(text)) return "letter";
  if (/^\p{N}+$/u.test(text)) return "digit";
  return "punct";
}

/** Kind of a key of the on-screen keyboard layout (`а`, `1`, `space`, `shift`, …). */
function layoutKeyKind(key: string): KeyKind {
  if (key === "space") return "space";
  if (key === "backspace" || key === "enter" || key === "tab") return key;
  if (key === "left" || key === "right") return "arrow";
  if ([...key].length === 1) return charKind(key);
  return "service";
}

/**
 * Renames what may not be written: keys of the on-screen keyboard become `key:<kind><n>`, numbered
 * in order of first appearance and stable for the whole recording, so the same key keeps the same
 * name in candidates, fires and the initial state.
 */
export class TargetPrivacy {
  private readonly names = new Map<string, string>();
  private readonly perKind = new Map<KeyKind, number>();

  name(key: string): string {
    if (!key.startsWith("key:")) return key;
    let name = this.names.get(key);
    if (!name) {
      const kind = layoutKeyKind(key.slice(4));
      const n = (this.perKind.get(kind) ?? 0) + 1;
      this.perKind.set(kind, n);
      name = `key:${kind}${n}`;
      this.names.set(key, name);
    }
    return name;
  }

  target(target: ControlTarget): RecordedTarget {
    const recorded: RecordedTarget = {
      key: this.name(target.key),
      rect: copyRect(target.rect),
      kind: target.kind,
      danger: target.danger,
      source: target.source
    };
    if (target.panelAction) recorded.panelAction = target.panelAction;
    if (target.repeat) recorded.repeat = true;
    if (target.usage !== undefined) recorded.usage = target.usage;
    if (target.dwellMs !== undefined) recorded.dwellMs = target.dwellMs;
    const meta = target.meta;
    if (meta) {
      // Only what the logic needs back: the program key (HMAC), the ring action, the own key.
      const safe: Record<string, string> = {};
      if (meta.app) safe.app = meta.app;
      if (meta.action) safe.action = meta.action;
      if (meta.icon) safe.icon = meta.icon;
      if (meta.key)
        safe.key = target.panelAction === "key" ? this.name(target.key).slice(4) : meta.key;
      recorded.meta = safe;
    }
    return recorded;
  }

  snapshot(state: SelectorSnapshot): SelectorSnapshot {
    const ring = state.ring;
    const current = state.engine.current;
    return {
      ...state,
      ring: ring
        ? {
            ...ring,
            target: this.target(ring.target),
            sectors: ring.sectors.map((sector) => this.target(sector))
          }
        : null,
      lastRing: state.lastRing ? { ...state.lastRing, key: this.name(state.lastRing.key) } : null,
      engine: {
        ...state.engine,
        current: current ? this.target(current) : null,
        pending: state.engine.pending
          ? { ...state.engine.pending, key: this.name(state.engine.pending.key) }
          : null
      }
    };
  }
}

/** A copy, not rounded: JSON keeps doubles exactly, so a replay sees what the session saw. */
function copyRect(rect: Rect): Rect {
  return { left: rect.left, top: rect.top, width: rect.width, height: rect.height };
}

/** Folder name of a session: local time and 6 random characters, e.g. 2026-12-08_14-03-22_k3f9qa. */
export function sessionFolderName(date: Date, random: string): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return (
    `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}_` +
    `${pad(date.getHours())}-${pad(date.getMinutes())}-${pad(date.getSeconds())}_${random}`
  );
}
