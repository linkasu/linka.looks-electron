import { describe, expect, it } from "vitest";
import { adaptiveDwellMs } from "../src/computerControl/dwell";
import { measureStream } from "../src/computerControl/gazeSource";
import { rankTargets, type MagnetCandidate } from "../src/computerControl/magnet";
import { appKey, dangerOf, distanceToRect, targetKey } from "../src/computerControl/target";

const box = (left: number, top: number, width = 80, height = 40) => ({ left, top, width, height });

describe("Computer control magnet", () => {
  it("selects the element under the gaze and prefers a button over its list row", () => {
    const candidates: MagnetCandidate[] = [
      { rect: box(0, 0, 600, 60), kind: "listItem" },
      { rect: box(500, 10, 60, 40), kind: "button" },
      { rect: box(800, 300), kind: "button" }
    ];
    const ranking = rankTargets({ x: 530, y: 30 }, candidates, { sigmaPx: 40 });
    expect(ranking.best).toBe(1);
    expect(ranking.ranked.map((item) => item.index)).not.toContain(2);
    expect(ranking.ranked.reduce((s, item) => s + item.posterior, 0)).toBeCloseTo(1, 10);
  });

  it("lets habits break a tie between two equally close buttons", () => {
    const gaze = { x: 100, y: 50 };
    const plain = [
      { rect: box(10, 30), kind: "button" as const },
      { rect: box(110, 30), kind: "button" as const }
    ];
    const tie = rankTargets(gaze, plain);
    expect(tie.margin).toBeLessThan(0.01);
    const habit = rankTargets(gaze, [
      { ...plain[0], usage: 0.1 },
      { ...plain[1], usage: 0.9 }
    ]);
    expect(habit.best).toBe(1);
    expect(habit.margin).toBeGreaterThan(0.2);
  });

  it("never lets a habit pull the selection away from what the person looks at", () => {
    const candidates: MagnetCandidate[] = [
      { rect: box(0, 0), kind: "button", usage: 0.01 },
      { rect: box(140, 0), kind: "button", usage: 0.99 }
    ];
    expect(rankTargets({ x: 40, y: 20 }, candidates).best).toBe(0);
    expect(rankTargets({ x: 40, y: 20 }, candidates, { usageWeight: 1 }).best).toBe(0);
    expect(rankTargets({ x: 2000, y: 2000 }, candidates).best).toBeNull();
    expect(rankTargets({ x: 0, y: 0 }, []).confidence).toBe(0);
  });
});

describe("Magnet background hypothesis", () => {
  // The taskbar case: the clock is not clickable for UI Automation, a tray icon is 50 px away.
  const icon: MagnetCandidate = { rect: box(1741, 1040, 24, 40), kind: "button" };
  const clock = { x: 1812, y: 1060 };

  it("does not give a lone distant button full confidence", () => {
    expect(rankTargets(clock, [icon], { sigmaPx: 32 }).best).toBe(0);
    expect(rankTargets(clock, [icon], { sigmaPx: 32, background: 0.2 }).best).toBeNull();
    expect(
      rankTargets(clock, [{ ...icon, usage: 1 }], { sigmaPx: 32, background: 0.2 }).best
    ).toBeNull();
  });

  it("still selects the button under the gaze and lowers confidence near its edge", () => {
    const under = rankTargets({ x: 1753, y: 1060 }, [icon], { sigmaPx: 32, background: 0.2 });
    expect(under.best).toBe(0);
    const near = rankTargets({ x: 1790, y: 1060 }, [icon], { sigmaPx: 32, background: 0.2 });
    expect(near.confidence).toBeLessThan(under.confidence);
  });
});

describe("Computer control dwell and targets", () => {
  it("shortens dwell for confident safe targets and never for dangerous ones", () => {
    expect(adaptiveDwellMs(0.95, "safe")).toBeLessThan(1000);
    expect(adaptiveDwellMs(0.95, "danger")).toBeGreaterThanOrEqual(1000);
    expect(adaptiveDwellMs(0.95, "caution")).toBeGreaterThan(adaptiveDwellMs(0.95, "safe"));
    expect(adaptiveDwellMs(0, "danger")).toBe(3000);
    expect(adaptiveDwellMs(Number.NaN, "safe")).toBe(1500);
  });

  it("builds stable keys and spots dangerous actions", () => {
    const hash = (text: string) => `h(${text})`;
    const a = targetKey({ processName: "Telegram.exe", kind: "button", name: " Send " }, hash);
    const b = targetKey({ processName: "telegram.exe", kind: "button", name: "send" }, hash);
    expect(a).toBe(b);
    expect(appKey("Telegram.exe", hash)).not.toBe(a);
    expect(dangerOf({ name: "Удалить сообщение" })).toBe("danger");
    expect(dangerOf({ name: "Сохранить" })).toBe("caution");
    expect(dangerOf({ name: "Поиск" })).toBe("safe");
    expect(distanceToRect({ x: 5, y: 5 }, box(0, 0))).toBe(0);
    expect(distanceToRect({ x: 83, y: 44 }, box(0, 0))).toBe(5);
  });

  it("measures tracker rate and dropouts from the stream", () => {
    const samples = Array.from({ length: 61 }, (_, i) => ({
      t_us: Math.round((i * 1e6) / 60),
      x_px: 0,
      y_px: 0,
      valid: i % 10 !== 0
    }));
    const measured = measureStream(samples);
    expect(measured.rateHz).toBe(60);
    expect(measured.invalidRatio).toBeCloseTo(7 / 61, 5);
  });
});
