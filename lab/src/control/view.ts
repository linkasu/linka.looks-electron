// Messages between the lab main process and its two windows (overlay and panel).
import type { PanelAction } from "./engine";

export type ClickMode = "left" | "right" | "double" | "drag" | "hold";
export type GazeInput = "tracker" | "mouse";

export type ViewRect = { left: number; top: number; width: number; height: number };

/** Overlay frame, in CSS pixels of the overlay window. */
export type OverlayFrame = {
  gaze: { x: number; y: number } | null;
  target: ViewRect | null;
  progress: number;
  paused: boolean;
  /** Where a drag started, while the person chooses where to drop. */
  dragFrom: { x: number; y: number } | null;
  /** The button that is being held down. */
  held: { x: number; y: number } | null;
};

export type PanelState = {
  mode: ClickMode;
  paused: boolean;
  input: GazeInput;
  status: string;
  holding: boolean;
  active: PanelAction | null;
  progress: number;
};

export type PanelButtonLayout = { action: PanelAction } & ViewRect;

export type PanelButton = {
  action: PanelAction;
  /** Material Design icon name (mdi-…); the panel shows symbols, not words. */
  icon: string;
  /** Tooltip for the person assisting; screen readers read it too. */
  title: string;
  repeat?: boolean;
  /** "normal" buttons, or the ones shown only while a button is held down. */
  group: "normal" | "holding";
};

export const PANEL_BUTTONS: PanelButton[] = [
  { action: "mode-left", icon: "cursor-default-click", title: "Клик", group: "normal" },
  { action: "mode-right", icon: "dots-vertical", title: "Правый клик (меню)", group: "normal" },
  { action: "mode-double", icon: "gesture-double-tap", title: "Двойной клик", group: "normal" },
  { action: "mode-drag", icon: "cursor-move", title: "Перетащить", group: "normal" },
  {
    action: "mode-hold",
    icon: "gesture-tap-hold",
    title: "Удерживать (голосовое сообщение)",
    group: "normal"
  },
  {
    action: "scroll-up",
    icon: "chevron-double-up",
    title: "Прокрутка вверх",
    repeat: true,
    group: "normal"
  },
  {
    action: "scroll-down",
    icon: "chevron-double-down",
    title: "Прокрутка вниз",
    repeat: true,
    group: "normal"
  },
  { action: "pause", icon: "pause", title: "Пауза", group: "normal" },
  { action: "source", icon: "eye", title: "Взгляд или мышь", group: "normal" },
  { action: "home", icon: "exit-to-app", title: "Вернуться в «Смотри»", group: "normal" },
  { action: "release", icon: "send", title: "Отпустить (отправить)", group: "holding" },
  { action: "cancel-hold", icon: "close-thick", title: "Отменить", group: "holding" }
];

export const CHANNELS = {
  start: "lab:control:start",
  overlayFrame: "lab:control:overlay-frame",
  panelState: "lab:control:panel-state",
  panelLayout: "lab:control:panel-layout",
  panelAction: "lab:control:panel-action"
} as const;
