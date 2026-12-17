// Messages between the lab main process and its two windows (overlay and panel).
import type { Danger } from "../computerControl/target";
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
  /** Research recording runs: a red dot in the corner (ФТ-12). */
  recording: boolean;
  /** The assistant's last mark, shown for a moment next to the dot. */
  mark: "error" | "ok" | null;
  /** Gaze ring around a locked target: sectors to glance at. */
  ring: {
    target: ViewRect;
    sectors: {
      action: RingAction;
      icon: string;
      x: number;
      y: number;
      size: number;
      progress: number;
    }[];
  } | null;
};

export type SelectionStyle = "ring" | "dwell";

/** Actions of the gaze ring, in their fixed places (spatial memory matters more than order). */
export type RingAction = "click" | "double" | "menu" | "drag" | "hold";
export const RING_SECTORS: { action: RingAction; icon: string; title: string; angle: number }[] = [
  { action: "click", icon: "cursor-default-click", title: "Клик", angle: 0 },
  { action: "double", icon: "gesture-double-tap", title: "Двойной клик", angle: -45 },
  { action: "menu", icon: "dots-vertical", title: "Правый клик (меню)", angle: -90 },
  { action: "drag", icon: "cursor-move", title: "Перетащить", angle: -135 },
  { action: "hold", icon: "gesture-tap-hold", title: "Удерживать", angle: 180 }
];

export type PanelState = {
  mode: ClickMode;
  paused: boolean;
  input: GazeInput;
  status: string;
  holding: boolean;
  keyboard: boolean;
  favorites: boolean;
  style: SelectionStyle;
  active: PanelAction | null;
  progress: number;
  recording: boolean;
  /** Second status line: "Идёт запись" or why the recording stopped. */
  recordingStatus: string | null;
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
  { action: "favorites", icon: "star", title: "Избранное", group: "normal" },
  { action: "keyboard", icon: "keyboard", title: "Клавиатура", group: "normal" },
  {
    action: "style",
    icon: "circle-slice-8",
    title: "Выбор: кольцо у взгляда или долгий взгляд",
    group: "normal"
  },
  { action: "pause", icon: "pause", title: "Пауза", group: "normal" },
  { action: "source", icon: "eye", title: "Взгляд или мышь", group: "normal" },
  {
    action: "record",
    icon: "record-circle-outline",
    title: "Запись сессии для исследования (Ctrl+Alt+R)",
    group: "normal"
  },
  { action: "home", icon: "exit-to-app", title: "Вернуться в «Смотри»", group: "normal" },
  { action: "release", icon: "send", title: "Отпустить (отправить)", group: "holding" },
  { action: "cancel-hold", icon: "close-thick", title: "Отменить", group: "holding" }
];

/**
 * Leaving control and switching the recording are not harmful, but must not happen by a passing
 * glance: "caution" makes their dwell 1.5 × 800 = 1200 ms.
 */
export function panelDanger(action: PanelAction): Danger {
  return action === "home" || action === "record" ? "caution" : "safe";
}

/** A key of the on-screen keyboard, in CSS pixels of the keyboard window. */
export type KeyboardKeyLayout = { key: string } & ViewRect;

/** What a key press produces, decided by the keyboard window (it knows layout and shift). */
export type KeyboardOutput =
  | { kind: "text"; text: string }
  | { kind: "key"; name: "backspace" | "enter" | "tab" | "left" | "right" }
  | { kind: "collapse" };

export const CHANNELS = {
  start: "lab:control:start",
  keyboardLayout: "lab:control:keyboard-layout",
  keyboardPress: "lab:control:keyboard-press",
  keyboardOutput: "lab:control:keyboard-output",
  keyboardHighlight: "lab:control:keyboard-highlight",
  favLayout: "lab:control:fav-layout",
  favPress: "lab:control:fav-press",
  favHighlight: "lab:control:fav-highlight",
  favShown: "lab:control:fav-shown",
  favClose: "lab:control:fav-close",
  favData: "lab:control:fav-data",
  favChoices: "lab:control:fav-choices",
  favAdd: "lab:control:fav-add",
  favAddClipboard: "lab:control:fav-add-clipboard",
  favRemove: "lab:control:fav-remove",
  favOpen: "lab:control:fav-open",
  overlayFrame: "lab:control:overlay-frame",
  panelState: "lab:control:panel-state",
  panelLayout: "lab:control:panel-layout",
  panelAction: "lab:control:panel-action"
} as const;
