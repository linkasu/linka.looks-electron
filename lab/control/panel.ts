import "@mdi/font/css/materialdesignicons.css";
import { ipcRenderer } from "electron";
import {
  CHANNELS,
  PANEL_BUTTONS,
  type PanelButtonLayout,
  type PanelState
} from "../src/control/view";

const container = document.getElementById("buttons") as HTMLDivElement;
const status = document.getElementById("status") as HTMLDivElement;
const recordStatus = document.getElementById("record-status") as HTMLDivElement;

const buttons = PANEL_BUTTONS.map(({ action, icon, title, group }) => {
  const button = document.createElement("button");
  button.type = "button";
  button.dataset.action = action;
  button.dataset.group = group;
  button.title = title;
  button.setAttribute("aria-label", title);
  button.innerHTML = `<div class="progress"></div><i class="mdi mdi-${icon}"></i>`;
  // A mouse click (for the person assisting) does the same as a completed dwell.
  button.addEventListener("click", () => ipcRenderer.send(CHANNELS.panelAction, action));
  container.appendChild(button);
  return button;
});

function setIcon(button: HTMLButtonElement, icon: string, title: string): void {
  const glyph = button.querySelector("i") as HTMLElement;
  glyph.className = `mdi mdi-${icon}`;
  button.title = title;
  button.setAttribute("aria-label", title);
}

function reportLayout(): void {
  const layout: PanelButtonLayout[] = buttons
    .filter((button) => !button.hidden)
    .map((button) => {
      const rect = button.getBoundingClientRect();
      return {
        action: button.dataset.action as PanelButtonLayout["action"],
        left: rect.left,
        top: rect.top,
        width: rect.width,
        height: rect.height
      };
    });
  ipcRenderer.send(CHANNELS.panelLayout, layout);
}

let holding: boolean | null = null;
function showGroup(nowHolding: boolean): void {
  if (holding === nowHolding) return;
  holding = nowHolding;
  for (const button of buttons) button.hidden = (button.dataset.group === "holding") !== nowHolding;
  requestAnimationFrame(reportLayout);
}

showGroup(false);
new ResizeObserver(reportLayout).observe(document.body);
window.addEventListener("load", reportLayout);

const MODE_OF: Record<string, PanelState["mode"]> = {
  "mode-left": "left",
  "mode-right": "right",
  "mode-double": "double",
  "mode-drag": "drag",
  "mode-hold": "hold"
};

ipcRenderer.on(CHANNELS.panelState, (_event, state: PanelState) => {
  status.textContent = state.status;
  recordStatus.textContent = state.recordingStatus ?? "";
  recordStatus.hidden = !state.recordingStatus;
  recordStatus.classList.toggle("failed", !state.recording);
  showGroup(state.holding);
  for (const button of buttons) {
    const action = button.dataset.action ?? "";
    const on =
      MODE_OF[action] === state.mode ||
      (action === "pause" && state.paused) ||
      (action === "source" && state.input === "mouse") ||
      (action === "keyboard" && state.keyboard) ||
      (action === "favorites" && state.favorites);
    button.classList.toggle("on", on);
    if (action === "record") {
      button.classList.toggle("recording", state.recording);
      setIcon(
        button,
        state.recording ? "record-circle" : "record-circle-outline",
        state.recording
          ? "Идёт запись — нажмите, чтобы остановить (Ctrl+Alt+R)"
          : "Запись сессии для исследования (Ctrl+Alt+R)"
      );
    }
    if (action === "style")
      setIcon(
        button,
        state.style === "ring" ? "circle-slice-8" : "timer-sand",
        state.style === "ring"
          ? "Сейчас: кольцо у взгляда (нажмите для долгого взгляда)"
          : "Сейчас: долгий взгляд (нажмите для кольца)"
      );
    if (action === "pause")
      setIcon(button, state.paused ? "play" : "pause", state.paused ? "Продолжить" : "Пауза");
    if (action === "source")
      setIcon(
        button,
        state.input === "mouse" ? "mouse-variant" : "eye",
        state.input === "mouse" ? "Сейчас: мышь (нажмите для взгляда)" : "Сейчас: взгляд"
      );
    const progress = button.querySelector(".progress") as HTMLDivElement;
    progress.style.width = state.active === action ? `${Math.round(state.progress * 100)}%` : "0";
  }
});
