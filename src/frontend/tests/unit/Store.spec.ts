import chai from "chai";
import { ipcRenderer } from "electron";
import { storageService } from "@/frontend/services/card-storage-service";
import { CardType, CURRENT_SET_VERSION, normalizePage } from "@/common/interfaces/ConfigFile";
import store from "@/frontend/store";
import { eStore } from "@/frontend/store/eStore";
import { Telemetry } from "@/frontend/utils/Telemetry";

const expect = chai.expect;
const send = ipcRenderer.send as unknown as ReturnType<typeof vi.fn>;
const storage = storageService as unknown as Record<string, ReturnType<typeof vi.fn>>;
const setTelemetryPreference = Telemetry.setPreference as unknown as ReturnType<typeof vi.fn>;

vi.mock("@/frontend/services/card-storage-service", () => ({
  storageService: {
    copyToTemp: vi.fn(),
    defaultToTemp: vi.fn(),
    getConfigFile: vi.fn(),
    saveSet: vi.fn()
  }
}));

vi.mock("@/frontend/utils/Telemetry", () => ({
  Telemetry: {
    product: vi.fn(),
    outcome: vi.fn(),
    getPreference: vi.fn(async () => "unknown"),
    setPreference: vi.fn(async (preference: "enabled" | "disabled") => preference)
  }
}));

