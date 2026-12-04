import { ipcRenderer } from "electron";
import { CHANNELS, type OverlayFrame } from "../src/control/view";

const target = document.getElementById("target") as HTMLDivElement;
const fill = target.querySelector(".fill") as HTMLDivElement;
const gaze = document.getElementById("gaze") as HTMLDivElement;
const paused = document.getElementById("paused") as HTMLDivElement;
const dragFrom = document.getElementById("drag-from") as HTMLDivElement;
const held = document.getElementById("held") as HTMLDivElement;

function place(marker: HTMLDivElement, point: { x: number; y: number } | null): void {
  marker.style.display = point ? "block" : "none";
  if (!point) return;
  marker.style.left = `${point.x}px`;
  marker.style.top = `${point.y}px`;
}

ipcRenderer.on(CHANNELS.overlayFrame, (_event, frame: OverlayFrame) => {
  if (frame.target) {
    const pad = 4;
    target.style.display = "block";
    target.style.left = `${frame.target.left - pad}px`;
    target.style.top = `${frame.target.top - pad}px`;
    target.style.width = `${frame.target.width + pad * 2}px`;
    target.style.height = `${frame.target.height + pad * 2}px`;
    fill.style.width = `${Math.round(frame.progress * 100)}%`;
  } else target.style.display = "none";
  if (frame.gaze) {
    gaze.style.display = "block";
    gaze.style.left = `${frame.gaze.x}px`;
    gaze.style.top = `${frame.gaze.y}px`;
  } else gaze.style.display = "none";
  paused.style.display = frame.paused ? "block" : "none";
  place(dragFrom, frame.dragFrom);
  place(held, frame.held);
});
