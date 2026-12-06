// Client of lab/native/LabControl (JSON-lines over stdio, many requests in flight by id).
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";

export type HelperSample = { x: number; y: number; sequence: number; ageMs: number };
export type HelperGaze = {
  status: "connecting" | "tracking" | "stale" | "unavailable";
  sample: HelperSample | null;
};
/** A gaze sample from the helper's 2 s buffer (physical pixels). */
export type GazeSample = {
  sequence: number;
  x: number;
  y: number;
  /** Tracker clock, ms. */
  deviceMs: number;
  /** How old the sample was when the helper answered. */
  ageMs: number;
};
/** Head pose: millimetres from the tracker and degrees; null where the tracker gives no value. */
export type HeadSample = {
  sequence: number;
  x: number | null;
  y: number | null;
  z: number | null;
  pitch: number | null;
  yaw: number | null;
  roll: number | null;
  deviceMs: number;
  ageMs: number;
};
export type HelperSamples = {
  status: HelperGaze["status"];
  gaze: GazeSample[];
  /** Samples after the asked number that already left the buffer (the session stalled). */
  dropped: number;
  /** Newest sequence numbers in the helper; smaller than asked — the helper started anew. */
  last: number;
  headLast: number;
  /** null: the tracker gives no head pose (so far). */
  head: HeadSample[] | null;
  headDropped: number;
};

export type HelperElement = {
  id: string;
  left: number;
  top: number;
  width: number;
  height: number;
  kind: string;
  name: string;
  automationId: string;
  className: string;
  processName: string;
};

export type HelperFocus = {
  id: string;
  processId: number;
  editable: boolean;
  password: boolean;
  controlType: string;
  left: number;
  top: number;
  width: number;
  height: number;
};

type Pending = {
  resolve: (value: Record<string, unknown>) => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout;
};

export class LabControlHelper {
  private readonly child: ChildProcessWithoutNullStreams;
  private readonly pending = new Map<number, Pending>();
  private id = 0;
  private closed = false;

  constructor(executable: string, onExit: (reason: string) => void) {
    this.child = spawn(executable, [], { windowsHide: true, stdio: "pipe" });
    this.child.on("error", () => this.close("HELPER_START_FAILED", onExit));
    this.child.stdin.on("error", () => this.close("HELPER_PIPE_ERROR", onExit));
    this.child.stderr.resume();
    this.child.stdout.setEncoding("utf8");
    let buffer = "";
    this.child.stdout.on("data", (chunk: string) => {
      buffer += chunk;
      let end: number;
      while ((end = buffer.indexOf("\n")) !== -1) {
        const line = buffer.slice(0, end);
        buffer = buffer.slice(end + 1);
        let message: Record<string, unknown>;
        try {
          message = JSON.parse(line);
        } catch {
          continue;
        }
        if (message.error === "ALREADY_RUNNING") {
          this.close("HELPER_ALREADY_RUNNING", onExit);
          return;
        }
        const request = this.pending.get(Number(message.id));
        if (!request) continue;
        this.pending.delete(Number(message.id));
        clearTimeout(request.timer);
        if (typeof message.error === "string") request.reject(new Error(message.error));
        else request.resolve(message);
      }
      if (buffer.length > 1 << 20) buffer = "";
    });
    this.child.once("close", () => this.close("HELPER_STOPPED", onExit));
  }

  hello(): Promise<{ monitor: { left: number; top: number; width: number; height: number } }> {
    return this.request({ type: "hello" }, 5000) as never;
  }

  async gaze(): Promise<HelperGaze> {
    const reply = await this.request({ type: "gaze" }, 1000);
    return {
      status: reply.status as HelperGaze["status"],
      sample: (reply.sample as HelperSample) ?? null
    };
  }

  /** Every sample newer than the given sequence numbers (0 — whatever is buffered now). */
  async samples(after: number, headAfter: number): Promise<HelperSamples> {
    return parseSamples(await this.request({ type: "samples", after, headAfter }, 1000));
  }

  async near(x: number, y: number, radius: number, excludePid: number): Promise<HelperElement[]> {
    const reply = await this.request(
      { type: "near", x: Math.round(x), y: Math.round(y), radius: Math.round(radius), excludePid },
      3000
    );
    return Array.isArray(reply.elements) ? (reply.elements as HelperElement[]) : [];
  }

