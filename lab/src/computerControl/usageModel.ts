// Habit model for computer control: which targets a person uses most and which one they
// will most likely press next. It is an online, interpolated (Witten–Bell) back-off model
// over three contexts with time decay ("frecency"):
//
//   P(next | previous target)  →  P(next | current app)  →  P(next overall)  →  uniform
//
// Probabilities are always normalized over the targets that are visible right now, so a
// habit can only reorder what is on the screen, never invent a target. The result feeds the
// magnet prior and adaptive dwell; it never clicks anything by itself.

type Counter = { w: number; t: number };
type Table = Record<string, Counter>;

export type UsageModelOptions = {
  /** Weight of an old click halves after this time. */
  halfLifeMs: number;
  /** Clicks further apart than this are not treated as a sequence. */
  sequenceGapMs: number;
  maxGlobal: number;
  maxPerApp: number;
  maxApps: number;
  maxPerTransition: number;
  maxTransitions: number;
};

export const DEFAULT_USAGE_OPTIONS: UsageModelOptions = {
  halfLifeMs: 14 * 24 * 3600 * 1000,
  sequenceGapMs: 2 * 60 * 1000,
  maxGlobal: 2000,
  maxPerApp: 400,
  maxApps: 100,
  maxPerTransition: 40,
  maxTransitions: 2000
};

export const USAGE_SNAPSHOT_SCHEMA = 1;

export type UsageSnapshot = {
  schema: typeof USAGE_SNAPSHOT_SCHEMA;
  global: Table;
  byApp: Record<string, Table>;
  transitions: Record<string, Table>;
  last: { key: string; app: string; at: number } | null;
};

export type UsageEvaluation = {
  events: number;
  top1: number;
  top3: number;
  /** Mean natural-log loss of the true target. */
  logLoss: number;
  /** The same loss for guessing uniformly among candidates, for comparison. */
  uniformLogLoss: number;
};

const PROBABILITY_FLOOR = 1e-6;

export class UsageModel {
  private global: Table = {};
  private byApp: Record<string, Table> = {};
  private transitions: Record<string, Table> = {};
  private last: UsageSnapshot["last"] = null;
  private readonly options: UsageModelOptions;

  constructor(options: Partial<UsageModelOptions> = {}) {
    this.options = { ...DEFAULT_USAGE_OPTIONS, ...options };
  }

  /** Records a confirmed activation (not a mere look) of `key` inside app `app`. */
  observe(key: string, app: string, atMs: number): void {
    if (!usableKey(key) || !usableKey(app) || !Number.isFinite(atMs)) return;
    bump(this.global, key, atMs, this.options.halfLifeMs);
    bump((this.byApp[app] = own(this.byApp, app) ?? {}), key, atMs, this.options.halfLifeMs);
    const previous = this.sequencePrevious(atMs);
    if (previous && previous !== key) {
      bump(
        (this.transitions[previous] = own(this.transitions, previous) ?? {}),
        key,
        atMs,
        this.options.halfLifeMs
      );
    }
    this.last = { key, app, at: atMs };
  }

  /** Forgets the last activation, e.g. when the person cancels a false click (ТЗ ФТ-09). */
  retract(key: string, app: string, atMs: number): void {
    const remove = (table: Table | undefined) => {
      const counter = table && own(table, key);
      if (!counter) return;
      counter.w = Math.max(0, decayed(counter, atMs, this.options.halfLifeMs) - 1);
      counter.t = atMs;
    };
    remove(this.global);
    remove(own(this.byApp, app));
    if (this.last?.key === key) this.last = null;
  }

