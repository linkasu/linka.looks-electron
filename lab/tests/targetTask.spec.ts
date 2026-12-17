import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";

type Target = { id: number; size: number; x: number; y: number };
type TaskApi = {
  SIZES: number[];
  layout(task: number): { task: number; targets: Target[]; order: number[] };
  summary(
    results: { size: number; hit: boolean; ms: number }[]
  ): { size: number; hits: number; misses: number; medianMs: number | null }[];
  taskNumber(search: string): number;
};
// The test page loads task.js as a plain script; here it is the same file through require.
const Task = createRequire(import.meta.url)("../testbench/task.js") as TaskApi;

describe("Target task of the test page", () => {
  it("30 targets, 6 of each size, highlighted each once", () => {
    const { targets, order } = Task.layout(3);
    expect(targets).toHaveLength(30);
    for (const size of [16, 24, 32, 48, 64])
      expect(targets.filter((t) => t.size === size)).toHaveLength(6);
    expect([...order].sort((a, b) => a - b)).toEqual(targets.map((t) => t.id));
  });

  it("the same task number gives the same layout and order; another one differs", () => {
    expect(Task.layout(3)).toEqual(Task.layout(3));
    expect(Task.layout(4).order).not.toEqual(Task.layout(3).order);
  });

  it("every target stays inside its own cell, so targets never overlap", () => {
    for (const task of [1, 2, 3, 77, 1000]) {
      for (const target of Task.layout(task).targets) {
        const column = target.id % 6;
        const row = Math.floor(target.id / 6);
        expect(target.x).toBeGreaterThan((column / 6) * 100);
        expect(target.x).toBeLessThan(((column + 1) / 6) * 100);
        expect(target.y).toBeGreaterThan((row / 5) * 100);
        expect(target.y).toBeLessThan(((row + 1) / 5) * 100);
      }
    }
  });

  it("sums up hits, misses and the median time by size", () => {
    const rows = Task.summary([
      { size: 16, hit: true, ms: 2000 },
      { size: 16, hit: false, ms: 3000 },
      { size: 16, hit: true, ms: 1000 },
      { size: 64, hit: true, ms: 800 }
    ]);
    expect(rows.find((r) => r.size === 16)).toEqual({
      size: 16,
      hits: 2,
      misses: 1,
      medianMs: 2000
    });
    expect(rows.find((r) => r.size === 64)).toEqual({
      size: 64,
      hits: 1,
      misses: 0,
      medianMs: 800
    });
    expect(rows.find((r) => r.size === 32)).toEqual({
      size: 32,
      hits: 0,
      misses: 0,
      medianMs: null
    });
  });

  it("reads the task number from the address, 1 by default", () => {
    expect(Task.taskNumber("?task=3")).toBe(3);
    expect(Task.taskNumber("")).toBe(1);
    expect(Task.taskNumber("?task=0")).toBe(1);
    expect(Task.taskNumber("?task=abc")).toBe(1);
    expect(Task.taskNumber("?task=2.5")).toBe(1);
  });
});
