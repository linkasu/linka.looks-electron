// Writes a research recording in the background (ТЗ ФТ-12, НТ-02): the session only appends lines
// to memory on its 16 ms tick; a timer hands them to the file every 250 ms. A disk that fails or
// cannot keep up stops the recording with a reason — never the computer control.

import { randomBytes } from "node:crypto";
import { createWriteStream } from "node:fs";
import { mkdir, rename, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import type { Writable } from "node:stream";
import {
  EVENTS_FILE,
  FORMAT_VERSION,
  META_FILE,
  sessionFolderName,
  type EventKind,
  type RecordEvent,
  type RecordingMeta,
  type StopReason
} from "./format";

export const FLUSH_MS = 250;
export const MAX_BUFFER_BYTES = 8 * 1024 * 1024;

/** Where recordings go: LINKA_LAB_RECORDINGS, otherwise Documents\LINKa Лаборатория\Записи сессий. */
export function recordingsBase(env: Record<string, string | undefined>, documents: string): string {
  const fromEnv = env.LINKA_LAB_RECORDINGS?.trim();
  return fromEnv ? resolve(fromEnv) : join(documents, "LINKa Лаборатория", "Записи сессий");
}

export type RecordingStart = Omit<
  RecordingMeta,
  "format" | "startedAt" | "endedAt" | "head" | "counts" | "droppedSamples" | "stopped"
>;

export type RecorderOptions = {
  base: string;
  meta: RecordingStart;
  /** Called once when the recording ends: null — stopped on request, otherwise why it failed. */
  onStopped?: (reason: StopReason | null) => void;
  flushMs?: number;
  maxBufferBytes?: number;
  /** For tests: the clock and the file stream. */
  now?: () => Date;
  createStream?: (path: string) => Writable;
};

export class SessionRecorder {
  private lines: string[] = [];
  private bytes = 0;
  private running = true;
  private failed: StopReason | null = null;
  private readonly counts: Partial<Record<EventKind, number>> = {};
  private dropped = 0;
  private head = false;
  private readonly timer: NodeJS.Timeout;
  private readonly maxBytes: number;
  private finished: Promise<void> | null = null;

  private constructor(
    readonly folder: string,
    private readonly meta: RecordingMeta,
    private readonly stream: Writable,
    private readonly options: RecorderOptions
  ) {
    this.maxBytes = options.maxBufferBytes ?? MAX_BUFFER_BYTES;
    stream.on("error", () => this.fail("disk-error"));
    this.timer = setInterval(() => this.flush(), options.flushMs ?? FLUSH_MS);
    this.timer.unref?.();
  }

  /** Creates the session folder, `meta.json` and `session.jsonl`; throws if the disk refuses. */
  static async start(options: RecorderOptions): Promise<SessionRecorder> {
    const now = options.now?.() ?? new Date();
    await mkdir(options.base, { recursive: true });
    const folder = join(
      options.base,
      sessionFolderName(now, randomBytes(6).toString("hex").slice(0, 6))
    );
    await mkdir(folder); // a fresh folder: never append to an older session
    const meta: RecordingMeta = {
      format: FORMAT_VERSION,
      ...options.meta,
      startedAt: now.toISOString(),
      endedAt: null,
      head: false,
      counts: {},
      droppedSamples: 0,
      stopped: null
    };
    await writeMeta(folder, meta);
    const path = join(folder, EVENTS_FILE);
    const stream = options.createStream?.(path) ?? (await openStream(path));
    return new SessionRecorder(folder, meta, stream, options);
  }

  get active(): boolean {
    return this.running;
  }

  /** Why the recording stopped by itself, if it did. */
  get failure(): StopReason | null {
    return this.failed;
  }

  write(event: RecordEvent): void {
    if (!this.running) return;
    const line = JSON.stringify(event);
    this.lines.push(line);
    this.bytes += line.length + 1;
    this.counts[event.k] = (this.counts[event.k] ?? 0) + 1;
    if (this.bytes > this.maxBytes) this.fail("too-slow");
  }

  /** The tracker gave a head pose at least once. */
  sawHead(): void {
    this.head = true;
  }

  addDropped(samples: number): void {
    if (samples > 0) this.dropped += samples;
  }

  /** Writes what is left, closes the file and completes `meta.json`. */
  stop(): Promise<void> {
    if (!this.running) return this.finished ?? Promise.resolve();
    this.running = false;
    clearInterval(this.timer);
    this.flushNow();
    this.finished = new Promise<void>((done) => {
      this.stream.end(() => done());
      this.stream.once("error", () => done());
    })
      .then(() => this.writeFinalMeta())
      .then(() => this.options.onStopped?.(this.failed));
    return this.finished;
  }

  private flush(): void {
    if (this.running) this.flushNow();
  }

  private flushNow(): void {
    if (!this.lines.length) return;
    const chunk = this.lines.join("\n") + "\n";
    this.lines = [];
    this.bytes = 0;
    this.stream.write(chunk);
    // The disk does not keep up: stop instead of growing memory.
    if (this.stream.writableLength > this.maxBytes) this.fail("too-slow");
  }

  private fail(reason: StopReason): void {
    if (this.failed) return;
    if (!this.running && this.finished) {
      this.failed = reason; // failed while closing: stop() reports it
      return;
    }
    this.failed = reason;
    this.running = false;
    clearInterval(this.timer);
    this.lines = [];
    this.bytes = 0;
    this.stream.destroy();
    this.finished = this.writeFinalMeta().then(() => this.options.onStopped?.(reason));
  }

  private async writeFinalMeta(): Promise<void> {
    const meta: RecordingMeta = {
      ...this.meta,
      endedAt: (this.options.now?.() ?? new Date()).toISOString(),
      head: this.head,
      counts: { ...this.counts },
      droppedSamples: this.dropped,
      stopped: this.failed
    };
    await writeMeta(this.folder, meta).catch(() => undefined); // the disk may be the problem
  }
}

/** Replaces `meta.json` whole: a crash leaves the old or the new file, never half of one. */
async function writeMeta(folder: string, meta: RecordingMeta): Promise<void> {
  const target = join(folder, META_FILE);
  const temporary = `${target}.tmp`;
  await writeFile(temporary, JSON.stringify(meta, null, 2) + "\n", "utf8");
  await rename(temporary, target);
}

function openStream(path: string): Promise<Writable> {
  return new Promise((done, reject) => {
    const stream = createWriteStream(path, { flags: "wx", encoding: "utf8" });
    stream.once("open", () => done(stream));
    stream.once("error", reject);
  });
}
