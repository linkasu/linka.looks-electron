import "@mdi/font/css/materialdesignicons.css";
import { ipcRenderer } from "electron";
import { CHANNELS, type OverlayFrame } from "../src/control/view";

const target = document.getElementById("target") as HTMLDivElement;
const fill = target.querySelector(".fill") as HTMLDivElement;
const gaze = document.getElementById("gaze") as HTMLDivElement;
const paused = document.getElementById("paused") as HTMLDivElement;
const dragFrom = document.getElementById("drag-from") as HTMLDivElement;
const held = document.getElementById("held") as HTMLDivElement;
const ring = document.getElementById("ring") as HTMLDivElement;
const recording = document.getElementById("recording") as HTMLDivElement;
const markText = recording.querySelector(".mark") as HTMLDivElement;
const MARK_TEXT = { error: "Отмечено: ошибка", ok: "Отмечено: верно" } as const;
let ringKey = "";

function drawRing(value: OverlayFrame["ring"]): void {
  const key = value
    ? value.sectors.map((s) => `${s.action}@${Math.round(s.x)},${Math.round(s.y)}`).join("|")
    : "";
  if (key !== ringKey) {
    ringKey = key;
    ring.innerHTML = "";
    for (const sector of value?.sectors ?? []) {
      const element = document.createElement("div");
      element.className = "sector";
      element.dataset.action = sector.action;
      element.style.left = `${sector.x - sector.size / 2}px`;
      element.style.top = `${sector.y - sector.size / 2}px`;
      element.style.width = element.style.height = `${sector.size}px`;
      element.innerHTML = `<div class="fill"></div><i class="mdi mdi-${sector.icon}"></i>`;
      ring.appendChild(element);
    }
  }
  for (const sector of value?.sectors ?? []) {
    const fill = ring.querySelector(
      `[data-action="${sector.action}"] .fill`
    ) as HTMLDivElement | null;
    if (fill) fill.style.height = `${Math.round(sector.progress * 100)}%`;
  }
}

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
  recording.style.display = frame.recording ? "flex" : "none";
  markText.textContent = frame.mark ? MARK_TEXT[frame.mark] : "";
  place(dragFrom, frame.dragFrom);
  place(held, frame.held);
  drawRing(frame.ring);
  if (frame.ring && !frame.target) {
    const pad = 4;
    target.style.display = "block";
    target.style.left = `${frame.ring.target.left - pad}px`;
    target.style.top = `${frame.ring.target.top - pad}px`;
    target.style.width = `${frame.ring.target.width + pad * 2}px`;
    target.style.height = `${frame.ring.target.height + pad * 2}px`;
    fill.style.width = "0";
  }
});
