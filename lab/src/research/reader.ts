// Reads a research recording (format.ts) for replay. Line by line, so hours of recording fit in
// memory: raw gaze and head samples are folded into statistics as they are read, everything the
// replay needs (steps, candidates, actions, marks) is kept. A line cut off by a crash, or any other
// unreadable line, is skipped and counted, never fatal.

import { createReadStream } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { createInterface } from "node:readline";
import {
  EVENTS_FILE,
  FORMAT_VERSION,
  META_FILE,
  type RecordEvent,
  type RecordingMeta
} from "./format";

export type SampleStats = {
  /** Tracker gaze samples and how many were missing by sequence number (plus reported drops). */
  gaze: number;
  gazeGaps: number;
  head: number;
  mouse: number;
  firstT: number | null;
  lastT: number | null;
};

/** Everything but the raw samples, in file order. */
export type ReplayEvent = Exclude<RecordEvent, { k: "gaze" } | { k: "head" }>;

export type Recording = {
  meta: RecordingMeta;
  events: ReplayEvent[];
  samples: SampleStats;
  /** Lines that could not be read (a cut-off last line after a crash, for example). */
  skippedLines: number;
};

export class RecordingError extends Error {}

export async function readRecording(folder: string): Promise<Recording> {
  let metaText: string;
  try {
    metaText = await readFile(join(folder, META_FILE), "utf8");
  } catch {
    throw new RecordingError(`Нет файла ${META_FILE} в папке ${folder}`);
  }
  const reader = new RecordingReader(parseMeta(metaText));
  const lines = createInterface({
    input: createReadStream(join(folder, EVENTS_FILE), { encoding: "utf8" }),
    crlfDelay: Infinity
  });
  try {
    for await (const line of lines) reader.line(line);
  } catch {
    throw new RecordingError(`Не удалось прочитать ${EVENTS_FILE} в папке ${folder}`);
  }
  return reader.result();
}

/** The same from text, for tests and small files. */
export function parseRecording(metaText: string, eventsText: string): Recording {
  const reader = new RecordingReader(parseMeta(metaText));
  for (const line of eventsText.split("\n")) reader.line(line);
  return reader.result();
}

function parseMeta(text: string): RecordingMeta {
  let meta: RecordingMeta;
  try {
    meta = JSON.parse(text);
  } catch {
    throw new RecordingError(`${META_FILE} повреждён`);
  }
  if (meta?.format !== FORMAT_VERSION)
    throw new RecordingError(
      `Запись в формате ${String(meta?.format)}, проигрывание понимает только формат ${FORMAT_VERSION}`
    );
  return meta;
}

class RecordingReader {
  private readonly events: ReplayEvent[] = [];
  private readonly samples: SampleStats = {
    gaze: 0,
    gazeGaps: 0,
    head: 0,
    mouse: 0,
    firstT: null,
    lastT: null
  };
  private skipped = 0;
  private lastSequence: number | null = null;

  constructor(private readonly meta: RecordingMeta) {}

  line(text: string): void {
    const line = text.trim();
    if (!line) return;
    let event: RecordEvent;
    try {
      event = JSON.parse(line);
    } catch {
      this.skipped++;
      return;
    }
    if (!event || typeof event !== "object" || typeof event.t !== "number" || !event.k) {
      this.skipped++;
      return;
    }
    const stats = this.samples;
    stats.firstT ??= event.t;
    stats.lastT = event.t;
    if (event.k === "gaze") {
      if (event.src === "mouse") stats.mouse++;
      else {
        stats.gaze++;
        if (this.lastSequence !== null && event.n > this.lastSequence + 1)
          stats.gazeGaps += event.n - this.lastSequence - 1;
        this.lastSequence = Math.max(this.lastSequence ?? event.n, event.n);
      }
      return;
    }
    if (event.k === "head") {
      stats.head++;
      return;
    }
    this.events.push(event);
  }

  result(): Recording {
    return {
      meta: this.meta,
      events: this.events,
      samples: this.samples,
      skippedLines: this.skipped
    };
  }
}
