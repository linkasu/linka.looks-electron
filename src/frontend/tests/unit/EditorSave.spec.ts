import { flushPromises, mount } from "@vue/test-utils";
import { createLooksTestContext } from "./helpers/looksStore";
import { computed } from "vue";
import EditorAppbar from "@/frontend/views/EditorView.appbar.vue";
import { NAME_TAKEN } from "@/common/utils/storageName";
import SaveButton from "@/frontend/components/EditorView/SaveButton.vue";
import ExitButton from "@/frontend/components/EditorView/ExitButton.vue";
import { ipcRenderer } from "electron";
import { ICloudStorage } from "@/common/abstract";
import { CardType, normalizePage } from "@/common/interfaces/ConfigFile";

const router = vi.hoisted(() => ({ back: vi.fn(), push: vi.fn() }));
const guard = vi.hoisted(() => ({ leave: undefined as undefined | (() => unknown) }));
vi.mock("vue-router", () => ({
  useRouter: () => router,
  onBeforeRouteLeave: (leave: () => unknown) => {
    guard.leave = leave;
  }
}));

const content = { template: "<div><slot /></div>" };
const stubs = {
  VAppBar: content,
  VAppBarTitle: content,
  VSpacer: true,
  VIcon: true,
  VCard: content,
  VCardTitle: content,
  VCardText: content,
  VCardActions: content,
  VMenu: { template: "<div><slot name='activator' :props='{}' /><slot /></div>" },
  VList: content,
  VListItem: { props: ["disabled"], template: "<button :disabled='disabled'><slot /></button>" },
  VTextField: {
    props: ["modelValue"],
    template:
      "<input :value='modelValue' @input='$emit(\"update:modelValue\", $event.target.value)' />"
  },
  VBtn: { props: ["disabled"], template: "<button :disabled='disabled'><slot /></button>" },
  VDialog: {
    props: ["modelValue"],
    template:
      "<div><slot name='activator' :props='{ onClick: () => $emit(\"update:modelValue\", true) }' /><aside v-if='modelValue'><slot /></aside></div>"
  },
  VSnackbar: { props: ["modelValue"], template: "<aside v-if='modelValue'><slot /></aside>" },
  NotesButton: true,
  SetSettings: true
};

function mountAppbar(save = vi.fn().mockResolvedValue(undefined), dirty = false) {
  const saveAs = vi.fn().mockResolvedValue({ current: "folder§copy.linka", hasChanges: false });
  const { pinia, store } = createLooksTestContext();
  store.updateEditor({ current: "folder§set.linka", temp: "temp.linka" });
  const hasChanges = computed({
    get: () => store.editorHasChanges,
    set: (value: boolean) => store.updateEditor({ description: value ? "unsaved" : undefined })
  });
  hasChanges.value = dirty;
  vi.spyOn(store, "saveEditor").mockImplementation(save);
  vi.spyOn(store, "saveEditorAs").mockImplementation(saveAs);
  const wrapper = mount(EditorAppbar, { global: { plugins: [pinia], stubs } });
  return { wrapper, store, save, saveAs, hasChanges };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(ipcRenderer.invoke).mockResolvedValue("set копия 2.linka");
});

function closeWindow() {
  return window.dispatchEvent(new Event("beforeunload", { cancelable: true }));
}

describe("Editor unsaved changes", () => {
  it("holds the window only while the editor is open and has unsaved changes", () => {
    const { wrapper, hasChanges } = mountAppbar();
    expect(closeWindow()).toBe(true);
    hasChanges.value = true;
    expect(closeWindow()).toBe(false);
    hasChanges.value = false;
    expect(closeWindow()).toBe(true);
    hasChanges.value = true;
    wrapper.unmount();
    expect(closeWindow()).toBe(true);
  });

  it("asks before another page replaces the editor", async () => {
    const { wrapper, hasChanges } = mountAppbar();
    expect(await guard.leave!()).toBe(true);
    expect(ipcRenderer.invoke).not.toHaveBeenCalled();
    hasChanges.value = true;
    vi.mocked(ipcRenderer.invoke).mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    expect(await guard.leave!()).toBe(false);
    expect(await guard.leave!()).toBe(true);
    expect(ipcRenderer.invoke).toHaveBeenCalledWith("editor:confirmLeave");
    wrapper.unmount();
  });

  it("does not ask twice after the exit question or after saving a copy", async () => {
    for (const leave of ["exit", "saveAs"]) {
      const { wrapper } = mountAppbar(undefined, true);
      vi.mocked(ipcRenderer.invoke).mockClear();
      if (leave === "exit") wrapper.getComponent(ExitButton).vm.$emit("exit");
      else wrapper.getComponent(SaveButton).vm.$emit("saveAs", "copy");
      await flushPromises();
      expect(await guard.leave!()).toBe(true);
      expect(ipcRenderer.invoke).not.toHaveBeenCalledWith("editor:confirmLeave");
      wrapper.unmount();
    }
  });
});

