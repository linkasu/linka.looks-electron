import { mount } from "@vue/test-utils";
import GridSizeField from "@/frontend/components/GridSizeField.vue";

function mountField() {
  const wrapper = mount(GridSizeField, {
    props: { modelValue: 5, label: "Количество колонок" },
    global: {
      stubs: {
        VTextField: {
          name: "VTextField",
          props: ["modelValue", "label"],
          emits: ["update:modelValue"],
          template: `<label>{{ label }}<input :value="modelValue" @input="$emit('update:modelValue', $event.target.value)" /></label>`
        }
      }
    }
  });
  return { wrapper, input: wrapper.get("input") };
}

describe("grid size field", () => {
  it.each(["", "0", "-2", "2.5"])("ignores %j and restores the number on blur", async (value) => {
    const { wrapper, input } = mountField();
    await input.setValue(value);
    expect(wrapper.emitted("update:modelValue")).toBeUndefined();
    expect(input.element.value).toBe(value);
    await wrapper.getComponent({ name: "VTextField" }).trigger("focusout");
    expect(input.element.value).toBe("5");
  });

  it("emits a valid whole number at once", async () => {
    const { wrapper, input } = mountField();
    await input.setValue("10");
    expect(wrapper.emitted("update:modelValue")).toEqual([[10]]);
  });

  it("follows a value changed from outside", async () => {
    const { wrapper, input } = mountField();
    await wrapper.setProps({ modelValue: 7 });
    expect(input.element.value).toBe("7");
  });
});
