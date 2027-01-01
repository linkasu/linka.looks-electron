import { flushPromises, mount } from "@vue/test-utils";
import SetSettings from "@/frontend/components/EditorView/SetSettings.vue";
import LayoutSettingsPanel from "@/frontend/components/LayoutSettingsPanel.vue";
import { CardType, normalizePage } from "@/common/interfaces/ConfigFile";
import { createLooksTestContext } from "./helpers/looksStore";

const slot = { template: "<div><slot /></div>" };

function filledPage(id: string, columns: number, rows: number) {
  return normalizePage({
    id,
    columns,
    rows,
    cards: Array.from({ length: columns * rows }, (_, index) => ({
      id: `${id}-${index}`,
      cardType: CardType.AudioCard,
      title: `${index + 1}`
    }))
  });
}

function mountScreen(screen: "SetSettings" | "LayoutSettingsPanel", columns = 5, rows = 1) {
  const { pinia, store } = createLooksTestContext();
  store.updateEditor({ pages: [filledPage("a", columns, rows), filledPage("b", columns, rows)] });
  store.updateLayoutSettings({ isOpened: true });
  const wrapper = mount(screen === "SetSettings" ? SetSettings : LayoutSettingsPanel, {
    props: screen === "SetSettings" ? { defaultOpen: true } : {},
    global: {
      plugins: [pinia],
      stubs: {
        VTextField: {
          name: "VTextField",
          props: ["modelValue", "label"],
          emits: ["update:modelValue"],
          template: `<input :aria-label="label" :value="modelValue" @input="$emit('update:modelValue', $event.target.value)" />`
        },
        VSelect: { name: "VSelect", emits: ["update:modelValue"], template: "<i />" },
        VCheckbox: true,
        VIcon: true,
        VSpacer: true,
        VBtn: { template: "<button><slot /></button>" },
        VDialog: { props: ["modelValue"], template: "<div v-if='modelValue'><slot /></div>" },
        ...Object.fromEntries(
          [
            "VCard",
            "VToolbar",
            "VToolbarTitle",
            "VCardText",
            "VCardTitle",
            "VCardActions",
            "VCardSubtitle",
            "VForm",
            "VRow",
            "VCol"
          ].map((name) => [name, slot])
        )
      }
    }
  });
  const titles = (index = 0) => store.editor.pages[index].cards.map((card) => card.title);
  const columnsField = () => wrapper.get("[aria-label='Количество колонок']");
  return { wrapper, store, titles, columnsField };
}

describe.each(["SetSettings", "LayoutSettingsPanel"] as const)("%s grid size", (screen) => {
  it("keeps every card while the number is being retyped", async () => {
    const { store, titles, columnsField } = mountScreen(screen);
    await columnsField().setValue("");
    expect(store.editor.pages[0].columns).toBe(5);
    expect(titles()).toEqual(["1", "2", "3", "4", "5"]);
    await columnsField().setValue("3");
    expect(titles()).toEqual(["1", "2", "3"]);
    await columnsField().setValue("5");
    expect(titles()).toEqual(["1", "2", "3", "4", "5"]);
  });

  it("restores cards after changing the number of rows", async () => {
    const { wrapper, store, titles } = mountScreen(screen, 2, 3);
    const rows = wrapper.get("[aria-label='Количество строк']");
    await rows.setValue("1");
    expect(store.hiddenCardCount).toBe(4);
    await rows.setValue("3");
    expect(titles()).toEqual(["1", "2", "3", "4", "5", "6"]);
  });
});

describe("page addressed by grid settings", () => {
  it("SetSettings hides cards that do not fit after a mode round trip", async () => {
    const { wrapper, store } = mountScreen("SetSettings", 4, 4);
    const mode = wrapper.getComponent({ name: "VSelect" });
    await mode.vm.$emit("update:modelValue", "match");
    await mode.vm.$emit("update:modelValue", "standard");
    expect(store.hiddenCardCount).toBe(8);
  });

  it("LayoutSettingsPanel changes the page that is on the screen", async () => {
    const { store, titles, columnsField } = mountScreen("LayoutSettingsPanel");
    store.explorer.page = 1;
    await columnsField().setValue("2");
    expect(titles(0)).toHaveLength(5);
    expect(titles(1)).toEqual(["1", "2"]);
  });
});

describe("closing LayoutSettingsPanel", () => {
  it("closes through the store and asks about hidden cards", async () => {
    const { wrapper, store, columnsField } = mountScreen("LayoutSettingsPanel");
    const close = vi.spyOn(store, "closeLayoutSettings");
    await columnsField().setValue("3");
    await wrapper.get(".btn_close").trigger("click");
    await flushPromises();
    expect(close).toHaveBeenCalledOnce();
    expect(wrapper.text()).toContain("Не поместились карточки: 2");
    expect(store.layoutSettings.isOpened).toBe(true);
  });

  it("shows an error and stays open when saving fails", async () => {
    const { wrapper, store } = mountScreen("LayoutSettingsPanel");
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.spyOn(store, "closeLayoutSettings")
      .mockRejectedValueOnce(new Error("disk full"))
      .mockResolvedValueOnce(true);
    await wrapper.get(".btn_close").trigger("click");
    await flushPromises();
    expect(wrapper.get("[role='alert']").text()).toBe("Не удалось сохранить набор");
    expect(store.layoutSettings.isOpened).toBe(true);
    await wrapper.get(".btn_close").trigger("click");
    await flushPromises();
    expect(wrapper.find("[role='alert']").exists()).toBe(false);
  });
});
