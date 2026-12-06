import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Writable } from "node:stream";
import { afterEach, describe, expect, it } from "vitest";
import {
  EVENTS_FILE,
  META_FILE,
  TargetPrivacy,
  keyKindOf,
  sessionFolderName,
  type RecordEvent,
  type RecordingMeta
} from "../src/research/format";
import { recordingsBase, SessionRecorder, type RecordingStart } from "../src/research/recorder";
import type { ControlTarget } from "../src/control/engine";

const START: RecordingStart = {
  lab: "test",
  startT: 1000,
  monitor: { x: 0, y: 0, width: 1920, height: 1080, scaleFactor: 1 },
  sigmaPx: 32,
  selector: {
    sigmaPx: 32,
    screen: { x: 0, y: 0, width: 1920, height: 1080 },
    ringSectorPx: 84,
    style: "ring",
    ringLockBaseMs: 600,
    dwellBaseMs: 1000,
    ringSectorMs: 350,
    engine: {} as never
  },
  style: "ring",
  input: "tracker",
  tracker: "tracking"
};

const folders: string[] = [];
afterEach(async () => {
  await Promise.all(folders.splice(0).map((f) => rm(f, { recursive: true, force: true })));
});
async function base() {
  const folder = await mkdtemp(join(tmpdir(), "recordings-"));
  folders.push(folder);
  return folder;
}
const readMeta = async (folder: string) =>
  JSON.parse(await readFile(join(folder, META_FILE), "utf8")) as RecordingMeta;
const readEvents = async (folder: string) =>
  (await readFile(join(folder, EVENTS_FILE), "utf8"))
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as RecordEvent);