describe("Editor save commands", () => {
  it("saves repeatedly without navigating or changing current/temp paths", async () => {
    const { wrapper, store, save } = mountAppbar();
    const button = wrapper.findAll("button").find((button) => button.text() === "Сохранить")!;
    await button.trigger("click");
    await flushPromises();
    await button.trigger("click");
    await flushPromises();
    expect(save).toHaveBeenCalledTimes(2);
    expect(router.back).not.toHaveBeenCalled();
    expect(router.push).not.toHaveBeenCalled();
    expect({ current: store.editor.current, temp: store.editor.temp }).toEqual({
      current: "folder§set.linka",
      temp: "temp.linka"
    });
  });

  it("exits only after the explicit save-and-exit command completes and blocks concurrent commands", async () => {
    let finish!: () => void;
    const { wrapper } = mountAppbar(
      vi.fn(
        () =>
          new Promise<void>((resolve) => {
            finish = resolve;
          })
      )
    );
    wrapper.getComponent(SaveButton).vm.$emit("saveAndExit");
    await flushPromises();
    expect(router.back).not.toHaveBeenCalled();
    expect(wrapper.getComponent(ExitButton).props("disabled")).toBe(true);
    expect(wrapper.getComponent(SaveButton).props("disabled")).toBe(true);
    finish();
    await flushPromises();
    expect(router.back).toHaveBeenCalledOnce();
  });

  it("reports failure, stays in the editor and allows retry", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const save = vi
      .fn()
      .mockRejectedValueOnce(new Error("disk full"))
      .mockResolvedValueOnce(undefined);
    const { wrapper } = mountAppbar(save);
    wrapper.getComponent(SaveButton).vm.$emit("saveAndExit");
    await flushPromises();
    expect(wrapper.text()).toContain("Не удалось сохранить набор");
    expect(router.back).not.toHaveBeenCalled();
    expect(wrapper.getComponent(SaveButton).props("disabled")).toBe(false);
    wrapper.getComponent(SaveButton).vm.$emit("save");
    await flushPromises();
    expect(save).toHaveBeenCalledTimes(2);
    expect(wrapper.text()).not.toContain("Не удалось сохранить набор");
    vi.restoreAllMocks();
  });

  it("offers a separate copy name and navigates using the copied snapshot, not original dirty state", async () => {
    const { wrapper, saveAs } = mountAppbar(undefined, true);
    await wrapper
      .findAll("button")
      .find((button) => button.text() === "Сохранить копию")!
      .trigger("click");
    await flushPromises();
    expect(wrapper.get("input").element.value).toBe("set копия 2");
    expect(ICloudStorage.getMethods()).toContain("getSuggestedCopyName");
    expect(ipcRenderer.invoke).toHaveBeenCalledWith(
      "storage:getSuggestedCopyName",
      "folder§set.linka"
    );
    await wrapper.get("input").setValue("../invalid");
    await wrapper
      .findAll("button")
      .find((button) => button.text() === "Сохранить копию и выйти")!
      .trigger("click");
    expect(saveAs).not.toHaveBeenCalled();
    await wrapper.get("input").setValue("copy");
    await wrapper
      .findAll("button")
      .find((button) => button.text() === "Сохранить копию и выйти")!
      .trigger("click");
    await flushPromises();
    expect(saveAs.mock.calls[0][0]).toBe("copy.linka");
    expect(router.push).toHaveBeenCalledWith("/set/folder§copy.linka");
  });

  it("requires confirmation to exit without saving", async () => {
    const wrapper = mount(ExitButton, { global: { stubs } });
    await wrapper.get("[aria-label='Выйти из редактора']").trigger("click");
    expect(wrapper.emitted("exit")).toBeUndefined();
    await wrapper
      .findAll("button")
      .find((button) => button.text() === "Продолжить редактирование")!
      .trigger("click");
    expect(wrapper.emitted("exit")).toBeUndefined();
    await wrapper.get("[aria-label='Выйти из редактора']").trigger("click");
    await wrapper
      .findAll("button")
      .find((button) => button.text() === "Выйти без сохранения")!
      .trigger("click");
    expect(wrapper.emitted("exit")).toHaveLength(1);
  });

  it("does not overwrite a manually entered name when the suggestion arrives", async () => {
    let finish!: (name: string) => void;
    vi.mocked(ipcRenderer.invoke).mockReturnValueOnce(
      new Promise<string>((resolve) => {
        finish = resolve;
      })
    );
    const { wrapper, saveAs } = mountAppbar();
    await wrapper
      .findAll("button")
      .find((button) => button.text() === "Сохранить копию")!
      .trigger("click");
    const saveCopy = wrapper
      .findAll("button")
      .find((button) => button.text() === "Сохранить копию и выйти")!;
    expect(saveCopy.attributes("disabled")).toBeDefined();
    await wrapper.get("input").setValue("my copy");
    finish("set копия 2.linka");
    await flushPromises();
    expect(wrapper.get("input").element.value).toBe("my copy");
    await saveCopy.trigger("click");
    await flushPromises();
    expect(saveAs.mock.calls[0][0]).toBe("my copy.linka");
  });

  it("ignores suggestions from a previous set and from a closed dialog", async () => {
    let finish!: (name: string) => void;
    vi.mocked(ipcRenderer.invoke).mockReturnValueOnce(
      new Promise<string>((resolve) => {
        finish = resolve;
      })
    );
    const { wrapper, store } = mountAppbar();
    const open = () =>
      wrapper
        .findAll("button")
        .find((button) => button.text() === "Сохранить копию")!
        .trigger("click");
    await open();
    store.updateEditor({ current: "another§set.linka" });
    await flushPromises();
    finish("old копия.linka");
    await flushPromises();
    expect(wrapper.get("input").element.value).toBe("set копия 2");
    expect(ipcRenderer.invoke).toHaveBeenLastCalledWith(
      "storage:getSuggestedCopyName",
      "another§set.linka"
    );
    await wrapper
      .findAll("button")
      .find((button) => button.text() === "Продолжить редактирование")!
      .trigger("click");
    vi.mocked(ipcRenderer.invoke).mockReturnValueOnce(
      new Promise<string>((resolve) => {
        finish = resolve;
      })
    );
    await open();
    await wrapper
      .findAll("button")
      .find((button) => button.text() === "Продолжить редактирование")!
      .trigger("click");
    finish("closed копия.linka");
    await flushPromises();
    await open();
    await flushPromises();
    expect(wrapper.get("input").element.value).toBe("set копия 2");
  });

  it("reports suggestion errors and retries without saving or changing a manual name", async () => {
    vi.mocked(ipcRenderer.invoke).mockRejectedValueOnce(new Error("unreadable folder"));
    const { wrapper, saveAs } = mountAppbar();
    await wrapper
      .findAll("button")
      .find((button) => button.text() === "Сохранить копию")!
      .trigger("click");
    await flushPromises();
    expect(wrapper.get("[role='alert']").text()).toContain("Не удалось предложить имя копии");
    const saveCopy = wrapper
      .findAll("button")
      .find((button) => button.text() === "Сохранить копию и выйти")!;
    expect(saveCopy.attributes("disabled")).toBeDefined();
    expect(saveAs).not.toHaveBeenCalled();
    await wrapper.get("input").setValue("manual");
    await wrapper
      .findAll("button")
      .find((button) => button.text() === "Повторить")!
      .trigger("click");
    await flushPromises();
    expect(wrapper.find("[role='alert']").exists()).toBe(false);
    expect(wrapper.get("input").element.value).toBe("manual");
    await saveCopy.trigger("click");
    await flushPromises();
    expect(saveAs.mock.calls[0][0]).toBe("manual.linka");
  });

  it("explains that the name is taken", async () => {
    const errorLog = vi.spyOn(console, "error").mockImplementation(() => {});
    const { wrapper, saveAs } = mountAppbar(undefined, true);
    saveAs.mockRejectedValueOnce(new Error(`Error invoking remote method: ${NAME_TAKEN}`));
    wrapper.getComponent(SaveButton).vm.$emit("saveAs", "set.linka");
    await flushPromises();
    expect(wrapper.text()).toContain(`${NAME_TAKEN}. Сохраните копию под другим именем.`);
    errorLog.mockRestore();
  });

  it("reports a refused copy without navigating, changing paths or clearing original dirty state", async () => {
    const errorLog = vi.spyOn(console, "error").mockImplementation(() => {});
    const { wrapper, saveAs, store, hasChanges } = mountAppbar(undefined, true);
    saveAs.mockRejectedValueOnce(new Error("EEXIST"));
    wrapper.getComponent(SaveButton).vm.$emit("saveAs", "set.linka");
    await flushPromises();
    expect(wrapper.text()).toContain("Не удалось сохранить набор");
    expect(router.back).not.toHaveBeenCalled();
    expect(router.push).not.toHaveBeenCalled();
    expect(hasChanges.value).toBe(true);
    expect({ current: store.editor.current, temp: store.editor.temp }).toEqual({
      current: "folder§set.linka",
      temp: "temp.linka"
    });
    expect(wrapper.getComponent(SaveButton).props("disabled")).toBe(false);
    errorLog.mockRestore();
  });

  for (const command of ["saveAndExit", "saveAs"] as const) {
    it(`${command} keeps newer edits in the editor with a visible notice`, async () => {
      let finish!: () => void;
      const { wrapper, store, save, saveAs, hasChanges } = mountAppbar();
      const pending = new Promise<unknown>((resolve) => {
        finish = () => resolve({ current: "folder§copy.linka", hasChanges: true });
      });
      (command === "saveAs" ? saveAs : save).mockReturnValueOnce(pending);
      if (command === "saveAs") wrapper.getComponent(SaveButton).vm.$emit(command, "copy.linka");
      else wrapper.getComponent(SaveButton).vm.$emit(command);
      await flushPromises();
      expect(wrapper.getComponent(SaveButton).props("disabled")).toBe(true);
      hasChanges.value = true;
      finish();
      await flushPromises();
      expect(router.back).not.toHaveBeenCalled();
      expect(router.push).not.toHaveBeenCalled();
      expect(wrapper.text()).toContain(
        "Есть новые несохранённые изменения. Сохраните их перед выходом."
      );
      expect(wrapper.getComponent(ExitButton).props("confirm")).toBe(true);
      expect(wrapper.getComponent(SaveButton).props("disabled")).toBe(false);
      expect({ current: store.editor.current, temp: store.editor.temp }).toEqual({
        current: "folder§set.linka",
        temp: "temp.linka"
      });
    });
  }

  it("exits a clean editor immediately without opening confirmation", async () => {
    const wrapper = mount(ExitButton, { props: { confirm: false }, global: { stubs } });
    await wrapper.get("[aria-label='Выйти из редактора']").trigger("click");
    expect(wrapper.emitted("exit")).toHaveLength(1);
    expect(wrapper.find("aside").exists()).toBe(false);
  });

  it("passes clean and dirty state to exit confirmation", () => {
    for (const dirty of [false, true]) {
      const { wrapper } = mountAppbar(undefined, dirty);
      expect(wrapper.getComponent(ExitButton).props("confirm")).toBe(dirty);
    }
  });

  it("does not exit a disabled clean editor", async () => {
    const wrapper = mount(ExitButton, {
      props: { confirm: false, disabled: true },
      global: { stubs }
    });
    await wrapper.get("[aria-label='Выйти из редактора']").trigger("click");
    expect(wrapper.emitted("exit")).toBeUndefined();
    expect(wrapper.find("aside").exists()).toBe(false);
  });
});

