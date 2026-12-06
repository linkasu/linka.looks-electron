// One Euro filter (Casiez et al., 2012): smooth when the gaze is still, responsive when it moves.
// Removes tracker jitter on fixations without adding lag to saccades.

type Point = { x: number; y: number };

class LowPass {
  value: number | null = null;
  filter(x: number, alpha: number): number {
    this.value = this.value === null ? x : alpha * x + (1 - alpha) * this.value;
    return this.value;
  }
  last(): number | null {
    return this.value;
  }
  reset(): void {
    this.value = null;
  }
}

const alpha = (cutoffHz: number, dtSeconds: number) => {
  const tau = 1 / (2 * Math.PI * cutoffHz);
  return 1 / (1 + tau / dtSeconds);
};

class OneEuro1D {
  readonly x = new LowPass();
  readonly dx = new LowPass();
  constructor(
    private readonly minCutoff: number,
    private readonly beta: number,
    private readonly derivativeCutoff = 1
  ) {}
  filter(value: number, dt: number): number {
    const previous = this.x.last();
    const derivative = previous === null ? 0 : (value - previous) / dt;
    const smoothedDerivative = this.dx.filter(derivative, alpha(this.derivativeCutoff, dt));
    const cutoff = this.minCutoff + this.beta * Math.abs(smoothedDerivative);
    return this.x.filter(value, alpha(cutoff, dt));
  }
  reset(): void {
    this.x.reset();
    this.dx.reset();
  }
}

export class GazeFilter {
  private readonly x: OneEuro1D;
  private readonly y: OneEuro1D;
  private lastAt: number | null = null;

  /** minCutoff in Hz, beta per pixel/second; defaults suit 30–120 Hz consumer trackers. */
  constructor(minCutoff = 1.0, beta = 0.007) {
    this.x = new OneEuro1D(minCutoff, beta);
    this.y = new OneEuro1D(minCutoff, beta);
  }

  filter(point: Point, nowMs: number): Point {
    const dt =
      this.lastAt === null ? 1 / 60 : Math.min(0.2, Math.max(0.001, (nowMs - this.lastAt) / 1000));
    this.lastAt = nowMs;
    return { x: this.x.filter(point.x, dt), y: this.y.filter(point.y, dt) };
  }

  reset(): void {
    this.x.reset();
    this.y.reset();
    this.lastAt = null;
  }

  /** Internal state, so a recording started mid-session replays exactly. */
  snapshot(): FilterSnapshot {
    return {
      lastAt: this.lastAt,
      x: [this.x.x.value, this.x.dx.value],
      y: [this.y.x.value, this.y.dx.value]
    };
  }

  restore(state: FilterSnapshot): void {
    this.lastAt = state.lastAt;
    [this.x.x.value, this.x.dx.value] = state.x;
    [this.y.x.value, this.y.dx.value] = state.y;
  }
}

export type FilterSnapshot = {
  lastAt: number | null;
  /** Smoothed value and smoothed derivative per axis. */
  x: [number | null, number | null];
  y: [number | null, number | null];
};
