import { flushPromises, mount } from "@vue/test-utils";
import NewFileDialog from "@/frontend/components/EditorView/NewFileDialog.vue";

const router = vi.hoisted(() => ({ back: vi.fn() }));
vi.mock("vue-router", () => ({ useRouter: () => router }));

const content = { template: "<div><slot /></div>" };

async function openDialog(create: (name: string) => Promise<string | undefined>) {
  const wrapper = mount(NewFileDialog, {
    props: { show: false, disabled: false, create },
    global: {
      stubs: {
        VDialog: {
          name: "VDialog",
          props: ["modelValue", "persistent"],
          emits: ["update:modelValue"],
          template: "<aside v-if='modelValue'><slot /></aside>"
        },
        VCard: content,
        VCardTitle: content,
        VCardText: content,
        VCardActions: content,
        VForm: { template: "<form><slot /></form>" },
        VTextField: {
          props: ["modelValue", "errorMessages"],
          emits: ["update:modelValue"],
          template: `<label><input :value="modelValue" @input="$emit('update:modelValue', $event.target.value)" />{{ errorMessages }}</label>`
        },
        VBtn: { props: ["disabled"], template: "<button :disabled='disabled'><slot /></button>" }
      }
    }
  });
  await wrapper.setProps({ show: true });
  const input = () => wrapper.get("input");
  return { wrapper, input };
}

describe("new set dialog", () => {
  beforeEach(() => router.back.mockClear());

  it("stays open with the entered name when it is taken", async () => {
    const create = vi
      .fn<(name: string) => Promise<string | undefined>>()
      .mockResolvedValueOnce("Имя занято")
      .mockResolvedValueOnce(undefined);
    const { wrapper, input } = await openDialog(create);
    await input().setValue("Еда");
    await wrapper.get("form").trigger("submit");
    await flushPromises();
    expect(wrapper.text()).toContain("Имя занято");
    expect(input().element.value).toBe("Еда");

    await input().setValue("Еда 2");
    expect(wrapper.text()).not.toContain("Имя занято");
    await wrapper.get("form").trigger("submit");
    await flushPromises();
    expect(create.mock.calls).toEqual([["Еда"], ["Еда 2"]]);
    expect(wrapper.find("aside").exists()).toBe(false);
    expect(router.back).not.toHaveBeenCalled();
  });

  it("creates once and cannot be dismissed while the set is being created", async () => {
    let finish!: () => void;
    const create = vi.fn(() => new Promise<undefined>((done) => (finish = () => done(undefined))));
    const { wrapper, input } = await openDialog(create);
    await input().setValue("Еда");
    await wrapper.get("form").trigger("submit");
    await wrapper.get("form").trigger("submit");
    expect(create).toHaveBeenCalledOnce();
    expect(wrapper.getComponent({ name: "VDialog" }).props("persistent")).toBe(true);
    expect(wrapper.findAll("button").every((button) => button.element.disabled)).toBe(true);
    finish();
    await flushPromises();
    expect(wrapper.find("aside").exists()).toBe(false);
  });

  it("returns to the list when cancelled after a taken name", async () => {
    const { wrapper, input } = await openDialog(async () => "Имя занято");
    await input().setValue("Еда");
    await wrapper.get("form").trigger("submit");
    await flushPromises();
    await wrapper
      .findAll("button")
      .find((button) => button.text() === "Отмена")!
      .trigger("click");
    expect(router.back).toHaveBeenCalledOnce();
  });
});
