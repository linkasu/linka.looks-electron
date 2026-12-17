// Replays a recorded session through the same selection logic as the lab (ТЗ ФТ-12, НТ-07, ML-09):
// recording + parameters → summary. Pure: no tracker, no Electron, no UI Automation.
//
// With the recorded parameters every step gets exactly what the live Selector got, so the fires
// must repeat one by one ("exact repeat"); the first step that differs is reported. With other
// parameters the recorded gaze and candidates stay the same — the screen as it was — so the result
// is an approximation and is marked as such.

import { evaluateUsage, type UsageEvaluation } from "../computerControl/usageModel";
import type { ControlTarget } from "../control/engine";
import {
  Selector,
  type CandidateLists,
  type SelectorConfig,
  type Zones
} from "../control/selector";
import type { SelectionStyle } from "../control/view";
import type { RecordedTarget, SelectorOp } from "./format";
import type { Recording, ReplayEvent } from "./reader";

/** Seconds after a fire within which an "error" mark counts against it. */
export const MARK_WINDOW_MS = 3000;

export type ReplayOverrides = {
  style?: SelectionStyle;
  /** Base dwell of the dwell style and the lock dwell of the gaze ring, ms. */
  dwellBaseMs?: number;
  ringLockBaseMs?: number;
  ringSectorMs?: number;
  sigmaPx?: number;
  /** Magnet "nothing clickable" score and the weight of habits. */
  background?: number;
  usageWeight?: number;
};

export type ReplayFire = {
  t: number;
  /** Step number (0 — the first recorded step). */
  step: number;
  key: string;
  /** What was decided: click, key, panel, … or null for a ring lock. */
  decision: string | null;
};

export type ReplaySummary = {
  /** Other parameters than recorded: recorded candidates stand in for the screen. */
  approximate: boolean;
  parameters: Required<ReplayOverrides>;
  durationS: number;
  steps: number;
  /** Share of steps with a gaze point. */
  validGaze: number;
  trackerHz: number | null;
  missingSamples: number;
  headSamples: number;
  fires: number;
  /** Fires that did something (not only locked a target in the ring). */
  actions: number;
  actionsPerMinute: number;
  ringLocks: number;
  /** Median time from when the target became current until it fired, ms. */
  medianTimeToFireMs: number | null;
  marks: { error: number; ok: number };
  /** Actions followed by an "error" mark within 3 s (each mark counts once, for the nearest). */
  actionsMarkedError: number;
  actionsMarkedErrorShare: number;
  /** Share of recorded fires that the replay repeated at the same step on the same target. */
  matchShare: number;
  /** Only with the recorded parameters: did every fire repeat? */
  exact: boolean | null;
  firstDifference: {
    step: number;
    t: number;
    recorded: string | null;
    replayed: string | null;
  } | null;
  habits: UsageEvaluation;
  skippedLines: number;
  /** The recording started without a Selector state (cut off): the start is approximate. */
  missingInit: boolean;
};