describe("store", () => {
  beforeEach(() => {
    resetStoreState();
    Object.values(storage).forEach((mock) => mock.mockReset());
    send.mockReset();
  });

  it("updates button timeout and notifies Electron backend", () => {
    store.commit("button_timeout", 2500);

    expect(store.state.button.timeout).to.equal(2500);
    expect(send.mock.calls[0]).to.deep.equal(["button_timeout", 2500]);
  });

  it("persists the chosen dwell indicator without changing activation timing", () => {
    expect(store.state.button.dwellIndicator).to.equal("inward");
    store.commit("button_dwellIndicator", "circle");
    expect(store.state.button.dwellIndicator).to.equal("circle");
    expect(eStore.get("button_dwellIndicator")).to.equal("circle");
    expect(store.state.button.timeout).to.equal(1000);
    expect(send.mock.calls).to.have.length(0);
    store.commit("button_dwellIndicator", "unsupported");
    expect(store.state.button.dwellIndicator).to.equal("inward");
  });

  it("keeps legacy local consent unknown until the main-process V3 preference is confirmed", async () => {
    setTelemetryPreference.mockClear();

    await store.dispatch("setTelemetryPreference", "enabled");

    expect(store.state.telemetryConsent).to.equal("enabled");
    expect(eStore.has("telemetryConsent")).to.equal(false);
    expect(setTelemetryPreference.mock.calls[0]).to.deep.equal(["enabled"]);
  });

  it("does not treat an existing activation hash as telemetry consent", () => {
    store.commit("pcHash", "00000000-0000-4000-8000-000000000000");
    store.commit("telemetryConsent", "invalid persisted value");

    expect(store.state.telemetryConsent).to.equal("unknown");
  });

  it("uses mouse and eyes as the default page turn mode and updates it", () => {
    expect(store.state.button.pageTurnMode).to.equal("mouseAndEyes");

    store.commit("button_pageTurnMode", "mouseOnly");

    expect(store.state.button.pageTurnMode).to.equal("mouseOnly");
    store.commit("button_pageTurnMode", "hidden");
    expect(store.state.button.pageTurnMode).to.equal("hidden");
    expect(eStore.get("button_pageTurnMode")).to.equal("hidden");
  });

  for (const mode of ["hidden", "mouseOnly", "mouseAndEyes"] as const) {
    it(`persists and restores page turn mode ${mode}`, async () => {
      store.commit("button_pageTurnMode", mode);
      expect(eStore.get("button_pageTurnMode")).to.equal(mode);

      vi.resetModules();
      const { default: restartedStore } = await import("@/frontend/store");

      expect(restartedStore.state.button.pageTurnMode).to.equal(mode);
    });
  }

  it("restores the default page turn mode when the setting is absent", async () => {
    eStore.delete("button_pageTurnMode");
    vi.resetModules();
    const { default: restartedStore } = await import("@/frontend/store");

    expect(restartedStore.state.button.pageTurnMode).to.equal("mouseAndEyes");
  });

  it("toggles output line and gaze lock through actions", async () => {
    await store.dispatch("interface_outputLine");
    await store.dispatch("button_enabled");

    expect(store.state.ui.outputLine).to.equal(false);
    expect(store.state.button.enabled).to.equal(false);
  });

  for (const position of ["top", "bottom"] as const) {
    it(`persists and restores output position ${position} independently of sets`, async () => {
      store.commit("ui_outputPosition", position);
      expect(eStore.get("ui_outputPosition")).to.equal(position);
      store.commit("explorer_config", { version: "2.0", columns: 1, rows: 1, cards: [] });
      expect(store.state.ui.outputPosition).to.equal(position);
      vi.resetModules();
      const { default: restartedStore } = await import("@/frontend/store");
      expect(restartedStore.state.ui.outputPosition).to.equal(position);
    });
  }

  it("defaults absent or invalid output position to top", async () => {
    eStore.delete("ui_outputPosition");
    vi.resetModules();
    const { default: restartedStore } = await import("@/frontend/store");
    expect(restartedStore.state.ui.outputPosition).to.equal("top");
    restartedStore.commit("ui_outputPosition", "invalid");
    expect(restartedStore.state.ui.outputPosition).to.equal("top");
  });

  it("adds unique key bindings and prevents duplicates across sides", async () => {
    store.commit("selectedKey", "down");

    await store.dispatch("keymap_push", { side: "down", code: "KeyS" });
    await store.dispatch("keymap_push", { side: "left", code: "KeyS" });

    expect(store.state.keyMapping.down).to.deep.equal(["ArrowDown", "KeyS"]);
    expect(store.state.keyMapping.left).to.deep.equal(["ArrowLeft"]);
    expect(store.state.selectedKey).to.equal(undefined);
  });

  it("removes key bindings", async () => {
    store.commit("keyMapping_right", ["ArrowRight", "KeyD"]);
    store.commit("selectedKey", "right");

    await store.dispatch("keymap_remove", { side: "right", code: "KeyD" });

    expect(store.state.keyMapping.right).to.deep.equal(["ArrowRight"]);
    expect(store.state.selectedKey).to.equal(undefined);
  });

  it("creates a new editor file and loads normalized config", async () => {
    storage.defaultToTemp.mockResolvedValue("tmp-new.linka");
    storage.getConfigFile.mockResolvedValue({
      version: "2.0",
      columns: 1,
      rows: 1,
      withoutSpace: true,
      cards: [{ id: "card-1", cardType: CardType.AudioCard, title: "one" }]
    });

    await store.dispatch("editor_new_file", "folder§new-set");

    expect(storage.defaultToTemp.mock.calls[0]).to.deep.equal(["folder§new-set.linka"]);
    expect(store.state.editor.current).to.equal("folder§new-set.linka");
    expect(store.state.editor.temp).to.equal("tmp-new.linka");
    expect(store.state.editor.isWithoutSpace).to.equal(true);
    expect(store.state.editor.pages).to.have.length(1);
    expect(store.state.editor.pages[0].cards[0].title).to.equal("one");
  });

  it("opens existing editor file through temp copy", async () => {
    storage.copyToTemp.mockResolvedValue("tmp-copy.linka");
    storage.getConfigFile.mockResolvedValue({
      version: CURRENT_SET_VERSION,
      withoutSpace: false,
      directSet: true,
      quizAutoNext: false,
      quizReadQuestion: true,
      description: "description",
      pages: [
        {
          id: "page-1",
          mode: "quiz",
          columns: 1,
          rows: 1,
          question: "Question?",
          cards: [{ id: "card-1", cardType: CardType.AudioCard, answer: true }]
        }
      ]
    });

    await store.dispatch("editor_current", "source.linka");

    expect(storage.copyToTemp.mock.calls[0]).to.deep.equal(["source.linka"]);
    expect(store.state.editor.current).to.equal("source.linka");
    expect(store.state.editor.temp).to.equal("tmp-copy.linka");
    expect(store.state.editor.isDirectSet).to.equal(true);
    expect(store.state.editor.quizAutoNext).to.equal(false);
    expect(store.state.editor.quizReadQuestion).to.equal(true);
    expect(store.state.editor.description).to.equal("description");
    expect(store.state.editor.pages[0].question).to.equal("Question?");
  });

  it("saves current editor config", async () => {
    store.commit("editor_current", "current.linka");
    store.commit("editor_temp", "tmp.linka");
    store.commit("editor_description", "description");
    store.commit("editor_isDirectSet", true);
    store.commit("editor_isWithoutSpace", true);
    store.commit("editor_quizAutoNext", false);
    store.commit("editor_quizReadQuestion", true);
    store.commit("editor_pages", [
      normalizePage({
        id: "page-1",
        mode: "standard",
        columns: 1,
        rows: 1,
        cards: [{ id: "card-1", cardType: CardType.AudioCard, title: "one" }]
      })
    ]);

    await store.dispatch("editor_save");

    expect(storage.saveSet.mock.calls[0][0]).to.equal("tmp.linka");
    expect(storage.saveSet.mock.calls[0][1]).to.equal("current.linka");
    expect(storage.saveSet.mock.calls[0][2]).to.deep.include({
      directSet: true,
      withoutSpace: true,
      quizAutoNext: false,
      quizReadQuestion: true,
      description: "description",
      version: CURRENT_SET_VERSION
    });
    expect(storage.saveSet.mock.calls[0][2].pages[0].cards[0].title).to.equal("one");
  });

  for (const dirty of [false, true]) {
    it(`save A preserves ${dirty ? "dirty" : "clean"} editor B after navigation`, async () => {
      const pages = [
        normalizePage({
          id: "saved-page",
          columns: 1,
          rows: 1,
          cards: [{ id: "saved-card", cardType: CardType.AudioCard, title: "saved" }]
        })
      ];
      storage.copyToTemp.mockImplementation(async (file) => `tmp-${file}`);
      storage.getConfigFile.mockImplementation(async (temp) => ({
        version: CURRENT_SET_VERSION,
        withoutSpace: false,
        description: temp,
        pages
      }));
      await store.dispatch("editor_current", "A.linka");
      store.commit("editor_description", "saved A");
      let finish!: () => void;
      storage.saveSet.mockImplementationOnce(
        () => new Promise<void>((resolve) => (finish = resolve))
      );

      const saving = store.dispatch("editor_save");
      await store.dispatch("editor_current", "B.linka");
      const baselineB = store.state.editor.cleanSnapshot;
      if (dirty) store.commit("editor_description", "unsaved B");
      expect(store.getters.editor_hasChanges).to.equal(dirty);
      finish();
      await saving;

      expect(storage.saveSet.mock.calls).to.have.length(1);
      expect(storage.saveSet.mock.calls[0]).to.deep.equal([
        "tmp-A.linka",
        "A.linka",
        {
          version: CURRENT_SET_VERSION,
          withoutSpace: false,
          directSet: false,
          quizAutoNext: true,
          quizReadQuestion: false,
          description: "saved A",
          pages
        }
      ]);
      expect(store.state.editor.current).to.equal("B.linka");
      expect(store.state.editor.temp).to.equal("tmp-B.linka");
      expect(store.state.editor.description).to.equal(dirty ? "unsaved B" : "tmp-B.linka");
      expect(store.state.editor.cleanSnapshot).to.equal(baselineB);
      expect(store.getters.editor_hasChanges).to.equal(dirty);
    });
  }

  for (const action of ["editor_save", "editor_save_as"]) {
    it(`${action} reports the saved card count rather than edits made during storage`, async () => {
      store.commit("editor_pages", [
        normalizePage({
          columns: 1,
          rows: 1,
          cards: [{ id: "saved-card", cardType: CardType.AudioCard, title: "saved" }]
        })
      ]);
      let finish!: () => void;
      storage.saveSet.mockImplementationOnce(
        () => new Promise<void>((resolve) => (finish = resolve))
      );
      vi.mocked(Telemetry.outcome).mockClear();

      const saving = store.dispatch(action, "copy.linka");
      store.commit("editor_pages", [
        normalizePage({
          columns: 2,
          rows: 1,
          cards: [
            { id: "new-card-1", cardType: CardType.AudioCard, title: "new one" },
            { id: "new-card-2", cardType: CardType.AudioCard, title: "new two" }
          ]
        })
      ]);
      finish();
      await saving;

      expect(storage.saveSet.mock.calls[0][2].pages[0].cards).to.have.length(1);
      expect(store.state.editor.pages[0].cards).to.have.length(2);
      expect(store.getters.editor_hasChanges).to.equal(true);
      const completed = vi
        .mocked(Telemetry.outcome)
        .mock.calls.find(([outcome]) => outcome.kind === "set_saved" && outcome.result === "completed");
      expect(completed?.[0].count_bucket).to.equal("one");
    });
  }

  it("saves editor config under a new path", async () => {
    store.commit("editor_current", "folder§old.linka");
    store.commit("editor_temp", "tmp.linka");

    store.commit("editor_description", "copy content");
    const baseline = store.state.editor.cleanSnapshot;
    const result = await store.dispatch("editor_save_as", "new.linka");

    expect(result).to.deep.equal({ current: "folder§new.linka", hasChanges: false });
    expect(storage.saveSet.mock.calls[0][1]).to.equal("folder§new.linka");
    expect(storage.saveSet.mock.calls[0][3]).to.equal(true);
    expect(store.state.editor.cleanSnapshot).to.equal(baseline);
    expect(store.getters.editor_hasChanges).to.equal(true);
    expect(store.state.editor.current).to.equal("folder§old.linka");
    expect(store.state.editor.temp).to.equal("tmp.linka");
  });

  it("passes create-only across the existing IPC save path and defaults ordinary saves to overwrite", async () => {
    const { storageService: bridge } = await vi.importActual<
      typeof import("@/frontend/services/card-storage-service")
    >("@/frontend/services/card-storage-service");
    const config = { version: CURRENT_SET_VERSION, withoutSpace: false, pages: [] };
    for (const createOnly of [true, undefined]) {
      await bridge.saveSet("tmp.linka", "copy.linka", config, createOnly);
      expect(vi.mocked(ipcRenderer.invoke).mock.calls.at(-1)).to.deep.equal([
        "storage:saveSet",
        "tmp.linka",
        "copy.linka",
        config,
        createOnly ?? false
      ]);
    }
  });

  it("refuses the original name even before a new original file has been saved", async () => {
    store.commit("editor_current", "folder§new.linka");
    store.commit("editor_temp", "tmp.linka");
    const baseline = store.state.editor.cleanSnapshot;
    store.commit("editor_description", "unsaved notes");
    const failure = await store.dispatch("editor_save_as", "new.linka").catch((error) => error);
    expect(failure).to.be.instanceOf(Error);
    expect(storage.saveSet.mock.calls).to.have.length(0);
    expect(store.state.editor.cleanSnapshot).to.equal(baseline);
    expect(store.getters.editor_hasChanges).to.equal(true);
  });

  it("detects edits relative to the copy even when they restore the original clean baseline", async () => {
    const baseline = store.state.editor.cleanSnapshot;
    store.commit("editor_description", "copy notes");
    let finish!: () => void;
    storage.saveSet.mockImplementationOnce(
      () => new Promise<void>((resolve) => (finish = resolve))
    );
    const saving = store.dispatch("editor_save_as", "copy.linka");
    store.commit("editor_description", undefined);
    finish();
    const result = await saving;
    expect(result.hasChanges).to.equal(true);
    expect(store.state.editor.cleanSnapshot).to.equal(baseline);
    expect(store.getters.editor_hasChanges).to.equal(false);
  });

  it("copies current editor page with renewed ids", async () => {
    store.commit("editor_pages", [
      normalizePage({
        id: "page-1",
        mode: "standard",
        columns: 1,
        rows: 1,
        cards: [{ id: "card-1", cardType: CardType.AudioCard, title: "one" }]
      })
    ]);

    await store.dispatch("editor_copy_page");

    expect(store.state.editor.pages).to.have.length(2);
    expect(store.state.editor.page).to.equal(1);
    expect(store.state.editor.pages[1].id).to.not.equal("page-1");
    expect(store.state.editor.pages[1].cards[0].id).to.not.equal("card-1");
    expect(store.state.editor.pages[1].cards[0].title).to.equal("one");
  });

  it("resets the only editor page instead of deleting it", async () => {
    store.commit("editor_pages", [
      normalizePage({
        id: "page-1",
        mode: "match",
        columns: 2,
        rows: 2,
        cards: [{ id: "card-1", cardType: CardType.AudioCard, title: "one" }]
      })
    ]);

    await store.dispatch("editor_delete_page");

    expect(store.state.editor.pages).to.have.length(1);
    expect(store.state.editor.page).to.equal(0);
    expect(store.state.editor.pages[0].mode).to.equal("match");
    expect(store.state.editor.pages[0].columns).to.equal(2);
    expect(store.state.editor.pages[0].rows).to.equal(2);
    expect(
      store.state.editor.pages[0].cards.every((card) => card.cardType === CardType.NewCard)
    ).to.equal(true);
  });

  it("tracks content changes but ignores page navigation and regenerated placeholder ids", async () => {
    storage.getConfigFile.mockResolvedValue({
      version: CURRENT_SET_VERSION,
      withoutSpace: false,
      pages: [
        normalizePage({
          columns: 2,
          rows: 1,
          cards: [{ id: "card-1", cardType: CardType.AudioCard, title: "one" }]
        }),
        normalizePage({ columns: 1, rows: 1, cards: [] })
      ]
    });
    await store.dispatch("editor_load_set");
    expect(store.getters.editor_hasChanges).to.equal(false);
    store.commit("editor_page", 1);
    store.state.editor.pages[0].cards[1].id = "renewed-placeholder";
    expect(store.getters.editor_hasChanges).to.equal(false);
    store.state.editor.pages[0].cards[0].title = "edited";
    expect(store.getters.editor_hasChanges).to.equal(true);
    store.state.editor.pages[0].cards[0].title = "one";
    expect(store.getters.editor_hasChanges).to.equal(false);
    store.commit("editor_isDirectSet", true);
    expect(store.getters.editor_hasChanges).to.equal(true);
    await store.dispatch("editor_save");
    expect(store.getters.editor_hasChanges).to.equal(false);
  });

  for (const action of ["editor_save", "editor_save_as"]) {
    it(`${action} keeps newer edits dirty and records the exact pre-await snapshot`, async () => {
      let finish!: () => void;
      storage.saveSet.mockImplementationOnce((_temp, _current, config) => {
        // A service mutation must not change which snapshot was submitted.
        config.description = "service-mutated notes";
        return new Promise<void>((resolve) => (finish = resolve));
      });
      store.commit("editor_description", "saved notes");
      store.state.editor.pages[0].cards[0].title = "saved title";
      const saving = store.dispatch(action, "copy.linka");
      store.commit("editor_description", "new notes");
      store.state.editor.pages[0].cards[0].title = "new title";
      finish();
      const result = await saving;
      if (action === "editor_save_as") expect(result.hasChanges).to.equal(true);
      expect(store.getters.editor_hasChanges).to.equal(true);
      store.commit("editor_description", "saved notes");
      store.state.editor.pages[0].cards[0].title = "saved title";
      expect(store.getters.editor_hasChanges).to.equal(action === "editor_save_as");
    });

    it(`${action} leaves failed saves dirty and allows a successful retry`, async () => {
      const error = new Error("disk full");
      storage.saveSet.mockRejectedValueOnce(error);
      store.commit("editor_description", "unsaved notes");
      expect(await store.dispatch(action, "copy.linka").catch((reason) => reason)).to.equal(error);
      expect(store.getters.editor_hasChanges).to.equal(true);
      await store.dispatch(action, "copy.linka");
      expect(store.getters.editor_hasChanges).to.equal(action === "editor_save_as");
    });
  }

  it("resets the editor baseline when returning to default state", async () => {
    store.commit("editor_description", "old notes");
    await store.dispatch("editor_current_default");
    expect(store.getters.editor_hasChanges).to.equal(false);
  });

  it("opens set in explorer and applies directSet output mode", async () => {
    storage.getConfigFile.mockResolvedValue({
      version: CURRENT_SET_VERSION,
      withoutSpace: false,
      directSet: true,
      pages: [
        {
          id: "page-1",
          mode: "standard",
          columns: 1,
          rows: 1,
          cards: [{ id: "card-1", cardType: CardType.AudioCard }]
        }
      ]
    });

    await store.dispatch("open_file", "set.linka");

    expect(storage.getConfigFile.mock.calls[0]).to.deep.equal(["set.linka"]);
    expect(store.state.explorer.page).to.equal(0);
    expect(store.state.explorer.config?.directSet).to.equal(true);
    expect(store.state.ui.outputLine).to.equal(false);
  });

  for (const action of ["editor_save", "editor_save_as"]) {
    it(`${action} keeps edits made while saving dirty`, async () => {
      let finish!: () => void;
      storage.saveSet.mockImplementationOnce(
        () => new Promise<void>((resolve) => (finish = resolve))
      );
      store.commit("editor_description", "saved notes");

      const saving = store.dispatch(action, "copy.linka");
      store.commit("editor_description", "new unsaved notes");
      finish();
      await saving;

      expect(store.getters.editor_hasChanges).to.equal(true);
      store.commit("editor_description", "saved notes");
      expect(store.getters.editor_hasChanges).to.equal(action === "editor_save_as");
    });

    it(`${action} does not mark failed saves clean`, async () => {
      const error = new Error("disk full");
      storage.saveSet.mockRejectedValueOnce(error);
      store.commit("editor_description", "unsaved notes");

      const failure = await store.dispatch(action, "copy.linka").catch((reason) => reason);

      expect(failure).to.equal(error);
      expect(store.getters.editor_hasChanges).to.equal(true);
    });
  }

  it("tracks unsaved editor changes and resets clean state after load and save", async () => {
    storage.copyToTemp.mockResolvedValue("tmp-copy.linka");
    storage.getConfigFile.mockResolvedValue({
      version: CURRENT_SET_VERSION,
      withoutSpace: false,
      directSet: false,
      quizAutoNext: true,
      quizReadQuestion: false,
      description: "initial notes",
      pages: [
        {
          id: "page-1",
          mode: "standard",
          columns: 1,
          rows: 1,
          cards: [{ id: "card-1", cardType: CardType.AudioCard, title: "one" }]
        },
        {
          id: "page-2",
          mode: "standard",
          columns: 1,
          rows: 1,
          cards: [{ id: "card-2", cardType: CardType.AudioCard, title: "two" }]
        }
      ]
    });

    await store.dispatch("editor_current", "source.linka");
    expect(store.getters.editor_hasChanges).to.equal(false);

    // Navigating between pages without modifying content does not mark the set dirty
    store.commit("editor_page", 1);
    expect(store.getters.editor_hasChanges).to.equal(false);

    // Mutating a card in-place marks the set dirty, and reverting restores clean state
    store.state.editor.pages[0].cards[0].title = "updated";
    expect(store.getters.editor_hasChanges).to.equal(true);

    store.state.editor.pages[0].cards[0].title = "one";
    expect(store.getters.editor_hasChanges).to.equal(false);

    // Changing set settings marks dirty until saved
    store.commit("editor_isDirectSet", true);
    expect(store.getters.editor_hasChanges).to.equal(true);

    await store.dispatch("editor_save");
    expect(store.getters.editor_hasChanges).to.equal(false);
  });
});