  async click(x: number, y: number, button: "left" | "right", count: 1 | 2): Promise<void> {
    await this.request({ type: "click", x: Math.round(x), y: Math.round(y), button, count }, 2000);
  }

  async focus(excludePid: number): Promise<HelperFocus | null> {
    const reply = await this.request({ type: "focus", excludePid }, 1500);
    return (reply.focus as HelperFocus) ?? null;
  }

  async type(text: string): Promise<void> {
    await this.request({ type: "type", text }, 2000);
  }

  async key(name: string): Promise<void> {
    await this.request({ type: "key", name }, 2000);
  }

  async down(x: number, y: number): Promise<void> {
    await this.request({ type: "down", x: Math.round(x), y: Math.round(y) }, 2000);
  }

  async up(x: number, y: number): Promise<void> {
    await this.request({ type: "up", x: Math.round(x), y: Math.round(y) }, 2000);
  }

  async drag(from: { x: number; y: number }, to: { x: number; y: number }): Promise<void> {
    await this.request(
      {
        type: "drag",
        x: Math.round(from.x),
        y: Math.round(from.y),
        toX: Math.round(to.x),
        toY: Math.round(to.y)
      },
      5000
    );
  }

  async scroll(x: number, y: number, notches: number): Promise<void> {
    await this.request({ type: "scroll", x: Math.round(x), y: Math.round(y), notches }, 2000);
  }

  stop(): void {
    if (this.closed) return;
    try {
      this.child.stdin.end(JSON.stringify({ id: ++this.id, type: "shutdown" }) + "\n");
    } catch {
      /* already gone */
    }
    setTimeout(() => {
      if (!this.closed) this.child.kill();
    }, 2000);
  }

  private request(
    body: Record<string, unknown>,
    timeoutMs: number
  ): Promise<Record<string, unknown>> {
    if (this.closed) return Promise.reject(new Error("HELPER_STOPPED"));
    const id = ++this.id;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error("HELPER_TIMEOUT"));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      this.child.stdin.write(JSON.stringify({ id, ...body }) + "\n");
    });
  }

  private close(reason: string, onExit: (reason: string) => void): void {
    if (this.closed) return;
    this.closed = true;
    for (const request of this.pending.values()) {
      clearTimeout(request.timer);
      request.reject(new Error(reason));
    }
    this.pending.clear();
    onExit(reason);
  }
}

const STATUSES: HelperGaze["status"][] = ["connecting", "tracking", "stale", "unavailable"];
const num = (value: unknown): number | null =>
  typeof value === "number" && Number.isFinite(value) ? value : null;

/** Reply of "samples" → typed samples; anything malformed is skipped, never thrown. */
export function parseSamples(reply: Record<string, unknown>): HelperSamples {
  const status = STATUSES.includes(reply.status as HelperGaze["status"])
    ? (reply.status as HelperGaze["status"])
    : "unavailable";
  const rows = (value: unknown): unknown[][] =>
    Array.isArray(value) ? value.filter((row): row is unknown[] => Array.isArray(row)) : [];
  const gaze: GazeSample[] = [];
  for (const row of rows(reply.gaze)) {
    const [sequence, x, y, deviceMs, ageMs] = row.map(num);
    if (sequence === null || x === null || y === null || ageMs === null) continue;
    gaze.push({ sequence, x, y, deviceMs: deviceMs ?? 0, ageMs });
  }
  let head: HeadSample[] | null = null;
  if (reply.head === true) {
    head = [];
    for (const row of rows(reply.headSamples)) {
      const [sequence, x, y, z, pitch, yaw, roll, deviceMs, ageMs] = row.map(num);
      if (sequence === null || ageMs === null) continue;
      head.push({ sequence, x, y, z, pitch, yaw, roll, deviceMs: deviceMs ?? 0, ageMs });
    }
  }
  return {
    status,
    gaze,
    dropped: num(reply.dropped) ?? 0,
    last: num(reply.last) ?? 0,
    headLast: num(reply.headLast) ?? 0,
    head,
    headDropped: num(reply.headDropped) ?? 0
  };
}
