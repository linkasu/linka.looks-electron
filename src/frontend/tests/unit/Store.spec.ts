import chai from "chai";
import { ipcRenderer } from "electron";
import { storageService } from "@/frontend/services/card-storage-service";
import {
  CardType,
  createPlaceholderCard,
  CURRENT_SET_VERSION,
  normalizePage
} from "@/common/interfaces/ConfigFile";
import { createLooksTestContext } from "./helpers/looksStore";
import type { useLooksStore } from "@/frontend/store";
import { eStore } from "@/frontend/store/eStore";
import { Telemetry } from "@/frontend/utils/Telemetry";
import { hydrateSettings } from "@/frontend/store/settingsPersistence";

const expect = chai.expect;
let store: ReturnType<typeof useLooksStore>;
const send = ipcRenderer.send as unknown as ReturnType<typeof vi.fn>;
const storage = storageService as unknown as Record<string, ReturnType<typeof vi.fn>>;
const setTelemetryPreference = Telemetry.setPreference as unknown as ReturnType<typeof vi.fn>;

vi.mock("@/frontend/services/card-storage-service", () => ({
  storageService: {
    copyToTemp: vi.fn(),
    defaultToTemp: vi.fn(),
    getConfigFile: vi.fn(),
    removeTemp: vi.fn(),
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

  describe("temporary copies", () => {
    const config = { version: "3.0", withoutSpace: false, pages: [] };

    it("removes the previous copy when another set or an empty editor replaces it", async () => {
      storage.copyToTemp.mockResolvedValueOnce("a.tmp").mockResolvedValueOnce("b.tmp");
      storage.getConfigFile.mockResolvedValue(config);
      await store.loadEditor("a.linka");
      expect(storage.removeTemp.mock.calls).to.deep.equal([]);
      await store.loadExplorer({
        file: "b.linka",
        owner: store.invalidateSetLoad(),
        withEditor: true
      });
      expect(storage.removeTemp.mock.calls).to.deep.equal([["a.tmp"]]);
      store.resetEditor();
      expect(storage.removeTemp.mock.calls).to.deep.equal([["a.tmp"], ["b.tmp"]]);
    });

    it.each(["loadEditor", "loadExplorer"] as const)(
      "%s removes a copy it could not use and keeps the current one",
      async (load) => {
        storage.copyToTemp.mockResolvedValueOnce("a.tmp").mockResolvedValueOnce("broken.tmp");
        storage.getConfigFile.mockImplementation(async (file: string) =>
          file === "broken.tmp" ? null : config
        );
        await store.loadEditor("a.linka");
        const owner = store.invalidateSetLoad();
        expect(await store[load]({ file: "b.linka", owner, withEditor: true })).to.equal(false);
        expect(storage.removeTemp.mock.calls).to.deep.equal([["broken.tmp"]]);
        expect(store.editor.temp).to.equal("a.tmp");
      }
    );

    it("removes a copy that arrives after the user has moved on", async () => {
      let arrive!: (temp: string) => void;
      storage.copyToTemp.mockReturnValueOnce(new Promise((resolve) => (arrive = resolve)));
      const loading = store.loadEditor("a.linka");
      store.invalidateSetLoad();
      arrive("late.tmp");
      expect(await loading).to.equal(false);
      expect(storage.removeTemp.mock.calls).to.deep.equal([["late.tmp"]]);
    });
  });

  it("updates button timeout and notifies Electron backend", () => {
    store.updateButton({ timeout: 2500 });

    expect(store.button.timeout).to.equal(2500);
    expect(send.mock.calls[0]).to.deep.equal(["button_timeout", 2500]);
  });

  it("persists the chosen dwell indicator without changing activation timing", () => {
    expect(store.button.dwellIndicator).to.equal("inward");
    store.updateButton({ dwellIndicator: "circle" });
    expect(store.button.dwellIndicator).to.equal("circle");
    expect(eStore.get("button_dwellIndicator")).to.equal("circle");
    expect(store.button.timeout).to.equal(1000);
    expect(send.mock.calls).to.have.length(0);
    // @ts-expect-error persisted input can contain an unsupported enum
    store.updateButton({ dwellIndicator: "unsupported" });
    expect(store.button.dwellIndicator).to.equal("inward");
  });

  it("keeps legacy local consent unknown until the main-process V3 preference is confirmed", async () => {
    setTelemetryPreference.mockClear();

    await store.setTelemetryPreference("enabled");

    expect(store.telemetryConsent).to.equal("enabled");
    expect(eStore.has("telemetryConsent")).to.equal(false);
    expect(setTelemetryPreference.mock.calls[0]).to.deep.equal(["enabled"]);
  });

  it("does not treat an existing activation hash as telemetry consent", () => {
    store.setActivationHash("00000000-0000-4000-8000-000000000000");
    eStore.set("telemetryConsent", "invalid persisted value");
    const restartedStore = createLooksTestContext().store;
    restartedStore.initializeSettings();

    expect(restartedStore.telemetryConsent).to.equal("unknown");
  });

  it("uses mouse and eyes as the default page turn mode and updates it", () => {
    expect(store.button.pageTurnMode).to.equal("mouseAndEyes");

    store.updateButton({ pageTurnMode: "mouseOnly" });

    expect(store.button.pageTurnMode).to.equal("mouseOnly");
    store.updateButton({ pageTurnMode: "hidden" });
    expect(store.button.pageTurnMode).to.equal("hidden");
    expect(eStore.get("button_pageTurnMode")).to.equal("hidden");
  });

  for (const mode of ["hidden", "mouseOnly", "mouseAndEyes"] as const) {
    it(`persists and restores page turn mode ${mode}`, async () => {
      store.updateButton({ pageTurnMode: mode });
      expect(eStore.get("button_pageTurnMode")).to.equal(mode);

      vi.resetModules();
      const { store: restartedStore } = createLooksTestContext();
      restartedStore.initializeSettings();

      expect(restartedStore.button.pageTurnMode).to.equal(mode);
    });
  }

  it("restores the default page turn mode when the setting is absent", async () => {
    eStore.delete("button_pageTurnMode");
    vi.resetModules();
    const { store: restartedStore } = createLooksTestContext();
    restartedStore.initializeSettings();

    expect(restartedStore.button.pageTurnMode).to.equal("mouseAndEyes");
  });

  it("toggles output line and gaze lock through actions", async () => {
    store.updateUI({ outputLine: !store.ui.outputLine });
    store.updateButton({ enabled: !store.button.enabled });

    expect(store.ui.outputLine).to.equal(false);
    expect(store.button.enabled).to.equal(false);
  });

  for (const position of ["top", "bottom"] as const) {
    it(`persists and restores output position ${position} independently of sets`, async () => {
      store.updateUI({ outputPosition: position });
      expect(eStore.get("ui_outputPosition")).to.equal(position);
      store.$patch({
        explorer: {
          config: { version: "2.0", withoutSpace: false, columns: 1, rows: 1, cards: [] }
        }
      });
      expect(store.ui.outputPosition).to.equal(position);
      vi.resetModules();
      const { store: restartedStore } = createLooksTestContext();
      restartedStore.initializeSettings();
      expect(restartedStore.ui.outputPosition).to.equal(position);
    });
  }

  it("defaults absent or invalid output position to top", async () => {
    eStore.delete("ui_outputPosition");
    vi.resetModules();
    const { store: restartedStore } = createLooksTestContext();
    restartedStore.initializeSettings();
    expect(restartedStore.ui.outputPosition).to.equal("top");
    // @ts-expect-error persisted input can contain an unsupported enum
    restartedStore.updateUI({ outputPosition: "invalid" });
    expect(restartedStore.ui.outputPosition).to.equal("top");
  });

  it("adds unique key bindings and prevents duplicates across sides", async () => {
    store.setSelectedKey("down");

    store.addKeyBinding("KeyS");
    store.setSelectedKey("left");
    store.addKeyBinding("KeyS");

    expect(store.keyMapping.down).to.deep.equal(["ArrowDown", "joyaxis1+", "KeyS"]);
    expect(store.keyMapping.left).to.deep.equal(["ArrowLeft", "joyaxis0-"]);
    expect(store.selectedKey).to.equal(undefined);
  });

  it("removes key bindings", async () => {
    store.setKeyMapping("right", ["ArrowRight", "KeyD"]);
    store.setSelectedKey("right");

    store.removeKeyBinding("right", "KeyD");

    expect(store.keyMapping.right).to.deep.equal(["ArrowRight"]);
    expect(store.selectedKey).to.equal(undefined);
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

    await store.createSet("folder§new-set");

    expect(storage.defaultToTemp.mock.calls[0]).to.deep.equal(["folder§new-set.linka"]);
    expect(store.editor.current).to.equal("folder§new-set.linka");
    expect(store.editor.temp).to.equal("tmp-new.linka");
    expect(store.editor.isWithoutSpace).to.equal(true);
    expect(store.editor.pages).to.have.length(1);
    expect(store.editor.pages[0].cards[0].title).to.equal("one");
  });

  it("only creates the file on the first save of a new set", async () => {
    storage.defaultToTemp.mockResolvedValue("new.tmp");
    storage.copyToTemp.mockResolvedValue("old.tmp");
    storage.getConfigFile.mockResolvedValue({ version: CURRENT_SET_VERSION, pages: [] });
    await store.createSet("new");
    storage.saveSet.mockRejectedValueOnce(new Error("taken"));
    await store.saveEditor().catch(() => undefined);
    await store.saveEditor();
    await store.saveEditor();
    await store.createSet("another");
    await store.loadEditor("old.linka");
    await store.saveEditor();
    expect(storage.saveSet.mock.calls.map((call) => !!call[3])).to.deep.equal([
      true,
      true,
      false,
      false
    ]);
  });

  it("counts hidden cards on a page named like an object property", async () => {
    storage.copyToTemp.mockResolvedValue("odd.tmp");
    const cards = [1, 2].map((n) => ({ id: "toString" + n, cardType: CardType.AudioCard }));
    storage.getConfigFile.mockResolvedValue({
      version: CURRENT_SET_VERSION,
      pages: ["constructor", "__proto__"].map((id) => ({
        id,
        mode: "standard",
        columns: 2,
        rows: 1,
        cards
      }))
    });
    await store.loadEditor("odd.linka");
    expect(store.hiddenCardCount).to.equal(0);
    store.resizeEditorPage(0, { columns: 1 });
    store.resizeEditorPage(1, { columns: 1 });
    expect(store.hiddenCardCount).to.equal(2);
    store.resizeEditorPage(0, { columns: 2 });
    store.resizeEditorPage(1, { columns: 2 });
    expect(store.hiddenCardCount).to.equal(0);
    expect(store.editor.pages.map((page) => page.cards.length)).to.deep.equal([2, 2]);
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

    await store.loadEditor("source.linka");

    expect(storage.copyToTemp.mock.calls[0]).to.deep.equal(["source.linka"]);
    expect(store.editor.current).to.equal("source.linka");
    expect(store.editor.temp).to.equal("tmp-copy.linka");
    expect(store.editor.isDirectSet).to.equal(true);
    expect(store.editor.quizAutoNext).to.equal(false);
    expect(store.editor.quizReadQuestion).to.equal(true);
    expect(store.editor.description).to.equal("description");
    expect(store.editor.pages[0].question).to.equal("Question?");
  });

  it("saves current editor config", async () => {
    store.updateEditor({
      current: "current.linka",
      temp: "tmp.linka",
      description: "description",
      isDirectSet: true,
      isWithoutSpace: true,
      quizAutoNext: false,
      quizReadQuestion: true,
      pages: [
        normalizePage({
          id: "page-1",
          mode: "standard",
          columns: 1,
          rows: 1,
          cards: [{ id: "card-1", cardType: CardType.AudioCard, title: "one" }]
        })
      ]
    });

    await store.saveEditor();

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
      await store.loadEditor("A.linka");
      store.updateEditor({ description: "saved A" });
      let finish!: () => void;
      storage.saveSet.mockImplementationOnce(
        () => new Promise<void>((resolve) => (finish = resolve))
      );

      const saving = store.saveEditor();
      await store.loadEditor("B.linka");
      const baselineB = store.editor.cleanSnapshot;
      if (dirty) store.updateEditor({ description: "unsaved B" });
      expect(store.editorHasChanges).to.equal(dirty);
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
      expect(store.editor.current).to.equal("B.linka");
      expect(store.editor.temp).to.equal("tmp-B.linka");
      expect(store.editor.description).to.equal(dirty ? "unsaved B" : "tmp-B.linka");
      expect(store.editor.cleanSnapshot).to.equal(baselineB);
      expect(store.editorHasChanges).to.equal(dirty);
    });
  }

  for (const action of ["saveEditor", "saveEditorAs"] as const) {
    it(`${action} reports the saved card count rather than edits made during storage`, async () => {
      store.updateEditor({
        pages: [
          normalizePage({
            columns: 1,
            rows: 1,
            cards: [{ id: "saved-card", cardType: CardType.AudioCard, title: "saved" }]
          })
        ]
      });
      let finish!: () => void;
      storage.saveSet.mockImplementationOnce(
        () => new Promise<void>((resolve) => (finish = resolve))
      );
      vi.mocked(Telemetry.outcome).mockClear();

      const saving = store[action]("copy.linka");
      store.updateEditor({
        pages: [
          normalizePage({
            columns: 2,
            rows: 1,
            cards: [
              { id: "new-card-1", cardType: CardType.AudioCard, title: "new one" },
              { id: "new-card-2", cardType: CardType.AudioCard, title: "new two" }
            ]
          })
        ]
      });
      finish();
      await saving;

      expect(storage.saveSet.mock.calls[0][2].pages[0].cards).to.have.length(1);
      expect(store.editor.pages[0].cards).to.have.length(2);
      expect(store.editorHasChanges).to.equal(true);
      const completed = vi
        .mocked(Telemetry.outcome)
        .mock.calls.find(
          ([outcome]) => outcome.kind === "set_saved" && outcome.result === "completed"
        );
      expect(completed?.[0].count_bucket).to.equal("one");
    });
  }

  it("saves editor config under a new path", async () => {
    store.updateEditor({ current: "folder§old.linka", temp: "tmp.linka" });

    store.updateEditor({ description: "copy content" });
    const baseline = store.editor.cleanSnapshot;
    const result = await store.saveEditorAs("new.linka");

    expect(result).to.deep.equal({ current: "folder§new.linka", hasChanges: false });
    expect(storage.saveSet.mock.calls[0][1]).to.equal("folder§new.linka");
    expect(storage.saveSet.mock.calls[0][3]).to.equal(true);
    expect(store.editor.cleanSnapshot).to.equal(baseline);
    expect(store.editorHasChanges).to.equal(true);
    expect(store.editor.current).to.equal("folder§old.linka");
    expect(store.editor.temp).to.equal("tmp.linka");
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
    store.updateEditor({ current: "folder§new.linka", temp: "tmp.linka" });
    const baseline = store.editor.cleanSnapshot;
    store.updateEditor({ description: "unsaved notes" });
    const failure = await store.saveEditorAs("new.linka").catch((error) => error);
    expect(failure).to.be.instanceOf(Error);
    expect(storage.saveSet.mock.calls).to.have.length(0);
    expect(store.editor.cleanSnapshot).to.equal(baseline);
    expect(store.editorHasChanges).to.equal(true);
  });

  it("detects edits relative to the copy even when they restore the original clean baseline", async () => {
    const baseline = store.editor.cleanSnapshot;
    store.updateEditor({ description: "copy notes" });
    let finish!: () => void;
    storage.saveSet.mockImplementationOnce(
      () => new Promise<void>((resolve) => (finish = resolve))
    );
    const saving = store.saveEditorAs("copy.linka");
    store.updateEditor({ description: undefined });
    finish();
    const result = await saving;
    expect(result.hasChanges).to.equal(true);
    expect(store.editor.cleanSnapshot).to.equal(baseline);
    expect(store.editorHasChanges).to.equal(false);
  });

  it("copies current editor page with renewed ids", async () => {
    store.updateEditor({
      pages: [
        normalizePage({
          id: "page-1",
          mode: "standard",
          columns: 1,
          rows: 1,
          cards: [{ id: "card-1", cardType: CardType.AudioCard, title: "one" }]
        })
      ]
    });

    store.copyEditorPage();

    expect(store.editor.pages).to.have.length(2);
    expect(store.editor.page).to.equal(1);
    expect(store.editor.pages[1].id).to.not.equal("page-1");
    expect(store.editor.pages[1].cards[0].id).to.not.equal("card-1");
    expect(store.editor.pages[1].cards[0].title).to.equal("one");
  });

  it("resets the only editor page instead of deleting it", async () => {
    store.updateEditor({
      pages: [
        normalizePage({
          id: "page-1",
          mode: "match",
          columns: 2,
          rows: 2,
          cards: [{ id: "card-1", cardType: CardType.AudioCard, title: "one" }]
        })
      ]
    });

    store.deleteEditorPage();

    expect(store.editor.pages).to.have.length(1);
    expect(store.editor.page).to.equal(0);
    expect(store.editor.pages[0].mode).to.equal("match");
    expect(store.editor.pages[0].columns).to.equal(2);
    expect(store.editor.pages[0].rows).to.equal(2);
    expect(
      store.editor.pages[0].cards.every((card) => card.cardType === CardType.NewCard)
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
    await store.loadEditor("");
    expect(store.editorHasChanges).to.equal(false);
    store.selectEditorPage(1);
    store.editor.pages[0].cards[1].id = "renewed-placeholder";
    expect(store.editorHasChanges).to.equal(false);
    store.editor.pages[0].cards[0].title = "edited";
    expect(store.editorHasChanges).to.equal(true);
    store.editor.pages[0].cards[0].title = "one";
    expect(store.editorHasChanges).to.equal(false);
    store.updateEditor({ isDirectSet: true });
    expect(store.editorHasChanges).to.equal(true);
    await store.saveEditor();
    expect(store.editorHasChanges).to.equal(false);
  });

  for (const action of ["saveEditor", "saveEditorAs"] as const) {
    it(`${action} keeps newer edits dirty and records the exact pre-await snapshot`, async () => {
      let finish!: () => void;
      storage.saveSet.mockImplementationOnce((_temp, _current, config) => {
        // A service mutation must not change which snapshot was submitted.
        config.description = "service-mutated notes";
        return new Promise<void>((resolve) => (finish = resolve));
      });
      store.updateEditor({ description: "saved notes" });
      store.editor.pages[0].cards[0].title = "saved title";
      const saving = store[action]("copy.linka");
      store.updateEditor({ description: "new notes" });
      store.editor.pages[0].cards[0].title = "new title";
      finish();
      const result = await saving;
      if (action === "saveEditorAs") expect(result && result.hasChanges).to.equal(true);
      expect(store.editorHasChanges).to.equal(true);
      store.updateEditor({ description: "saved notes" });
      store.editor.pages[0].cards[0].title = "saved title";
      expect(store.editorHasChanges).to.equal(action === "saveEditorAs");
    });

    it(`${action} leaves failed saves dirty and allows a successful retry`, async () => {
      const error = new Error("disk full");
      storage.saveSet.mockRejectedValueOnce(error);
      store.updateEditor({ description: "unsaved notes" });
      expect(await store[action]("copy.linka").catch((reason) => reason)).to.equal(error);
      expect(store.editorHasChanges).to.equal(true);
      await store[action]("copy.linka");
      expect(store.editorHasChanges).to.equal(action === "saveEditorAs");
    });
  }

  it("resets the editor baseline when returning to default state", async () => {
    store.updateEditor({ description: "old notes" });
    store.resetEditor();
    expect(store.editorHasChanges).to.equal(false);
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

    await store.loadExplorer("set.linka");

    expect(storage.getConfigFile.mock.calls[0]).to.deep.equal(["set.linka"]);
    expect(store.explorer.page).to.equal(0);
    expect(store.explorer.config?.directSet).to.equal(true);
    expect(store.ui.outputLine).to.equal(false);
  });

  for (const action of ["saveEditor", "saveEditorAs"] as const) {
    it(`${action} keeps edits made while saving dirty`, async () => {
      let finish!: () => void;
      storage.saveSet.mockImplementationOnce(
        () => new Promise<void>((resolve) => (finish = resolve))
      );
      store.updateEditor({ description: "saved notes" });

      const saving = store[action]("copy.linka");
      store.updateEditor({ description: "new unsaved notes" });
      finish();
      await saving;

      expect(store.editorHasChanges).to.equal(true);
      store.updateEditor({ description: "saved notes" });
      expect(store.editorHasChanges).to.equal(action === "saveEditorAs");
    });

    it(`${action} does not mark failed saves clean`, async () => {
      const error = new Error("disk full");
      storage.saveSet.mockRejectedValueOnce(error);
      store.updateEditor({ description: "unsaved notes" });

      const failure = await store[action]("copy.linka").catch((reason) => reason);

      expect(failure).to.equal(error);
      expect(store.editorHasChanges).to.equal(true);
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

    await store.loadEditor("source.linka");
    expect(store.editorHasChanges).to.equal(false);

    // Navigating between pages without modifying content does not mark the set dirty
    store.selectEditorPage(1);
    expect(store.editorHasChanges).to.equal(false);

    // Mutating a card in-place marks the set dirty, and reverting restores clean state
    store.editor.pages[0].cards[0].title = "updated";
    expect(store.editorHasChanges).to.equal(true);

    store.editor.pages[0].cards[0].title = "one";
    expect(store.editorHasChanges).to.equal(false);

    // Changing set settings marks dirty until saved
    store.updateEditor({ isDirectSet: true });
    expect(store.editorHasChanges).to.equal(true);

    await store.saveEditor();
    expect(store.editorHasChanges).to.equal(false);
  });

  describe("hidden cards", () => {
    const cards = (count: number, prefix = "") =>
      Array.from({ length: count }, (_, index) => ({
        id: `${prefix}card-${index + 1}`,
        cardType: CardType.AudioCard,
        title: `${prefix}${index + 1}`
      }));
    const titles = (index = 0) => store.editor.pages[index].cards.map((card) => card.title);

    beforeEach(() => {
      store.updateEditor({
        current: "source.linka",
        temp: "source.tmp",
        pages: [normalizePage({ id: "page-1", columns: 5, rows: 1, cards: cards(5) })]
      });
      storage.saveSet.mockResolvedValue(undefined);
    });

    it("hides cards on resize and restores them", () => {
      store.resizeEditorPage(0, { columns: 3 });
      expect(titles()).to.deep.equal(["1", "2", "3"]);
      expect(store.hiddenCardCount).to.equal(2);
      store.resizeEditorPage(0, { columns: 5 });
      expect(store.hiddenCardCount).to.equal(0);
      expect(titles()).to.deep.equal(["1", "2", "3", "4", "5"]);
    });

    it("does not bring back a card deleted while the grid was small", () => {
      store.resizeEditorPage(0, { columns: 3 });
      store.editor.pages[0].cards[1] = createPlaceholderCard();
      store.resizeEditorPage(0, { columns: 5 });
      expect(titles()).to.deep.equal(["1", undefined, "3", "4", "5"]);
    });

    it("forgets hidden cards after a successful save", async () => {
      store.resizeEditorPage(0, { columns: 3 });
      await store.saveEditor();
      expect(storage.saveSet.mock.calls[0][2].pages[0].cards).to.have.length(3);
      expect(store.hiddenCardCount).to.equal(0);
      store.resizeEditorPage(0, { columns: 5 });
      expect(titles()).to.deep.equal(["1", "2", "3", undefined, undefined]);
    });

    it("keeps hidden cards when saving fails", async () => {
      store.resizeEditorPage(0, { columns: 3 });
      storage.saveSet.mockRejectedValueOnce(new Error("disk full"));
      await store.saveEditor().catch(() => undefined);
      expect(store.hiddenCardCount).to.equal(2);
    });

    it("keeps hidden cards when the set changes during saving", async () => {
      store.resizeEditorPage(0, { columns: 3 });
      let finish!: () => void;
      storage.saveSet.mockReturnValueOnce(new Promise<void>((resolve) => (finish = resolve)));
      const saving = store.saveEditor();
      store.updateEditor({ description: "newer" });
      finish();
      await saving;
      expect(store.hiddenCardCount).to.equal(2);
    });

    it("keeps hidden cards after saving a copy", async () => {
      store.resizeEditorPage(0, { columns: 3 });
      await store.saveEditorAs("copy.linka");
      expect(store.hiddenCardCount).to.equal(2);
    });

    it("drops hidden cards with their page and does not copy them", () => {
      store.resizeEditorPage(0, { columns: 3 });
      store.copyEditorPage();
      expect(store.hiddenCardCount).to.equal(2);
      store.selectEditorPage(0);
      store.deleteEditorPage();
      expect(store.hiddenCardCount).to.equal(0);
    });

    it("forgets hidden cards when another set is loaded", async () => {
      store.resizeEditorPage(0, { columns: 3 });
      storage.copyToTemp.mockResolvedValue("other.tmp");
      storage.getConfigFile.mockResolvedValue({
        version: CURRENT_SET_VERSION,
        pages: [normalizePage({ id: "page-1", columns: 3, rows: 1, cards: cards(3) })]
      });
      await store.loadEditor("other.linka");
      expect(store.hiddenCardCount).to.equal(0);
    });

    it("does not mix hidden cards of pages that share an id", () => {
      store.updateEditor({
        pages: [
          normalizePage({ id: "same", columns: 5, rows: 1, cards: cards(5) }),
          normalizePage({ id: "same", columns: 5, rows: 1, cards: cards(5, "b") })
        ]
      });
      store.resizeEditorPage(0, { columns: 3 });
      store.resizeEditorPage(1, { columns: 4 });
      expect(store.hiddenCardCount).to.equal(3);
      store.resizeEditorPage(1, { columns: 5 });
      expect(titles(1)).to.deep.equal(["b1", "b2", "b3", "b4", "b5"]);
      store.resizeEditorPage(0, { columns: 5 });
      expect(titles(0)).to.deep.equal(["1", "2", "3", "4", "5"]);
    });
  });

  describe("closing layout settings", () => {
    const filled = (id: string, mode: "standard" | "sequence" | "categories" = "standard") =>
      normalizePage({
        id,
        mode,
        columns: 5,
        rows: 1,
        cards: Array.from({ length: 5 }, (_, index) => ({
          id: `${id}-${index}`,
          cardType: CardType.AudioCard
        }))
      });

    beforeEach(async () => {
      storage.getConfigFile.mockImplementation(async () => ({
        version: CURRENT_SET_VERSION,
        pages: [filled("a"), filled("b"), filled("c", "sequence"), filled("d", "categories")]
      }));
      storage.copyToTemp.mockResolvedValue("source.tmp");
      storage.saveSet.mockResolvedValue(undefined);
      await store.loadExplorer({
        file: "source.linka",
        owner: store.invalidateSetLoad(),
        withEditor: true
      });
      store.setExplorerPage(1);
      store.updateLayoutSettings({ isOpened: true });
    });

    it("saves, refreshes the explorer and keeps the page", async () => {
      store.resizeEditorPage(1, { columns: 3 });
      storage.getConfigFile.mockImplementation(async () => storage.saveSet.mock.calls[0][2]);
      const confirm = vi.fn(async () => true);
      expect(await store.closeLayoutSettings(confirm)).to.equal(true);
      expect(confirm.mock.calls).to.have.length(1);
      expect(storage.saveSet.mock.calls).to.have.length(1);
      expect(store.explorer.page).to.equal(1);
      expect(store.explorer.config?.pages?.[1].columns).to.equal(3);
      expect(store.layoutSettings.isOpened).to.equal(false);
    });

    it("does not ask when nothing is hidden", async () => {
      const confirm = vi.fn(async () => false);
      expect(await store.closeLayoutSettings(confirm)).to.equal(true);
      expect(confirm.mock.calls).to.have.length(0);
    });

    it("stays open when the user returns to the set", async () => {
      store.resizeEditorPage(1, { columns: 3 });
      expect(await store.closeLayoutSettings(async () => false)).to.equal(false);
      expect(storage.saveSet.mock.calls).to.have.length(0);
      expect(store.layoutSettings.isOpened).to.equal(true);
      expect(store.hiddenCardCount).to.equal(2);
    });

    it("stays open when saving fails", async () => {
      const error = new Error("disk full");
      storage.saveSet.mockRejectedValueOnce(error);
      expect(await store.closeLayoutSettings(async () => true).catch((e) => e)).to.equal(error);
      expect(store.layoutSettings.isOpened).to.equal(true);
    });

    for (const [index, mode] of [
      [2, "sequence"],
      [3, "categories"]
    ] as const) {
      it(`closes an unchanged ${mode} page without saving`, async () => {
        store.setExplorerPage(index);
        expect(await store.closeLayoutSettings(async () => true)).to.equal(true);
        expect(storage.saveSet.mock.calls).to.have.length(0);
        expect(store.explorer.page).to.equal(index);
        expect(store.layoutSettings.isOpened).to.equal(false);
      });
    }

    it("stays open when the set changes during saving", async () => {
      store.resizeEditorPage(1, { columns: 3 });
      storage.saveSet.mockImplementationOnce(async () => {
        store.resizeEditorPage(1, { columns: 5 });
      });
      expect(await store.closeLayoutSettings(async () => true)).to.equal(false);
      expect(store.layoutSettings.isOpened).to.equal(true);
      expect(store.editor.pages[1].cards).to.have.length(5);
    });

    it("stays open when the set changes while the explorer is refreshed", async () => {
      storage.getConfigFile.mockImplementationOnce(async () => {
        store.resizeEditorPage(1, { columns: 4 });
        return storage.saveSet.mock.calls[0][2];
      });
      expect(await store.closeLayoutSettings(async () => true)).to.equal(false);
      expect(store.layoutSettings.isOpened).to.equal(true);
      expect(store.editorHasChanges).to.equal(true);
    });

    it.each([true, false])("keeps the output line switched to %s", async (outputLine) => {
      store.updateUI({ outputLine });
      expect(await store.closeLayoutSettings(async () => true)).to.equal(true);
      expect(store.ui.outputLine).to.equal(outputLine);
    });

    it("does not reload the old set after navigation", async () => {
      storage.saveSet.mockImplementationOnce(async () => {
        store.invalidateSetLoad();
      });
      const reads = storage.getConfigFile.mock.calls.length;
      expect(await store.closeLayoutSettings(async () => true)).to.equal(false);
      expect(storage.getConfigFile.mock.calls).to.have.length(reads);
    });

    it("does not save a set opened while the question was shown", async () => {
      store.resizeEditorPage(1, { columns: 3 });
      const closing = store.closeLayoutSettings(async () => {
        store.invalidateSetLoad();
        return true;
      });
      expect(await closing).to.equal(false);
      expect(storage.saveSet.mock.calls).to.have.length(0);
    });
  });
});

function resetStoreState() {
  store = createLooksTestContext().store;
  store.initializeSettings();
  store.updateEditor({
    quizReadQuestion: false,
    pages: [
      normalizePage({
        mode: "standard",
        columns: 3,
        rows: 3,
        cards: []
      })
    ]
  });
  store.resetEditor();
}

describe("settings regression baseline before migration", () => {
  beforeEach(() => {
    store = createLooksTestContext().store;
  });
  it("restores legacy voice before writing defaults", async () => {
    eStore.set("voice", "legacy-ru");
    vi.resetModules();
    const { eStore: restartedStorage } = await import("@/frontend/store/eStore");
    const { store: restartedStore } = createLooksTestContext();
    vi.mocked(restartedStorage.set).mockClear();
    restartedStore.initializeSettings();

    expect(restartedStore.voiceRu).to.equal("legacy-ru");
    expect(restartedStorage.get("voiceRu")).to.equal("legacy-ru");
    expect(
      vi.mocked(restartedStorage.set).mock.calls.find(([key]: unknown[]) => key === "voiceRu")
    ).to.deep.equal(["voiceRu", "legacy-ru"]);
  });

  it("persists normalized enum values", () => {
    store.initializeSettings();
    // @ts-expect-error persisted input can contain an unsupported enum
    store.updateButton({ dwellIndicator: "unsupported" });
    // @ts-expect-error persisted input can contain an unsupported enum
    store.updateUI({ outputPosition: "invalid" });

    expect(store.button.dwellIndicator).to.equal("inward");
    expect(eStore.get("button_dwellIndicator")).to.equal("inward");
    expect(store.ui.outputPosition).to.equal("top");
    expect(eStore.get("ui_outputPosition")).to.equal("top");
  });

  it("hydration does not emit product outcomes", async () => {
    eStore.set("button_timeout", 2500);
    eStore.set("button_multiply_scale", true);
    vi.mocked(Telemetry.product).mockClear();
    vi.mocked(Telemetry.outcome).mockClear();
    send.mockClear();
    vi.resetModules();
    const { store: restartedStore } = createLooksTestContext();
    restartedStore.initializeSettings();

    expect(restartedStore.button.timeout).to.equal(2500);
    expect(restartedStore.button.multiplyScale).to.equal(true);
    expect(send.mock.calls).to.deep.equal([
      ["button_timeout", 2500],
      ["button_multiply_scale", true]
    ]);
    expect(vi.mocked(Telemetry.product).mock.calls).to.have.length(0);
    expect(vi.mocked(Telemetry.outcome).mock.calls).to.have.length(0);
  });
});

describe("Pinia persistence and renderer isolation", () => {
  beforeEach(() => {
    Object.values(storage).forEach((mock) => mock.mockReset());
  });
  it("round-trips all 32 legacy settings without touching unknown keys or the typing draft", () => {
    const snapshot = {
      pcHash: "legacy-activation",
      popupVersion: 7,
      defaultSetsDownloaded: 2,
      colors_primary: "#102030",
      colors_accent: "#405060",
      colors_secondary: "#708090",
      voiceRu: "preferred-ru",
      voiceEn: "preferred-en",
      layoutSettings_fontSize: 31,
      layoutSettings_fontBold: false,
      layoutSettings_isOpened: true,
      button_timeout: 2300,
      button_dwellIndicator: "circle",
      button_eyeSelect: false,
      button_eyeActivation: false,
      button_joystickActivation: false,
      button_keyboardActivation: false,
      button_mouseActivation: false,
      button_pageTurnMode: "mouseOnly",
      button_borders: 3,
      button_clickSound: false,
      button_animation: false,
      button_multiply_scale: true,
      ui_exitButton: false,
      ui_outputPosition: "bottom",
      keyMapping_up: ["KeyW", "KeyW"],
      keyMapping_down: ["KeyS"],
      keyMapping_left: ["KeyA"],
      keyMapping_right: ["KeyD"],
      keyMapping_enter: ["Space"],
      first_calibrate: true,
      typingLayout: "C"
    };
    const draft = { text: "Сохранить 😀", caret: 5 };
    for (const [key, value] of Object.entries(snapshot)) eStore.set(key, value);
    eStore.set("voice", "fallback-must-not-win");
    eStore.set("unknown-future-key", { keep: true });
    eStore.set("eyeTypingDraftV1", draft);
    vi.clearAllMocks();
    const { store: instance } = createLooksTestContext();
    hydrateSettings(instance.$state);
    expect(vi.mocked(eStore.set).mock.calls).to.have.length(0);
    expect(instance.voiceRu).to.equal("preferred-ru");
    expect(instance.button.enabled).to.equal(true);
    expect(instance.ui.gazeSuspensions).to.deep.equal({ tools: false, updater: false });
    instance.initializeSettings();
    const writes = vi.mocked(eStore.set).mock.calls;
    expect(writes).to.have.length(31);
    expect(writes.some(([key]) => key === "typingLayout")).to.equal(false);
    instance.setTypingLayout("C");
    expect(writes).to.have.length(32);
    expect(Object.fromEntries(writes)).to.deep.equal(snapshot);
    expect(
      Object.fromEntries(Object.keys(snapshot).map((key) => [key, eStore.get(key)]))
    ).to.deep.equal(snapshot);
    expect(eStore.get("unknown-future-key")).to.deep.equal({ keep: true });
    expect(eStore.get("eyeTypingDraftV1")).to.deep.equal(draft);
    expect(eStore.get("voice")).to.equal("fallback-must-not-win");
    expect(vi.mocked(Telemetry.product).mock.calls).to.have.length(0);
    expect(vi.mocked(Telemetry.outcome).mock.calls).to.have.length(0);
    expect(send.mock.calls).to.deep.equal([
      ["button_timeout", 2300],
      ["button_multiply_scale", true]
    ]);
    instance.initializeSettings();
    expect(vi.mocked(eStore.set).mock.calls).to.have.length(32);
    expect(send.mock.calls).to.have.length(2);
  });

  it("reads the complete snapshot and legacy voice before the first bootstrap write", () => {
    eStore.set("voice", "legacy");
    vi.clearAllMocks();
    const { store: instance } = createLooksTestContext();
    instance.initializeSettings();
    expect(instance.pcHash).to.equal("unknow");
    expect(instance.voiceRu).to.equal("legacy");
    expect(vi.mocked(eStore.get).mock.calls.map(([key]) => key)).to.have.length(33);
    expect(Math.max(...vi.mocked(eStore.get).mock.invocationCallOrder)).to.be.lessThan(
      Math.min(...vi.mocked(eStore.set).mock.invocationCallOrder)
    );
    expect(Math.max(...vi.mocked(eStore.has).mock.invocationCallOrder)).to.be.lessThan(
      Math.min(...vi.mocked(eStore.set).mock.invocationCallOrder)
    );
  });

  it("keeps state, key arrays and initialization ownership isolated between instances", () => {
    const first = createLooksTestContext().store;
    const second = createLooksTestContext().store;
    first.initializeSettings();
    first.updateButton({ timeout: 2500 });
    first.setKeyMapping("up", ["KeyW"]);
    first.setGazeSuspension("tools", true);
    expect(second.button.timeout).to.equal(1000);
    expect(second.keyMapping.up).to.deep.equal(["ArrowUp", "joyaxis1-"]);
    expect(second.ui.gazeSuspended).to.equal(false);
    vi.clearAllMocks();
    second.updateButton({ timeout: 1700, enabled: false });
    second.setKeyMapping("up", ["KeyS"]);
    expect(vi.mocked(eStore.set).mock.calls).to.have.length(0);
    expect(send.mock.calls).to.have.length(0);
    expect(vi.mocked(Telemetry.product).mock.calls).to.have.length(0);
    second.initializeSettings();
    expect(second.button.timeout).to.equal(2500);
    expect(vi.mocked(eStore.set).mock.calls).to.have.length(31);
    expect(send.mock.calls).to.have.length(2);
  });

  it("creates and uses a noninitialized typing store with no settings, account or telemetry transport", async () => {
    vi.clearAllMocks();
    const { store: typing } = createLooksTestContext();
    expect(vi.mocked(eStore.get).mock.calls).to.have.length(0);
    expect(vi.mocked(eStore.has).mock.calls).to.have.length(0);
    typing.$patch({ button: { timeout: 1700 }, keyMapping: { enter: ["Space"] } });
    typing.updateButton({ enabled: false, timeout: 2100, multiplyScale: true });
    typing.updateUI({ outputPosition: "bottom", outputLine: false });
    typing.updateColors({ primary: "#112233" });
    typing.updateLayoutSettings({ fontSize: 30 });
    typing.setVoice("ru", "local");
    typing.setTypingLayout("C");
    typing.setActivationHash("local");
    typing.setPopupVersion(9);
    typing.setDefaultSetsDownloaded(9);
    typing.setFirstCalibration(true);
    typing.setGazeSuspension("tools", true);
    typing.setUIDisabled(true);
    await typing.loadTelemetryPreference();
    await typing.setTelemetryPreference("enabled");
    expect(typing.button.enabled).to.equal(false);
    expect(typing.button.timeout).to.equal(2100);
    expect(typing.telemetryConsent).to.equal("unknown");
    expect(vi.mocked(eStore.get).mock.calls).to.have.length(0);
    expect(vi.mocked(eStore.set).mock.calls).to.have.length(0);
    expect(vi.mocked(eStore.has).mock.calls).to.have.length(0);
    expect(vi.mocked(eStore.delete).mock.calls).to.have.length(0);
    expect(send.mock.calls).to.have.length(0);
    expect(vi.mocked(ipcRenderer.invoke).mock.calls).to.have.length(0);
    expect(vi.mocked(Telemetry.product).mock.calls).to.have.length(0);
    expect(vi.mocked(Telemetry.outcome).mock.calls).to.have.length(0);
    expect(vi.mocked(Telemetry.getPreference).mock.calls).to.have.length(0);
    expect(vi.mocked(Telemetry.setPreference).mock.calls).to.have.length(0);
  });

  it("removes from the explicit side without a selected key and keeps legacy duplicates elsewhere", () => {
    const { store: instance } = createLooksTestContext();
    instance.setKeyMapping("left", ["KeyA", "KeyA"]);
    instance.setKeyMapping("right", ["KeyA", "KeyD"]);
    instance.removeKeyBinding("right", "KeyA");
    expect(instance.keyMapping.left).to.deep.equal(["KeyA", "KeyA"]);
    expect(instance.keyMapping.right).to.deep.equal(["KeyD"]);
    instance.setSelectedKey("up");
    instance.addKeyBinding("Escape");
    expect(instance.keyMapping.up).to.deep.equal(["ArrowUp", "joyaxis1-"]);
  });

  for (const action of ["saveEditor", "saveEditorAs"] as const) {
    it(`${action} rejects an ABA editor identity even when paths and content match again`, async () => {
      const { store: instance } = createLooksTestContext();
      instance.initializeSettings();
      instance.updateEditor({ current: "A.linka", temp: "temp-A.linka", description: "A" });
      const baseline = instance.editor.cleanSnapshot;
      let finish!: () => void;
      storage.saveSet.mockImplementationOnce(
        () => new Promise<void>((resolve) => (finish = resolve))
      );
      const saving = instance[action]("copy.linka");
      instance.updateEditor({ current: "B.linka", temp: "temp-B.linka" });
      instance.updateEditor({
        current: "A.linka",
        temp: "temp-A.linka",
        description: "A",
        cleanSnapshot: baseline
      });
      finish();
      const result = await saving;
      expect(instance.editor.cleanSnapshot).to.equal(baseline);
      expect(instance.editorHasChanges).to.equal(true);
      if (action === "saveEditorAs") expect(result && result.hasChanges).to.equal(true);
    });
  }
});
