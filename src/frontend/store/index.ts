import { createStore } from "vuex";
import { normalizeTypingLayout } from "@/common/typingLayout";

import {
  LINKaStore,
  PageTurnMode,
  Side,
  type DwellIndicatorMode,
  type SetLoadRequest
} from "./LINKaStore";
import { storageService } from "@/frontend/services/card-storage-service";
import { eStore } from "./eStore";
import { DEFAULT_COLORS } from "@/frontend/plugins/visualDefaults";
import { ipcRenderer } from "electron";
import { Telemetry } from "@/frontend/utils/Telemetry";
import { serializeEditorConfig } from "@/frontend/utils/editorLogic";
import type { ConfigFile, PageMode, SetPage } from "@/common/interfaces/ConfigFile";
import {
  CURRENT_SET_VERSION,
  clonePage,
  createPlaceholderCard,
  normalizeConfigFile,
  normalizePage
} from "@/common/interfaces/ConfigFile";
import {
  normalizeTelemetryConsent,
  type TelemetryConsent
} from "@/frontend/utils/TelemetryConsent";

const fields = [
  { commit: "pcHash", default: "unknow" } as Field<string>,
  { commit: "popupVersion", default: 0 } as Field<number>,
  { commit: "defaultSetsDownloaded", default: 0 } as Field<number>,
  { commit: "colors_primary", default: DEFAULT_COLORS.primary } as Field<string>,
  { commit: "colors_accent", default: DEFAULT_COLORS.accent } as Field<string>,
  { commit: "colors_secondary", default: DEFAULT_COLORS.secondary } as Field<string>,
  { commit: "voiceRu", default: "alena" } as Field<string>,
  { commit: "voiceEn", default: "john" } as Field<string>,
  { commit: "layoutSettings_fontSize", default: 24 } as Field<number>,
  { commit: "layoutSettings_fontBold", default: true } as Field<boolean>,
  { commit: "layoutSettings_isOpened", default: false } as Field<boolean>,
  { commit: "button_timeout", default: 1000 } as Field<number>,
  { commit: "button_dwellIndicator", default: "inward" } as Field<DwellIndicatorMode>,
  { commit: "button_eyeSelect", default: true } as Field<boolean>,
  { commit: "button_eyeActivation", default: true } as Field<boolean>,
  { commit: "button_joystickActivation", default: true } as Field<boolean>,
  { commit: "button_keyboardActivation", default: true } as Field<boolean>,
  { commit: "button_mouseActivation", default: true } as Field<boolean>,
  {
    commit: "button_pageTurnMode",
    default: "mouseAndEyes"
  } as Field<PageTurnMode>,
  { commit: "button_borders", default: 1 } as Field<number>,
  { commit: "button_clickSound", default: true } as Field<boolean>,
  { commit: "button_animation", default: true } as Field<boolean>,
  { commit: "button_multiply_scale", default: false } as Field<boolean>,
  { commit: "ui_exitButton", default: true } as Field<boolean>,
  { commit: "ui_outputPosition", default: "top" } as Field<"top" | "bottom">,
  { commit: "keyMapping_up", default: ["ArrowUp"] } as Field<string[]>,
  { commit: "keyMapping_down", default: ["ArrowDown"] } as Field<string[]>,
  { commit: "keyMapping_left", default: ["ArrowLeft"] } as Field<string[]>,
  { commit: "keyMapping_right", default: ["ArrowRight"] } as Field<string[]>,
  { commit: "keyMapping_enter", default: ["Enter"] } as Field<string[]>,
  { commit: "first_calibrate", default: false } as Field<boolean>
];

