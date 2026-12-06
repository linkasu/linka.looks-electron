import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { Point, Rect } from "../src/computerControl/target";
import type { ControlTarget } from "../src/control/engine";
import { Selector, type SelectorConfig, type StepInput } from "../src/control/selector";
import type { SelectionStyle } from "../src/control/view";
import {
  EVENTS_FILE,
  FORMAT_VERSION,
  META_FILE,
  type RecordEvent,
  type RecordingMeta
} from "../src/research/format";
import { parseRecording, readRecording, RecordingError } from "../src/research/reader";
import { replay } from "../src/research/replay";
import { formatSummary, parseArguments } from "../src/research/replayCli";
import { RecordingTap } from "../src/research/tap";

const CONFIG: SelectorConfig = {
  sigmaPx: 32,
  screen: { x: 0, y: 0, width: 1920, height: 1080 },
  ringSectorPx: 84
};
const PANEL_RECT: Rect = { left: 1788, top: 0, width: 132, height: 1080 };
const PAUSE: ControlTarget = {
  key: "panel:pause",
  rect: { left: 1800, top: 100, width: 108, height: 80 },
  kind: "button",
  danger: "safe",
  source: "panel",
  panelAction: "pause"
};
/** Ten buttons of "another program", with HMAC-like keys and a program key. */
const BUTTONS: ControlTarget[] = Array.from({ length: 10 }, (_, i) => ({
  key: `el${i}`,
  rect: { left: 150 + (i % 5) * 300, top: 200 + Math.floor(i / 5) * 400, width: 120, height: 50 },
  kind: "button",
  danger: "safe",
  source: "uia",
  usage: 0.1,
  meta: { app: "app1" }
}));
const center = (r: Rect): Point => ({ x: r.left + r.width / 2, y: r.top + r.height / 2 });

type Script = { at: Point | null; ms: number; mark?: "error" | "ok" }[];

/**
 * Plays a session like the controller does — Selector steps every 16 ms with a little tracker
 * noise, decisions carried out, panel actions applied — and records it through the tap. The
 * recording starts after `warmupMs`, in the middle of whatever the Selector was doing.
 */
function simulate(script: Script, style: SelectionStyle = "dwell", warmupMs = 300) {
  const selector = new Selector({ ...CONFIG, style });
  const events: RecordEvent[] = [];
  let tap: RecordingTap | null = null;
  const panel = [PAUSE];
  const none: ControlTarget[] = [];
  let screen = BUTTONS.map((b) => ({ ...b }));
  let now = 0;
  let noise = 1;
  const ui = () => {
    const s = selector.state();
    const input: "tracker" | "mouse" = "tracker";
    return {
      mode: s.mode,
      style: s.style,
      paused: s.paused,
      input,
      keyboard: false,
      favorites: false
    };
  };
  for (const part of script) {
    for (let end = now + part.ms; now < end; now += 16) {
      if (!tap && now >= warmupMs) {
        tap = new RecordingTap({ write: (e) => events.push(e) });
        tap.begin(now, selector.snapshot(), ui(), "tracking");
      }
      noise = (noise * 7919 + 13) % 101; // deterministic jitter, ±5 px
      const raw = part.at
        ? { x: part.at.x + (noise % 11) - 5, y: part.at.y + (noise % 7) - 3 }
        : null;
      const input: StepInput = {
        now,
        raw,
        zones: { panel: PANEL_RECT, keyboard: null, favorites: null },
        lists: { panel, keyboard: none, favorites: none, screen },
        busy: false
      };
      const result = selector.step(input);
      const list = tap?.step(now, input, result, ui()) ?? 0;
      const decision = result.decision;
      if (decision) {
        tap?.act(now, decision, true, selector.state().style, list);
        if (decision.kind === "panel") {
          selector.panel(decision.action);
          tap?.op(now, { op: "panel", action: decision.action }, "gaze");
        }
        if (decision.kind === "click") screen = BUTTONS.map((b) => ({ ...b })); // screen changed
      }
    }
    if (part.mark) tap?.mark(now, part.mark);
  }
  const meta: RecordingMeta = {
    format: FORMAT_VERSION,
    lab: "test",
    startedAt: "2026-12-08T10:00:00.000Z",
    endedAt: "2026-12-08T10:05:00.000Z",
    startT: warmupMs,
    monitor: { x: 0, y: 0, width: 1920, height: 1080, scaleFactor: 1 },
    sigmaPx: 32,
    selector: selector.config(),
    style,
    input: "tracker",
    tracker: "tracking",
    head: false,
    counts: {},
    droppedSamples: 0,
    stopped: null
  };
  return {
    metaText: JSON.stringify(meta),
    eventsText: events.map((e) => JSON.stringify(e)).join("\n") + "\n"
  };
}

