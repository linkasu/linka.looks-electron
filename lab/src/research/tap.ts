// What the session writes into a recording and when (ТЗ ФТ-12). No Electron: the controller hands
// over what it saw — Selector inputs and results, helper samples, actions, focus — and this class
// turns it into events, writing candidate lists and zones only when they change and renaming what
// must not be written (format.ts, TargetPrivacy). When no recording runs, the controller has no tap
// and nothing here is called.

import type { ControlTarget } from "../control/engine";
import type { HelperFocus, HelperSamples } from "../control/helper";
import type { Decision, SelectorSnapshot, StepInput, StepResult } from "../control/selector";
import type { ClickMode, GazeInput, KeyboardOutput, SelectionStyle } from "../control/view";
import {
  keyKindOf,
  TargetPrivacy,
  type ListName,
  type RecordEvent,
  type SelectorOp,
  type XY
} from "./format";

export type UiState = {
  mode: ClickMode;
  style: SelectionStyle;
  paused: boolean;
  input: GazeInput;
  keyboard: boolean;
  favorites: boolean;
};

/** Where the events go: SessionRecorder, or an array in tests. */
export type EventSink = { write(event: RecordEvent): void };

const LISTS: ListName[] = ["panel", "keyboard", "favorites", "screen"];

export class RecordingTap {
  private readonly privacy = new TargetPrivacy();
  private readonly lists = new Map<ListName, { ref: readonly ControlTarget[]; id: number }>();
  private nextId = 1;
  private zonesKey = "";
  private zonesId = 0;
  private ui = "";
  private tracker = "";
  private focusKey: string | null = null;

  constructor(private readonly sink: EventSink) {}

  /** First events: the Selector's state, so a replay starts exactly where the session was. */
  begin(t: number, state: SelectorSnapshot, ui: UiState, tracker: string): void {
    this.sink.write({ t, k: "init", state: this.privacy.snapshot(state) });
    this.uiState(t, ui);
    this.trackerStatus(t, tracker);
  }

  /** One step of the Selector: its input and what came out. Returns the screen list id. */
  step(t: number, input: StepInput, result: StepResult, ui: UiState): number {
    const ids = LISTS.map((name) => this.listId(t, name, input.lists[name]));
    const zones = input.zones;
    const zonesKey = JSON.stringify(zones);
    if (zonesKey !== this.zonesKey) {
      this.zonesKey = zonesKey;
      this.zonesId = this.nextId++;
      this.sink.write({ t, k: "zones", id: this.zonesId, ...zones });
    }
    if (ui.input === "mouse" && input.raw)
      this.sink.write({ t, k: "gaze", src: "mouse", x: input.raw.x, y: input.raw.y });
    this.sink.write({
      t,
      k: "tick",
      raw: xy(input.raw),
      g: xy(result.gaze),
      c: ids as [number, number, number, number],
      z: this.zonesId,
      busy: input.busy
    });
    const fired = result.frame.fired;
    if (fired)
      this.sink.write({
        t,
        k: "fire",
        key: this.privacy.name(fired.key),
        d: result.decision?.kind ?? null,
        ring: result.ring,
        dropped: result.dropped
      });
    if (result.ring) this.sink.write({ t, k: "ring", e: result.ring });
    this.uiState(t, ui);
    return ids[3];
  }

  /** Raw tracker samples; `received` is the session time when the helper answered. */
  samples(received: number, reply: HelperSamples): { head: boolean; dropped: number } {
    for (const s of reply.gaze)
      this.sink.write({
        t: received - s.ageMs,
        k: "gaze",
        src: "tracker",
        n: s.sequence,
        x: s.x,
        y: s.y,
        d: s.deviceMs
      });
    for (const s of reply.head ?? [])
      this.sink.write({
        t: received - s.ageMs,
        k: "head",
        n: s.sequence,
        x: s.x,
        y: s.y,
        z: s.z,
        pitch: s.pitch,
        yaw: s.yaw,
        roll: s.roll,
        d: s.deviceMs
      });
    if (reply.dropped > 0 || reply.headDropped > 0)
      this.sink.write({ t: received, k: "dropped", n: reply.dropped, head: reply.headDropped });
    this.trackerStatus(received, reply.status);
    return { head: reply.head !== null && reply.head.length > 0, dropped: reply.dropped };
  }

  /** A change of the Selector outside its step; "gaze" — caused by a decision of the step. */
  op(t: number, op: SelectorOp, src: "gaze" | "external"): void {
    this.sink.write({ t, k: "sel", src, ...op });
  }

  /** A decision carried out (or failed). */
  act(t: number, decision: Decision, ok: boolean, style: SelectionStyle, screenList: number): void {
    const target = "target" in decision ? decision.target : null;
    const key =
      decision.kind === "panel"
        ? `panel:${decision.action}`
        : decision.kind === "key"
          ? this.privacy.name(`key:${decision.key}`)
          : decision.kind === "favorite"
            ? `fav:${decision.key}`
            : this.privacy.name(target!.key);
    const at =
      decision.kind === "drop" ? decision.to : "at" in decision ? (decision.at as XYPoint) : null;
    this.sink.write({
      t,
      k: "act",
      d: decision.kind,
      key,
      at: xy(at),
      via: "ring" in decision && decision.ring ? "ring" : "direct",
      style,
      ok,
      w: Date.now(),
      app: target?.meta?.app ?? null,
      c: screenList
    });
  }

  /** A key of the on-screen keyboard: its kind only, never the character. */
  key(t: number, output: KeyboardOutput): void {
    this.sink.write({ t, k: "key", v: keyKindOf(output) });
  }

  focus(t: number, focus: HelperFocus | null): void {
    // The helper's element id says only whether the field changed; it is not written.
    const key = focus ? `${focus.id}|${focus.editable}` : "";
    if (key === this.focusKey) return;
    this.focusKey = key;
    this.sink.write({
      t,
      k: "focus",
      editable: !!focus?.editable,
      password: !!focus?.password,
      control: focus?.controlType ?? "",
      rect:
        focus && focus.width > 0
          ? { left: focus.left, top: focus.top, width: focus.width, height: focus.height }
          : null
    });
  }

  trackerStatus(t: number, status: string): void {
    if (status === this.tracker) return;
    this.tracker = status;
    this.sink.write({ t, k: "tracker", status });
  }

  mark(t: number, v: "error" | "ok"): void {
    this.sink.write({ t, k: "mark", v });
  }

  error(t: number, what: string): void {
    this.sink.write({ t, k: "err", what });
  }

  private uiState(t: number, ui: UiState): void {
    const key = JSON.stringify(ui);
    if (key === this.ui) return;
    this.ui = key;
    this.sink.write({ t, k: "ui", ...ui });
  }

  private listId(t: number, name: ListName, list: readonly ControlTarget[]): number {
    const known = this.lists.get(name);
    if (known && known.ref === list) return known.id;
    const id = this.nextId++;
    this.lists.set(name, { ref: list, id });
    this.sink.write({
      t,
      k: "cands",
      id,
      list: name,
      items: list.map((target) => this.privacy.target(target))
    });
    return id;
  }
}

type XYPoint = { x: number; y: number };
const xy = (point: XYPoint | null | undefined): XY | null => (point ? [point.x, point.y] : null);
