import { describe, expect, it } from "vitest";
import type { Point, Rect } from "../src/computerControl/target";
import type { ControlTarget, PanelAction } from "../src/control/engine";
import { panelDanger } from "../src/control/view";
import {
  Selector,
  type CandidateLists,
  type SelectorConfig,
  type StepResult,
  type Zones
} from "../src/control/selector";

const SCREEN = { x: 0, y: 0, width: 1920, height: 1080 };
const CONFIG: SelectorConfig = { sigmaPx: 32, screen: SCREEN, ringSectorPx: 84 };

const rect = (left: number, top: number, width = 80, height = 40): Rect => ({
  left,
  top,
  width,
  height
});
const center = (r: Rect): Point => ({ x: r.left + r.width / 2, y: r.top + r.height / 2 });

const uia = (key: string, r: Rect, extra: Partial<ControlTarget> = {}): ControlTarget => ({
  key,
  rect: r,
  kind: "button",
  danger: "safe",
  source: "uia",
  ...extra
});
const panelButton = (action: PanelAction, r: Rect): ControlTarget => ({
  key: `panel:${action}`,
  rect: r,
  kind: "button",
  danger: "safe",
  source: "panel",
  panelAction: action
});
const ownKey = (kind: "key" | "fav", name: string, r: Rect): ControlTarget => ({
  key: `${kind}:${name}`,
  rect: r,
  kind: "button",
  danger: "safe",
  source: "panel",
  panelAction: kind,
  meta: { key: name }
});

const OK = uia("ok", rect(900, 500));
const FAR = uia("far", rect(200, 900));
const PANEL_RECT = rect(1788, 0, 132, 1080);
const PAUSE = panelButton("pause", rect(1800, 100, 108, 80));
const NO_ZONES: Zones = { panel: PANEL_RECT, keyboard: null, favorites: null };
const LISTS: CandidateLists = { panel: [PAUSE], keyboard: [], favorites: [], screen: [OK, FAR] };

/** Drives the selector at 60 Hz. */
class Run {
  now = 0;
  busy = false;
  zones: Zones = NO_ZONES;
  lists: CandidateLists = LISTS;
  constructor(readonly selector = new Selector(CONFIG)) {}

  /** Looks at a point (null — gaze lost) for `ms`; returns every step. */
  look(at: Point | null, ms: number): StepResult[] {
    const steps: StepResult[] = [];
    const end = this.now + ms;
    for (; this.now < end; this.now += 16)
      steps.push(
        this.selector.step({
          now: this.now,
          raw: at,
          zones: this.zones,
          lists: this.lists,
          busy: this.busy
        })
      );
    return steps;
  }

  /** Looks until the first decision (or until `max` ms) and returns that step. */
  until(at: Point | null, max = 3000): StepResult | null {
    const end = this.now + max;
    while (this.now < end) {
      const step = this.look(at, 16)[0];
      if (step.decision || step.ring || step.dropped) return step;
    }
    return null;
  }

  sector(action: string): Point {
    const ring = this.selector.state().ring;
    if (!ring) throw new Error("ring is closed");
    return center(ring.sectors.find((s) => s.meta?.action === action)!.rect);
  }
}

