import { ipcRenderer } from "electron";
import {
  CHANNELS,
  PANEL_BUTTONS,
  type PanelButtonLayout,
  type PanelState
} from "../src/control/view";

const container = document.getElementById("buttons") as HTMLDivElement;
const status = document.getElementById("status") as HTMLDivElement;

const buttons = PANEL_BUTTONS.map(({ action, label }) => {
  const button = document.createElement("button");
  button.type = "button";
  button.dataset.action = action;
  button.innerHTML = `<div class="progress"></div><span></span>`;
  (button.querySelector("span") as HTMLSpanElement).textContent = label;
  // A mouse click (for the person assisting) does the same as a completed dwell.
  button.addEventListener("click", () => ipcRenderer.send(CHANNELS.panelAction, action));
  container.appendChild(button);
  return button;
});

function reportLayout(): void {
  const layout: PanelButtonLayout[] = buttons.map((button) => {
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

new ResizeObserver(reportLayout).observe(document.body);
window.addEventListener("load", reportLayout);

ipcRenderer.on(CHANNELS.panelState, (_event, state: PanelState) => {
  status.textContent = state.status;
  for (const button of buttons) {
    const action = button.dataset.action;
    const on =
      (action === "mode-left" && state.mode === "left") ||
      (action === "mode-right" && state.mode === "right") ||
      (action === "mode-double" && state.mode === "double") ||
      (action === "pause" && state.paused) ||
      (action === "source" && state.input === "mouse");
    button.classList.toggle("on", on);
    if (action === "pause")
      (button.querySelector("span") as HTMLSpanElement).textContent = state.paused
        ? "Продолжить"
        : "Пауза";
    if (action === "source")
      (button.querySelector("span") as HTMLSpanElement).textContent =
        state.input === "mouse" ? "Сейчас: мышь" : "Сейчас: взгляд";
    const progress = button.querySelector(".progress") as HTMLDivElement;
    progress.style.width = state.active === action ? `${Math.round(state.progress * 100)}%` : "0";
  }
});
