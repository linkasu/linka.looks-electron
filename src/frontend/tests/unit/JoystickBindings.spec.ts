import { mount } from "@vue/test-utils";
import { defineComponent } from "vue";
import { PageWatcher } from "@linkasu/tobii-electron/renderer";
import KeyBinding from "@/frontend/components/Settings/KeyBinding.vue";
import { eStore } from "@/frontend/store/eStore";
import type { Side } from "@/frontend/store/LINKaStore";
import { createLooksTestContext } from "./helpers/looksStore";

const legacyMapping = {
  up: ["ArrowUp"],
  down: ["ArrowDown"],
  left: ["ArrowLeft"],
  right: ["ArrowRight"],
  enter: ["Enter"]
};
const defaults = {
  up: ["ArrowUp", "joyaxis1-"],
  down: ["ArrowDown", "joyaxis1+"],
  left: ["ArrowLeft", "joyaxis0-"],
  right: ["ArrowRight", "joyaxis0+"],
  enter: ["Enter", "joy0"]
};
const Button = defineComponent({
  template: "<button @click=\"$emit('click')\"><slot /></button>"
});
const Slot = defineComponent({ template: "<div><slot /></div>" });
const stubs = {
  "v-btn": Button,
  "v-card": Slot,
  "v-card-title": Slot,
  "v-card-text": Slot,
  "v-card-actions": Slot,
  "v-icon": Slot
};
const cleanups: Array<() => void> = [];