function resetStoreState() {
  store.commit("button_dwellIndicator", "inward");
  store.commit("telemetryConsent", "unknown");
  store.commit("button_enabled", true);
  store.commit("button_timeout", 1000);
  store.commit("button_pageTurnMode", "mouseAndEyes");
  store.commit("editor_current", "");
  store.commit("editor_temp", "");
  store.commit("editor_description", undefined);
  store.commit("editor_isDirectSet", false);
  store.commit("editor_isWithoutSpace", false);
  store.commit("editor_quizAutoNext", true);
  store.commit("editor_quizReadQuestion", false);
  store.commit("editor_page", 0);
  store.commit("editor_pages", [
    normalizePage({
      mode: "standard",
      columns: 3,
      rows: 3,
      cards: []
    })
  ]);
  store.commit("editor_mark_clean");
  store.commit("explorer_config", undefined);
  store.commit("explorer_page", 0);
  store.commit("interface_outputLine", true);
  store.commit("keyMapping_up", ["ArrowUp"]);
  store.commit("keyMapping_down", ["ArrowDown"]);
  store.commit("keyMapping_left", ["ArrowLeft"]);
  store.commit("keyMapping_right", ["ArrowRight"]);
  store.commit("keyMapping_enter", ["Enter"]);
  store.commit("selectedKey", undefined);
  store.commit("editor_mark_clean");
}