  /**
   * Probability of each candidate being the next activation, aligned with `candidates`.
   * Sums to 1 for a non-empty list.
   */
  predict(candidates: readonly string[], app: string | null, nowMs: number): number[] {
    if (!candidates.length) return [];
    const unique = [...new Set(candidates)];
    let probabilities = new Map(unique.map((key) => [key, 1 / unique.length]));
    probabilities = this.interpolate(probabilities, this.global, unique, nowMs);
    const appTable = app ? own(this.byApp, app) : undefined;
    if (appTable) probabilities = this.interpolate(probabilities, appTable, unique, nowMs);
    const previous = this.sequencePrevious(nowMs);
    const followers = previous ? own(this.transitions, previous) : undefined;
    if (followers) probabilities = this.interpolate(probabilities, followers, unique, nowMs);
    // Duplicate keys share their probability so the aligned array still sums to 1.
    const copies = new Map<string, number>();
    for (const key of candidates) copies.set(key, (copies.get(key) ?? 0) + 1);
    return candidates.map((key) => (probabilities.get(key) ?? 0) / (copies.get(key) ?? 1));
  }

  /** Targets of an app ordered by decayed use — for "frequent" shortcuts in the panel. */
  frequent(app: string | null, nowMs: number, limit = 10): { key: string; weight: number }[] {
    const table = app ? own(this.byApp, app) : this.global;
    if (!table) return [];
    return Object.entries(table)
      .map(([key, counter]) => ({ key, weight: decayed(counter, nowMs, this.options.halfLifeMs) }))
      .filter((item) => item.weight > 0.05)
      .sort((a, b) => b.weight - a.weight)
      .slice(0, limit);
  }

  /** Drops faded entries and caps table sizes so the profile stays small. */
  prune(nowMs: number): void {
    const { halfLifeMs } = this.options;
    this.global = pruneTable(this.global, nowMs, halfLifeMs, this.options.maxGlobal);
    this.byApp = pruneNested(
      this.byApp,
      nowMs,
      halfLifeMs,
      this.options.maxPerApp,
      this.options.maxApps
    );
    this.transitions = pruneNested(
      this.transitions,
      nowMs,
      halfLifeMs,
      this.options.maxPerTransition,
      this.options.maxTransitions
    );
  }

  toJSON(): UsageSnapshot {
    return {
      schema: USAGE_SNAPSHOT_SCHEMA,
      global: this.global,
      byApp: this.byApp,
      transitions: this.transitions,
      last: this.last
    };
  }

  /** Restores a snapshot; anything malformed yields an empty model rather than a crash. */
  static fromJSON(value: unknown, options: Partial<UsageModelOptions> = {}): UsageModel {
    const model = new UsageModel(options);
    if (!isSnapshot(value)) return model;
    model.global = value.global;
    model.byApp = value.byApp;
    model.transitions = value.transitions;
    model.last = value.last;
    return model;
  }

  private sequencePrevious(atMs: number): string | null {
    if (!this.last) return null;
    const gap = atMs - this.last.at;
    return gap >= 0 && gap <= this.options.sequenceGapMs ? this.last.key : null;
  }

  // Witten–Bell: trust a context in proportion to how much it has seen relative to how
  // many different targets followed it. Counts are restricted to visible candidates.
  private interpolate(
    lower: Map<string, number>,
    table: Table,
    candidates: readonly string[],
    nowMs: number
  ): Map<string, number> {
    let total = 0;
    let types = 0;
    const counts = new Map<string, number>();
    for (const key of candidates) {
      const counter = own(table, key);
      const weight = counter ? decayed(counter, nowMs, this.options.halfLifeMs) : 0;
      if (weight <= 0) continue;
      counts.set(key, weight);
      total += weight;
      types++;
    }
    if (total <= 0) return lower;
    const lambda = total / (total + types);
    const result = new Map<string, number>();
    for (const key of candidates) {
      result.set(
        key,
        (lambda * (counts.get(key) ?? 0)) / total + (1 - lambda) * (lower.get(key) ?? 0)
      );
    }
    return result;
  }
}

/**
 * Replays recorded sessions online (predict, then learn) and reports how well the model
 * guesses the next activation. Used for the research report and model comparison.
 */
