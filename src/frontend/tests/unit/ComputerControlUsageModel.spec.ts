import { describe, expect, it } from "vitest";
import {
  evaluateUsage,
  UsageModel,
  USAGE_SNAPSHOT_SCHEMA
} from "@/common/computerControl/usageModel";

const MINUTE = 60 * 1000;
const DAY = 24 * 60 * MINUTE;
const sum = (values: number[]) => values.reduce((a, b) => a + b, 0);

describe("Computer control usage model", () => {
  it("guesses uniformly with no habits and always returns a distribution", () => {
    const model = new UsageModel();
    const p = model.predict(["a", "b", "c", "d"], "app", 0);
    expect(p).toEqual([0.25, 0.25, 0.25, 0.25]);
    expect(model.predict([], "app", 0)).toEqual([]);
    const duplicated = model.predict(["a", "a", "b"], "app", 0);
    expect(sum(duplicated)).toBeCloseTo(1, 10);
  });

  it("ranks the targets a person uses most in this app first", () => {
    const model = new UsageModel();
    let t = 0;
    for (let i = 0; i < 6; i++) model.observe("send", "telegram", (t += 10 * MINUTE));
    model.observe("attach", "telegram", (t += 10 * MINUTE));
    for (let i = 0; i < 10; i++) model.observe("reply", "outlook", (t += 10 * MINUTE));
    const p = model.predict(["attach", "send", "emoji", "reply"], "telegram", t + 10 * MINUTE);
    expect(sum(p)).toBeCloseTo(1, 10);
    expect(p[1]).toBeGreaterThan(p[0]);
    expect(p[0]).toBeGreaterThan(p[2]);
    // A never-used target keeps a non-zero chance: habits reorder, never forbid.
    expect(p[2]).toBeGreaterThan(0);
    expect(model.frequent("telegram", t)[0].key).toBe("send");
  });

  it("predicts the next step of a routine from the previous click", () => {
    const model = new UsageModel();
    for (let day = 0; day < 5; day++) {
      let t = day * DAY;
      model.observe("chat", "telegram", (t += 1000));
      model.observe("input", "telegram", (t += 3000));
      model.observe("send", "telegram", (t += 20000));
      for (let i = 0; i < 3; i++) model.observe("scroll", "telegram", (t += 5000));
    }
    const t = 6 * DAY;
    model.observe("chat", "telegram", t);
    const p = model.predict(["scroll", "input", "send"], "telegram", t + 2000);
    expect(p[1]).toBeGreaterThan(p[0]);
    // After a long pause the routine context no longer applies.
    const later = model.predict(["scroll", "input", "send"], "telegram", t + 30 * MINUTE);
    expect(later[0]).toBeGreaterThan(later[1]);
  });

  it("lets old habits fade in favour of recent ones", () => {
    const model = new UsageModel({ halfLifeMs: 7 * DAY });
    for (let i = 0; i < 8; i++) model.observe("old", "word", i * MINUTE);
    for (let i = 0; i < 3; i++) model.observe("new", "word", 60 * DAY + i * MINUTE);
    const p = model.predict(["old", "new"], "word", 60 * DAY + 10 * MINUTE);
    expect(p[1]).toBeGreaterThan(p[0]);
  });

  it("forgets a cancelled false click", () => {
    const model = new UsageModel();
    model.observe("ok", "app", 0);
    model.observe("delete", "app", 3 * MINUTE);
    model.retract("delete", "app", 3 * MINUTE + 1000);
    const p = model.predict(["ok", "delete"], "app", 4 * MINUTE);
    expect(p[0]).toBeGreaterThan(p[1]);
  });

  it("restores snapshots and refuses malformed or hostile ones", () => {
    const model = new UsageModel();
    model.observe("a", "app", 0);
    model.observe("b", "app", 1000);
    const restored = UsageModel.fromJSON(JSON.parse(JSON.stringify(model)));
    expect(restored.predict(["a", "b", "c"], "app", 2000)).toEqual(
      model.predict(["a", "b", "c"], "app", 2000)
    );
    for (const value of [
      null,
      "x",
      { schema: 2 },
      {
        schema: USAGE_SNAPSHOT_SCHEMA,
        global: { a: { w: -1, t: 0 } },
        byApp: {},
        transitions: {},
        last: null
      },
      JSON.parse(
        `{"schema":${USAGE_SNAPSHOT_SCHEMA},"global":{"__proto__":{"w":1,"t":0}},"byApp":{},"transitions":{},"last":null}`
      )
    ]) {
      expect(UsageModel.fromJSON(value).predict(["a", "b"], "app", 0)).toEqual([0.5, 0.5]);
    }
    const guarded = new UsageModel();
    guarded.observe("__proto__", "app", 0);
    guarded.observe("constructor", "constructor", 0);
    expect(({} as Record<string, unknown>).w).toBeUndefined();
    expect(guarded.predict(["constructor", "x"], "constructor", 0)[0]).toBeGreaterThan(0.5);
  });

  it("keeps the profile small", () => {
    const model = new UsageModel({ maxGlobal: 5, maxPerApp: 3, maxApps: 2 });
    for (let i = 0; i < 50; i++) model.observe(`k${i}`, `app${i % 4}`, i * 1000);
    model.prune(50 * 1000);
    const snapshot = model.toJSON();
    expect(Object.keys(snapshot.global)).toHaveLength(5);
    expect(Object.keys(snapshot.byApp)).toHaveLength(2);
    expect(Object.values(snapshot.byApp).every((table) => Object.keys(table).length <= 3)).toBe(
      true
    );
  });

  it("beats a uniform guess on a replayed routine", () => {
    const events: { key: string; app: string; atMs: number; candidates: string[] }[] = [];
    const screen = ["chat", "input", "send", "emoji", "attach", "search", "menu", "scroll"];
    for (let day = 0; day < 10; day++) {
      let t = day * DAY;
      for (const key of ["chat", "input", "send", "scroll", "chat", "input", "send"])
        events.push({ key, app: "telegram", atMs: (t += 4000), candidates: screen });
    }
    const result = evaluateUsage(events);
    expect(result.events).toBe(events.length);
    expect(result.logLoss).toBeLessThan(result.uniformLogLoss * 0.6);
    expect(result.top1).toBeGreaterThan(0.6);
    expect(result.top3).toBeGreaterThan(result.top1 - 1e-9);
  });
});
