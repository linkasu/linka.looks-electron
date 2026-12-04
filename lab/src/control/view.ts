// Messages between the lab main process and its two windows (overlay and panel).
import type { PanelAction } from "./engine";

export type ClickMode = "left" | "right" | "double";
export type GazeInput = "tracker" | "mouse";

export type ViewRect = { left: number; top: number; width: number; height: number };

/** Overlay frame, in CSS pixels of the overlay window. */
export type OverlayFrame = {
  gaze: { x: number; y: number } | null;
  target: ViewRect | null;
  progress: number;
  paused: boolean;
};

export type PanelState = {
  mode: ClickMode;
  paused: boolean;
  input: GazeInput;
  status: string;
  active: PanelAction | null;
  progress: number;
};

export type PanelButtonLayout = { action: PanelAction } & ViewRect;

export const PANEL_BUTTONS: { action: PanelAction; label: string; repeat?: boolean }[] = [
  { action: "mode-left", label: "Клик" },
  { action: "mode-right", label: "Правый клик" },
  { action: "mode-double", label: "Двойной клик" },
  { action: "scroll-up", label: "▲ Прокрутка", repeat: true },
  { action: "scroll-down", label: "▼ Прокрутка", repeat: true },
  { action: "pause", label: "Пауза" },
  { action: "source", label: "Взгляд / мышь" },
  { action: "home", label: "В «Смотри»" }
];

export const CHANNELS = {
  start: "lab:control:start",
  overlayFrame: "lab:control:overlay-frame",
  panelState: "lab:control:panel-state",
  panelLayout: "lab:control:panel-layout",
  panelAction: "lab:control:panel-action"
} as const;