export function evaluateUsage(
  events: readonly { key: string; app: string; atMs: number; candidates: readonly string[] }[],
  options: Partial<UsageModelOptions> = {}
): UsageEvaluation {
  const model = new UsageModel(options);
  let scored = 0;
  let top1 = 0;
  let top3 = 0;
  let loss = 0;
  let uniformLoss = 0;
  for (const event of events) {
    const index = event.candidates.indexOf(event.key);
    if (index >= 0) {
      const probabilities = model.predict(event.candidates, event.app, event.atMs);
      const own = probabilities[index];
      const better = probabilities.filter((p) => p > own).length;
      scored++;
      if (better === 0) top1++;
      if (better < 3) top3++;
      loss -= Math.log(Math.max(own, PROBABILITY_FLOOR));
      uniformLoss += Math.log(event.candidates.length);
    }
    model.observe(event.key, event.app, event.atMs);
  }
  return {
    events: scored,
    top1: scored ? top1 / scored : 0,
    top3: scored ? top3 / scored : 0,
    logLoss: scored ? loss / scored : 0,
    uniformLogLoss: scored ? uniformLoss / scored : 0
  };
}

function decayed(counter: Counter, nowMs: number, halfLifeMs: number): number {
  const age = Math.max(0, nowMs - counter.t);
  return counter.w * Math.pow(2, -age / halfLifeMs);
}

function own<T>(record: Record<string, T>, key: string): T | undefined {
  return Object.prototype.hasOwnProperty.call(record, key) ? record[key] : undefined;
}

function usableKey(key: unknown): key is string {
  return typeof key === "string" && key.length > 0 && key !== "__proto__";
}

function bump(table: Table, key: string, atMs: number, halfLifeMs: number): void {
  const counter = own(table, key);
  table[key] = { w: (counter ? decayed(counter, atMs, halfLifeMs) : 0) + 1, t: atMs };
}

function tableMass(table: Table, nowMs: number, halfLifeMs: number): number {
  return Object.values(table).reduce(
    (sum, counter) => sum + decayed(counter, nowMs, halfLifeMs),
    0
  );
}

function pruneTable(table: Table, nowMs: number, halfLifeMs: number, limit: number): Table {
  const kept = Object.entries(table)
    .map(([key, counter]) => [key, decayed(counter, nowMs, halfLifeMs)] as const)
    .filter(([, weight]) => weight >= 0.01)
    .sort((a, b) => b[1] - a[1])
    .slice(0, limit);
  return Object.fromEntries(kept.map(([key, weight]) => [key, { w: weight, t: nowMs }]));
}

function pruneNested(
  nested: Record<string, Table>,
  nowMs: number,
  halfLifeMs: number,
  perTable: number,
  tables: number
): Record<string, Table> {
  const kept = Object.entries(nested)
    .map(([key, table]) => [key, pruneTable(table, nowMs, halfLifeMs, perTable)] as const)
    .filter(([, table]) => Object.keys(table).length > 0)
    .sort((a, b) => tableMass(b[1], nowMs, halfLifeMs) - tableMass(a[1], nowMs, halfLifeMs))
    .slice(0, tables);
  return Object.fromEntries(kept);
}

function isCounter(value: unknown): value is Counter {
  const counter = value as Counter;
  return (
    !!counter &&
    typeof counter === "object" &&
    Number.isFinite(counter.w) &&
    counter.w >= 0 &&
    Number.isFinite(counter.t)
  );
}

function isTable(value: unknown): value is Table {
  return (
    !!value &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    !Object.prototype.hasOwnProperty.call(value, "__proto__") &&
    Object.values(value).every(isCounter)
  );
}

function isNested(value: unknown): value is Record<string, Table> {
  return (
    !!value &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    !Object.prototype.hasOwnProperty.call(value, "__proto__") &&
    Object.values(value).every(isTable)
  );
}

function isSnapshot(value: unknown): value is UsageSnapshot {
  const snapshot = value as UsageSnapshot;
  if (!snapshot || typeof snapshot !== "object" || snapshot.schema !== USAGE_SNAPSHOT_SCHEMA)
    return false;
  const last = snapshot.last;
  const lastValid =
    last === null ||
    (!!last &&
      typeof last.key === "string" &&
      typeof last.app === "string" &&
      Number.isFinite(last.at));
  return (
    lastValid &&
    isTable(snapshot.global) &&
    isNested(snapshot.byApp) &&
    isNested(snapshot.transitions)
  );
}