describe("Selector: gaze ring", () => {
  it("locks a button after 0.45–0.9 s and opens the ring without clicking", () => {
    const run = new Run();
    const step = run.until(center(OK.rect))!;
    expect(step.ring).toBe("opened");
    expect(step.decision).toBeNull();
    expect(run.now).toBeGreaterThanOrEqual(450);
    expect(run.now).toBeLessThanOrEqual(900 + 32);
    const ring = run.selector.state().ring!;
    expect(ring.target.key).toBe("ok");
    expect(ring.sectors.map((s) => s.meta?.action)).toEqual([
      "click",
      "double",
      "menu",
      "drag",
      "hold"
    ]);
  });

  it("acts on a sector after 350 ms and closes the ring", () => {
    const run = new Run();
    run.until(center(OK.rect));
    const menu = run.sector("menu");
    const start = run.now;
    const step = run.until(menu)!;
    expect(step.ring).toBe("closed");
    expect(step.decision).toMatchObject({
      kind: "click",
      button: "right",
      count: 1,
      ring: true,
      at: { x: 940, y: 520 }
    });
    // 350 ms on the sector, plus the filter catching up and 120 ms to switch targets.
    expect(run.now - start).toBeGreaterThanOrEqual(350);
    expect(run.now - start).toBeLessThanOrEqual(700);
    expect(run.selector.state().ring).toBeNull();
  });

  it("only its sectors and the panel answer while the ring is open", () => {
    const run = new Run();
    run.until(center(OK.rect));
    // FAR is far beyond the ring's reach: the ring closes, FAR is not chosen meanwhile.
    const steps = run.look(center(FAR.rect), 380);
    expect(steps.every((s) => s.frame.target?.key !== "far")).toBe(true);
    expect(run.selector.state().ring).not.toBeNull();
  });

  it("closes without acting when the gaze is away for 400 ms", () => {
    const run = new Run();
    run.until(center(OK.rect));
    const steps = run.look(center(FAR.rect), 450);
    const closed = steps.findIndex((s) => s.ring === "closed");
    expect(closed).toBeGreaterThan(0);
    expect(closed * 16).toBeGreaterThanOrEqual(400);
    expect(steps.some((s) => s.decision)).toBe(false);
  });

  it("closes after 4 s even if the gaze stays near the target", () => {
    const run = new Run();
    run.until(center(OK.rect));
    const opened = run.now;
    const steps = run.look(center(OK.rect), 4200);
    const closed = steps.findIndex((s) => s.ring === "closed");
    expect(closed).toBeGreaterThan(0);
    expect(opened + closed * 16).toBeGreaterThanOrEqual(opened + 4000);
    expect(steps.some((s) => s.decision)).toBe(false);
  });

  it("does not lock the same button again until the gaze has left it by more than σ", () => {
    const run = new Run();
    run.until(center(OK.rect));
    // The ring closes (timeout) while the person keeps looking at the button: no new ring.
    const staying = run.look(center(OK.rect), 6000);
    expect(staying.some((s) => s.ring === "closed")).toBe(true);
    expect(staying.some((s) => s.ring === "opened")).toBe(false);
    // Just beside it, within σ: still no ring.
    expect(run.look({ x: 900 + 80 + 20, y: 520 }, 1000).some((s) => s.ring)).toBe(false);
    // Away by more than σ, then back: the ring opens again.
    run.look({ x: 1300, y: 300 }, 200);
    expect(run.until(center(OK.rect))!.ring).toBe("opened");
  });

  it("picks the drag and hold actions from the ring", () => {
    const run = new Run();
    run.until(center(OK.rect));
    expect(run.until(run.sector("drag"))!.decision).toMatchObject({
      kind: "drag-start",
      ring: true
    });
    expect(run.selector.state()).toMatchObject({ mode: "drag", dragFrom: { x: 940, y: 520 } });
  });
});

describe("Selector: dwell style and modes", () => {
  it("clicks directly after a steady look in the dwell style", () => {
    const run = new Run(new Selector({ ...CONFIG, style: "dwell" }));
    const step = run.until(center(OK.rect))!;
    expect(step.ring).toBeNull();
    expect(step.decision).toMatchObject({ kind: "click", button: "left", count: 1, ring: false });
    expect(run.now).toBeGreaterThanOrEqual(450);
  });

  it("switching the style closes an open ring", () => {
    const run = new Run();
    run.until(center(OK.rect));
    run.selector.panel("style");
    expect(run.selector.state()).toMatchObject({ style: "dwell", ring: null });
  });

  it("right and double clicks are one-shot and bypass the ring", () => {
    const run = new Run();
    run.selector.panel("mode-right");
    expect(run.until(center(OK.rect))!.decision).toMatchObject({
      kind: "click",
      button: "right",
      ring: false
    });
    expect(run.selector.state().mode).toBe("left");
    run.selector.panel("mode-double");
    run.selector.panel("mode-double"); // the active mode again → back to a plain click
    expect(run.selector.state().mode).toBe("left");
  });

  it("drags in two steps: what, then where — any place counts as the drop place", () => {
    const run = new Run();
    run.selector.panel("mode-drag");
    expect(run.until(center(OK.rect))!.decision).toMatchObject({
      kind: "drag-start",
      at: { x: 940, y: 520 }
    });
    // An empty place: a steady fixation becomes a point target.
    const drop = run.until({ x: 1400, y: 300 })!;
    expect(drop.decision).toMatchObject({ kind: "drop", from: { x: 940, y: 520 } });
    // The place is fixed where the gaze settled: within the 40 px point radius of the look.
    const to = drop.decision?.kind === "drop" ? drop.decision.to : { x: 0, y: 0 };
    expect(Math.hypot(to.x - 1400, to.y - 300)).toBeLessThanOrEqual(40);
    expect(run.selector.state()).toMatchObject({ mode: "left", dragFrom: null });
  });

  it("holds a button: only the panel answers until it is released", () => {
    const run = new Run();
    run.selector.panel("mode-hold");
    expect(run.until(center(OK.rect))!.decision).toMatchObject({ kind: "hold" });
    expect(run.look(center(FAR.rect), 3000).some((s) => s.decision)).toBe(false);
    expect(run.selector.panel("cancel-hold")).toEqual({ releaseAt: { x: 640, y: 520 } });
    expect(run.selector.state()).toMatchObject({ mode: "left", held: null });
    expect(run.selector.panel("release")).toBeNull(); // nothing held any more
  });

  it("a failed press does not leave the session in the holding state", () => {
    const run = new Run();
    run.selector.panel("mode-hold");
    run.until(center(OK.rect));
    run.selector.holdFailed();
    expect(run.selector.state()).toMatchObject({ mode: "left", held: null });
    run.look({ x: 1300, y: 300 }, 200);
    expect(run.until(center(FAR.rect))!.ring).toBe("opened");
  });
});