const store = createStore<LINKaStore>({
  state: {
    setLoadRevision: 0,
    popupVersion: 0,
    defaultSetsDownloaded: 0,
    pcHash: "unknow",
    telemetryConsent: "unknown",
    firstCalibrate: false,
    colors: { ...DEFAULT_COLORS },
    voiceRu: "alena",
    voiceEn: "john",
    typingLayout: normalizeTypingLayout(eStore.get("typingLayout")),
    button: {
      timeout: 1000,
      dwellIndicator: "inward",
      enabled: true,
      eyeSelect: true,
      eyeActivation: true,
      joystickActivation: true,
      keyboardActivation: true,
      mouseActivation: true,
      pageTurnMode: "mouseAndEyes",
      clickSound: true,
      borders: 1,
      animation: true,
      multiplyScale: false
    },
    ui: {
      gazeSuspended: false,
      gazeSuspensions: { tools: false, updater: false },
      disabled: false,
      outputLine: true,
      outputPosition: "top",
      exitButton: true
    },
    selectedKey: undefined,
    keyMapping: {
      up: ["ArrowUp"],
      down: ["ArrowDown"],
      left: ["ArrowLeft"],
      right: ["ArrowRight"],
      enter: ["Enter"]
    },
    editor: {
      current: "",
      temp: "",
      pages: [createEditorPage()],
      page: 0,
      quizAutoNext: true,
      quizReadQuestion: true,
      isDirectSet: false,
      isWithoutSpace: false,
      cleanSnapshot: serializeEditorConfig({
        pages: [createEditorPage()],
        directSet: false,
        withoutSpace: false,
        quizAutoNext: true,
        quizReadQuestion: true,
        version: CURRENT_SET_VERSION
      })
    },
    explorer: {
      page: 0,
      interactionBlocked: false,
      config: undefined
    },
    layoutSettings: {
      isOpened: false,
      hasChanges: false,
      fontSize: 24,
      fontBold: true
    }
  },

  getters: {
    editor_hasChanges(state): boolean {
      if (state.editor.cleanSnapshot === undefined) return false;
      return serializeEditorConfig(buildEditorConfig(state)) !== state.editor.cleanSnapshot;
    }
  },

  mutations: {
    explorer_interactionBlocked(state, blocked: boolean) {
      state.explorer.interactionBlocked = blocked;
    },
    set_load_invalidate(state, owner?: number) {
      if (owner === undefined || owner === state.setLoadRevision) state.setLoadRevision++;
    },
    editor_loaded(
      state,
      { current, temp, config }: { current: string; temp: string; config: ConfigFile }
    ) {
      Object.assign(state.editor, {
        current,
        temp,
        pages: config.pages ?? [createEditorPage()],
        description: config.description,
        isWithoutSpace: !!config.withoutSpace,
        isDirectSet: !!config.directSet,
        quizAutoNext: config.quizAutoNext ?? true,
        quizReadQuestion: config.quizReadQuestion ?? false,
        page: 0
      });
      state.editor.cleanSnapshot = serializeEditorConfig(buildEditorConfig(state));
    },
    explorer_loaded(state, config: ConfigFile) {
      state.explorer.config = config;
      state.explorer.page = 0;
      state.ui.outputLine = !config.directSet;
    },
    typingLayout(state, value: unknown) {
      const layout = normalizeTypingLayout(value);
      eStore.set("typingLayout", layout);
      state.typingLayout = layout;
    },
    ui_gazeSuspended(
      state,
      { owner, suspended }: { owner: "tools" | "updater"; suspended: boolean }
    ) {
      state.ui.gazeSuspensions[owner] = suspended;
      state.ui.gazeSuspended = state.ui.gazeSuspensions.tools || state.ui.gazeSuspensions.updater;
    },
    enable_ui(state) {
      state.ui.disabled = false;
    },
    disable_ui(state) {
      state.ui.disabled = true;
    },
    popupVersion(state, value) {
      state.popupVersion = value;
    },
    selectedKey(state, value) {
      state.selectedKey = value;
    },
    defaultSetsDownloaded(state, value) {
      state.defaultSetsDownloaded = value;
    },
    ui_exitButton(state, value) {
      state.ui.exitButton = value;
      Telemetry.product("settingsToggleEyeExit");
    },
    keyMapping_up({ keyMapping }, value) {
      keyMapping.up = value;
    },
    keyMapping_down({ keyMapping }, value) {
      keyMapping.down = value;
    },
    keyMapping_left({ keyMapping }, value) {
      keyMapping.left = value;
    },
    keyMapping_right({ keyMapping }, value) {
      keyMapping.right = value;
    },
    keyMapping_enter({ keyMapping }, value) {
      keyMapping.enter = value;
    },
    colors_primary({ colors }, value) {
      colors.primary = value;
    },
    colors_accent({ colors }, value) {
      colors.accent = value;
    },
    colors_secondary({ colors }, value) {
      colors.secondary = value;
    },
    voiceRu(state, value) {
      state.voiceRu = value;
    },
    voiceEn(state, value) {
      state.voiceEn = value;
    },
    editor_current({ editor }, value) {
      editor.current = value;
    },
    editor_temp({ editor }, value) {
      editor.temp = value;
    },
    editor_pages({ editor }, value: SetPage[]) {
      editor.pages = value;
    },
    editor_isDirectSet({ editor }, value) {
      editor.isDirectSet = value;
    },
    editor_isWithoutSpace({ editor }, value) {
      editor.isWithoutSpace = value;
    },
    editor_quizAutoNext({ editor }, value) {
      editor.quizAutoNext = value;
    },
    editor_quizReadQuestion({ editor }, value) {
      editor.quizReadQuestion = value;
    },
    editor_description({ editor }, value) {
      editor.description = value;
    },
    editor_page({ editor }, value) {
      editor.page = value;
    },
    editor_mark_clean(state, snapshot?: string) {
      state.editor.cleanSnapshot = snapshot ?? serializeEditorConfig(buildEditorConfig(state));
    },
    explorer_page({ explorer }, value) {
      explorer.page = value;
    },
    explorer_config({ explorer }, value: ConfigFile | undefined) {
      explorer.config = value;
    },
    layoutSettings_fontBold({ layoutSettings }, value) {
      layoutSettings.fontBold = value;
    },
    layoutSettings_fontSize({ layoutSettings }, value) {
      layoutSettings.fontSize = value;
    },
    button_timeout({ button }, value) {
      ipcRenderer.send("button_timeout", value);
      button.timeout = value;
    },
    button_enabled({ button }, value) {
      button.enabled = value;
      Telemetry.product("toggleGazeLock");
    },
    button_eyeSelect({ button }, value) {
      button.eyeSelect = value;
      Telemetry.product("settingsToggleEyeChoose");
    },
    button_eyeActivation({ button }, value) {
      button.eyeActivation = value;
      Telemetry.product("settingsToggleEyeActivation");
    },
    button_joystickActivation({ button }, value) {
      Telemetry.product("settingsToggleJoystickActivation");
      button.joystickActivation = value;
    },
    button_keyboardActivation({ button }, value) {
      Telemetry.product("settingsToggleKeyboardActivation");
      button.keyboardActivation = value;
    },
    button_mouseActivation({ button }, value) {
      button.mouseActivation = value;
      Telemetry.product("settingsToggleMouseActivation");
    },
    button_pageTurnMode({ button }, value: PageTurnMode) {
      button.pageTurnMode = value;
      Telemetry.product("settingsTogglePageTurnMode");
    },
    button_borders({ button }, value) {
      button.borders = value;
    },
    button_animation({ button }, value) {
      button.animation = value;
    },
    button_dwellIndicator({ button }, value: unknown) {
      button.dwellIndicator = value === "circle" ? "circle" : "inward";
    },
    button_clickSound({ button }, value) {
      button.clickSound = value;
      Telemetry.product("settingsToggleTypeSound");
    },
    button_multiply_scale({ button }, value) {
      button.multiplyScale = value;
      ipcRenderer.send("button_multiply_scale", value);
      Telemetry.product("settingsToggleEyeScale");
    },
    layoutSettings_isOpened({ layoutSettings }, value) {
      layoutSettings.isOpened = value;
    },
    interface_outputLine({ ui }, value) {
      ui.outputLine = value;
      Telemetry.product("toggleOutputLine");
    },
    ui_outputPosition({ ui }, value: unknown) {
      ui.outputPosition = value === "bottom" ? "bottom" : "top";
    },
    pcHash(state, hash) {
      state.pcHash = hash;
    },
    telemetryConsent(state, value: unknown) {
      state.telemetryConsent = normalizeTelemetryConsent(value);
    },
    first_calibrate(state, value) {
      state.firstCalibrate = value;
    }
  },

  actions: {
    enable_ui({ commit }) {
      commit("enable_ui");
    },
    disable_ui({ commit }) {
      commit("disable_ui");
    },
    keymap_push({ state, commit }, { side, code }: { side: Side; code: string }) {
      if (!Object.values(state.keyMapping).find((sides) => sides.includes(code))) {
        state.keyMapping[side].push(code);
      }
      commit("keyMapping_" + side, state.keyMapping[side]);
      state.selectedKey = undefined;
    },
    keymap_remove({ state, commit }, { side, code }: { side: Side; code: string }) {
      commit(
        "keyMapping_" + side,
        state.keyMapping[side].filter((c) => c !== code)
      );
      state.selectedKey = undefined;
    },
    voiceRu_change({ commit }, voice: string) {
      commit("voiceRu", voice);
    },
    voiceEn_change({ commit }, voice: string) {
      commit("voiceEn", voice);
    },
    voice_change({ commit }, voice: string) {
      commit("voiceRu", voice);
    },

    interface_outputLine({ state, commit }) {
      commit("interface_outputLine", !state.ui.outputLine);
    },

    button_enabled({ state, commit }) {
      commit("button_enabled", !state.button.enabled);
    },

    button_animation_toggle({ state, commit }) {
      commit("button_animation", !state.button.animation);
    },

    async loadTelemetryPreference({ commit }) {
      commit("telemetryConsent", await Telemetry.getPreference());
    },

    async setTelemetryPreference({ commit }, preference: Exclude<TelemetryConsent, "unknown">) {
      commit("telemetryConsent", await Telemetry.setPreference(preference));
    },

    fontBold_toggle({ state, commit }) {
      commit("layoutSettings_fontBold", !state.layoutSettings.fontBold);
    },

    fontSize_change({ commit }, size: number) {
      commit("layoutSettings_fontSize", size);
    },

    toggle_settings_opened({ state, commit }) {
      commit("layoutSettings_isOpened", !state.layoutSettings.isOpened);
    },

    async editor_new_file({ state, commit, dispatch }, file: string) {
      commit("set_load_invalidate");
      const owner = state.setLoadRevision;
      const current = file + ".linka";
      try {
        const temp = await storageService.defaultToTemp(current);
        if (owner !== state.setLoadRevision) return false;
        return await dispatch("editor_load_set", { current, temp, owner });
      } catch (error) {
        if (owner !== state.setLoadRevision) return false;
        throw error;
      }
    },

    async editor_current({ state, commit, dispatch }, request: SetLoadRequest) {
      if (typeof request === "string") commit("set_load_invalidate");
      const { file, owner } =
        typeof request === "string" ? { file: request, owner: state.setLoadRevision } : request;
      if (owner !== state.setLoadRevision) return false;
      try {
        const temp = await storageService.copyToTemp(file);
        if (owner !== state.setLoadRevision) return false;
        return await dispatch("editor_load_set", { current: file, temp, owner });
      } catch (error) {
        if (owner !== state.setLoadRevision) return false;
        throw error;
      }
    },

    editor_current_default({ state, commit }) {
      commit("set_load_invalidate");
      commit("editor_loaded", {
        current: "",
        temp: "",
        config: { ...buildEditorConfig(state), pages: [createEditorPage()] }
      });
    },

    async editor_load_set(
      { state, commit },
      request?: { current: string; temp: string; owner: number }
    ) {
      if (!request) commit("set_load_invalidate");
      const { current, temp, owner } = request ?? {
        current: state.editor.current,
        temp: state.editor.temp,
        owner: state.setLoadRevision
      };
      if (owner !== state.setLoadRevision) return false;
      try {
        const normalized = normalizeConfigFile(await storageService.getConfigFile(temp));
        if (owner !== state.setLoadRevision || !normalized) return false;
        commit("editor_loaded", { current, temp, config: normalized });
        return true;
      } catch (error) {
        if (owner !== state.setLoadRevision) return false;
        throw error;
      }
    },

    async editor_save({ state, commit }) {
      const config = buildEditorConfig(state);
      const snapshot = serializeEditorConfig(config);
      await storageService.saveSet(state.editor.temp, state.editor.current, config);
      commit("editor_mark_clean", snapshot);
      Telemetry.outcome({
        kind: "set_saved",
        result: "completed",
        source: "edited",
        count_bucket: countBucket(state.editor.pages)
      });
    },

    async editor_save_as({ state }, title: string) {
      const parts = state.editor.current.split("§");
      parts[parts.length - 1] = title;
      const current = parts.join("§");
      if (current === state.editor.current) {
        throw new Error("Название копии должно отличаться от исходного");
      }
      const config = buildEditorConfig(state);
      const snapshot = serializeEditorConfig(config);
      await storageService.saveSet(state.editor.temp, current, config, true);
      Telemetry.outcome({
        kind: "set_saved",
        result: "completed",
        source: "created",
        count_bucket: countBucket(state.editor.pages)
      });
      return {
        current,
        hasChanges: serializeEditorConfig(buildEditorConfig(state)) !== snapshot
      };
    },

    editor_copy_page({ state, commit }) {
      const pages = [...(state.editor.pages ?? [])];
      const pageIndex = clampPageIndex(state.editor.page, pages.length);
      const currentPage = pages[pageIndex] ?? createEditorPage();
      const nextPage = clonePage(currentPage, true);
      pages.splice(pageIndex + 1, 0, nextPage);
      commit("editor_pages", pages);
      commit("editor_page", pageIndex + 1);
    },

    editor_delete_page({ state, commit }) {
      const pages = [...(state.editor.pages ?? [])];
      const pageIndex = clampPageIndex(state.editor.page, pages.length);
      const currentPage = pages[pageIndex] ?? createEditorPage();

      if (pages.length <= 1) {
        pages.splice(
          0,
          pages.length,
          createEditorPage(
            currentPage.mode,
            currentPage.columns,
            currentPage.rows,
            currentPage.topColumns,
            currentPage.bottomColumns
          )
        );
        commit("editor_pages", pages);
        commit("editor_page", 0);
        return;
      }

      pages.splice(pageIndex, 1);
      commit("editor_pages", pages);
      commit("editor_page", Math.max(0, Math.min(pageIndex, pages.length - 1)));
    },

    async open_file({ state, commit, dispatch }, request: SetLoadRequest) {
      if (typeof request === "string") commit("set_load_invalidate");
      const { file, owner } =
        typeof request === "string" ? { file: request, owner: state.setLoadRevision } : request;
      if (owner !== state.setLoadRevision) return false;
      try {
        const config = normalizeConfigFile(await storageService.getConfigFile(file));
        if (owner !== state.setLoadRevision || !config) return false;
        if (typeof request !== "string" && request.withEditor) {
          const loaded = await dispatch("editor_current", { file, owner });
          if (owner !== state.setLoadRevision || !loaded) return false;
        }
        commit("explorer_loaded", config);
        return true;
      } catch (error) {
        if (owner !== state.setLoadRevision) return false;
        throw error;
      }
    }
  },
  plugins: [
    (currentStore) => {
      currentStore.subscribe((mutation) => {
        if (!fields.find(({ commit }) => mutation.type === commit)) return;
        eStore.set(mutation.type, mutation.payload);
      });
    }
  ]
});