/** Looks at button i, then away into empty space. */
const visit = (i: number, mark?: "error" | "ok"): Script => [
  { at: center(BUTTONS[i].rect), ms: 1500 },
  { at: { x: 900, y: 1000 }, ms: 500, mark }
];

describe("Replay", () => {
  it("repeats a recording exactly with the recorded parameters", () => {
    const script = [0, 1, 2, 3, 4, 5].flatMap((i) => visit(i));
    const { metaText, eventsText } = simulate(script);
    const summary = replay(parseRecording(metaText, eventsText));
    expect(summary.exact).toBe(true);
    expect(summary.firstDifference).toBeNull();
    expect(summary.actions).toBe(6);
    expect(summary.matchShare).toBe(1);
    expect(summary.approximate).toBe(false);
    expect(summary.missingInit).toBe(false);
  });

  it("repeats a gaze-ring session that was recorded mid-selection", () => {
    // The ring opens around button 0 before the recording starts (at 700 ms) and is still open.
    const b0 = center(BUTTONS[0].rect);
    const b3 = center(BUTTONS[3].rect);
    const reach = 60 + 84 * 0.9; // half of the wider side + 0.9 sector
    const ringScript: Script = [
      { at: b0, ms: 1000 },
      { at: { x: b0.x, y: b0.y - reach }, ms: 800 }, // "menu" sector above: right click
      { at: { x: 900, y: 1000 }, ms: 600 },
      { at: b3, ms: 1000 }, // a new ring, recorded from its start
      { at: { x: b3.x + reach, y: b3.y }, ms: 800 }, // "click" sector to the right
      { at: center(PAUSE.rect), ms: 1500 }, // pause by gaze
      { at: b3, ms: 1500 }, // paused: nothing happens
      { at: center(PAUSE.rect), ms: 1500 } // and back
    ];
    const { metaText, eventsText } = simulate(ringScript, "ring", 700);
    const recording = parseRecording(metaText, eventsText);
    const init = recording.events.find((e) => e.k === "init");
    expect(init && init.k === "init" && init.state.ring).not.toBeNull(); // started with the ring open
    const summary = replay(recording);
    expect(summary.exact).toBe(true);
    expect(summary.ringLocks).toBe(1);
    expect(summary.actions).toBe(4); // right click, click, pause, resume
  });

  it("reports the first step where a changed logic differs", () => {
    const script = [0, 1, 2].flatMap((i) => visit(i));
    const { metaText, eventsText } = simulate(script);
    // Pretend the session was recorded with a shorter dwell: today's logic fires later.
    const meta = JSON.parse(metaText) as RecordingMeta;
    meta.selector.dwellBaseMs = 700;
    const summary = replay(parseRecording(JSON.stringify(meta), eventsText));
    expect(summary.exact).toBe(false);
    expect(summary.firstDifference).not.toBeNull();
    expect(summary.firstDifference!.step).toBeGreaterThan(0);
    expect(formatSummary("x", summary)).toContain(
      "Точный повтор: НЕТ — первое расхождение на шаге"
    );
  });

  it("tries other parameters on the same gaze and marks the result approximate", () => {
    const script = [0, 1, 2, 3].flatMap((i) => [
      { at: center(BUTTONS[i].rect), ms: 900 },
      { at: { x: 900, y: 1000 }, ms: 500 }
    ]);
    const { metaText, eventsText } = simulate(script);
    const recording = parseRecording(metaText, eventsText);
    const quick = replay(recording, { dwellBaseMs: 800 });
    const slow = replay(recording, { dwellBaseMs: 1500 });
    expect(quick.approximate).toBe(true);
    expect(quick.exact).toBeNull();
    expect(quick.parameters.dwellBaseMs).toBe(800);
    expect(quick.actions).toBeGreaterThan(slow.actions); // 900 ms looks are too short for 1.5 s
  });

  it("counts actions followed by an error mark within 3 s", () => {
    // 40 clicks; the assistant marks 3 of them as wrong, one mark comes too late to count.
    const script: Script = [];
    for (let i = 0; i < 40; i++)
      script.push(...visit(i % 10, [5, 17, 30].includes(i) ? "error" : undefined));
    script.push({ at: null, ms: 4000, mark: "error" });
    const { metaText, eventsText } = simulate(script);
    const summary = replay(parseRecording(metaText, eventsText));
    expect(summary.actions).toBe(40);
    expect(summary.marks.error).toBe(4);
    expect(summary.actionsMarkedError).toBe(3);
    expect(summary.actionsMarkedErrorShare).toBeCloseTo(3 / 40);
    expect(summary.medianTimeToFireMs).toBeGreaterThan(400);
  });

  it("evaluates habits on a repeated route: better than guessing", () => {
    const script: Script = [];
    for (let round = 0; round < 8; round++) for (const i of [2, 7, 4]) script.push(...visit(i));
    const { metaText, eventsText } = simulate(script);
    const { habits } = replay(parseRecording(metaText, eventsText));
    expect(habits.events).toBe(24);
    expect(habits.top1).toBeGreaterThan(0.5);
    expect(habits.logLoss).toBeLessThan(habits.uniformLogLoss);
  });
});

