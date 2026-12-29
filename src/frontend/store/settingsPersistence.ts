import { eStore } from "@/frontend/store/eStore";
import { normalizeTypingLayout } from "@/common/typingLayout";
import type { LINKaStore } from "./LINKaStore";

export function settingsSnapshot(state: LINKaStore) {
  return {
    pcHash: state.pcHash,
    popupVersion: state.popupVersion,
    defaultSetsDownloaded: state.defaultSetsDownloaded,
    colors_primary: state.colors.primary,
    colors_accent: state.colors.accent,
    colors_secondary: state.colors.secondary,
    voiceRu: state.voiceRu,
    voiceEn: state.voiceEn,
    layoutSettings_fontSize: state.layoutSettings.fontSize,
    layoutSettings_fontBold: state.layoutSettings.fontBold,
    layoutSettings_isOpened: state.layoutSettings.isOpened,
    button_timeout: state.button.timeout,
    button_dwellIndicator: state.button.dwellIndicator,
    button_eyeSelect: state.button.eyeSelect,
    button_eyeActivation: state.button.eyeActivation,
    button_joystickActivation: state.button.joystickActivation,
    button_keyboardActivation: state.button.keyboardActivation,
    button_mouseActivation: state.button.mouseActivation,
    button_pageTurnMode: state.button.pageTurnMode,
    button_borders: state.button.borders,
    button_clickSound: state.button.clickSound,
    button_animation: state.button.animation,
    button_multiply_scale: state.button.multiplyScale,
    ui_exitButton: state.ui.exitButton,
    ui_outputPosition: state.ui.outputPosition,
    keyMapping_up: [...state.keyMapping.up],
    keyMapping_down: [...state.keyMapping.down],
    keyMapping_left: [...state.keyMapping.left],
    keyMapping_right: [...state.keyMapping.right],
    keyMapping_enter: [...state.keyMapping.enter],
    first_calibrate: state.firstCalibrate,
    typingLayout: state.typingLayout
  };
}

export type PersistedKey = keyof ReturnType<typeof settingsSnapshot>;

export function persistSetting(key: PersistedKey, value: unknown): void {
  eStore.set(key, value);
}

export function hydrateSettings(state: LINKaStore): void {
  const defaults = settingsSnapshot(state);
  const snapshot = Object.fromEntries(
    Object.entries(defaults).map(([key, fallback]) => [key, eStore.get(key, fallback)])
  );
  if (!eStore.has("voiceRu")) snapshot.voiceRu = eStore.get("voice", defaults.voiceRu);

  const stringValue = (key: PersistedKey): string =>
    typeof snapshot[key] === "string" ? snapshot[key] : String(defaults[key]);
  const numberValue = (key: PersistedKey): number =>
    typeof snapshot[key] === "number" && Number.isFinite(snapshot[key])
      ? snapshot[key]
      : Number(defaults[key]);
  const booleanValue = (key: PersistedKey): boolean =>
    typeof snapshot[key] === "boolean" ? snapshot[key] : Boolean(defaults[key]);
  const mapping = (key: PersistedKey): string[] =>
    Array.isArray(snapshot[key]) && snapshot[key].every((code: unknown) => typeof code === "string")
      ? [...snapshot[key]]
      : [...(defaults[key] as string[])];

  state.pcHash = stringValue("pcHash");
  state.popupVersion = numberValue("popupVersion");
  state.defaultSetsDownloaded = numberValue("defaultSetsDownloaded");
  state.voiceRu = stringValue("voiceRu");
  state.voiceEn = stringValue("voiceEn");
  state.firstCalibrate = booleanValue("first_calibrate");
  state.typingLayout = normalizeTypingLayout(snapshot.typingLayout);
  Object.assign(state.colors, {
    primary: stringValue("colors_primary"),
    accent: stringValue("colors_accent"),
    secondary: stringValue("colors_secondary")
  });
  Object.assign(state.layoutSettings, {
    fontSize: numberValue("layoutSettings_fontSize"),
    fontBold: booleanValue("layoutSettings_fontBold"),
    isOpened: booleanValue("layoutSettings_isOpened")
  });
  Object.assign(state.button, {
    timeout: numberValue("button_timeout"),
    dwellIndicator: snapshot.button_dwellIndicator === "circle" ? "circle" : "inward",
    eyeSelect: booleanValue("button_eyeSelect"),
    eyeActivation: booleanValue("button_eyeActivation"),
    joystickActivation: booleanValue("button_joystickActivation"),
    keyboardActivation: booleanValue("button_keyboardActivation"),
    mouseActivation: booleanValue("button_mouseActivation"),
    pageTurnMode:
      snapshot.button_pageTurnMode === "hidden" || snapshot.button_pageTurnMode === "mouseOnly"
        ? snapshot.button_pageTurnMode
        : "mouseAndEyes",
    borders: numberValue("button_borders"),
    clickSound: booleanValue("button_clickSound"),
    animation: booleanValue("button_animation"),
    multiplyScale: booleanValue("button_multiply_scale")
  });
  state.ui.exitButton = booleanValue("ui_exitButton");
  state.ui.outputPosition = snapshot.ui_outputPosition === "bottom" ? "bottom" : "top";
  Object.assign(state.keyMapping, {
    up: mapping("keyMapping_up"),
    down: mapping("keyMapping_down"),
    left: mapping("keyMapping_left"),
    right: mapping("keyMapping_right"),
    enter: mapping("keyMapping_enter")
  });
}
