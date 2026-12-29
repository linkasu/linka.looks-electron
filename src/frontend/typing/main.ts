import { createApp, nextTick, watch, h } from "vue";
import { createPinia, setActivePinia } from "pinia";
import { useLooksStore } from "../store";
import { normalizeTypingLayout } from "@/common/typingLayout";
import { createRouter, createMemoryHistory } from "vue-router";
import { createVuetify } from "vuetify";
import { VApp, VIcon } from "vuetify/components";
import "vuetify/styles";
import { PageWatcher } from "@linkasu/tobii-electron/renderer";
import EyeTypingView from "../views/EyeTypingView.vue";
import { watchGazeGeometry } from "../utils/watchGazeGeometry";
import { DEFAULT_COLORS } from "../plugins/visualDefaults";

const settings = window.typingBridge.settings();
const pinia = createPinia();
setActivePinia(pinia);
const store = useLooksStore(pinia);
store.$patch({
  ...settings,
  typingLayout: normalizeTypingLayout(settings.typingLayout),
  button: {
    ...settings.button,
    dwellIndicator: settings.button.dwellIndicator === "circle" ? "circle" : "inward"
  }
});
const router = createRouter({ history: createMemoryHistory(), routes: [] });
const app = createApp({
  render: () =>
    h(VApp, {}, () => [
      h("audio", { id: "button_audio", src: "./assets/sounds/button.wav" }),
      h(EyeTypingView, {
        exit: () => window.typingBridge.close(),
        style: "height: 100dvh"
      })
    ])
});
app
  .use(pinia)
  .use(router)
  .use(
    createVuetify({
      components: { VApp, VIcon },
      theme: { themes: { light: { colors: DEFAULT_COLORS } } }
    })
  );
app.mount("#app");
const watcher = new PageWatcher({
  getSettings: () => store.button,
  getKeyMapping: () => store.keyMapping
});
watch(
  () => store.button.enabled,
  async () => {
    await nextTick();
    watcher.watchElementsChange(true);
  }
);
app.onUnmount(watchGazeGeometry(watcher));
window.addEventListener("beforeunload", () => watcher.destroy(), { once: true });