describe("Editor save with hidden cards", () => {
  function hideCards(store: ReturnType<typeof mountAppbar>["store"]) {
    store.updateEditor({
      pages: [
        normalizePage({
          id: "page",
          columns: 5,
          rows: 1,
          cards: Array.from({ length: 5 }, (_, index) => ({
            id: `${index}`,
            cardType: CardType.AudioCard
          }))
        })
      ]
    });
    store.resizeEditorPage(0, { columns: 3 });
  }

  for (const command of ["save", "saveAndExit", "saveAs"] as const) {
    for (const agreed of [false, true]) {
      it(`${command} waits for the answer and ${agreed ? "writes once" : "writes nothing"}`, async () => {
        const { wrapper, store, save, saveAs } = mountAppbar();
        hideCards(store);
        const button = wrapper.getComponent(SaveButton).vm;
        button.$emit(command, "copy");
        button.$emit(command, "copy");
        await flushPromises();
        expect(save).not.toHaveBeenCalled();
        expect(saveAs).not.toHaveBeenCalled();
        expect(wrapper.text()).toContain("Не поместились карточки: 2");
        expect(wrapper.text()).toContain(
          command === "saveAs" ? "В копию они не попадут." : "После сохранения они будут удалены."
        );

        const dialog = wrapper
          .findAll("aside")
          .find((aside) => aside.text().includes("Не поместились"))!;
        await dialog
          .findAll("button")
          .find((item) => item.text() === (agreed ? "Сохранить" : "Вернуться к набору"))!
          .trigger("click");
        await flushPromises();

        expect(save.mock.calls.length + saveAs.mock.calls.length).toBe(agreed ? 1 : 0);
        if (!agreed) {
          expect(router.back).not.toHaveBeenCalled();
          expect(router.push).not.toHaveBeenCalled();
          expect(store.hiddenCardCount).toBe(2);
        }
        wrapper.unmount();
      });
    }
  }
});
