// Adaptive dwell (pattern P3, ТЗ ML-03): instead of a fixed "look 1 s = click", the time
// depends on how sure the magnet is and how dangerous the target is. Habits shorten the wait
// only indirectly, through the magnet confidence, and dangerous targets never go below base.

import type { Danger } from "./target";

export type DwellOptions = {
  baseMs: number;
  minMs: number;
  maxMs: number;
};

export const DEFAULT_DWELL_OPTIONS: DwellOptions = { baseMs: 1000, minMs: 450, maxMs: 3000 };

const DANGER_FACTOR: Record<Danger, number> = { safe: 1, caution: 1.5, danger: 2.5 };

export function adaptiveDwellMs(
  confidence: number,
  danger: Danger,
  options: Partial<DwellOptions> = {}
): number {
  const { baseMs, minMs, maxMs } = { ...DEFAULT_DWELL_OPTIONS, ...options };
  const sure = Math.min(1, Math.max(0, Number.isFinite(confidence) ? confidence : 0));
  // confidence 1 → half of base, 0.5 → base, 0 → one and a half of base.
  const byConfidence = baseMs * (1.5 - sure);
  const floor = danger === "safe" ? minMs : baseMs;
  const value = Math.max(floor, byConfidence * DANGER_FACTOR[danger]);
  return Math.round(Math.min(maxMs, value));
}
