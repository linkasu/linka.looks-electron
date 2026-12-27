import { screen } from "electron";
import { performance } from "node:perf_hooks";
import {
  TobiiFreeTrackerProcess,
  type EyeTrackerGazePoint,
  type TobiiStatusState
} from "@linkasu/tobii-electron/main";
import { BUBBLE_PROTOCOL, GAZE_TTL_MS } from "../../common/bubble/contract";
import type { TrackerReply } from "./trackerProcess";

export class DarwinBubbleTracker {
  private readonly source: TobiiFreeTrackerProcess;
  private state: TobiiStatusState;
  private geometry = "";
  private bounds = { left: 0, top: 0, width: 0, height: 0 };
  private sample: { x: number; y: number; sequence: number; expires: number } | null = null;
  private sequence = 0;
  private requestId = 0;
  private stopped = false;

  constructor(calibrationDirectory: string) {
    this.source = new TobiiFreeTrackerProcess({
      socketName: "su.linka.looks.tobiifree",
      calibrationDirectory,
      observeOnly: true
    });
    this.state = this.source.getStatus().state;
    this.source.setScaleFactor(1);
    this.refreshGeometry();
    this.source.on("status", (status) => {
      this.state = status.state;
      if (status.state !== "tracking") this.sample = null;
    });
    this.source.on("gaze", (point) => this.record(point));
  }

  private refreshGeometry() {
    const display = screen.getPrimaryDisplay();
    const { x, y, width, height } = display.bounds;
    const geometry = [x, y, width, height, display.scaleFactor].join(",");
    if (geometry === this.geometry) return false;
    this.geometry = geometry;
    this.sample = null;
    this.bounds = { left: x, top: y, width, height };
    this.source.setScreenRect(x, y, width, height);
    return true;
  }

  private record(point: EyeTrackerGazePoint) {
    if (this.stopped || this.refreshGeometry()) return;
    const age = Date.now() - point.timestamp;
    if (
      !point.valid ||
      ![point.x, point.y, age].every(Number.isFinite) ||
      age < 0 ||
      age >= GAZE_TTL_MS
    ) {
      this.sample = null;
      return;
    }
    this.state = "tracking";
    this.sample = {
      x: point.x,
      y: point.y,
      sequence: ++this.sequence,
      expires: performance.now() + GAZE_TTL_MS - age
    };
  }

  async request(type: "hello" | "getLatest" | "shutdown"): Promise<TrackerReply> {
    if (type === "shutdown") await this.stop();
    if (!this.stopped) this.refreshGeometry();
    const remaining = this.sample ? this.sample.expires - performance.now() : 0;
    if (remaining <= 0 || remaining > GAZE_TTL_MS) this.sample = null;
    const unavailable = ["unsupported", "service_unavailable", "waiting_device", "error"].includes(
      this.state
    );
    return {
      id: ++this.requestId,
      protocol: BUBBLE_PROTOCOL,
      status: this.stopped
        ? "not-requested"
        : this.sample
          ? "tracking"
          : unavailable
            ? "unavailable"
            : ["connected", "tracking"].includes(this.state)
              ? "stale"
              : "connecting",
      errorCode: !this.stopped && unavailable ? "SDK_UNAVAILABLE" : null,
      sample: this.sample
        ? {
            x: this.sample.x,
            y: this.sample.y,
            sequence: this.sample.sequence,
            ageMs: GAZE_TTL_MS - remaining
          }
        : null,
      bounds: { ...this.bounds }
    };
  }

  async stop() {
    if (this.stopped) return;
    this.stopped = true;
    this.sample = null;
    this.source.removeAllListeners();
    this.source.destroy();
  }
}
