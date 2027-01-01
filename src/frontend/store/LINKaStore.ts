import type { HiddenCards } from "@/frontend/utils/gridResize";
import { ConfigFile, SetPage } from "@/common/interfaces/ConfigFile";
import type { TelemetryConsent } from "@/frontend/utils/TelemetryConsent";
import type { TypingLayout } from "@/common/typingLayout";

interface KeyMap {
  up: string[];
  down: string[];
  left: string[];
  right: string[];
  enter: string[];
}
export type Side = keyof KeyMap;
export type PageTurnMode = "hidden" | "mouseOnly" | "mouseAndEyes";
export type DwellIndicatorMode = "inward" | "circle";
export type SetLoadRequest =
  string | { file: string; owner: number; withEditor?: boolean; keepPage?: boolean };
export interface LINKaStore {
  setLoadRevision: number;
  pcHash: string;
  telemetryConsent: TelemetryConsent;
  popupVersion: number;
  defaultSetsDownloaded: number;
  firstCalibrate: boolean;
  colors: {
    primary: string;
    accent: string;
    secondary: string;
  };
  voiceRu: string;
  voiceEn: string;
  typingLayout: TypingLayout;

  keyMapping: KeyMap;
  selectedKey?: Side;
  button: {
    timeout: number;
    dwellIndicator: DwellIndicatorMode;
    eyeSelect: boolean;
    eyeActivation: boolean;
    joystickActivation: boolean;
    keyboardActivation: boolean;
    mouseActivation: boolean;
    pageTurnMode: PageTurnMode;
    borders: number;
    enabled: boolean;
    clickSound: boolean;
    animation: boolean;
    multiplyScale: boolean;
  };
  ui: {
    gazeSuspended: boolean;
    gazeSuspensions: { tools: boolean; updater: boolean };
    disabled: boolean;
    outputLine: boolean;
    outputPosition: "top" | "bottom";
    exitButton: boolean;
  };
  editor: {
    current: string;
    temp: string;
    /** The set has no file yet, so its first save must not replace somebody else's. */
    isNew: boolean;
    pages: SetPage[];
    page: number;
    quizAutoNext: boolean;
    quizReadQuestion: boolean;
    isDirectSet: boolean;
    isWithoutSpace: boolean;
    description?: string;
    cleanSnapshot?: string;
    /** Cards that do not fit the grid until the set is saved, by page id. */
    hidden: Record<string, HiddenCards>;
  };
  layoutSettings: {
    isOpened: boolean;
    hasChanges: boolean;
    fontSize: number;
    fontBold: boolean;
  };
  explorer: {
    config?: ConfigFile;
    page: number;
    interactionBlocked: boolean;
  };
}