describe("joystick binding capture through the real PageWatcher", () => {
  beforeEach(() => {
    let timestamp = Date.now();
    vi.spyOn(Date, "now").mockImplementation(() => ++timestamp);
  });

  afterEach(() => {
    cleanups
      .splice(0)
      .reverse()
      .forEach((cleanup) => cleanup());
    Reflect.deleteProperty(navigator, "getGamepads");
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("assigns axis0+ once with both sources disabled and consumes its hold", async () => {
    const { store, wrapper, pad, sample, events, entered } = setup();
    await wrapper.get(".assign-key").trigger("click");
    pad.axes[0] = 0.8;
    sample(10);
    await wrapper.vm.$nextTick();
    expect(events.map((event) => event.code)).toEqual(["joyaxis0+"]);
    expect(events[0].defaultPrevented).toBe(true);
    expect(store.keyMapping.up).toEqual(["ArrowUp", "joyaxis0+"]);
    expect(store.selectedKey).toBeUndefined();
    store.updateButton({ joystickActivation: true });
    sample(20);
    sample(420);
    sample(570);
    expect(events).toHaveLength(1);
    expect(entered).not.toHaveBeenCalled();
    expect(store.keyMapping.up.filter((code) => code === "joyaxis0+")).toHaveLength(1);
    pad.axes[0] = 0;
    sample(580);
    pad.axes[0] = 0.8;
    sample(590);
    expect(events).toHaveLength(2);
    expect(events[1].defaultPrevented).toBe(false);
    expect(entered).toHaveBeenCalledTimes(1);
  });

  it("assigns button0 to Enter once without enabling joystick activation", async () => {
    const { store, wrapper, pad, sample, events } = setup({ side: "enter" });
    await wrapper.get(".assign-key").trigger("click");
    pad.buttons[0] = { value: 1, pressed: true, touched: true };
    sample(10);
    sample(500);
    await wrapper.vm.$nextTick();
    expect(events.map((event) => event.code)).toEqual(["joy0"]);
    expect(events[0].defaultPrevented).toBe(true);
    expect(store.keyMapping.enter).toEqual(["Enter", "joy0"]);
    expect(store.selectedKey).toBeUndefined();
    expect(store.button.joystickActivation).toBe(false);
  });

  it("blocks enabled joystick navigation during capture and its consumed hold", async () => {
    const { store, wrapper, pad, sample, events, entered } = setup({
      joystickActivation: true
    });
    await wrapper.get(".assign-key").trigger("click");
    pad.axes[0] = 0.8;
    sample(10);
    sample(410);
    sample(560);
    expect(store.keyMapping.up).toEqual(["ArrowUp", "joyaxis0+"]);
    expect(events).toHaveLength(1);
    expect(events[0].defaultPrevented).toBe(true);
    expect(entered).not.toHaveBeenCalled();
    pad.axes[0] = 0;
    sample(570);
    pad.axes[0] = 0.8;
    sample(580);
    expect(events).toHaveLength(2);
    expect(events[1].defaultPrevented).toBe(false);
    expect(entered).toHaveBeenCalledTimes(1);
  });

  it("consumes a real SDK repeat without assigning or ending capture", async () => {
    const { store, wrapper, pad, sample, events } = setup();
    store.setKeyMapping("right", ["ArrowRight", "joyaxis0+"]);
    pad.axes[0] = 0.8;
    sample(10);
    await wrapper.get(".assign-key").trigger("click");
    sample(409);
    expect(events).toHaveLength(1);
    sample(410);
    expect(events).toHaveLength(2);
    expect(events[1].repeat).toBe(true);
    expect(events[1].defaultPrevented).toBe(true);
    expect(store.keyMapping.up).toEqual(["ArrowUp"]);
    expect(store.selectedKey).toBe("up");
    sample(560);
    expect(events).toHaveLength(2);
  });

  it("waits for neutral when the controller is initially held", async () => {
    const { store, wrapper, pad, sample, events } = setup({ initiallyHeld: true });
    await wrapper.get(".assign-key").trigger("click");
    sample(10);
    sample(500);
    expect(events).toHaveLength(0);
    expect(store.selectedKey).toBe("up");
    pad.axes[0] = 0;
    sample(510);
    pad.axes[0] = 0.8;
    sample(520);
    expect(events.map((event) => event.code)).toEqual(["joyaxis0+"]);
    expect(store.keyMapping.up).toEqual(["ArrowUp", "joyaxis0+"]);
  });

  it("does not steal a duplicate mapping and still consumes and ends capture", async () => {
    const { store, wrapper, pad, sample, events } = setup();
    store.setKeyMapping("right", ["ArrowRight", "joyaxis0+"]);
    await wrapper.get(".assign-key").trigger("click");
    pad.axes[0] = 0.8;
    sample(10);
    expect(events[0].defaultPrevented).toBe(true);
    expect(store.keyMapping.up).toEqual(["ArrowUp"]);
    expect(store.keyMapping.right).toEqual(["ArrowRight", "joyaxis0+"]);
    expect(store.selectedKey).toBeUndefined();
  });

  it("stops capture on Escape and owner unmount without changing mappings", async () => {
    const { store, wrapper, pad, sample, events, unmount } = setup();
    await wrapper.get(".assign-key").trigger("click");
    document.dispatchEvent(new KeyboardEvent("keydown", { code: "Escape" }));
    await wrapper.vm.$nextTick();
    pad.axes[0] = 0.8;
    sample(10);
    expect(events[0].defaultPrevented).toBe(false);
    expect(store.selectedKey).toBeUndefined();
    expect(store.keyMapping).toEqual(legacyMapping);
    pad.axes[0] = 0;
    sample(20);
    await wrapper.get(".assign-key").trigger("click");
    unmount();
    expect(store.selectedKey).toBeUndefined();
    pad.axes[0] = 0.8;
    sample(30);
    expect(events[1].defaultPrevented).toBe(false);
    expect(store.keyMapping).toEqual(legacyMapping);
  });

  it("does not let another side's unmount cancel the active owner's capture", async () => {
    const { store, wrapper, pad, sample, mountSide } = setup();
    const other = mountSide("down");
    await wrapper.get(".assign-key").trigger("click");
    other.unmount();
    expect(store.selectedKey).toBe("up");
    pad.axes[0] = 0.8;
    sample(10);
    expect(store.keyMapping.up).toEqual(["ArrowUp", "joyaxis0+"]);
    expect(store.keyMapping.down).toEqual(["ArrowDown"]);
  });

  it("leaves capture-off joystick events uncanceled and mappings unchanged", () => {
    const { store, pad, sample, events } = setup();
    pad.axes[0] = 0.8;
    sample(10);
    expect(events.map((event) => event.code)).toEqual(["joyaxis0+"]);
    expect(events[0].defaultPrevented).toBe(false);
    expect(store.keyMapping).toEqual(legacyMapping);
  });

  it("rejects custom events and malformed joystick codes without persisting them", async () => {
    const { store, wrapper } = setup();
    await wrapper.get(".assign-key").trigger("click");
    const malformed = [
      Object.assign(new CustomEvent("joystick-keydown", { cancelable: true }), { code: "joy4" }),
      ...["", "KeyW", "joy-1", "joyaxis0", "joyaxis-1+", "joyaxis0++", "joy1junk"].map(
        (code) => new KeyboardEvent("joystick-keydown", { code, cancelable: true })
      )
    ];
    for (const event of malformed) {
      document.dispatchEvent(event);
      expect(store.keyMapping).toEqual(legacyMapping);
      expect(store.selectedKey).toBe("up");
    }
    for (const side of Object.keys(legacyMapping)) {
      expect(eStore.get(`keyMapping_${side}`)).toEqual(legacyMapping[side as Side]);
    }
  });

  it("preserves custom, empty and legacy duplicate saved arrays exactly", () => {
    const saved = {
      up: ["KeyW", "KeyW"],
      down: [],
      left: ["joy7"],
      right: ["joy7", "KeyD"],
      enter: ["Space"]
    };
    for (const side of Object.keys(saved) as Side[]) {
      eStore.set(`keyMapping_${side}`, saved[side]);
    }
    eStore.set("button_joystickActivation", false);
    const { store } = createLooksTestContext();
    store.initializeSettings();
    expect(store.keyMapping).toEqual(saved);
    expect(store.button.joystickActivation).toBe(false);
    const restored = createLooksTestContext().store;
    restored.initializeSettings();
    expect(restored.keyMapping).toEqual(saved);
    for (const side of Object.keys(saved) as Side[]) {
      expect(eStore.get(`keyMapping_${side}`)).toEqual(saved[side]);
    }
  });

  it("uses all five new defaults only for missing or invalid saved mappings", () => {
    eStore.set("keyMapping_up", null);
    eStore.set("keyMapping_down", ["ArrowDown", 123]);
    eStore.set("keyMapping_left", "ArrowLeft");
    eStore.set("button_joystickActivation", false);
    const { store } = createLooksTestContext();
    store.initializeSettings();
    expect(store.keyMapping).toEqual(defaults);
    expect(store.button.joystickActivation).toBe(false);
    for (const side of Object.keys(defaults) as Side[]) {
      expect(eStore.get(`keyMapping_${side}`)).toEqual(defaults[side]);
    }
  });
});

function setup(
  options: { side?: Side; initiallyHeld?: boolean; joystickActivation?: boolean } = {}
) {
  for (const side of Object.keys(legacyMapping) as Side[]) {
    eStore.set(`keyMapping_${side}`, legacyMapping[side]);
  }
  eStore.set("button_keyboardActivation", false);
  eStore.set("button_joystickActivation", options.joystickActivation ?? false);
  const { pinia, store } = createLooksTestContext();
  store.initializeSettings();
  const pad = {
    id: "binding-controller",
    index: 0,
    connected: true,
    mapping: "standard",
    timestamp: 0,
    axes: [options.initiallyHeld ? 0.8 : 0, 0],
    buttons: [{ value: 0, pressed: false, touched: false }]
  };
  let frame: FrameRequestCallback | undefined;
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
    frame = callback;
    return 1;
  });
  vi.stubGlobal("cancelAnimationFrame", vi.fn());
  Object.defineProperty(navigator, "getGamepads", {
    configurable: true,
    value: () => [pad]
  });
  function mountSide(side: Side) {
    const component = mount(KeyBinding, {
      attachTo: document.body,
      props: { side },
      global: { plugins: [pinia], stubs }
    });
    let mounted = true;
    const unmount = component.unmount.bind(component);
    component.unmount = () => {
      if (mounted) unmount();
      mounted = false;
    };
    cleanups.push(() => component.unmount());
    return component;
  }
  const wrapper = mountSide(options.side ?? "up");
  const target = document.createElement("button");
  target.className = "eye";
  document.body.append(target);
  cleanups.push(() => target.remove());
  vi.spyOn(target, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 100, 100));
  const entered = vi.fn();
  target.addEventListener("eye-enter", entered);
  const watcher = new PageWatcher({
    getSettings: () => store.button,
    getKeyMapping: () => store.keyMapping,
    ipcRenderer: { on: vi.fn(), off: vi.fn(), send: vi.fn() }
  });
  cleanups.push(() => watcher.destroy());
  const events: KeyboardEvent[] = [];
  const observe = (event: Event) => {
    if (event instanceof KeyboardEvent) events.push(event);
  };
  document.addEventListener("joystick-keydown", observe);
  cleanups.push(() => document.removeEventListener("joystick-keydown", observe));
  function sample(timestamp: number) {
    expect(frame, "SDK must have requested its next Gamepad sample").toBeTypeOf("function");
    const callback = frame;
    frame = undefined;
    callback?.(timestamp);
  }
  return {
    store,
    wrapper,
    pad,
    sample,
    events,
    entered,
    mountSide,
    unmount: () => wrapper.unmount()
  };
}
