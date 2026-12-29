import { mount } from "@vue/test-utils";
import HiddenCardsDialog from "@/frontend/components/HiddenCardsDialog.vue";
import { CardType, normalizePage } from "@/common/interfaces/ConfigFile";
import { createLooksTestContext } from "./helpers/looksStore";

const content = { template: "<div><slot /></div>" };

function mountDialog(hidden = 2) {
  const { pinia, store } = createLooksTestContext();
  store.updateEditor({
    pages: [
      normalizePage({
        id: "page",
        columns: 3 + hidden,
        rows: 1,
        cards: Array.from({ length: 3 + hidden }, (_, index) => ({
          id: `${index}`,
          cardType: CardType.AudioCard
        }))
      })
    ]
  });
  store.resizeEditorPage(0, { columns: 3 });
  const wrapper = mount(HiddenCardsDialog, {
    attachTo: document.body,
    global: {
      plugins: [pinia],
      stubs: {
        VDialog: {
          name: "VDialog",
          props: ["modelValue"],
          emits: ["update:modelValue"],
          template: "<aside v-if='modelValue'><slot /></aside>"
        },
        VCard: content,
        VCardTitle: content,
        VCardText: content,
        VCardActions: content,
        VBtn: { template: "<button><slot /></button>" }
      }
    }
  });
  const press = (text: string) =>
    wrapper
      .findAll("button")
      .find((button) => button.text() === text)!
      .trigger("click");
  return { wrapper, press, store };
}

describe("hidden cards question", () => {
  it("resolves true without a dialog when nothing is hidden", async () => {
    const { wrapper } = mountDialog(0);
    expect(await wrapper.vm.confirm()).toBe(true);
    expect(wrapper.find("aside").exists()).toBe(false);
  });

  it("shows the count and the deletion warning", async () => {
    const { wrapper, press } = mountDialog(2);
    void wrapper.vm.confirm();
    await wrapper.vm.$nextTick();
    expect(wrapper.text()).toContain("Не поместились карточки: 2");
    expect(wrapper.text()).toContain("После сохранения они будут удалены.");
    await press("Вернуться к набору");
    void wrapper.vm.confirm(true);
    await wrapper.vm.$nextTick();
    expect(wrapper.text()).toContain("В копию они не попадут.");
    expect(wrapper.text()).not.toContain("будут удалены");
  });

  it.each([
    ["Сохранить", true],
    ["Вернуться к набору", false]
  ])("answers «%s» with %s and closes", async (button, expected) => {
    const { wrapper, press } = mountDialog();
    const answer = wrapper.vm.confirm();
    await wrapper.vm.$nextTick();
    await press(button);
    expect(await answer).toBe(expected);
    expect(wrapper.find("aside").exists()).toBe(false);
  });

  it("treats closing the dialog as a refusal", async () => {
    const { wrapper } = mountDialog();
    const answer = wrapper.vm.confirm();
    await wrapper.vm.$nextTick();
    wrapper.getComponent({ name: "VDialog" }).vm.$emit("update:modelValue", false);
    expect(await answer).toBe(false);
  });

  it("rejects a second request while open", async () => {
    const { wrapper, press } = mountDialog();
    const first = wrapper.vm.confirm();
    expect(await wrapper.vm.confirm()).toBe(false);
    await wrapper.vm.$nextTick();
    await press("Сохранить");
    expect(await first).toBe(true);
  });

  it.each([true, false])("pauses control while open and restores enabled=%s", async (enabled) => {
    const { wrapper, press, store } = mountDialog();
    store.updateButton({ enabled });
    void wrapper.vm.confirm();
    await wrapper.vm.$nextTick();
    expect(store.button.enabled).toBe(false);
    await press("Вернуться к набору");
    expect(store.button.enabled).toBe(enabled);
    void wrapper.vm.confirm();
    wrapper.unmount();
    expect(store.button.enabled).toBe(enabled);
  });

  it("keeps Enter on its buttons away from the global card shortcuts", async () => {
    const { wrapper } = mountDialog();
    const shortcut = vi.fn();
    window.addEventListener("keydown", shortcut);
    void wrapper.vm.confirm();
    await wrapper.vm.$nextTick();
    await wrapper.get("button").trigger("keydown", { key: "Enter" });
    window.removeEventListener("keydown", shortcut);
    expect(shortcut).not.toHaveBeenCalled();
  });

  it("resolves false on unmount", async () => {
    const { wrapper } = mountDialog();
    const answer = wrapper.vm.confirm();
    wrapper.unmount();
    expect(await answer).toBe(false);
  });
});
