import chai from "chai";
import { flushPromises, mount } from "@vue/test-utils";
import { createLooksTestContext } from "./helpers/looksStore";
import { shell } from "electron";
import TelemetryConsentNotice from "@/frontend/components/TelemetryConsentNotice.vue";

const expect = chai.expect;
const openExternal = shell.openExternal as unknown as ReturnType<typeof vi.fn>;
vi.mock("@/frontend/utils/Telemetry", () => ({
  Telemetry: {
    setPreference: vi.fn(async (value: "enabled" | "disabled") => value)
  }
}));

describe("TelemetryConsentNotice", () => {
  beforeEach(() => {
    openExternal.mockClear();
  });

  it("explains excluded data and persists opt-out", async () => {
    const store = createConsentStore();
    const wrapper = mountNotice(store);

    expect(wrapper.text()).to.contain(
      "Содержимое карточек, названия файлов, пути и тексты ошибок не отправляются"
    );

    await wrapper.get("[data-testid='telemetry-disable']").trigger("click");

    await flushPromises();
    expect(store.store.telemetryConsent).to.equal("disabled");
  });

  it("persists opt-in and opens the detailed privacy notice", async () => {
    const store = createConsentStore();
    const wrapper = mountNotice(store);

    await wrapper.get("[data-testid='telemetry-privacy']").trigger("click");
    expect(openExternal.mock.calls[0]).to.deep.equal(["https://metric.linka.su/privacy"]);

    await wrapper.get("[data-testid='telemetry-enable']").trigger("click");
    await flushPromises();
    expect(store.store.telemetryConsent).to.equal("enabled");
  });

  it("can be dismissed without changing the unknown state", async () => {
    const store = createConsentStore();
    const wrapper = mountNotice(store);

    await wrapper.get("[data-testid='telemetry-defer']").trigger("click");

    expect(store.store.telemetryConsent).to.equal("unknown");
    expect(wrapper.text()).not.to.contain("Техническая статистика");
  });
});

function createConsentStore() {
  const context = createLooksTestContext();
  context.store.initializeSettings();
  return context;
}

function mountNotice(store: ReturnType<typeof createConsentStore>) {
  return mount(TelemetryConsentNotice, {
    global: {
      plugins: [store.pinia],
      stubs: {
        VSnackbar: {
          props: ["modelValue"],
          template: "<aside v-if='modelValue'><slot /><slot name='actions' /></aside>"
        },
        VBtn: { template: "<button @click='$emit(&quot;click&quot;)'><slot /></button>" }
      }
    }
  });
}
