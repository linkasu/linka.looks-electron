import { flushPromises, mount } from "@vue/test-utils";
import { createLooksTestContext } from "./helpers/looksStore";
import SetExplorerAppbar from "@/frontend/views/SetExplorerView.appbar.vue";
import { storageService } from "@/frontend/services/card-storage-service";
import { PageWatcher } from "@linkasu/tobii-electron/renderer";
import { CardType, normalizePage, type Card } from "@/common/interfaces/ConfigFile";
import { NAME_TAKEN } from "@/common/utils/storageName";

const { push } = vi.hoisted(() => ({ push: vi.fn() }));
vi.mock("path", () => ({ default: { basename: (path: string) => path.split("/").pop() } }));
vi.mock("@/common/constants", () => ({ HOME_DIR: "/sets" }));
vi.mock("vue-router", () => ({
  useRoute: () => ({ params: { path: "§§Игры.linka" }, fullPath: "/set/§§Игры.linka" }),
  useRouter: () => ({ push })
}));
vi.mock("@/frontend/utils/Telemetry", () => ({ Telemetry: { product: vi.fn() } }));

describe("SetExplorer assistant tools", () => {
  function mountAppbar() {
    const cards: Card[] = [];
    const { pinia, store } = createLooksTestContext();
    store.$patch({
      explorer: {
        config: { pages: [{ mode: "standard", columns: 1, rows: 1, cards }] },
        page: 0,
        interactionBlocked: false
      },
      ui: {
        outputLine: true,
        exitButton: true,
        disabled: false,
        gazeSuspended: false,
        gazeSuspensions: { tools: false, updater: false }
      },
      button: {
        enabled: true,
        eyeSelect: true,
        eyeActivation: true,
        keyboardActivation: true,
        joystickActivation: true,
        clickSound: false,
        timeout: 1000,
        borders: 1
      },
      layoutSettings: { isOpened: false }
    });
    const wrapper = mount(SetExplorerAppbar, {
      attachTo: document.body,
      global: {
        plugins: [pinia],
        stubs: {
          ...Object.fromEntries(
            [
              "VTextField",
              "VSelect",
              "VToolbar",
              "VToolbarTitle",
              "VToolbarItems",
              "VList",
              "VListItem",
              "VListItemTitle",
              "VSpacer"
            ].map((name) => [name, true])
          ),
          VAppBar: { template: "<header><slot /></header>" },
          VAppBarTitle: { template: "<h1><slot /></h1>" },
          VCard: { template: "<article><slot /></article>" },
          VCardTitle: { template: "<h2><slot /></h2>" },
          VCardText: { template: "<div><slot /></div>" },
          VCardActions: { template: "<div><slot /></div>" },
          VIcon: { template: "<i><slot /></i>" },
          VBtn: { props: ["disabled"], template: '<button :disabled="disabled"><slot /></button>' },
          VDialog: {
            props: ["modelValue"],
            data: () => ({ active: false }),
            template: `<div><slot name="activator" :props="{ onClick: () => { active = true; $emit('update:modelValue', true); } }" /><slot v-if="active || modelValue" :isActive="{ value: active }" /></div>`
          }
        }
      }
    });

    return { wrapper, store };
  }

  beforeEach(() => {
    push.mockClear();
  });
  beforeAll(() =>
    Object.defineProperty(navigator, "getGamepads", { configurable: true, value: () => [] })
  );
  afterAll(() => Reflect.deleteProperty(navigator, "getGamepads"));
  afterEach(() => {
    vi.restoreAllMocks();
  });

  for (const mode of ["standard", "quiz", "match"] as const) {
    it(`keeps a single compact gaze exit after the page indicator in ${mode} regardless of output settings`, async () => {
      const { wrapper, store } = mountAppbar();
      const watcher = new PageWatcher({
        getSettings: () => store.button,
        ipcRenderer: { on: vi.fn(), off: vi.fn(), send: vi.fn() }
      });
      try {
        store.explorer.config!.pages![0].mode = mode;
        for (const outputLine of [true, false]) {
          store.ui.outputLine = outputLine;
          await wrapper.vm.$nextTick();
          const exits = wrapper.findAll('[aria-label="Вернуться к наборам"]');
          expect(exits).toHaveLength(1);
          expect(exits[0].element.parentElement?.className).toBe("exit-zone");
          expect(exits[0].element.parentElement?.previousElementSibling?.className).toBe(
            "page-indicator"
          );
          expect(wrapper.get("header").attributes("height")).toBe("64");
          expect(exits[0].classes()).toContain("eye");
          watcher.clickWatch(exits[0].element as HTMLElement, true);
          await wrapper.vm.$nextTick();
          expect(push).toHaveBeenLastCalledWith("/§");
        }
      } finally {
        watcher.destroy();
        wrapper.unmount();
      }
    });
  }

  it("replaces gaze exit with an assistant button during pauses, exercise locks, settings and modal suspensions", async () => {
    const { wrapper, store } = mountAppbar();
    try {
      for (const setBlocked of [
        (value: boolean) => (store.explorer.interactionBlocked = value),
        (value: boolean) => (store.ui.gazeSuspended = value),
        (value: boolean) => (store.ui.disabled = value),
        (value: boolean) => (store.layoutSettings.isOpened = value)
      ]) {
        setBlocked(true);
        await wrapper.vm.$nextTick();
        const exit = wrapper.get('[aria-label="Вернуться к наборам"]');
        expect(exit.classes()).not.toContain("eye");
        expect((exit.element as HTMLButtonElement).disabled).toBe(false);
        expect(exit.text()).toContain("mdi-folder-outline");
        (exit.element as HTMLButtonElement).click();
        expect(push).toHaveBeenLastCalledWith("/§");
        push.mockClear();
        setBlocked(false);
        await wrapper.vm.$nextTick();
        expect(wrapper.get('[aria-label="Вернуться к наборам"]').classes()).toContain("eye");
      }
      store.button.enabled = false;
      await wrapper.vm.$nextTick();
      const exit = wrapper.get('[aria-label="Вернуться к наборам"]');
      expect(exit.classes()).not.toContain("eye");
      expect((exit.element as HTMLButtonElement).disabled).toBe(false);
      await exit.trigger("click");
      expect(push).toHaveBeenCalledExactlyOnceWith("/§");
    } finally {
      wrapper.unmount();
    }
  });

  it("keeps a single emergency gaze exit for an invalid match even with the saved setting off", async () => {
    const { wrapper, store } = mountAppbar();
    try {
      store.ui.exitButton = false;
      store.explorer.config!.pages![0].mode = "match";
      store.explorer.config!.pages![0].cards = [
        { id: "unpaired", cardType: CardType.AudioCard, title: "Без пары" }
      ];
      await wrapper.vm.$nextTick();
      const exits = wrapper.findAll('[aria-label="Вернуться к наборам"]');
      expect(exits).toHaveLength(1);
      expect(exits[0].classes()).toContain("eye");
      await exits[0].trigger("click");
      expect(push).toHaveBeenCalledExactlyOnceWith("/§");
      expect(store.ui.exitButton).toBe(false);
      store.button.enabled = false;
      await wrapper.vm.$nextTick();
      expect(wrapper.get('[aria-label="Вернуться к наборам"]').classes()).not.toContain("eye");
    } finally {
      wrapper.unmount();
    }
  });

  it("keeps a normal assistant exit when the saved gaze-exit setting is off, even on pause", async () => {
    const { wrapper, store } = mountAppbar();
    try {
      store.ui.exitButton = false;
      store.button.enabled = false;
      store.explorer.interactionBlocked = true;
      await wrapper.vm.$nextTick();
      const exit = wrapper.get('[aria-label="Вернуться к наборам"]');
      expect(exit.classes()).not.toContain("eye");
      expect((exit.element as HTMLButtonElement).disabled).toBe(false);
      await exit.trigger("click");
      expect(push).toHaveBeenCalledExactlyOnceWith("/§");
      expect(store.ui.exitButton).toBe(false);
    } finally {
      wrapper.unmount();
    }
  });

  it("keeps direct controls and exposes nested delete confirmation without losing its handler", async () => {
    const trash = vi.spyOn(storageService, "moveToTrash").mockResolvedValue(undefined);
    const { wrapper, store } = mountAppbar();
    expect(wrapper.find("[aria-label='Выключить управление глазами']").exists()).toBe(true);
    expect(wrapper.find("[aria-label='Настройки отображения']").exists()).toBe(true);
    expect(wrapper.get("[aria-label='Редактировать набор']").attributes("to")).toBe(
      "/edit/§§Игры.linka"
    );
    expect(wrapper.text()).not.toContain("Копировать набор");
    await wrapper.get("[aria-label='Инструменты помощника']").trigger("click");
    expect(store.button.enabled).toBe(false);
    expect(store.ui.gazeSuspended).toBe(true);
    expect(wrapper.text()).toContain("Копировать набор");
    expect(wrapper.text()).toContain("Переместить набор");
    await wrapper.get("[aria-label='Удалить набор']").trigger("click");
    expect(wrapper.text()).toContain("Набор будет перемещён в корзину");
    expect(trash).not.toHaveBeenCalled();
    const confirm = wrapper
      .findAll("button")
      .find((button) => button.text() === "Удалить набор" && !button.attributes("aria-label"))!;
    await confirm.trigger("click");
    await flushPromises();
    expect(trash).toHaveBeenCalledExactlyOnceWith("§§Игры.linka");
    expect(push).toHaveBeenCalledWith("/§");
    wrapper.unmount();
    expect(store.button.enabled).toBe(true);
    expect(store.ui.gazeSuspended).toBe(false);
  });

  it("cancels delete without trashing, navigating or changing the set", async () => {
    const trash = vi.spyOn(storageService, "moveToTrash").mockResolvedValue(undefined);
    const { wrapper, store } = mountAppbar();
    const config = store.explorer.config!;
    const savedConfig = JSON.parse(JSON.stringify(config));
    const title = wrapper.get("h1").text();
    try {
      await wrapper.get("[aria-label='Инструменты помощника']").trigger("click");
      await wrapper.get("[aria-label='Удалить набор']").trigger("click");
      expect(wrapper.text()).toContain("Набор будет перемещён в корзину");
      await wrapper
        .findAll("button")
        .find((button) => button.text() === "Отмена")!
        .trigger("click");
      await flushPromises();
      expect(trash).not.toHaveBeenCalled();
      expect(push).not.toHaveBeenCalled();
      expect(store.explorer.config).toBe(config);
      expect(store.explorer.config).toEqual(savedConfig);
      expect(wrapper.get("h1").text()).toBe(title);
    } finally {
      wrapper.unmount();
    }
  });

  it("preserves the set while trash is pending or rejected and navigates only after a fulfilled retry", async () => {
    let reject!: (reason: Error) => void;
    let resolve!: () => void;
    const trash = vi
      .spyOn(storageService, "moveToTrash")
      .mockImplementationOnce(
        () =>
          new Promise<void>((_, fail) => {
            reject = fail;
          })
      )
      .mockImplementationOnce(
        () =>
          new Promise<void>((finish) => {
            resolve = finish;
          })
      );
    const { wrapper, store } = mountAppbar();
    const config = store.explorer.config!;
    const savedConfig = JSON.parse(JSON.stringify(config));
    const title = wrapper.get("h1").text();
    try {
      await wrapper.get("[aria-label='Инструменты помощника']").trigger("click");
      await wrapper.get("[aria-label='Удалить набор']").trigger("click");
      const confirm = wrapper
        .findAll("button")
        .find((button) => button.text() === "Удалить набор" && !button.attributes("aria-label"))!;
      await confirm.trigger("click");
      await flushPromises();
      expect(trash).toHaveBeenCalledExactlyOnceWith("§§Игры.linka");
      expect(push).not.toHaveBeenCalled();
      expect(wrapper.get(".assistant-actions").attributes("aria-busy")).toBe("true");
      expect(store.explorer.config).toBe(config);
      expect(store.explorer.config).toEqual(savedConfig);
      expect(wrapper.get("h1").text()).toBe(title);

      reject(new Error("trash unavailable"));
      await flushPromises();
      expect(wrapper.get("[role='alert']").text()).toContain("Не удалось");
      expect(wrapper.get(".assistant-actions").attributes("aria-busy")).toBe("false");
      expect(trash).toHaveBeenCalledTimes(1);
      expect(push).not.toHaveBeenCalled();
      expect(store.explorer.config).toBe(config);
      expect(store.explorer.config).toEqual(savedConfig);
      expect(wrapper.get("h1").text()).toBe(title);

      await wrapper.get("[aria-label='Удалить набор']").trigger("click");
      await confirm.trigger("click");
      await flushPromises();
      expect(trash).toHaveBeenCalledTimes(2);
      expect(trash).toHaveBeenNthCalledWith(2, "§§Игры.linka");
      expect(push).not.toHaveBeenCalled();
      expect(wrapper.find("[role='alert']").exists()).toBe(false);
      expect(wrapper.get(".assistant-actions").attributes("aria-busy")).toBe("true");
      expect(store.explorer.config).toBe(config);
      expect(store.explorer.config).toEqual(savedConfig);
      expect(wrapper.get("h1").text()).toBe(title);

      resolve();
      await flushPromises();
      expect(trash).toHaveBeenCalledTimes(2);
      expect(push).toHaveBeenCalledExactlyOnceWith("/§");
      expect(wrapper.find("[role='alert']").exists()).toBe(false);
      expect(wrapper.get(".assistant-actions").attributes("aria-busy")).toBe("false");
    } finally {
      wrapper.unmount();
    }
  });

  it("serializes assistant actions, shows failure, and permits a retry", async () => {
    let fail!: (reason: Error) => void;
    const duplicate = vi
      .spyOn(storageService, "duplicateItem")
      .mockImplementationOnce(
        () =>
          new Promise<string>((_, reject) => {
            fail = reject;
          })
      )
      .mockResolvedValue("/sets/copy.linka");
    const { wrapper } = mountAppbar();
    await wrapper.get("[aria-label='Инструменты помощника']").trigger("click");
    const copy = wrapper.findAll("button").find((button) => button.text() === "Копировать набор")!;
    await copy.trigger("click");
    await copy.trigger("click");
    expect(duplicate).toHaveBeenCalledTimes(1);
    fail(new Error("disk unavailable"));
    await flushPromises();
    expect(wrapper.get("[role='alert']").text()).toContain("Не удалось");
    expect(push).not.toHaveBeenCalled();
    await copy.trigger("click");
    await flushPromises();
    expect(duplicate).toHaveBeenCalledTimes(2);
    expect(wrapper.find("[role='alert']").exists()).toBe(false);
    expect(push).toHaveBeenCalledWith("/set/§copy.linka");
    wrapper.unmount();
  });

  it("shows listing errors and can reopen merge after a successful retry", async () => {
    const list = vi
      .spyOn(storageService, "getFiles")
      .mockRejectedValueOnce(new Error("unavailable"))
      .mockResolvedValue([]);
    const { wrapper } = mountAppbar();
    await wrapper.get("[aria-label='Инструменты помощника']").trigger("click");
    const merge = wrapper
      .findAll("button")
      .find((button) => button.text() === "Объединить наборы")!;
    await merge.trigger("click");
    await flushPromises();
    expect(wrapper.get("[role='alert']").text()).toContain("Не удалось");
    await merge.trigger("click");
    await flushPromises();
    expect(list).toHaveBeenCalledTimes(2);
    expect(wrapper.find("[role='alert']").exists()).toBe(false);
    expect(wrapper.text()).toContain("В этой папке нет других наборов");
    wrapper.unmount();
  });

  for (const action of ["delete", "move"] as const) {
    it(`handles ${action} failures without navigation and permits a retry`, async () => {
      const operation =
        action === "delete"
          ? vi
              .spyOn(storageService, "moveToTrash")
              .mockRejectedValueOnce(new Error("unavailable"))
              .mockResolvedValue(undefined)
          : vi
              .spyOn(storageService, "moveSet")
              .mockRejectedValueOnce(new Error("unavailable"))
              .mockResolvedValue("/sets/moved.linka");
      const { wrapper } = mountAppbar();
      await wrapper.get("[aria-label='Инструменты помощника']").trigger("click");
      const control = wrapper.getComponent(
        action === "delete" ? { name: "DeleteButton" } : { name: "FolderButton" }
      );
      control.vm.$emit(action, "§target");
      await flushPromises();
      expect(wrapper.get("[role='alert']").text()).toContain("Не удалось");
      expect(push).not.toHaveBeenCalled();
      control.vm.$emit(action, "§target");
      await flushPromises();
      expect(operation).toHaveBeenCalledTimes(2);
      expect(wrapper.find("[role='alert']").exists()).toBe(false);
      expect(push).toHaveBeenCalledOnce();
      wrapper.unmount();
    });
  }

  it("explains that a move was cancelled because the name is taken", async () => {
    vi.spyOn(storageService, "moveSet").mockRejectedValue(new Error(NAME_TAKEN));
    const { wrapper } = mountAppbar();
    await wrapper.get("[aria-label='Инструменты помощника']").trigger("click");
    wrapper.getComponent({ name: "FolderButton" }).vm.$emit("move", "§target");
    await flushPromises();
    expect(wrapper.get("[role='alert']").text()).toBe(`${NAME_TAKEN}. Действие отменено.`);
    expect(push).not.toHaveBeenCalled();
    wrapper.unmount();
  });

  it("does not skip settings save on unmount while an assistant action is pending", async () => {
    vi.spyOn(storageService, "duplicateItem").mockImplementation(
      () => new Promise<string>(() => {})
    );
    const { wrapper, store } = mountAppbar();
    const save = vi.fn(async () => undefined);
    vi.spyOn(store, "saveEditor").mockImplementation(save);
    store.layoutSettings.isOpened = true;
    await wrapper.get("[aria-label='Инструменты помощника']").trigger("click");
    await wrapper
      .findAll("button")
      .find((button) => button.text() === "Копировать набор")!
      .trigger("click");
    wrapper.unmount();
    await flushPromises();
    expect(save).toHaveBeenCalledOnce();
  });

  it("closes layout settings through the store", async () => {
    const { wrapper, store } = mountAppbar();
    const close = vi.spyOn(store, "closeLayoutSettings").mockResolvedValue(true);
    const button = wrapper.get("[aria-label='Настройки отображения']");
    await button.trigger("click");
    await flushPromises();
    expect(store.layoutSettings.isOpened).toBe(true);
    expect(close).not.toHaveBeenCalled();
    await button.trigger("click");
    await flushPromises();
    expect(close).toHaveBeenCalledOnce();
    wrapper.unmount();
  });

  it("never reopens settings that were closed while leaving", async () => {
    const { wrapper, store } = mountAppbar();
    vi.spyOn(store, "saveEditor").mockImplementation(async () => {
      store.updateLayoutSettings({ isOpened: false });
    });
    store.layoutSettings.isOpened = true;
    wrapper.unmount();
    await flushPromises();
    expect(store.layoutSettings.isOpened).toBe(false);
  });

  it("skips the unmount save when cards are hidden", async () => {
    const { wrapper, store } = mountAppbar();
    const save = vi.spyOn(store, "saveEditor").mockResolvedValue(undefined);
    store.updateEditor({
      pages: [
        normalizePage({
          id: "page",
          columns: 2,
          rows: 1,
          cards: [
            { id: "1", cardType: CardType.AudioCard },
            { id: "2", cardType: CardType.AudioCard }
          ]
        })
      ]
    });
    store.resizeEditorPage(0, { columns: 1 });
    store.layoutSettings.isOpened = true;
    wrapper.unmount();
    await flushPromises();
    expect(save).not.toHaveBeenCalled();
    expect(store.layoutSettings.isOpened).toBe(false);
  });

  it("ends the user pause on unmount but keeps the updater suspension", async () => {
    const { wrapper, store } = mountAppbar();
    store.updateButton({ enabled: false });
    await wrapper.get("[aria-label='Инструменты помощника']").trigger("click");
    store.setGazeSuspension("updater", true);
    wrapper.unmount();
    expect(store.ui.gazeSuspensions).toEqual({ tools: false, updater: true });
    expect(store.ui.gazeSuspended).toBe(true);
    expect(store.button.enabled).toBe(true);
    store.setGazeSuspension("updater", false);
    expect(store.ui.gazeSuspended).toBe(false);
    expect(store.button.enabled).toBe(true);
  });
});
