import { flushPromises, mount } from "@vue/test-utils";
import { createStore } from "vuex";
import CreateFromTextDialog from "@/frontend/components/EditorView/CreateFromTextDialog.vue";
import { storageService } from "@/frontend/services/card-storage-service";

vi.mock("@/frontend/services/card-storage-service", () => ({
  storageService: { createImageFromText: vi.fn() }
}));

describe("CreateFromTextDialog", () => {
  beforeEach(() => {
    localStorage.removeItem("linka.textImage.wrap");
    vi.mocked(storageService.createImageFromText).mockReset().mockResolvedValue("generated.png");
  });

  it("rejects empty and whitespace submissions, including Enter", async () => {
    const wrapper = mountDialog();
    for (const text of ["", " \r\n\t "]) {
      await wrapper.get("input").setValue(text);
      expect(wrapper.get(".actions button").attributes("disabled")).toBeDefined();
      await wrapper.get("form").trigger("submit");
    }
    expect(storageService.createImageFromText).not.toHaveBeenCalled();
    expect(wrapper.emitted("image")).toBeUndefined();
  });

  it("trims text and forwards the actual selected card dimensions", async () => {
    const wrapper = mountDialog();
    await wrapper.setProps({ getImageSize: () => ({ width: 900, height: 300 }) });
    await wrapper.get("input").setValue("  Кот  ");
    await wrapper.get("form").trigger("submit");
    await flushPromises();
    expect(storageService.createImageFromText).toHaveBeenCalledWith(
      "set.linka",
      "Кот",
      { width: 900, height: 300 },
      "single-line"
    );
    expect(wrapper.emitted("image")?.[0]).toEqual(["generated.png"]);
  });

  it("disables the activator and refuses submission while UI is disabled", async () => {
    const wrapper = mountDialog(true);
    expect(wrapper.get("button").attributes("disabled")).toBeDefined();
    await wrapper.get("input").setValue("Кот");
    await wrapper.get("form").trigger("submit");
    expect(storageService.createImageFromText).not.toHaveBeenCalled();
  });

  it("keeps the activator disabled until pending generation emits its image", async () => {
    let resolveImage!: (value: string) => void;
    const pending = new Promise<string>((resolve) => {
      resolveImage = resolve;
    });
    vi.mocked(storageService.createImageFromText).mockReturnValueOnce(pending);
    const wrapper = mountDialog();
    const activator = wrapper.get("button");
    expect(activator.attributes("disabled")).toBeUndefined();
    await wrapper.get("input").setValue("Кот");
    await wrapper.get("form").trigger("submit");
    expect(storageService.createImageFromText).toHaveBeenCalledTimes(1);
    expect(activator.attributes("disabled")).toBeDefined();
    expect(wrapper.emitted("image")).toBeUndefined();

    resolveImage("ready.png");
    await flushPromises();
    expect(wrapper.emitted("image")).toEqual([["ready.png"]]);
    expect(activator.attributes("disabled")).toBeUndefined();
  });

  it("keeps the optional square default for callers without card dimensions", async () => {
    const wrapper = mountDialog();
    await wrapper.get("input").setValue("Кот");
    await wrapper.get("form").trigger("submit");
    await flushPromises();
    expect(storageService.createImageFromText).toHaveBeenCalledWith(
      "set.linka",
      "Кот",
      undefined,
      "single-line"
    );
  });
  it("remembers both modes when the dialog is remounted", async () => {
    const checkbox = "input[type=checkbox]";
    const first = mountDialog();
    await first.get(checkbox).setValue(true);
    first.unmount();
    const second = mountDialog();
    expect(second.get<HTMLInputElement>(checkbox).element.checked).toBe(true);
    await second.get(checkbox).setValue(false);
    second.unmount();
    expect(mountDialog().get<HTMLInputElement>(checkbox).element.checked).toBe(false);
  });

  it("offers opt-in wrapping and retries the failed mode even if the control changes", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.mocked(storageService.createImageFromText).mockRejectedValueOnce(new Error("Ошибка PNG"));
    const wrapper = mountDialog();
    expect(wrapper.get<HTMLInputElement>("input[type=checkbox]").element.checked).toBe(false);
    await wrapper.get("input[type=checkbox]").setValue(true);
    await wrapper.get("input:not([type=checkbox])").setValue("Хочу пить");
    await wrapper.get("form").trigger("submit");
    await flushPromises();
    expect(wrapper.emitted("image")).toBeUndefined();
    await wrapper.get("input[type=checkbox]").setValue(false);
    await wrapper.get(".retry").trigger("click");
    await flushPromises();
    expect(storageService.createImageFromText).toHaveBeenLastCalledWith(
      "set.linka",
      "Хочу пить",
      undefined,
      "wrap"
    );
    expect(wrapper.emitted("image")?.[0]).toEqual(["generated.png"]);
  });

  it("shows generation errors and lets the user retry the same text", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.mocked(storageService.createImageFromText).mockRejectedValueOnce(new Error("Ошибка PNG"));
    const wrapper = mountDialog();
    await wrapper.get("input").setValue("Кот");
    await wrapper.get("form").trigger("submit");
    await flushPromises();
    expect(wrapper.text()).toContain("Ошибка PNG");
    expect(wrapper.emitted("image")).toBeUndefined();
    await wrapper.get(".retry").trigger("click");
    await flushPromises();
    expect(storageService.createImageFromText).toHaveBeenCalledTimes(2);
    expect(wrapper.emitted("image")?.[0]).toEqual(["generated.png"]);
  });
});

function mountDialog(disabled = false) {
  return mount(CreateFromTextDialog, {
    props: { file: "set.linka" },
    global: {
      plugins: [
        createStore({
          state: { ui: { disabled } },
          actions: {
            disable_ui: ({ state }) => {
              state.ui.disabled = true;
            },
            enable_ui: ({ state }) => {
              state.ui.disabled = false;
            }
          }
        })
      ],
      stubs: {
        VDialog: { template: "<div><slot name='activator' :props='{}' /><slot /></div>" },
        VCard: { template: "<div><slot /></div>" },
        VCardTitle: { template: "<div><slot /></div>" },
        VCardText: { template: "<div><slot /></div>" },
        VCardActions: { template: "<div class='actions'><slot /></div>" },
        VForm: {
          emits: ["submit"],
          template: "<form @submit.prevent='$emit(\"submit\", $event)'><slot /></form>"
        },
        VTextField: {
          props: ["modelValue", "label", "rules"],
          emits: ["update:modelValue"],
          template:
            "<input :value='modelValue' @input='$emit(\"update:modelValue\", $event.target.value)' />"
        },
        VSwitch: {
          props: ["modelValue", "disabled"],
          emits: ["update:modelValue"],
          template:
            "<input type='checkbox' :checked='modelValue' :disabled='disabled' @change='$emit(\"update:modelValue\", $event.target.checked)' />"
        },
        VBtn: {
          props: { disabled: Boolean },
          emits: ["click"],
          template: "<button :disabled='disabled' @click='$emit(\"click\")'><slot /></button>"
        },
        VSnackbar: {
          props: ["modelValue"],
          template: "<div v-if='modelValue'><slot /><slot name='actions' /></div>"
        },
        VIcon: true
      }
    }
  });
}
