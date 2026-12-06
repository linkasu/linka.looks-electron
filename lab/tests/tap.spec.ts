import { describe, expect, it } from "vitest";
import type { ControlTarget } from "../src/control/engine";
import { Selector, type StepInput } from "../src/control/selector";
import type { RecordEvent } from "../src/research/format";
import { RecordingTap, type UiState } from "../src/research/tap";

const UI: UiState = {
  mode: "left",
  style: "ring",
  paused: false,
  input: "tracker",
  keyboard: true,
  favorites: false
};
const key = (name: string, left: number): ControlTarget => ({
  key: `key:${name}`,
  rect: { left, top: 700, width: 100, height: 100 },
  kind: "button",
  danger: "safe",
  source: "panel",
  panelAction: "key",
  meta: { key: name }
});

function session() {
  const events: RecordEvent[] = [];
  const tap = new RecordingTap({ write: (event) => events.push(event) });
  const selector = new Selector({
    sigmaPx: 32,
    screen: { x: 0, y: 0, width: 1920, height: 1080 },
    ringSectorPx: 84
  });
  const keyboard = [key("п", 100), key("р", 200), key("space", 300)];
  // The controller hands over the same arrays until a list changes.
  const none: ControlTarget[] = [];
  const lists = { panel: none, keyboard, favorites: none, screen: none };
  const input = (now: number, x: number): StepInput => ({
    now,
    raw: { x, y: 750 },
    zones: {
      panel: null,
      keyboard: { left: 0, top: 650, width: 1788, height: 430 },
      favorites: null
    },
    lists,
    busy: false
  });
  return { events, tap, selector, input };
}

describe("Recording tap", () => {
  it("writes the start state, then steps; candidates and zones only when they change", () => {
    const { events, tap, selector, input } = session();
    tap.begin(0, selector.snapshot(), UI, "tracking");
    for (let now = 0; now < 2000; now += 16) {
      const step = input(now, 150);
      tap.step(now, step, selector.step(step), UI);
    }
    const kinds = events.map((e) => e.k);
    expect(kinds.slice(0, 3)).toEqual(["init", "ui", "tracker"]);
    expect(kinds.filter((k) => k === "cands")).toHaveLength(4); // once per list
    expect(kinds.filter((k) => k === "zones")).toHaveLength(1);
    expect(kinds.filter((k) => k === "tick")).toHaveLength(125);
    const fires = events.filter((e) => e.k === "fire");
    expect(fires.length).toBeGreaterThan(0);
    expect(fires.every((e) => e.k === "fire" && e.key === "key:letter1" && e.d === "key")).toBe(
      true
    );
  });

  it("never writes the characters of the keyboard", () => {
    const { events, tap, selector, input } = session();
    tap.begin(0, selector.snapshot(), UI, "tracking");
    for (let now = 0; now < 3000; now += 16) {
      const step = input(now, now < 1500 ? 150 : 250);
      const result = selector.step(step);
      tap.step(now, step, result, UI);
      if (result.decision) tap.act(now, result.decision, true, "ring", 0);
    }
    for (const text of "привет") tap.key(3000, { kind: "text", text });
    const written = JSON.stringify(events);
    for (const letter of "привет") expect(written).not.toContain(`"${letter}"`);
    expect(written).not.toContain("key:п");
    expect(events.filter((e) => e.k === "key").map((e) => e.k === "key" && e.v)).toEqual(
      Array(6).fill("letter")
    );
    const acts = events.filter((e) => e.k === "act");
    expect(acts.map((e) => e.k === "act" && e.key)).toEqual(["key:letter1", "key:letter2"]);
  });

  it("writes tracker samples with session time and reports missed ones", () => {
    const { events, tap } = session();
    const seen = tap.samples(5000, {
      status: "tracking",
      gaze: [
        { sequence: 10, x: 1, y: 2, deviceMs: 100, ageMs: 20 },
        { sequence: 11, x: 3, y: 4, deviceMs: 111, ageMs: 9 }
      ],
      dropped: 4,
      last: 11,
      headLast: 1,
      head: [
        { sequence: 1, x: 0, y: 0, z: 600, pitch: 1, yaw: 2, roll: 3, deviceMs: 99, ageMs: 21 }
      ],
      headDropped: 0
    });
    expect(seen).toEqual({ head: true, dropped: 4 });
    expect(events.map((e) => e.k)).toEqual(["gaze", "gaze", "head", "dropped", "tracker"]);
    expect(events[0]).toMatchObject({ t: 4980, n: 10, src: "tracker" });
  });

  it("writes focus changes without the element id", () => {
    const { events, tap } = session();
    const field = {
      id: "42.1337.secret",
      processId: 1,
      editable: true,
      password: false,
      controlType: "edit",
      left: 10,
      top: 20,
      width: 300,
      height: 30
    };
    tap.focus(0, field);
    tap.focus(100, field); // same field: nothing new
    tap.focus(200, null);
    expect(events).toHaveLength(2);
    expect(JSON.stringify(events)).not.toContain("secret");
  });
});
