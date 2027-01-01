import { defineStore } from "pinia";
import { computed, reactive, toRefs } from "vue";
import { v4 as uuid } from "uuid";
import { normalizeTypingLayout, type TypingLayout } from "@/common/typingLayout";
import type { LINKaStore, Side, SetLoadRequest } from "./LINKaStore";
import {
  hydrateSettings,
  persistSetting,
  settingsSnapshot,
  type PersistedKey
} from "./settingsPersistence";
import { storageService } from "@/frontend/services/card-storage-service";
import { DEFAULT_COLORS } from "@/frontend/plugins/visualDefaults";
import { ipcRenderer } from "electron";
import { Telemetry } from "@/frontend/utils/Telemetry";
import { serializeEditorConfig } from "@/frontend/utils/editorLogic";
import { countHiddenCards, resizePage, type PageResize } from "@/frontend/utils/gridResize";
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

export const useLooksStore = defineStore("looks", () => {
  const state = reactive<LINKaStore>({
    setLoadRevision: 0,
    popupVersion: 0,
    defaultSetsDownloaded: 0,
    pcHash: "unknow",
    telemetryConsent: "unknown",
    firstCalibrate: false,
    colors: { ...DEFAULT_COLORS },
    voiceRu: "alena",
    voiceEn: "john",
    typingLayout: normalizeTypingLayout(undefined),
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
      up: ["ArrowUp", "joyaxis1-"],
      down: ["ArrowDown", "joyaxis1+"],
      left: ["ArrowLeft", "joyaxis0-"],
      right: ["ArrowRight", "joyaxis0+"],
      enter: ["Enter", "joy0"]
    },
    editor: {
      current: "",
      temp: "",
      isNew: false,
      pages: [createEditorPage()],
      page: 0,
      quizAutoNext: true,
      quizReadQuestion: true,
      isDirectSet: false,
      isWithoutSpace: false,
      hidden: {}
    },
    explorer: { page: 0, interactionBlocked: false, config: undefined },
    layoutSettings: { isOpened: false, hasChanges: false, fontSize: 24, fontBold: true }
  });
  state.editor.cleanSnapshot = serializeEditorConfig(buildEditorConfig(state));
  let initialized = false;
  const editorHasChanges = computed(
    () =>
      state.editor.cleanSnapshot !== undefined &&
      serializeEditorConfig(buildEditorConfig(state)) !== state.editor.cleanSnapshot
  );

  /** Page ids come from the file, so one may be called "constructor". */
  function hiddenOn(pageId: string) {
    return Object.hasOwn(state.editor.hidden, pageId) ? state.editor.hidden[pageId] : undefined;
  }

  const hiddenCardCount = computed(() =>
    state.editor.pages.reduce((total, page) => total + countHiddenCards(hiddenOn(page.id)), 0)
  );

  function initializeSettings(): void {
    if (initialized) return;
    hydrateSettings(state);
    const snapshot = settingsSnapshot(state);
    for (const key of Object.keys(snapshot) as PersistedKey[]) {
      // Read-time layout migration preserves the saved rollback preference.
      if (key === "typingLayout") continue;
      persistSetting(key, snapshot[key]);
    }
    initialized = true;
    ipcRenderer.send("button_timeout", state.button.timeout);
    ipcRenderer.send("button_multiply_scale", state.button.multiplyScale);
  }

  function persistChanges(before: ReturnType<typeof settingsSnapshot>): void {
    if (!initialized) return;
    const after = settingsSnapshot(state);
    for (const key of Object.keys(after) as PersistedKey[]) {
      if (JSON.stringify(before[key]) !== JSON.stringify(after[key]))
        persistSetting(key, after[key]);
    }
  }

  function updateButton(patch: Partial<LINKaStore["button"]>): void {
    const before = settingsSnapshot(state);
    Object.assign(state.button, patch);
    if ("dwellIndicator" in patch) {
      state.button.dwellIndicator = patch.dwellIndicator === "circle" ? "circle" : "inward";
    }
    if ("pageTurnMode" in patch) {
      state.button.pageTurnMode =
        patch.pageTurnMode === "hidden" || patch.pageTurnMode === "mouseOnly"
          ? patch.pageTurnMode
          : "mouseAndEyes";
    }
    persistChanges(before);
    if (!initialized) return;
    if ("timeout" in patch) ipcRenderer.send("button_timeout", state.button.timeout);
    if ("multiplyScale" in patch) {
      ipcRenderer.send("button_multiply_scale", state.button.multiplyScale);
    }
    if ("enabled" in patch) Telemetry.product("toggleGazeLock");
    if ("eyeSelect" in patch) Telemetry.product("settingsToggleEyeChoose");
    if ("eyeActivation" in patch) Telemetry.product("settingsToggleEyeActivation");
    if ("joystickActivation" in patch) Telemetry.product("settingsToggleJoystickActivation");
    if ("keyboardActivation" in patch) Telemetry.product("settingsToggleKeyboardActivation");
    if ("mouseActivation" in patch) Telemetry.product("settingsToggleMouseActivation");
    if ("pageTurnMode" in patch) Telemetry.product("settingsTogglePageTurnMode");
    if ("clickSound" in patch) Telemetry.product("settingsToggleTypeSound");
    if ("multiplyScale" in patch) Telemetry.product("settingsToggleEyeScale");
  }

  function updateUI(
    patch: Partial<Pick<LINKaStore["ui"], "outputLine" | "outputPosition" | "exitButton">>
  ): void {
    const before = settingsSnapshot(state);
    Object.assign(state.ui, patch);
    if ("outputPosition" in patch) {
      state.ui.outputPosition = patch.outputPosition === "bottom" ? "bottom" : "top";
    }
    persistChanges(before);
    if (!initialized) return;
    if ("outputLine" in patch) Telemetry.product("toggleOutputLine");
    if ("exitButton" in patch) Telemetry.product("settingsToggleEyeExit");
  }

  function setUIDisabled(disabled: boolean): void {
    state.ui.disabled = disabled;
  }

  function setGazeSuspension(owner: "tools" | "updater", suspended: boolean): void {
    state.ui.gazeSuspensions[owner] = suspended;
    state.ui.gazeSuspended = state.ui.gazeSuspensions.tools || state.ui.gazeSuspensions.updater;
  }

  function updateColors(patch: Partial<LINKaStore["colors"]>): void {
    const before = settingsSnapshot(state);
    Object.assign(state.colors, patch);
    persistChanges(before);
  }

  function updateLayoutSettings(patch: Partial<LINKaStore["layoutSettings"]>): void {
    const before = settingsSnapshot(state);
    Object.assign(state.layoutSettings, patch);
    persistChanges(before);
  }

  function setVoice(language: "ru" | "en", voice: string): void {
    const before = settingsSnapshot(state);
    if (language === "ru") state.voiceRu = voice;
    else state.voiceEn = voice;
    persistChanges(before);
  }

  function setTypingLayout(value: TypingLayout): void {
    const layout = normalizeTypingLayout(value);
    if (initialized) persistSetting("typingLayout", layout);
    state.typingLayout = layout;
  }

  function setSelectedKey(side: Side | undefined): void {
    state.selectedKey = side;
  }

  function setKeyMapping(side: Side, codes: string[]): void {
    if (initialized) persistSetting(`keyMapping_${side}`, codes);
    state.keyMapping[side] = [...codes];
  }

  function addKeyBinding(code: string): void {
    const side = state.selectedKey;
    if (!side || code === "Escape") return;
    if (!Object.values(state.keyMapping).some((codes) => codes.includes(code))) {
      setKeyMapping(side, [...state.keyMapping[side], code]);
    }
    state.selectedKey = undefined;
  }

  function removeKeyBinding(side: Side, code: string): void {
    setKeyMapping(
      side,
      state.keyMapping[side].filter((value) => value !== code)
    );
    state.selectedKey = undefined;
  }

  function setActivationHash(hash: string): void {
    if (initialized) persistSetting("pcHash", hash);
    state.pcHash = hash;
  }

  function setPopupVersion(version: number): void {
    if (initialized) persistSetting("popupVersion", version);
    state.popupVersion = version;
  }

  function setDefaultSetsDownloaded(version: number): void {
    if (initialized) persistSetting("defaultSetsDownloaded", version);
    state.defaultSetsDownloaded = version;
  }

  function setFirstCalibration(value: boolean): void {
    if (initialized) persistSetting("first_calibrate", value);
    state.firstCalibrate = value;
  }

  async function loadTelemetryPreference(): Promise<void> {
    if (initialized)
      state.telemetryConsent = normalizeTelemetryConsent(await Telemetry.getPreference());
  }

  async function setTelemetryPreference(
    value: Exclude<TelemetryConsent, "unknown">
  ): Promise<void> {
    if (initialized) {
      state.telemetryConsent = normalizeTelemetryConsent(await Telemetry.setPreference(value));
    }
  }

  function invalidateSetLoad(owner?: number): number {
    if (owner === undefined || owner === state.setLoadRevision) state.setLoadRevision++;
    return state.setLoadRevision;
  }

  function applyEditor(current: string, temp: string, config: ConfigFile, isNew = false): void {
    const previousTemp = state.editor.temp;
    const editor = {
      current,
      temp,
      isNew,
      pages: config.pages ?? [createEditorPage()],
      description: config.description,
      isWithoutSpace: !!config.withoutSpace,
      isDirectSet: !!config.directSet,
      quizAutoNext: config.quizAutoNext ?? true,
      quizReadQuestion: config.quizReadQuestion ?? false,
      page: 0,
      hidden: {}
    };
    Object.assign(state.editor, editor, {
      cleanSnapshot: serializeEditorConfig(buildEditorConfig({ ...state, editor }))
    });
    if (previousTemp !== temp) void discardTemp(previousTemp);
  }

  /** Every open set has a full copy on disk, so one nobody edits any more must go. */
  async function discardTemp(temp: string): Promise<void> {
    if (!temp) return;
    try {
      await storageService.removeTemp(temp);
    } catch (error) {
      console.error(error);
    }
  }

  function resetEditor(): void {
    invalidateSetLoad();
    applyEditor("", "", { ...buildEditorConfig(state), pages: [createEditorPage()] });
  }

  async function readEditor(
    current: string,
    temp: string,
    owner: number,
    isNew = false
  ): Promise<boolean> {
    try {
      if (owner !== state.setLoadRevision) return false;
      const config = normalizeConfigFile(await storageService.getConfigFile(temp));
      if (owner !== state.setLoadRevision || !config) return false;
      applyEditor(current, temp, config, isNew);
      return true;
    } catch (error) {
      if (owner !== state.setLoadRevision) return false;
      throw error;
    } finally {
      if (state.editor.temp !== temp) void discardTemp(temp);
    }
  }

  async function createSet(file: string): Promise<boolean> {
    const owner = invalidateSetLoad();
    const current = file + ".linka";
    try {
      const temp = await storageService.defaultToTemp(current);
      return await readEditor(current, temp, owner, true);
    } catch (error) {
      if (owner !== state.setLoadRevision) return false;
      throw error;
    }
  }

  async function loadEditor(request: SetLoadRequest): Promise<boolean> {
    const { file, owner } =
      typeof request === "string" ? { file: request, owner: invalidateSetLoad() } : request;
    if (owner !== state.setLoadRevision) return false;
    try {
      const temp = await storageService.copyToTemp(file);
      return await readEditor(file, temp, owner);
    } catch (error) {
      if (owner !== state.setLoadRevision) return false;
      throw error;
    }
  }

  async function loadExplorer(request: SetLoadRequest): Promise<boolean> {
    const { file, owner } =
      typeof request === "string" ? { file: request, owner: invalidateSetLoad() } : request;
    if (owner !== state.setLoadRevision) return false;
    let temp = "";
    try {
      const config = normalizeConfigFile(await storageService.getConfigFile(file));
      if (owner !== state.setLoadRevision || !config) return false;
      if (typeof request !== "string" && request.withEditor) {
        temp = await storageService.copyToTemp(file);
        if (owner !== state.setLoadRevision) return false;
        const editorConfig = normalizeConfigFile(await storageService.getConfigFile(temp));
        if (owner !== state.setLoadRevision || !editorConfig) return false;
        applyEditor(file, temp, editorConfig);
      }
      state.explorer.config = config;
      const keepPage = typeof request !== "string" && request.keepPage;
      state.explorer.page = keepPage
        ? clampPageIndex(state.explorer.page, config.pages?.length ?? 0)
        : 0;
      if (!keepPage) state.ui.outputLine = !config.directSet;
      return true;
    } catch (error) {
      if (owner !== state.setLoadRevision) return false;
      throw error;
    } finally {
      if (state.editor.temp !== temp) void discardTemp(temp);
    }
  }

  function updateEditor(patch: Partial<LINKaStore["editor"]>): void {
    if (
      ("current" in patch && patch.current !== state.editor.current) ||
      ("temp" in patch && patch.temp !== state.editor.temp)
    )
      invalidateSetLoad();
    Object.assign(state.editor, patch);
  }

  function resizeEditorPage(index: number, patch: PageResize): void {
    const pages = [...state.editor.pages];
    let page = pages[index] ?? createEditorPage();
    // A set merged with its own copy has pages with equal ids; hidden cards need a unique one.
    if (pages.some((other, position) => position !== index && other.id === page.id))
      page = { ...page, id: uuid() };
    const resized = resizePage(page, hiddenOn(page.id), patch);
    pages[index] = resized.page;
    const others = Object.entries(state.editor.hidden).filter(([id]) => id !== page.id);
    const hidden = Object.fromEntries(
      resized.hidden ? [...others, [page.id, resized.hidden]] : others
    );
    updateEditor({ pages, hidden });
  }

  function selectEditorPage(page: number): void {
    state.editor.page = page;
  }

  function copyEditorPage(): void {
    const pages = [...state.editor.pages];
    const index = clampPageIndex(state.editor.page, pages.length);
    pages.splice(index + 1, 0, clonePage(pages[index] ?? createEditorPage(), true));
    updateEditor({ pages, page: index + 1 });
  }

  function deleteEditorPage(): void {
    const pages = [...state.editor.pages];
    const index = clampPageIndex(state.editor.page, pages.length);
    const current = pages[index] ?? createEditorPage();
    if (pages.length <= 1) {
      updateEditor({
        pages: [
          createEditorPage(
            current.mode,
            current.columns,
            current.rows,
            current.topColumns,
            current.bottomColumns
          )
        ],
        page: 0
      });
      return;
    }
    pages.splice(index, 1);
    updateEditor({ pages, page: Math.max(0, Math.min(index, pages.length - 1)) });
  }

  async function saveEditor(): Promise<void> {
    const config = buildEditorConfig(state);
    const snapshot = serializeEditorConfig(config);
    const count = countBucket(config.pages ?? []);
    const { current, temp, isNew } = state.editor;
    const owner = state.setLoadRevision;
    if (isNew) await storageService.saveSet(temp, current, config, true);
    else await storageService.saveSet(temp, current, config);
    if (temp === state.editor.temp) state.editor.isNew = false;
    if (
      owner === state.setLoadRevision &&
      current === state.editor.current &&
      temp === state.editor.temp
    ) {
      state.editor.cleanSnapshot = snapshot;
      if (!editorHasChanges.value) state.editor.hidden = {};
    }
    if (initialized)
      Telemetry.outcome({
        kind: "set_saved",
        result: "completed",
        source: "edited",
        count_bucket: count
      });
  }

  /** Saves the set and closes the settings. Returns false when they stay open. */
  async function closeLayoutSettings(confirm: () => Promise<boolean>): Promise<boolean> {
    const owner = state.setLoadRevision;
    const mode = state.editor.pages[state.explorer.page]?.mode;
    // Reloading would restart an exercise in progress, so an unchanged one is only closed.
    if ((mode !== "sequence" && mode !== "categories") || editorHasChanges.value) {
      if (hiddenCardCount.value && !(await confirm())) return false;
      if (owner !== state.setLoadRevision) return false;
      await saveEditor();
      // Changes made during the write are not in the file yet.
      if (owner !== state.setLoadRevision || editorHasChanges.value) return false;
      const file = state.editor.current;
      if (file && !(await loadExplorer({ file, owner: invalidateSetLoad(), keepPage: true })))
        return false;
      // Neither are changes made while the explorer was being refreshed.
      if (editorHasChanges.value) return false;
    }
    updateLayoutSettings({ isOpened: false });
    return true;
  }

  async function saveEditorAs(title: string): Promise<{ current: string; hasChanges: boolean }> {
    const source = state.editor.current;
    const owner = state.setLoadRevision;
    const parts = source.split("§");
    parts[parts.length - 1] = title;
    const current = parts.join("§");
    if (current === state.editor.current) {
      throw new Error("Название копии должно отличаться от исходного");
    }
    const config = buildEditorConfig(state);
    const snapshot = serializeEditorConfig(config);
    const count = countBucket(config.pages ?? []);
    const temp = state.editor.temp;
    await storageService.saveSet(temp, current, config, true);
    if (initialized)
      Telemetry.outcome({
        kind: "set_saved",
        result: "completed",
        source: "created",
        count_bucket: count
      });
    return {
      current,
      hasChanges:
        owner !== state.setLoadRevision ||
        source !== state.editor.current ||
        temp !== state.editor.temp ||
        serializeEditorConfig(buildEditorConfig(state)) !== snapshot
    };
  }

  function setExplorerPage(page: number): void {
    state.explorer.page = page;
  }

  function setExplorerBlocked(blocked: boolean): void {
    state.explorer.interactionBlocked = blocked;
  }

  return {
    ...toRefs(state),
    editorHasChanges,
    hiddenCardCount,
    initializeSettings,
    updateButton,
    updateUI,
    setUIDisabled,
    setGazeSuspension,
    updateColors,
    updateLayoutSettings,
    setVoice,
    setTypingLayout,
    setSelectedKey,
    setKeyMapping,
    addKeyBinding,
    removeKeyBinding,
    setActivationHash,
    setPopupVersion,
    setDefaultSetsDownloaded,
    setFirstCalibration,
    loadTelemetryPreference,
    setTelemetryPreference,
    invalidateSetLoad,
    resetEditor,
    createSet,
    loadEditor,
    loadExplorer,
    updateEditor,
    resizeEditorPage,
    selectEditorPage,
    copyEditorPage,
    deleteEditorPage,
    saveEditor,
    saveEditorAs,
    closeLayoutSettings,
    setExplorerPage,
    setExplorerBlocked
  };
});

function createEditorPage(
  mode: PageMode = "standard",
  columns = 3,
  rows = 3,
  topColumns?: number,
  bottomColumns?: number
): SetPage {
  return normalizePage({
    mode,
    columns,
    rows: mode === "match" ? 2 : rows,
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
  return length ? Math.max(0, Math.min(length - 1, page ?? 0)) : 0;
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
