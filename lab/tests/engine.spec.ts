import { describe, expect, it } from "vitest";
import { ControlEngine, type ControlTarget } from "../src/control/engine";
import { GazeFilter } from "../src/control/filter";

const button = (key: string, left: number, top: number, extra: Partial<ControlTarget> = {}) =>
  ({
    key,
    rect: { left, top, width: 80, height: 40 },
    kind: "button",
    danger: "safe",
    source: "uia",
    ...extra
  }) as ControlTarget;

/** Feeds the same gaze for `ms` at 60 Hz and returns every fired target. */
function look(
  engine: ControlEngine,
  from: number,
  ms: number,
  gaze: { x: number; y: number } | null,
  candidates: ControlTarget[]
) {
  const fired: ControlTarget[] = [];
  let last = engine.update(from, gaze, candidates);
  for (let t = from + 16; t <= from + ms; t += 16) {
    last = engine.update(t, gaze, candidates);
    if (last.fired) fired.push(last.fired);
  }
  return { fired, last, end: from + ms };
}

describe("Computer control engine", () => {
  it("clicks a button after a steady look and not before", () => {
    const engine = new ControlEngine();
    const ok = button("ok", 100, 100);
    const early = look(engine, 0, 400, { x: 140, y: 120 }, [ok]);
    expect(early.fired).toHaveLength(0);
    expect(early.last.target?.key).toBe("ok");
    expect(early.last.progress).toBeGreaterThan(0.3);
    const rest = look(engine, early.end, 1200, { x: 140, y: 120 }, [ok]);
    expect(rest.fired.map((t) => t.key)).toEqual(["ok"]);
  });

  it("does not repeat a click until the gaze leaves, except for repeaters", () => {
    const engine = new ControlEngine();
    const ok = button("ok", 100, 100);
    expect(look(engine, 0, 5000, { x: 140, y: 120 }, [ok]).fired).toHaveLength(1);
    const scroll = button("panel:scroll-down", 100, 100, {
      source: "panel",
      repeat: true,
      panelAction: "scroll-down"
    });
    const repeating = new ControlEngine();
    expect(look(repeating, 0, 5000, { x: 140, y: 120 }, [scroll]).fired.length).toBeGreaterThan(3);
  });

  it("needs a longer look for dangerous buttons", () => {
    const safe = new ControlEngine();
    const danger = new ControlEngine();
    const gaze = { x: 140, y: 120 };
    const a = look(safe, 0, 200, gaze, [button("open", 100, 100)]);
    const b = look(danger, 0, 200, gaze, [button("delete", 100, 100, { danger: "danger" })]);
    expect(b.last.requiredMs).toBeGreaterThan(a.last.requiredMs);
    expect(b.last.requiredMs).toBeGreaterThanOrEqual(1000);
  });

  it("restarts the dwell when the gaze moves to another button", () => {
    const engine = new ControlEngine();
    const a = button("a", 100, 100);
    const b = button("b", 400, 100);
    const first = look(engine, 0, 600, { x: 140, y: 120 }, [a, b]);
    const moved = look(engine, first.end, 300, { x: 440, y: 120 }, [a, b]);
    expect(moved.last.target?.key).toBe("b");
    expect(moved.fired).toHaveLength(0);
    expect(moved.last.progress).toBeLessThan(0.4);
  });

  it("survives a blink but lets go after a long loss", () => {
    const engine = new ControlEngine();
    const ok = button("ok", 100, 100);
    // One safe button (confidence ≈ 0.83 against "looking at nothing") needs ~670 ms:
    // 300 before the blink + 450 after it.
    const before = look(engine, 0, 300, { x: 140, y: 120 }, [ok]);
    expect(before.fired).toHaveLength(0);
    const blink = look(engine, before.end, 150, null, [ok]);
    expect(blink.last.target?.key).toBe("ok");
    const after = look(engine, blink.end, 450, { x: 140, y: 120 }, [ok]);
    expect(after.fired.map((t) => t.key)).toEqual(["ok"]);
    look(engine, after.end, 600, null, [ok]);
    expect(engine.update(after.end + 700, null, [ok]).target).toBeNull();
  });

  it("only answers to its own panel while paused", () => {
    const engine = new ControlEngine();
    engine.paused = true;
    const ok = button("ok", 100, 100);
    const pause = button("panel:pause", 1800, 100, { source: "panel", panelAction: "pause" });
    expect(look(engine, 0, 3000, { x: 140, y: 120 }, [ok, pause]).fired).toHaveLength(0);
    const resumed = look(engine, 3000, 1500, { x: 1840, y: 120 }, [ok, pause]);
    expect(resumed.fired.map((t) => t.panelAction)).toEqual(["pause"]);
  });

  it("asks for a longer look before leaving through the panel", () => {
    const engine = new ControlEngine();
    const gaze = { x: 1840, y: 120 };
    const home = button("panel:home", 1800, 100, {
      source: "panel",
      panelAction: "home",
      danger: "caution"
    });
    expect(look(engine, 0, 900, gaze, [home]).fired).toHaveLength(0);
    expect(look(engine, 900, 500, gaze, [home]).fired.map((t) => t.panelAction)).toEqual(["home"]);
  });

  it("while a button is held, only the panel answers", () => {
    const engine = new ControlEngine();
    engine.panelOnly = true;
    const mic = button("mic", 100, 100);
    const release = button("panel:release", 1800, 100, { source: "panel", panelAction: "release" });
    expect(look(engine, 0, 3000, { x: 140, y: 120 }, [mic, release]).fired).toHaveLength(0);
    expect(
      look(engine, 3000, 1500, { x: 1840, y: 120 }, [mic, release]).fired.map((t) => t.panelAction)
    ).toEqual(["release"]);
  });

  it("lets any place be chosen as a drop point during a drag", () => {
    const engine = new ControlEngine();
    expect(look(engine, 0, 3000, { x: 900, y: 500 }, []).fired).toHaveLength(0);
    engine.setPointTargets(true);
    const drop = look(engine, 3000, 2000, { x: 900, y: 500 }, []);
    expect(drop.fired.map((t) => t.source)).toEqual(["point"]);
    engine.setPointTargets(false);
    expect(look(engine, 5000, 3000, { x: 400, y: 300 }, []).fired).toHaveLength(0);
  });

  it("does not pull a look beside the panel onto a panel button", () => {
    const engine = new ControlEngine();
    // Status line above the big "release" button: 26 px away, inside the usual magnet range.
    const release = {
      ...button("panel:release", 1794, 38, { source: "panel", panelAction: "release" }),
      rect: { left: 1794, top: 38, width: 120, height: 480 }
    } as ControlTarget;
    expect(look(engine, 0, 3000, { x: 1854, y: 12 }, [release]).fired).toHaveLength(0);
    expect(look(engine, 3000, 1500, { x: 1854, y: 200 }, [release]).fired).toHaveLength(1);
  });

  it("ignores empty places unless point clicks are switched on", () => {
    const off = new ControlEngine();
    expect(look(off, 0, 3000, { x: 900, y: 500 }, []).fired).toHaveLength(0);
    const on = new ControlEngine({ pointTargets: true });
    const result = look(on, 0, 3000, { x: 900, y: 500 }, []);
    expect(result.fired).toHaveLength(1);
    expect(result.fired[0].source).toBe("point");
  });

  it("lets habits decide between two equally close buttons", () => {
    const engine = new ControlEngine();
    const gaze = { x: 200, y: 120 };
    const left = button("reply", 110, 100, { usage: 0.1 });
    const right = button("send", 210, 100, { usage: 0.9 });
    expect(look(engine, 0, 300, gaze, [left, right]).last.target?.key).toBe("send");
  });
});

describe("Gaze filter", () => {
  it("smooths jitter on a fixation and follows a jump", () => {
    const filter = new GazeFilter();
    let out = { x: 0, y: 0 };
    let spread = 0;
    for (let i = 0; i < 120; i++) {
      out = filter.filter({ x: 500 + (i % 2 ? 15 : -15), y: 300 }, i * 16);
      if (i > 60) spread = Math.max(spread, Math.abs(out.x - 500));
    }
    expect(spread).toBeLessThan(6);
    for (let i = 120; i < 150; i++) out = filter.filter({ x: 1200, y: 300 }, i * 16);
    expect(out.x).toBeGreaterThan(1150);
  });
});
