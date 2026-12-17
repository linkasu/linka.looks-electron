import { describe, expect, it } from "vitest";
import { parseSamples } from "../src/control/helper";

describe("LabControl samples reply", () => {
  it("turns compact rows into samples, oldest first", () => {
    const parsed = parseSamples({
      id: 7,
      status: "tracking",
      gaze: [
        [41, 960.5, 540, 123456.7, 12.5],
        [42, 961, 541, 123467.8, 1.4]
      ],
      dropped: 0,
      head: true,
      headSamples: [[5, 12.3, -40.1, 600.2, 3.5, -10, null, 123450.1, 20]],
      headDropped: 2
    });
    expect(parsed.status).toBe("tracking");
    expect(parsed.gaze).toEqual([
      { sequence: 41, x: 960.5, y: 540, deviceMs: 123456.7, ageMs: 12.5 },
      { sequence: 42, x: 961, y: 541, deviceMs: 123467.8, ageMs: 1.4 }
    ]);
    expect(parsed.head).toEqual([
      {
        sequence: 5,
        x: 12.3,
        y: -40.1,
        z: 600.2,
        pitch: 3.5,
        yaw: -10,
        roll: null,
        deviceMs: 123450.1,
        ageMs: 20
      }
    ]);
    expect(parsed.headDropped).toBe(2);
  });

  it("tells the newest sequence numbers, so a restarted helper is noticed", () => {
    const parsed = parseSamples({ status: "tracking", gaze: [], last: 12, headLast: 3 });
    expect(parsed).toMatchObject({ last: 12, headLast: 3, dropped: 0 });
    expect(parseSamples({ status: "tracking" })).toMatchObject({ last: 0, headLast: 0 });
  });

  it("reports samples missed during a stall", () => {
    const parsed = parseSamples({ status: "tracking", gaze: [[300, 1, 2, 3, 4]], dropped: 180 });
    expect(parsed.dropped).toBe(180);
    expect(parsed.head).toBeNull(); // no head pose on this tracker
  });

  it("skips malformed rows and unknown statuses instead of failing", () => {
    const parsed = parseSamples({
      status: "weird",
      gaze: [[1, "x", 2, 3, 4], "junk", [2, 10, 20, null, 5]],
      head: true,
      headSamples: [[null, 1, 2, 3]]
    });
    expect(parsed.status).toBe("unavailable");
    expect(parsed.gaze).toEqual([{ sequence: 2, x: 10, y: 20, deviceMs: 0, ageMs: 5 }]);
    expect(parsed.head).toEqual([]);
  });
});
