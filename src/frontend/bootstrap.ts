import { createApp, nextTick, watch } from "vue";
import { PageWatcher } from "@linkasu/tobii-electron/renderer";
import App from "./App.vue";
import router from "./router";
import { createPinia, setActivePinia } from "pinia";
import { useLooksStore } from "./store";
import { createVuetifyPlugin } from "./plugins/vuetify";
import platformPlugin from "./plugins/platform";
import { watchGazeGeometry } from "./utils/watchGazeGeometry";
import type { RuntimeProfileView } from "../electron/runtimeProfile";

export function bootstrapApplication(view: RuntimeProfileView): void {
  const pinia = createPinia();
  setActivePinia(pinia);
  const store = useLooksStore(pinia);
  store.initializeSettings();
  const development = view.kind === "development" && view.syntheticIdentity;
  if (development) store.setActivationHash("development");
  const vuetify = createVuetifyPlugin(store);
  const watcherOptions = {
    getSettings: () => ({
      timeout: store.button.timeout,
      enabled: store.button.enabled,
      eyeActivation: store.button.eyeActivation,
      eyeSelect: store.button.eyeSelect,
      keyboardActivation: store.button.keyboardActivation,
      joystickActivation: store.button.joystickActivation
    }),
    getKeyMapping: () => store.keyMapping
  };
  const pageWatcher = new PageWatcher(watcherOptions);
  const stopGeometry = watchGazeGeometry(pageWatcher);

  watch(
    () => [store.button.enabled, store.ui.gazeSuspended],
    async () => {
      await nextTick();
      pageWatcher.watchElementsChange(true);
    }
  );

  const app = createApp(App, { development })
    .use(pinia)
    .use(router)
    .use(platformPlugin)
    .use(vuetify);
  app.onUnmount(() => {
    stopGeometry();
    pageWatcher.destroy();
  });
  app.mount("#app");
}