export default store;

for (const field of fields) {
  store.commit(field.commit, eStore.get(field.commit, field.default));
}

if (!eStore.has("voiceRu")) {
  store.commit("voiceRu", eStore.get("voice", "alena"));
}
if (!eStore.has("voiceEn")) {
  store.commit("voiceEn", "john");
}

interface Field<T> {
  commit: string;
  default: T;
}

function createEditorPage(
  mode: PageMode = "standard",
  columns = 3,
  rows = 3,
  topColumns?: number,
  bottomColumns?: number
): SetPage {
  const normalizedRows = mode === "match" ? 2 : rows;
  return normalizePage({
    mode,
    columns,
    rows: normalizedRows,
    topColumns,
    bottomColumns,
    cards: [createPlaceholderCard()]
  });
}

function buildEditorConfig(state: LINKaStore): ConfigFile {
  return {
    pages: (state.editor.pages ?? []).map((page) => normalizePage(page)),
    directSet: state.editor.isDirectSet,
    withoutSpace: state.editor.isWithoutSpace,
    quizAutoNext: state.editor.quizAutoNext,
    quizReadQuestion: state.editor.quizReadQuestion,
    description: state.editor.description,
    version: CURRENT_SET_VERSION
  };
}

function clampPageIndex(page: number, length: number): number {
  if (!length) return 0;
  return Math.max(0, Math.min(length - 1, page ?? 0));
}

function countBucket(
  pages: SetPage[]
): "one" | "two_to_five" | "six_to_twenty" | "more_than_twenty" {
  const count = pages.reduce((total, page) => total + page.cards.length, 0);
  if (count <= 1) return "one";
  if (count <= 5) return "two_to_five";
  if (count <= 20) return "six_to_twenty";
  return "more_than_twenty";
}