describe("Reading recordings", () => {
  const folders: string[] = [];
  afterEach(async () => {
    await Promise.all(folders.splice(0).map((f) => rm(f, { recursive: true, force: true })));
  });

  it("reads up to the last whole line of a cut-off recording", async () => {
    const { metaText, eventsText } = simulate([0, 1].flatMap((i) => visit(i)));
    const folder = await mkdtemp(join(tmpdir(), "session-"));
    folders.push(folder);
    await writeFile(join(folder, META_FILE), metaText);
    await writeFile(join(folder, EVENTS_FILE), eventsText + '{"t":99999,"k":"ti');
    const recording = await readRecording(folder);
    expect(recording.skippedLines).toBe(1);
    const summary = replay(recording);
    expect(summary.exact).toBe(true);
    expect(formatSummary(folder, summary)).toContain("Пропущено строк: 1");
  });

  it("refuses another format version with a clear message", () => {
    const meta = JSON.parse(simulate(visit(0)).metaText);
    meta.format = 2;
    expect(() => parseRecording(JSON.stringify(meta), "")).toThrow(RecordingError);
    expect(() => parseRecording(JSON.stringify(meta), "")).toThrow(/формате 2/);
  });

  it("counts tracker samples and gaps without keeping them", () => {
    const { metaText } = simulate(visit(0));
    const lines = [1, 2, 3, 6, 7]
      .map((n) => JSON.stringify({ t: n * 11, k: "gaze", src: "tracker", n, x: 1, y: 2, d: n }))
      .join("\n");
    const recording = parseRecording(metaText, lines);
    expect(recording.samples).toMatchObject({ gaze: 5, gazeGaps: 2 });
    expect(recording.events).toHaveLength(0);
  });

  it("parses command line options", () => {
    expect(parseArguments(["D:\\s", "--style", "ring", "--dwell", "800", "--json"])).toEqual({
      folder: "D:\\s",
      overrides: { style: "ring", dwellBaseMs: 800 },
      json: true
    });
    expect(() => parseArguments(["--dwell", "x", "D:\\s"])).toThrow(RecordingError);
    expect(() => parseArguments([])).toThrow(RecordingError);
  });
});