describe("Session recorder", () => {
  it("writes a session folder with meta.json and every event, then completes the meta", async () => {
    const root = await base();
    let stoppedWith: unknown = "never";
    const recorder = await SessionRecorder.start({
      base: root,
      meta: START,
      onStopped: (reason) => (stoppedWith = reason),
      now: () => new Date(2026, 11, 8, 14, 3, 22)
    });
    expect(recorder.folder.startsWith(join(root, "2026-12-08_14-03-22_"))).toBe(true);
    const early = await readMeta(recorder.folder);
    expect(early).toMatchObject({ format: 1, endedAt: null, sigmaPx: 32, style: "ring" });

    for (let i = 0; i < 500; i++)
      recorder.write({
        t: 1000 + i * 11,
        k: "gaze",
        src: "tracker",
        n: i + 1,
        x: i,
        y: 2 * i,
        d: i
      });
    recorder.write({ t: 7000, k: "mark", v: "error" });
    recorder.sawHead();
    recorder.addDropped(3);
    await recorder.stop();

    const events = await readEvents(recorder.folder);
    expect(events).toHaveLength(501);
    expect(events[0]).toEqual({ t: 1000, k: "gaze", src: "tracker", n: 1, x: 0, y: 0, d: 0 });
    expect(events.at(-1)).toEqual({ t: 7000, k: "mark", v: "error" });
    const meta = await readMeta(recorder.folder);
    expect(meta.counts).toEqual({ gaze: 500, mark: 1 });
    expect(meta).toMatchObject({ head: true, droppedSamples: 3, stopped: null });
    expect(meta.endedAt).not.toBeNull();
    expect(stoppedWith).toBeNull();
    expect(recorder.active).toBe(false);
    recorder.write({ t: 8000, k: "mark", v: "ok" }); // ignored after stop
    expect(await readEvents(recorder.folder)).toHaveLength(501);
  });

  it("stops with a reason when the disk fails, and the caller learns it", async () => {
    const root = await base();
    const reasons: unknown[] = [];
    const broken = new Writable({
      write(_chunk, _encoding, callback) {
        callback(new Error("ENOSPC"));
      }
    });
    const recorder = await SessionRecorder.start({
      base: root,
      meta: START,
      flushMs: 5,
      onStopped: (reason) => reasons.push(reason),
      createStream: () => broken
    });
    recorder.write({ t: 1, k: "mark", v: "ok" });
    await new Promise((done) => setTimeout(done, 50));
    expect(recorder.active).toBe(false);
    expect(recorder.failure).toBe("disk-error");
    await recorder.stop(); // safe to call after a failure
    expect(reasons).toEqual(["disk-error"]);
    expect((await readMeta(recorder.folder)).stopped).toBe("disk-error");
  });

  it("stops instead of growing memory when the disk cannot keep up", async () => {
    const root = await base();
    const stuck = new Writable({ write() {} }); // never finishes a write
    const recorder = await SessionRecorder.start({
      base: root,
      meta: START,
      maxBufferBytes: 10_000,
      createStream: () => stuck
    });
    for (let i = 0; i < 1000 && recorder.active; i++)
      recorder.write({ t: i, k: "gaze", src: "mouse", x: i, y: i });
    expect(recorder.failure).toBe("too-slow");
    await recorder.stop();
  });

  it("never writes typed characters or element names", () => {
    expect([..."привет"].map((text) => keyKindOf({ kind: "text", text }))).toEqual(
      Array(6).fill("letter")
    );
    expect(keyKindOf({ kind: "text", text: " " })).toBe("space");
    expect(keyKindOf({ kind: "text", text: "7" })).toBe("digit");
    expect(keyKindOf({ kind: "text", text: "," })).toBe("punct");
    expect(keyKindOf({ kind: "key", name: "backspace" })).toBe("backspace");
    expect(keyKindOf({ kind: "key", name: "left" })).toBe("arrow");

    const privacy = new TargetPrivacy();
    const key = (name: string): ControlTarget => ({
      key: `key:${name}`,
      rect: { left: 0, top: 0, width: 10, height: 10 },
      kind: "button",
      danger: "safe",
      source: "panel",
      panelAction: "key",
      meta: { key: name }
    });
    const a = privacy.target(key("п"));
    expect(a).toMatchObject({ key: "key:letter1", meta: { key: "letter1" } });
    expect(privacy.target(key("р")).key).toBe("key:letter2");
    expect(privacy.target(key("п")).key).toBe("key:letter1"); // stable for the session
    expect(privacy.target(key("space")).key).toBe("key:space1");
    const element = privacy.target({
      key: "hmac-of-element",
      rect: { left: 1, top: 2, width: 3, height: 4 },
      kind: "button",
      danger: "danger",
      source: "uia",
      usage: 0.25,
      meta: { app: "hmac-of-program", name: "Удалить", title: "Секретное письмо" }
    });
    expect(element).toEqual({
      key: "hmac-of-element",
      rect: { left: 1, top: 2, width: 3, height: 4 },
      kind: "button",
      danger: "danger",
      source: "uia",
      usage: 0.25,
      meta: { app: "hmac-of-program" }
    });
  });

  it("finds the recordings folder", () => {
    expect(
      recordingsBase({ LINKA_LAB_RECORDINGS: "D:\\inka\\linka-ml\\data\\sessions" }, "C:\\Docs")
    ).toBe("D:\\inka\\linka-ml\\data\\sessions");
    expect(recordingsBase({}, "C:\\Docs")).toBe(
      join("C:\\Docs", "LINKa Лаборатория", "Записи сессий")
    );
    expect(recordingsBase({ LINKA_LAB_RECORDINGS: "  " }, "C:\\Docs")).toContain("Записи сессий");
    expect(sessionFolderName(new Date(2026, 0, 2, 3, 4, 5), "abc123")).toBe(
      "2026-01-02_03-04-05_abc123"
    );
  });

  it("never reuses a folder", async () => {
    const root = await base();
    const at = () => new Date(2026, 11, 8, 14, 3, 22);
    const one = await SessionRecorder.start({ base: root, meta: START, now: at });
    const two = await SessionRecorder.start({ base: root, meta: START, now: at });
    await Promise.all([one.stop(), two.stop()]);
    expect(one.folder).not.toBe(two.folder);
    expect(await readdir(root)).toHaveLength(2);
  });
});
