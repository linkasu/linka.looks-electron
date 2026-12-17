// Tracker-independent gaze contract for computer control (ТЗ ФТ-14, ML-08).
// Every tracker adapter (Tobii first, then others) emits these samples, so the layers
// above it never know which device produced them.

export type GazeEye = "left" | "right" | "both";

export type GazeSample = {
  /** Monotonic timestamp in microseconds. */
  t_us: number;
  /** Screen position in physical pixels of the virtual desktop. */
  x_px: number;
  y_px: number;
  valid: boolean;
  eye?: GazeEye;
  head?: { x: number; y: number; z: number; yaw: number; pitch: number; roll: number };
  pupil?: { left?: number; right?: number };
};

export type TrackerProfile = {
  vendor: string;
  model: string;
  rateHz: number;
  latencyMs: number;
  hasHead: boolean;
  hasPupil: boolean;
};

export type StreamMeasurement = Pick<TrackerProfile, "rateHz"> & { invalidRatio: number };

/** Estimates sampling rate and invalid-sample ratio from the first seconds of a stream. */
export function measureStream(samples: readonly GazeSample[]): StreamMeasurement {
  if (samples.length < 2) return { rateHz: 0, invalidRatio: samples.length ? 1 : 0 };
  const intervals: number[] = [];
  for (let i = 1; i < samples.length; i++) {
    const dt = samples[i].t_us - samples[i - 1].t_us;
    if (dt > 0) intervals.push(dt);
  }
  intervals.sort((a, b) => a - b);
  const median = intervals.length ? intervals[Math.floor(intervals.length / 2)] : 0;
  const invalid = samples.filter((sample) => !sample.valid).length;
  return {
    rateHz: median > 0 ? Math.round(1e6 / median) : 0,
    invalidRatio: invalid / samples.length
  };
}
