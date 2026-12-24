import { EventEmitter } from "node:events";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DarwinBubbleTracker } from "../../bubble/darwinTracker";

const mocks = vi.hoisted(() => ({
  options: vi.fn(),
  source: undefined as
    | (EventEmitter & {
        getStatus: ReturnType<typeof vi.fn>;
        setScreenRect: ReturnType<typeof vi.fn>;
        setScaleFactor: ReturnType<typeof vi.fn>;
        destroy: ReturnType<typeof vi.fn>;
      })
    | undefined,
  display: { bounds: { x: -1200, y: 30, width: 1200, height: 800 }, scaleFactor: 2 }
}));
vi.mock("electron", () => ({
  screen: { getPrimaryDisplay: () => mocks.display }
}));
vi.mock("node:perf_hooks", () => ({ performance: { now: () => Date.now() } }));
vi.mock("@linkasu/tobii-electron/main", async () => {
  const { EventEmitter } = await import("node:events");
  return {
    TobiiFreeTrackerProcess: class extends EventEmitter {
      constructor(options: unknown) {
        super();
        mocks.options(options);
        mocks.source = this;
      }
      getStatus = vi.fn(() => ({ state: "tracking" }));
      setScreenRect = vi.fn();
      setScaleFactor = vi.fn();
      destroy = vi.fn();
    }
  };
});

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-24T12:00:00Z"));
  vi.clearAllMocks();
  mocks.display = { bounds: { x: -1200, y: 30, width: 1200, height: 800 }, scaleFactor: 2 };
});
afterEach(() => vi.useRealTimers());

describe("Darwin Bubble shared tracker", () => {
  it("observes the card service and calibration without taking ownership", async () => {
    const tracker = new DarwinBubbleTracker("/profile");
    expect(mocks.options).toHaveBeenCalledWith({
      socketName: "su.linka.looks.tobiifree",
      calibrationDirectory: "/profile",
      observeOnly: true
    });
    expect(mocks.source!.setScaleFactor).toHaveBeenCalledWith(1);
    expect(mocks.source!.setScreenRect).toHaveBeenCalledWith(-1200, 30, 1200, 800);
    mocks.source!.emit("gaze", { x: -600, y: 430, valid: true, timestamp: Date.now() - 50 });
    const first = await tracker.request("getLatest");
    expect(first.status).toBe("tracking");
    expect(first.sample).toMatchObject({ x: -600, y: 430, ageMs: 50 });
    expect(first.bounds).toEqual({ left: -1200, top: 30, width: 1200, height: 800 });
    expect((await tracker.request("getLatest")).sample!.sequence).toBe(first.sample!.sequence);
    await tracker.stop();
    await tracker.stop();
    expect(mocks.source!.destroy).toHaveBeenCalledTimes(1);
    expect((await tracker.request("getLatest")).status).toBe("not-requested");
  });

  it("does not make buffered frames fresh and rejects invalid or future samples", async () => {
    const tracker = new DarwinBubbleTracker("/profile");
    for (const point of [
      { x: -600, y: 430, valid: true, timestamp: Date.now() - 300 },
      { x: -600, y: 430, valid: true, timestamp: Date.now() + 1 },
      { x: Infinity, y: 430, valid: true, timestamp: Date.now() },
      { x: -600, y: 430, valid: false, timestamp: Date.now() },
      { x: -600, y: 430, valid: true, timestamp: undefined }
    ]) {
      mocks.source!.emit("gaze", point);
      expect((await tracker.request("getLatest")).sample).toBeNull();
    }
    mocks.source!.emit("gaze", { x: -600, y: 430, valid: true, timestamp: Date.now() });
    expect((await tracker.request("getLatest")).sample).not.toBeNull();
    await vi.advanceTimersByTimeAsync(300);
    expect((await tracker.request("getLatest")).status).toBe("stale");
    await tracker.stop();
  });

  it("clears gaze on reconnect and geometry changes until a new mapped sample arrives", async () => {
    const tracker = new DarwinBubbleTracker("/profile");
    mocks.source!.emit("gaze", { x: -600, y: 430, valid: true, timestamp: Date.now() });
    mocks.source!.emit("status", { state: "reconnecting" });
    expect((await tracker.request("getLatest")).sample).toBeNull();
    mocks.source!.emit("gaze", { x: -600, y: 430, valid: true, timestamp: Date.now() });
    mocks.display.bounds = { x: 0, y: 0, width: 1000, height: 700 };
    expect((await tracker.request("getLatest")).sample).toBeNull();
    expect(mocks.source!.setScreenRect).toHaveBeenLastCalledWith(0, 0, 1000, 700);
    mocks.source!.emit("gaze", { x: 500, y: 350, valid: true, timestamp: Date.now() });
    expect((await tracker.request("getLatest")).sample).toMatchObject({ x: 500, y: 350 });
    await tracker.stop();
  });
});