describe("settings regression baseline before migration", () => {
  it("restores legacy voice before writing defaults", async () => {
    eStore.set("voice", "legacy-ru");
    vi.resetModules();
    const { eStore: restartedStorage } = await import("@/frontend/store/eStore");
    const { default: restartedStore } = await import("@/frontend/store");

    expect(restartedStore.state.voiceRu).to.equal("legacy-ru");
    expect(restartedStorage.get("voiceRu")).to.equal("legacy-ru");
    expect(
      vi.mocked(restartedStorage.set).mock.calls.find(([key]: unknown[]) => key === "voiceRu")
    ).to.deep.equal(["voiceRu", "legacy-ru"]);
  });

  it("persists normalized enum values", () => {
    store.commit("button_dwellIndicator", "unsupported");
    store.commit("ui_outputPosition", "invalid");

    expect(store.state.button.dwellIndicator).to.equal("inward");
    expect(eStore.get("button_dwellIndicator")).to.equal("inward");
    expect(store.state.ui.outputPosition).to.equal("top");
    expect(eStore.get("ui_outputPosition")).to.equal("top");
  });

  it("hydration does not emit product outcomes", async () => {
    eStore.set("button_timeout", 2500);
    eStore.set("button_multiply_scale", true);
    vi.mocked(Telemetry.product).mockClear();
    vi.mocked(Telemetry.outcome).mockClear();
    send.mockClear();
    vi.resetModules();
    const { default: restartedStore } = await import("@/frontend/store");

    expect(restartedStore.state.button.timeout).to.equal(2500);
    expect(restartedStore.state.button.multiplyScale).to.equal(true);
    expect(send.mock.calls).to.deep.equal([
      ["button_timeout", 2500],
      ["button_multiply_scale", true]
    ]);
    expect(vi.mocked(Telemetry.product).mock.calls).to.have.length(0);
    expect(vi.mocked(Telemetry.outcome).mock.calls).to.have.length(0);
  });
});