export function replay(recording: Recording, overrides: ReplayOverrides = {}): ReplaySummary {
  const { meta, events } = recording;
  const recorded = meta.selector;
  const config: SelectorConfig = {
    ...recorded,
    sigmaPx: overrides.sigmaPx ?? recorded.sigmaPx,
    dwellBaseMs: overrides.dwellBaseMs ?? recorded.dwellBaseMs,
    ringLockBaseMs: overrides.ringLockBaseMs ?? recorded.ringLockBaseMs,
    ringSectorMs: overrides.ringSectorMs ?? recorded.ringSectorMs,
    engine: {
      ...recorded.engine,
      background: overrides.background ?? recorded.engine.background,
      usageWeight: overrides.usageWeight ?? recorded.engine.usageWeight
    }
  };
  const forcedStyle = overrides.style;
  const approximate = Object.values(overrides).some((value) => value !== undefined);
  const selector = new Selector(config);

  const lists = new Map<number, ControlTarget[]>();
  const zones = new Map<number, Zones>();
  const recordedFires: ReplayFire[] = [];
  const replayedFires: ReplayFire[] = [];
  const actionTimes: number[] = [];
  const errorMarks: number[] = [];
  const marks = { error: 0, ok: 0 };
  const timesToFire: number[] = [];
  const habitEvents: { key: string; app: string; atMs: number; candidates: string[] }[] = [];
  let steps = 0;
  let withGaze = 0;
  let ringLocks = 0;
  let missingInit = true;
  let firstT: number | null = null;
  let lastT: number | null = null;
  let currentKey: string | null = null;
  let currentSince = 0;
  let divergence: ReplaySummary["firstDifference"] = null;

  const empty: ControlTarget[] = [];
  const noZones: Zones = { panel: null, keyboard: null, favorites: null };

  const applyOp = (op: SelectorOp) => {
    switch (op.op) {
      case "panel":
        if (forcedStyle && op.action === "style") return; // comparing styles: keep the forced one
        selector.panel(op.action);
        return;
      case "pause":
        selector.togglePause();
        return;
      case "reset-gaze":
        selector.resetGaze();
        return;
      case "close-ring":
        selector.closeRingIfOpen();
        return;
      case "hold-failed":
        selector.holdFailed();
        return;
    }
  };

  for (const event of events as ReplayEvent[]) {
    firstT ??= event.t;
    lastT = event.t;
    switch (event.k) {
      case "init":
        selector.restore(event.state);
        missingInit = false;
        if (forcedStyle) selector.setStyle(forcedStyle);
        break;
      case "cands":
        lists.set(event.id, event.items.map(asTarget));
        break;
      case "zones":
        zones.set(event.id, {
          panel: event.panel,
          keyboard: event.keyboard,
          favorites: event.favorites
        });
        break;
      case "fire":
        recordedFires.push({ t: event.t, step: steps - 1, key: event.key, decision: event.d });
        break;
      case "sel":
        // Gaze ones follow from the Selector's own decisions and are repeated below.
        if (event.src === "external") applyOp(event);
        break;
      case "mark":
        marks[event.v]++;
        if (event.v === "error") errorMarks.push(event.t);
        break;
      case "act": {
        if (event.app && event.d !== "panel" && event.d !== "key" && event.d !== "favorite") {
          const screen = lists.get(event.c) ?? empty;
          habitEvents.push({
            key: event.key,
            app: event.app,
            atMs: event.w,
            candidates: screen.filter((t) => t.source === "uia").map((t) => t.key)
          });
        }
        break;
      }
      case "tick": {
        const [panel, keyboard, favorites, screen] = event.c;
        const lists_: CandidateLists = {
          panel: lists.get(panel) ?? empty,
          keyboard: lists.get(keyboard) ?? empty,
          favorites: lists.get(favorites) ?? empty,
          screen: lists.get(screen) ?? empty
        };
        const result = selector.step({
          now: event.t,
          raw: event.raw ? { x: event.raw[0], y: event.raw[1] } : null,
          zones: zones.get(event.z) ?? noZones,
          lists: lists_,
          busy: event.busy
        });
        if (result.gaze) withGaze++;
        const current = result.frame.target?.key ?? null;
        if (current !== currentKey) {
          currentKey = current;
          currentSince = event.t;
        }
        const fired = result.frame.fired;
        if (fired) {
          replayedFires.push({
            t: event.t,
            step: steps,
            key: fired.key,
            decision: result.decision?.kind ?? null
          });
          if (result.decision) {
            actionTimes.push(event.t);
            timesToFire.push(event.t - currentSince);
          } else if (result.ring === "opened") ringLocks++;
          // The controller applies a panel decision to the Selector at once; so does the replay.
          if (result.decision?.kind === "panel") {
            if (!(forcedStyle && result.decision.action === "style"))
              selector.panel(result.decision.action);
          }
        }
        // With the recorded parameters even the filtered gaze must agree, step by step.
        if (!approximate && !divergence && !sameGaze(result.gaze, event.g))
          divergence = {
            step: steps,
            t: event.t,
            recorded: "взгляд после фильтра",
            replayed: "другой"
          };
        steps++;
        break;
      }
    }
  }

  // Fires compared in order: the first one that differs in step or target.
  const comparedLength = Math.max(recordedFires.length, replayedFires.length);
  for (let i = 0; i < comparedLength && !approximate; i++) {
    const a = recordedFires[i];
    const b = replayedFires[i];
    if (a && b && a.step === b.step && a.key === b.key) continue;
    const at = a && (!b || a.step <= b.step) ? a : b;
    const fire = { step: at.step, t: at.t, recorded: a?.key ?? null, replayed: b?.key ?? null };
    if (!divergence || fire.step < divergence.step) divergence = fire;
    break;
  }

  const replayedSet = new Set(replayedFires.map((f) => `${f.step}|${f.key}`));
  const matched = recordedFires.filter((f) => replayedSet.has(`${f.step}|${f.key}`)).length;
  const marked = markedActions(actionTimes, errorMarks);
  const durationS = firstT !== null && lastT !== null ? (lastT - firstT) / 1000 : 0;
  const samples = recording.samples;
  const sampleSpan =
    samples.firstT !== null && samples.lastT !== null ? (samples.lastT - samples.firstT) / 1000 : 0;

  return {
    approximate,
    parameters: {
      style: forcedStyle ?? meta.style,
      dwellBaseMs: config.dwellBaseMs!,
      ringLockBaseMs: config.ringLockBaseMs!,
      ringSectorMs: config.ringSectorMs!,
      sigmaPx: config.sigmaPx,
      background: config.engine!.background!,
      usageWeight: config.engine!.usageWeight!
    },
    durationS,
    steps,
    validGaze: steps ? withGaze / steps : 0,
    trackerHz: samples.gaze && sampleSpan > 0 ? samples.gaze / sampleSpan : null,
    missingSamples: samples.gazeGaps,
    headSamples: samples.head,
    fires: replayedFires.length,
    actions: actionTimes.length,
    actionsPerMinute: durationS > 0 ? actionTimes.length / (durationS / 60) : 0,
    ringLocks,
    medianTimeToFireMs: median(timesToFire),
    marks,
    actionsMarkedError: marked,
    actionsMarkedErrorShare: actionTimes.length ? marked / actionTimes.length : 0,
    matchShare: recordedFires.length
      ? matched / recordedFires.length
      : replayedFires.length
        ? 0
        : 1,
    exact: approximate ? null : divergence === null,
    firstDifference: approximate ? null : divergence,
    habits: evaluateUsage(habitEvents),
    skippedLines: recording.skippedLines,
    missingInit
  };
}

/** Each "error" mark counts against the nearest action before it, if within 3 s. */
function markedActions(actions: number[], errors: number[]): number {
  const flagged = new Set<number>();
  for (const mark of errors) {
    let nearest = -1;
    for (let i = 0; i < actions.length && actions[i] <= mark; i++) nearest = i;
    if (nearest >= 0 && mark - actions[nearest] <= MARK_WINDOW_MS) flagged.add(nearest);
  }
  return flagged.size;
}

function median(values: number[]): number | null {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = sorted.length >> 1;
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

function sameGaze(a: { x: number; y: number } | null, b: [number, number] | null): boolean {
  if (!a || !b) return a === null && b === null;
  return a.x === b[0] && a.y === b[1];
}

function asTarget(item: RecordedTarget): ControlTarget {
  return item as ControlTarget;
}
