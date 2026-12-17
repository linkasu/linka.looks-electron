import { describe, expect, it } from "vitest";
import { ringLayout } from "../src/control/ring";
import { RING_SECTORS } from "../src/control/view";

const screen = { x: 0, y: 0, width: 1920, height: 1080 };
const button = (left: number, top: number) => ({ left, top, width: 80, height: 40 });

describe("Gaze ring layout", () => {
  it("puts every action in its fixed place above the target, clear of it", () => {
    const target = button(900, 500);
    const { sectors, center } = ringLayout(target, 84, screen);
    expect(sectors.map((s) => s.action)).toEqual(RING_SECTORS.map((s) => s.action));
    const click = sectors.find((s) => s.action === "click")!.rect;
    const menu = sectors.find((s) => s.action === "menu")!.rect;
    expect(click.left).toBeGreaterThan(center.x); // to the right
    expect(menu.top + menu.height).toBeLessThan(target.top); // above, not covering the target
    for (const { rect } of sectors)
      expect(rect.top + rect.height / 2).toBeLessThanOrEqual(center.y + 1);
  });

  it("mirrors below the target at the top of the screen and stays on screen at the sides", () => {
    const top = ringLayout(button(900, 10), 84, screen);
    const menu = top.sectors.find((s) => s.action === "menu")!.rect;
    expect(menu.top).toBeGreaterThan(50);
    const edge = ringLayout(button(1850, 500), 84, screen);
    for (const { rect } of edge.sectors) {
      expect(rect.left).toBeGreaterThanOrEqual(0);
      expect(rect.left + rect.width).toBeLessThanOrEqual(1920);
    }
  });
});