describe("Selector: zones, pause and busy", () => {
  it("a look at the panel never picks a screen element under it", () => {
    const run = new Run();
    const under = uia("taskbar", rect(1790, 1040, 120, 40));
    run.lists = { ...LISTS, screen: [under] };
    const steps = run.look({ x: 1850, y: 1060 }, 2000);
    expect(steps.every((s) => s.zone === "panel" && s.frame.target === null)).toBe(true);
    const pause = run.until(center(PAUSE.rect))!;
    expect(pause.decision).toEqual({ kind: "panel", action: "pause" });
  });

  it("favourites cover the keyboard when both are shown", () => {
    const run = new Run();
    const key = ownKey("key", "а", rect(100, 700, 100, 100));
    const fav = ownKey("fav", "notepad", rect(100, 700, 100, 100));
    run.zones = {
      panel: PANEL_RECT,
      keyboard: rect(0, 650, 1788, 430),
      favorites: rect(40, 40, 1700, 1000)
    };
    run.lists = { ...LISTS, keyboard: [key], favorites: [fav] };
    const step = run.until(center(key.rect))!;
    expect(step.zone).toBe("favorites");
    expect(step.decision).toEqual({ kind: "favorite", key: "notepad" });
  });

  it("keys of the keyboard are pressed by a look", () => {
    const run = new Run();
    const key = ownKey("key", "а", rect(100, 700, 100, 100));
    run.zones = { panel: PANEL_RECT, keyboard: rect(0, 650, 1788, 430), favorites: null };
    run.lists = { ...LISTS, keyboard: [key] };
    expect(run.until(center(key.rect))!.decision).toEqual({ kind: "key", key: "а" });
  });

  it("the record button needs a 1200 ms look, a plain panel button 800 ms", () => {
    const record = {
      ...panelButton("record", rect(1800, 300, 108, 80)),
      danger: panelDanger("record")
    };
    const run = new Run();
    run.lists = { ...LISTS, panel: [PAUSE, record] };
    expect(run.until(center(record.rect))!.decision).toEqual({ kind: "panel", action: "record" });
    expect(run.now).toBeGreaterThanOrEqual(1200);
    expect(run.now).toBeLessThan(1400);
    expect(panelDanger("home")).toBe("caution");
    expect(panelDanger("pause")).toBe("safe");
    const plain = new Run();
    plain.until(center(PAUSE.rect));
    expect(plain.now).toBeGreaterThanOrEqual(800);
    expect(plain.now).toBeLessThan(1000);
  });

  it("pause leaves only the panel", () => {
    const run = new Run();
    run.selector.panel("pause");
    expect(run.look(center(OK.rect), 3000).some((s) => s.ring || s.decision)).toBe(false);
    expect(run.until(center(PAUSE.rect))!.decision).toEqual({ kind: "panel", action: "pause" });
  });

  it("drops a selection while the previous action is still running", () => {
    const run = new Run(new Selector({ ...CONFIG, style: "dwell" }));
    run.busy = true;
    const step = run.until(center(OK.rect))!;
    expect(step.dropped).toBe(true);
    expect(step.decision).toBeNull();
  });

  it("forgets the dwell when the gaze is lost for longer than a blink", () => {
    const run = new Run(new Selector({ ...CONFIG, style: "dwell" }));
    run.look(center(OK.rect), 400);
    run.look(null, 400);
    const steps = run.look(center(OK.rect), 400);
    expect(steps.some((s) => s.decision)).toBe(false);
  });
});

describe("Selector: snapshot", () => {
  it("continues identically from a snapshot taken mid-dwell, through JSON", () => {
    const live = new Run();
    live.look(center(OK.rect), 700); // ring opened, glance on its way to a sector
    const menu = live.sector("menu");
    live.look(menu, 200); // in the middle of the sector dwell
    const copy = new Run(new Selector(CONFIG));
    copy.selector.restore(JSON.parse(JSON.stringify(live.selector.snapshot())));
    copy.now = live.now;
    const path: (Point | null)[] = [menu, menu, null, menu, { x: 1300, y: 300 }];
    for (const at of path) {
      const a = live.look(at, 300);
      const b = copy.look(at, 300);
      expect(JSON.parse(JSON.stringify(b))).toEqual(JSON.parse(JSON.stringify(a)));
    }
    expect(copy.selector.snapshot()).toEqual(live.selector.snapshot());
  });
});
