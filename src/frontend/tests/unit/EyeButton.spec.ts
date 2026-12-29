import chai from "chai";
import { mount } from "@vue/test-utils";
import { createLooksTestContext } from "./helpers/looksStore";
import EyeButton from "@/frontend/components/EyeButton.vue";

const expect = chai.expect;

function createButtonContext(options: Partial<ButtonState> = {}) {
  const button: ButtonState = {
    enabled: true,
    borders: 1,
    timeout: 1000,
    clickSound: false,
    eyeSelect: true,
    keyboardActivation: true,
    joystickActivation: true,
    eyeActivation: true,
    ...options
  };

  const context = createLooksTestContext();
  context.store.$patch({ button });
  return context;
}

describe("eye button", () => {
  beforeEach(() => {
    document.body.innerHTML = "";
  });

  it("keeps editor buttons clickable when gaze lock is disabled", () => {
    const wrapper = mount(EyeButton, {
      props: {
        editor: true
      },
      global: {
        plugins: [createButtonContext({ enabled: false }).pinia]
      }
    });

    expect((wrapper.get("button").element as HTMLButtonElement).disabled).to.equal(false);
  });

  it("disables regular buttons when gaze lock is disabled", () => {
    const wrapper = mount(EyeButton, {
      global: {
        plugins: [createButtonContext({ enabled: false }).pinia]
      }
    });

    expect((wrapper.get("button").element as HTMLButtonElement).disabled).to.equal(true);
  });

  it("keeps resume discoverable by the gaze watcher while paused but excludes disabled lock targets", async () => {
    const wrapper = mount(EyeButton, {
      props: { lock: true },
      global: { plugins: [createButtonContext({ enabled: false }).pinia] }
    });
    expect(wrapper.classes()).to.include("eye");
    dispatchEyeEvent(wrapper, "eye-enter", { eye: true });
    await wrapper.vm.$nextTick();
    expect(wrapper.find(".progress-bar").exists()).to.equal(true);
    await wrapper.setProps({ disabled: true });
    expect(wrapper.classes()).not.to.include("eye");
    expect(wrapper.find(".progress-bar").exists()).to.equal(false);
    expect((wrapper.element as HTMLButtonElement).disabled).to.equal(true);
  });

  it("shows gaze overlay and progress on eye enter", async () => {
    const wrapper = mount(EyeButton, {
      global: {
        plugins: [createButtonContext().pinia]
      }
    });

    dispatchEyeEvent(wrapper, "eye-enter", { eye: true });
    await wrapper.vm.$nextTick();

    expect(wrapper.get("button").classes()).to.include("isInside");
    expect(wrapper.find(".overlay").exists()).to.equal(true);
    expect(wrapper.find(".progress-bar").exists()).to.equal(true);
  });

  it("offers the legacy central circle and applies changes on the next dwell", async () => {
    const { pinia, store } = createButtonContext({ dwellIndicator: "circle" });
    const wrapper = mount(EyeButton, { global: { plugins: [pinia] } });
    dispatchEyeEvent(wrapper, "eye-enter", { eye: true });
    await wrapper.vm.$nextTick();
    expect(wrapper.find(".dwell-circle").exists()).to.equal(true);
    store.button.dwellIndicator = "inward";
    await wrapper.vm.$nextTick();
    expect(wrapper.find(".dwell-circle").exists()).to.equal(true);
    dispatchEyeEvent(wrapper, "eye-exit");
    dispatchEyeEvent(wrapper, "eye-enter", { eye: true });
    await wrapper.vm.$nextTick();
    expect(wrapper.find(".dwell-fill").exists()).to.equal(true);
    expect(wrapper.find(".dwell-circle").exists()).to.equal(false);
    expect(wrapper.get(".progress-bar").attributes("style")).to.contain("--seconds: 1s");
  });

  it("removes gaze overlay on eye exit", async () => {
    const wrapper = mount(EyeButton, {
      global: {
        plugins: [createButtonContext().pinia]
      }
    });

    dispatchEyeEvent(wrapper, "eye-enter", { eye: true });
    await wrapper.vm.$nextTick();
    dispatchEyeEvent(wrapper, "eye-exit");
    await wrapper.vm.$nextTick();

    expect(wrapper.get("button").classes()).not.to.include("isInside");
    expect(wrapper.find(".overlay").exists()).to.equal(false);
  });

  it.each(["inward", "circle"] as const)(
    "resets %s progress on exit, activation and pause",
    async (dwellIndicator) => {
      const { pinia, store } = createButtonContext({ dwellIndicator });
      const wrapper = mount(EyeButton, { global: { plugins: [pinia] } });
      try {
        for (const reset of ["exit", "click", "pause"]) {
          dispatchEyeEvent(wrapper, "eye-enter", { eye: true });
          await wrapper.vm.$nextTick();
          const progress = wrapper.get(".progress-bar").element;
          expect(
            wrapper.find(dwellIndicator === "circle" ? ".dwell-circle" : ".dwell-fill").exists()
          ).to.equal(true);
          if (reset === "exit") dispatchEyeEvent(wrapper, "eye-exit");
          else if (reset === "click") await wrapper.trigger("click");
          else store.button.enabled = false;
          await wrapper.vm.$nextTick();
          expect(wrapper.find(".progress-bar").exists()).to.equal(false);
          expect(wrapper.classes()).not.to.include("isInside");
          store.button.enabled = true;
          await wrapper.vm.$nextTick();
          dispatchEyeEvent(wrapper, "eye-enter", { eye: true });
          await wrapper.vm.$nextTick();
          expect(wrapper.get(".progress-bar").element).not.to.equal(progress);
          dispatchEyeEvent(wrapper, "eye-exit");
          await wrapper.vm.$nextTick();
        }
      } finally {
        wrapper.unmount();
      }
    }
  );

  it.each(
    (["inward", "circle"] as const).flatMap((dwellIndicator) =>
      (["disabled", "preview", "editor"] as const).map((mode) => ({ dwellIndicator, mode }))
    )
  )(
    "clears $dwellIndicator dwell across runtime $mode changes",
    async ({ dwellIndicator, mode }) => {
      const wrapper = mount(EyeButton, {
        global: { plugins: [createButtonContext({ dwellIndicator }).pinia] }
      });
      try {
        dispatchEyeEvent(wrapper, "eye-enter", { eye: true });
        await wrapper.vm.$nextTick();
        const progress = wrapper.get(".progress-bar").element;
        expect(
          wrapper.find(dwellIndicator === "circle" ? ".dwell-circle" : ".dwell-fill").exists()
        ).to.equal(true);

        await wrapper.setProps({ [mode]: true });
        expect(wrapper.find(".progress-bar").exists()).to.equal(false);
        expect(wrapper.classes()).not.to.include("isInside");
        wrapper.element.dispatchEvent(new CustomEvent("eye-enter", { detail: { eye: true } }));
        await wrapper.vm.$nextTick();
        expect(wrapper.find(".progress-bar").exists()).to.equal(false);

        await wrapper.setProps({ [mode]: false });
        wrapper.element.dispatchEvent(new CustomEvent("eye-enter", { detail: { eye: true } }));
        await wrapper.vm.$nextTick();
        expect(wrapper.get(".progress-bar").element).not.to.equal(progress);
        expect(
          wrapper.find(dwellIndicator === "circle" ? ".dwell-circle" : ".dwell-fill").exists()
        ).to.equal(true);
      } finally {
        wrapper.unmount();
      }
    }
  );

  it.each(["custom", "keyboard"] as const)(
    "restarts feedback for two %s activations 150ms apart",
    async (source) => {
      vi.useFakeTimers();
      const activated = vi.fn();
      const wrapper = mount(EyeButton, {
        attrs: { onClick: activated },
        global: {
          plugins: [
            createButtonContext({ animation: true, mouseActivation: false, clickSound: false })
              .pinia
          ]
        }
      });
      try {
        await vi.advanceTimersByTimeAsync(1);
        const activate = () =>
          wrapper.element.dispatchEvent(
            source === "custom"
              ? new CustomEvent("click", { bubbles: true })
              : new MouseEvent("click", { bubbles: true, detail: 0 })
          );
        activate();
        await wrapper.vm.$nextTick();
        const first = wrapper.get(".activation-feedback").element;
        expect(wrapper.get(".activation-feedback").attributes("aria-hidden")).to.equal("true");
        dispatchEyeEvent(wrapper, "eye-exit");
        await wrapper.vm.$nextTick();
        expect(wrapper.get(".activation-feedback").element).to.equal(first);
        await vi.advanceTimersByTimeAsync(150);
        activate();
        await wrapper.vm.$nextTick();
        const second = wrapper.get(".activation-feedback").element;
        expect(activated.mock.calls).to.have.length(2);
        expect(second).not.to.equal(first);
        first.dispatchEvent(new Event("animationend", { bubbles: true }));
        await wrapper.vm.$nextTick();
        expect(wrapper.get(".activation-feedback").element).to.equal(second);
        await vi.advanceTimersByTimeAsync(90);
        expect(wrapper.get(".activation-feedback").element).to.equal(second);
        await vi.advanceTimersByTimeAsync(149);
        expect(wrapper.get(".activation-feedback").element).to.equal(second);
        await vi.advanceTimersByTimeAsync(1);
        expect(wrapper.find(".activation-feedback").exists()).to.equal(false);
      } finally {
        wrapper.unmount();
        vi.useRealTimers();
      }
    }
  );

  it.each([
    { mode: "preview", props: { preview: true }, enabled: true },
    { mode: "editor", props: { editor: true }, enabled: true },
    { mode: "disabled", props: { disabled: true }, enabled: true },
    { mode: "paused", props: {}, enabled: false }
  ])(
    "never starts decorative feedback for an initially $mode button",
    async ({ props, enabled }) => {
      const wrapper = mount(EyeButton, {
        props: { preview: false, editor: false, disabled: false, ...props },
        global: { plugins: [createButtonContext({ enabled, animation: true }).pinia] }
      });
      const eventTime = mockIncreasingEventTime();
      try {
        wrapper.element.dispatchEvent(new CustomEvent("eye-enter", { detail: { eye: true } }));
        await wrapper.vm.$nextTick();
        expect(wrapper.find(".progress-bar").exists()).to.equal(false);
        wrapper.element.dispatchEvent(new CustomEvent("click", { bubbles: true }));
        await wrapper.vm.$nextTick();
        expect(wrapper.find(".activation-feedback").exists()).to.equal(false);
      } finally {
        wrapper.unmount();
        eventTime.mockRestore();
      }
    }
  );

  it.each(["pause", "disabled", "preview", "editor", "animation"] as const)(
    "cancels active decoration on %s without resuming stale feedback",
    async (mode) => {
      const { pinia, store } = createButtonContext({ animation: true });
      const wrapper = mount(EyeButton, { global: { plugins: [pinia] } });
      const eventTime = mockIncreasingEventTime();
      try {
        wrapper.element.dispatchEvent(new CustomEvent("click", { bubbles: true }));
        await wrapper.vm.$nextTick();
        expect(wrapper.find(".activation-feedback").exists()).to.equal(true);
        if (mode === "pause") store.button.enabled = false;
        else if (mode === "animation") store.button.animation = false;
        else await wrapper.setProps({ [mode]: true });
        await wrapper.vm.$nextTick();
        expect(wrapper.find(".activation-feedback").exists()).to.equal(false);
        wrapper.element.dispatchEvent(new CustomEvent("click", { bubbles: true }));
        await wrapper.vm.$nextTick();
        expect(wrapper.find(".activation-feedback").exists()).to.equal(false);
        if (mode === "pause") store.button.enabled = true;
        else if (mode === "animation") store.button.animation = true;
        else await wrapper.setProps({ [mode]: false });
        await wrapper.vm.$nextTick();
        expect(wrapper.find(".activation-feedback").exists()).to.equal(false);
        wrapper.element.dispatchEvent(new CustomEvent("click", { bubbles: true }));
        await wrapper.vm.$nextTick();
        expect(wrapper.find(".activation-feedback").exists()).to.equal(true);
      } finally {
        wrapper.unmount();
        eventTime.mockRestore();
      }
    }
  );

  it("allows paused lock feedback to acknowledge resume unless the lock itself is disabled", async () => {
    const wrapper = mount(EyeButton, {
      props: { lock: true },
      global: {
        plugins: [createButtonContext({ enabled: false, animation: true }).pinia]
      }
    });
    const eventTime = mockIncreasingEventTime();
    try {
      wrapper.element.dispatchEvent(new CustomEvent("click", { bubbles: true }));
      await wrapper.vm.$nextTick();
      expect(wrapper.find(".activation-feedback").exists()).to.equal(true);
      await wrapper.setProps({ disabled: true });
      expect(wrapper.find(".activation-feedback").exists()).to.equal(false);
      wrapper.element.dispatchEvent(new CustomEvent("click", { bubbles: true }));
      await wrapper.vm.$nextTick();
      expect(wrapper.find(".activation-feedback").exists()).to.equal(false);
    } finally {
      wrapper.unmount();
      eventTime.mockRestore();
    }
  });

  it.each(["inward", "circle"] as const)(
    "keeps functional %s progress with animation disabled but no activation decoration",
    async (dwellIndicator) => {
      const activated = vi.fn();
      const wrapper = mount(EyeButton, {
        attrs: { onClick: activated },
        global: {
          plugins: [createButtonContext({ dwellIndicator, animation: false }).pinia]
        }
      });
      const eventTime = mockIncreasingEventTime();
      try {
        dispatchEyeEvent(wrapper, "eye-enter", { eye: true });
        await wrapper.vm.$nextTick();
        expect(wrapper.find(".progress-bar").exists()).to.equal(true);
        expect(
          wrapper.find(dwellIndicator === "circle" ? ".dwell-circle" : ".dwell-fill").exists()
        ).to.equal(true);
        wrapper.element.dispatchEvent(new CustomEvent("click", { bubbles: true }));
        await wrapper.vm.$nextTick();
        expect(activated.mock.calls).to.have.length(1);
        expect(wrapper.find(".activation-feedback").exists()).to.equal(false);
        expect(wrapper.find(".progress-bar").exists()).to.equal(false);
        dispatchEyeEvent(wrapper, "eye-enter", { eye: true });
        await wrapper.vm.$nextTick();
        expect(wrapper.find(".progress-bar").exists()).to.equal(true);
      } finally {
        wrapper.unmount();
        eventTime.mockRestore();
      }
    }
  );

  it("cleans up its feedback timer on unmount", async () => {
    vi.useFakeTimers();
    const pending = vi.getTimerCount();
    const wrapper = mount(EyeButton, {
      global: { plugins: [createButtonContext({ animation: true }).pinia] }
    });
    let unmounted = false;
    try {
      await vi.advanceTimersByTimeAsync(1);
      wrapper.element.dispatchEvent(new CustomEvent("click", { bubbles: true }));
      await wrapper.vm.$nextTick();
      expect(wrapper.find(".activation-feedback").exists()).to.equal(true);
      expect(vi.getTimerCount()).to.equal(pending + 1);
      wrapper.unmount();
      unmounted = true;
      expect(vi.getTimerCount()).to.equal(pending);
      await vi.advanceTimersByTimeAsync(240);
      expect(vi.getTimerCount()).to.equal(pending);
    } finally {
      if (!unmounted) wrapper.unmount();
      vi.useRealTimers();
    }
  });

  it.each(["inward", "circle"] as const)(
    "cancels decoration on dynamic reduced motion without hiding %s progress or reviving old feedback",
    async (dwellIndicator) => {
      vi.useFakeTimers();
      let reduced = false;
      const changes = new EventTarget();
      const media = {
        get matches() {
          return reduced;
        },
        media: "(prefers-reduced-motion: reduce)",
        onchange: null,
        addEventListener: changes.addEventListener.bind(changes),
        removeEventListener: changes.removeEventListener.bind(changes),
        dispatchEvent: changes.dispatchEvent.bind(changes)
      };
      vi.stubGlobal("matchMedia", () => media);
      const wrapper = mount(EyeButton, {
        global: {
          plugins: [createButtonContext({ dwellIndicator, animation: true }).pinia]
        }
      });
      try {
        await vi.advanceTimersByTimeAsync(1);
        wrapper.element.dispatchEvent(new CustomEvent("click", { bubbles: true }));
        await wrapper.vm.$nextTick();
        expect(wrapper.find(".activation-feedback").exists()).to.equal(true);
        await vi.advanceTimersByTimeAsync(100);
        dispatchEyeEvent(wrapper, "eye-enter", { eye: true });
        await wrapper.vm.$nextTick();
        const progress = wrapper.get(".progress-bar").element;
        reduced = true;
        changes.dispatchEvent(
          Object.assign(new Event("change"), { matches: reduced, media: media.media })
        );
        await wrapper.vm.$nextTick();
        expect(wrapper.find(".activation-feedback").exists()).to.equal(false);
        expect(wrapper.get(".progress-bar").element).to.equal(progress);
        expect(
          wrapper.find(dwellIndicator === "circle" ? ".dwell-circle" : ".dwell-fill").exists()
        ).to.equal(true);
        wrapper.element.dispatchEvent(new CustomEvent("click", { bubbles: true }));
        await wrapper.vm.$nextTick();
        expect(wrapper.find(".activation-feedback").exists()).to.equal(false);
        reduced = false;
        changes.dispatchEvent(
          Object.assign(new Event("change"), { matches: reduced, media: media.media })
        );
        await wrapper.vm.$nextTick();
        expect(wrapper.find(".activation-feedback").exists()).to.equal(false);
        await vi.advanceTimersByTimeAsync(240);
        expect(wrapper.find(".activation-feedback").exists()).to.equal(false);
        wrapper.element.dispatchEvent(new CustomEvent("click", { bubbles: true }));
        await wrapper.vm.$nextTick();
        expect(wrapper.find(".activation-feedback").exists()).to.equal(true);
      } finally {
        wrapper.unmount();
        vi.unstubAllGlobals();
        vi.useRealTimers();
      }
    }
  );

  it("clears completed dwell after activation even if the target list is rebuilt", async () => {
    const wrapper = mount(EyeButton, {
      props: { lock: true },
      global: { plugins: [createButtonContext().pinia] }
    });
    dispatchEyeEvent(wrapper, "eye-enter", { eye: true });
    await wrapper.vm.$nextTick();
    await wrapper.trigger("click");
    expect(wrapper.classes()).not.to.include("isInside");
    expect(wrapper.find(".progress-bar").exists()).to.equal(false);
  });

  it("does not show overlay for eye-disabled buttons", async () => {
    const wrapper = mount(EyeButton, {
      props: {
        eyeDisabled: true
      },
      global: {
        plugins: [createButtonContext().pinia]
      }
    });

    dispatchEyeEvent(wrapper, "eye-enter", { eye: true });
    await wrapper.vm.$nextTick();

    expect(wrapper.find(".overlay").exists()).to.equal(false);
  });

  it("does not show gaze overlay for eye-disabled lock buttons while staying clickable", async () => {
    const wrapper = mount(EyeButton, {
      props: {
        eyeDisabled: true,
        lock: true
      },
      global: {
        plugins: [createButtonContext({ enabled: false }).pinia]
      }
    });

    expect(wrapper.get("button").attributes("data-eye-disabled")).to.equal("1");
    expect((wrapper.get("button").element as HTMLButtonElement).disabled).to.equal(false);

    dispatchEyeEvent(wrapper, "eye-enter", { eye: true });
    await wrapper.vm.$nextTick();

    expect(wrapper.find(".overlay").exists()).to.equal(false);
    expect(wrapper.find(".progress-bar").exists()).to.equal(false);
  });

  it("allows lock buttons to react to keyboard enter when gaze lock is disabled", async () => {
    const wrapper = mount(EyeButton, {
      props: {
        lock: true
      },
      global: {
        plugins: [createButtonContext({ enabled: false }).pinia]
      }
    });

    dispatchEyeEvent(wrapper, "eye-enter", { eye: false });
    await wrapper.vm.$nextTick();

    expect(wrapper.find(".overlay").exists()).to.equal(true);
    expect(wrapper.find(".progress-bar").exists()).to.equal(false);
  });

  it("allows lock buttons to show gaze progress when eye selection is disabled", async () => {
    const wrapper = mount(EyeButton, {
      props: {
        lock: true
      },
      global: {
        plugins: [createButtonContext({ eyeSelect: false }).pinia]
      }
    });

    dispatchEyeEvent(wrapper, "eye-enter", { eye: true });
    await wrapper.vm.$nextTick();

    expect(wrapper.find(".overlay").exists()).to.equal(true);
    expect(wrapper.find(".progress-bar").exists()).to.equal(true);
  });

  it("allows lock buttons to show gaze progress when eye activation is disabled", async () => {
    const wrapper = mount(EyeButton, {
      props: {
        lock: true
      },
      global: {
        plugins: [createButtonContext({ eyeActivation: false }).pinia]
      }
    });

    dispatchEyeEvent(wrapper, "eye-enter", { eye: true });
    await wrapper.vm.$nextTick();

    expect(wrapper.find(".overlay").exists()).to.equal(true);
    expect(wrapper.find(".progress-bar").exists()).to.equal(true);
  });

  it("plays click sound when enabled", async () => {
    const play = vi.fn();
    const audio = document.createElement("audio");
    audio.id = "button_audio";
    audio.currentTime = 10;
    Object.defineProperty(audio, "play", { value: play });
    document.body.appendChild(audio);
    const wrapper = mount(EyeButton, {
      global: {
        plugins: [createButtonContext({ clickSound: true }).pinia]
      }
    });

    await wrapper.get("button").trigger("click");

    expect(audio.currentTime).to.equal(0);
    expect(play.mock.calls).to.have.length(1);
  });

  it("renders a non-interactive preview without nested button or gaze target", async () => {
    const wrapper = mount(EyeButton, {
      props: { preview: true },
      global: { plugins: [createButtonContext().pinia] },
      slots: { default: "Карточка в сообщении" }
    });

    expect(wrapper.find("button").exists()).to.equal(false);
    expect(wrapper.classes()).not.to.include("eye");
    wrapper.element.dispatchEvent(new CustomEvent("eye-enter", { detail: { eye: true } }));
    await wrapper.vm.$nextTick();
    expect(wrapper.find(".overlay").exists()).to.equal(false);
  });

  it("keeps decorative progress out of the accessibility tree", async () => {
    const wrapper = mount(EyeButton, {
      attrs: { "aria-label": "Выбрать воду" },
      global: { plugins: [createButtonContext().pinia] }
    });
    dispatchEyeEvent(wrapper, "eye-enter", { eye: true });
    await wrapper.vm.$nextTick();
    expect(wrapper.attributes("aria-label")).to.equal("Выбрать воду");
    expect(wrapper.get(".overlay").attributes("aria-hidden")).to.equal("true");
    expect(wrapper.attributes("type")).to.equal("button");
  });
});

function mockIncreasingEventTime() {
  let timestamp = Date.now();
  return vi.spyOn(Date, "now").mockImplementation(() => ++timestamp);
}

interface ButtonState {
  animation?: boolean;
  mouseActivation?: boolean;
  dwellIndicator?: "inward" | "circle";
  enabled: boolean;
  borders: number;
  timeout: number;
  clickSound: boolean;
  eyeSelect: boolean;
  keyboardActivation: boolean;
  joystickActivation: boolean;
  eyeActivation: boolean;
}

function dispatchEyeEvent(
  wrapper: ReturnType<typeof mount>,
  type: string,
  detail: Record<string, unknown> = {}
) {
  wrapper.get("button").element.dispatchEvent(new CustomEvent(type, { detail }));
}
