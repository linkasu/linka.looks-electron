import { flushPromises, mount, type VueWrapper } from "@vue/test-utils";
import { createLooksTestContext } from "./helpers/looksStore";
import EditorView from "@/frontend/views/EditorView.vue";
import EditorAppbar from "@/frontend/views/EditorView.appbar.vue";
import { storageService } from "@/frontend/services/card-storage-service";
import { NAME_TAKEN } from "@/common/utils/storageName";
import { normalizeConfigFile, type ConfigFile } from "@/common/interfaces/ConfigFile";

const route = vi.hoisted(() => ({ params: { path: "" } }));
vi.mock("vue-router", () => ({
  useRoute: () => route,
  useRouter: () => ({ back: vi.fn(), push: vi.fn() }),
  onBeforeRouteLeave: vi.fn()
}));
vi.mock("@/frontend/utils/Telemetry", () => ({ Telemetry: { product: vi.fn() } }));

const config = (title: string) =>
  normalizeConfigFile({
    version: "3.0",
    pages: [{ mode: "standard", rows: 1, columns: 1, cards: [{ id: title, cardType: 0, title }] }]
  } as unknown as ConfigFile);

async function openAfterAnotherSet(path: string) {
  const { pinia, store } = createLooksTestContext();
  const copy = vi.spyOn(storageService, "copyToTemp").mockResolvedValueOnce("previous.tmp");
  const read = vi
    .spyOn(storageService, "getConfigFile")
    .mockResolvedValueOnce(config("Предыдущая")!);
  await store.loadEditor("§§Проба А.linka");
  route.params.path = path;
  const content = { template: "<div><slot /></div>" };
  const global = {
    plugins: [pinia],
    stubs: {
      NewFileDialog: {
        name: "NewFileDialog",
        template: "<i class='new-file' />",
        props: ["create"]
      },
      CreateFromTextDialog: true,
      PictureBankDialog: true,
      TTSDialog: true,
      SaveButton: { template: "<b class='save' />" },
      SetSettings: { template: "<b class='settings' />" },
      NotesButton: { template: "<b class='notes' />" },
      ExitButton: true,
      SetGridButton: { props: ["card"], template: "<p class='card'>{{ card.title }}</p>" },
      draggable: {
        props: ["modelValue"],
        template: `<div><slot v-for="(element, index) in modelValue" name="item" :element="element" :index="index" /></div>`
      },
      VBtn: { name: "VBtn", props: ["to"], template: "<button><slot /></button>" },
      VDialog: true,
      VSnackbar: true,
      VAppBar: content,
      VAppBarTitle: content,
      VCard: content,
      VCardTitle: content,
      VCardText: content,
      VCardActions: content,
      VTextField: true,
      VSelect: true,
      VIcon: true,
      VSpacer: true,
      VCheckbox: true
    }
  };
  const mountEditor = () => {
    const appbar = mount(EditorAppbar, { global });
    return { appbar, editor: mount(EditorView, { global }) };
  };
  return { store, copy, read, mountEditor };
}

function newSet(editor: VueWrapper, name: string): Promise<string | undefined> {
  return editor.getComponent({ name: "NewFileDialog" }).props("create")(name);
}

describe("Editor when a set cannot be opened", () => {
  afterEach(() => vi.restoreAllMocks());

  it.each(["missing file", "damaged config"])(
    "reports a %s instead of the previous set and can retry",
    async (reason) => {
      const { store, copy, read, mountEditor } = await openAfterAnotherSet("§§Папка§Проба Б.linka");
      if (reason === "missing file") copy.mockRejectedValueOnce(new Error("ENOENT"));
      else {
        copy.mockResolvedValueOnce("broken.tmp");
        read.mockResolvedValueOnce(null as unknown as ConfigFile);
      }
      const { appbar, editor } = mountEditor();
      await flushPromises();

      const alert = editor.get("[role='alert']");
      expect(alert.text()).toContain("Не удалось открыть набор «Проба Б»");
      expect(editor.text()).not.toContain("Предыдущая");
      expect(store.editor.current).toBe("");
      expect(store.editorHasChanges).toBe(false);
      expect(appbar.find(".save").exists()).toBe(false);
      expect(appbar.find(".settings").exists()).toBe(false);
      const buttons = editor.findAllComponents({ name: "VBtn" });
      expect(alert.findAll("button").map((button) => button.text())).toEqual([
        "Повторить",
        "Вернуться к наборам"
      ]);
      expect(buttons.map((button) => button.props("to")).filter(Boolean)).toEqual([
        { name: "home", params: { path: "§§Папка" } }
      ]);

      copy.mockResolvedValueOnce("second.tmp");
      read.mockResolvedValueOnce(config("Карточка Б")!);
      await alert.get("button").trigger("click");
      await flushPromises();
      expect(editor.find("[role='alert']").exists()).toBe(false);
      expect(editor.get(".card").text()).toBe("Карточка Б");
      expect(store.editor.current).toBe("§§Папка§Проба Б.linka");
      expect(appbar.find(".save").exists()).toBe(true);
      editor.unmount();
      appbar.unmount();
    }
  );

  it("does not show or offer to save the previous set while another one is loading", async () => {
    const { copy, mountEditor } = await openAfterAnotherSet("§§Проба Б.linka");
    copy.mockReturnValueOnce(new Promise(() => {}));
    const { appbar, editor } = mountEditor();
    await flushPromises();
    expect(editor.text()).not.toContain("Предыдущая");
    expect(editor.find("[role='alert']").exists()).toBe(false);
    expect(appbar.find(".save").exists()).toBe(false);
    editor.unmount();
    appbar.unmount();
  });

  it("asks for another name when the name of a new set is taken", async () => {
    const { store, read, mountEditor } = await openAfterAnotherSet("§§new");
    vi.spyOn(storageService, "defaultToTemp")
      .mockRejectedValueOnce(new Error(`Error invoking remote method: Error: ${NAME_TAKEN}`))
      .mockResolvedValueOnce("new.tmp");
    const { appbar, editor } = mountEditor();
    expect(await newSet(editor, "Еда")).toBe(`${NAME_TAKEN}. Выберите другое имя.`);
    await flushPromises();
    expect(editor.find("[role='alert']").exists()).toBe(false);
    expect(store.editor.current).toBe("");
    read.mockResolvedValueOnce(config("Пусто")!);
    expect(await newSet(editor, "Еда 2")).toBeUndefined();
    expect(store.editor.current).toBe("§§Еда 2.linka");
    editor.unmount();
    appbar.unmount();
  });

  it("reports a new set that could not be created and retries under the same name", async () => {
    const { store, read, mountEditor } = await openAfterAnotherSet("§§new");
    const create = vi
      .spyOn(storageService, "defaultToTemp")
      .mockRejectedValueOnce(new Error("disk full"))
      .mockResolvedValueOnce("new.tmp");
    const { appbar, editor } = mountEditor();
    expect(await newSet(editor, "Новый")).toBeUndefined();
    await flushPromises();
    expect(editor.get("[role='alert']").text()).toContain("Не удалось открыть набор «Новый»");
    read.mockResolvedValueOnce(config("Пусто")!);
    await editor.get("[role='alert'] button").trigger("click");
    await flushPromises();
    expect(create).toHaveBeenLastCalledWith("§§Новый.linka");
    expect(store.editor.current).toBe("§§Новый.linka");
    editor.unmount();
    appbar.unmount();
  });
});
