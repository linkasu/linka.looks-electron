import { flushPromises, shallowMount } from "@vue/test-utils";
import { reactive } from "vue";
import SetExplorer from "@/frontend/views/SetExplorerView.vue";
import SetExplorerAppbar from "@/frontend/views/SetExplorerView.appbar.vue";
import { createLooksTestContext } from "./helpers/looksStore";
import type { Pinia } from "pinia";
import type { useLooksStore } from "@/frontend/store";
import { storageService } from "@/frontend/services/card-storage-service";
import { CURRENT_SET_VERSION } from "@/common/interfaces/ConfigFile";
import { Telemetry } from "@/frontend/utils/Telemetry";

let route: { params: { path: string }; fullPath: string };
let store: ReturnType<typeof useLooksStore>;
let pinia: Pinia;
const router = vi.hoisted(() => ({ push: vi.fn() }));
vi.mock("vue-router", () => ({ useRoute: () => route, useRouter: () => router }));
vi.mock("@/frontend/services/card-storage-service", () => ({
  storageService: { getConfigFile: vi.fn(), copyToTemp: vi.fn(), defaultToTemp: vi.fn() }
}));
vi.mock("@/frontend/utils/TTS", () => ({ TTS: { instance: { stop: vi.fn() } } }));
vi.mock("@/frontend/utils/Telemetry", () => ({
  Telemetry: { product: vi.fn(), getPreference: vi.fn(async () => "unknown") }
}));

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

const config = (question: string) => ({
  version: CURRENT_SET_VERSION,
  withoutSpace: false,
  description: question,
  pages: [{ id: question, mode: "standard" as const, rows: 1, columns: 1, cards: [], question }]
});

beforeEach(() => {
  ({ store, pinia } = createLooksTestContext());
  store.resetEditor();
  route = reactive({ params: { path: "A.linka" }, fullPath: "/set/A.linka" });
  vi.mocked(storageService.getConfigFile).mockReset();
  vi.mocked(storageService.copyToTemp)
    .mockReset()
    .mockImplementation(async (file) => `temp-${file}`);
});

it("distinguishes A→B→A loads rather than accepting an older matching filename", async () => {
  const old = deferred<ReturnType<typeof config>>();
  let aReads = 0;
  vi.mocked(storageService.getConfigFile).mockImplementation(async (file) => {
    if (file === "A.linka") return ++aReads === 1 ? old.promise : config("new A");
    return config(file);
  });
  const wrapper = shallowMount(SetExplorer, { global: { plugins: [pinia] } });
  route.params.path = "B.linka";
  await flushPromises();
  route.params.path = "A.linka";
  await flushPromises();
  const latestEditor = JSON.parse(JSON.stringify(store.editor));
  old.resolve(config("old A"));
  await flushPromises();
  expect(store.explorer.config?.description).toBe("new A");
  expect(store.editor).toEqual(latestEditor);
  expect(
    vi.mocked(Telemetry.product).mock.calls.filter(([event]) => event === "openSet")
  ).toHaveLength(2);
  wrapper.unmount();
});

for (const stage of ["explorer", "editor"] as const) {
  it(`invalidates pending ${stage} publication on unmount without stale telemetry or errors`, async () => {
    const pending = deferred<ReturnType<typeof config>>();
    vi.mocked(storageService.getConfigFile).mockImplementation(async (file) =>
      file === (stage === "explorer" ? "A.linka" : "temp-A.linka") ? pending.promise : config(file)
    );
    const wrapper = shallowMount(SetExplorer, { global: { plugins: [pinia] } });
    await flushPromises();
    wrapper.unmount();
    const explorer = store.explorer.config;
    const editor = JSON.parse(JSON.stringify(store.editor));
    pending.resolve(config("unmounted A"));
    await flushPromises();
    expect(store.explorer.config).toBe(explorer);
    expect(store.editor).toEqual(editor);
    expect(
      vi.mocked(Telemetry.product).mock.calls.filter(([event]) => event === "openSet")
    ).toHaveLength(0);
  });
}

for (const [explicitOwner, outcome] of [
  [false, "success"],
  [false, "error"],
  [true, "success"],
  [true, "error"]
] as const) {
  it(`guards actual editor config ${outcome} with explicitOwner=${explicitOwner} and keeps the winning editor state coherent`, async () => {
    const old = deferred<ReturnType<typeof config>>();
    store.updateEditor({ current: "A.linka", temp: "temp-A.linka" });
    vi.mocked(storageService.getConfigFile).mockImplementation(async (file) =>
      file === "temp-A.linka" ? old.promise : config(file)
    );
    const first = store.loadEditor(
      explicitOwner ? { file: "A.linka", owner: store.invalidateSetLoad() } : "A.linka"
    );
    await flushPromises();
    await store.loadEditor("B.linka");
    const latest = JSON.parse(JSON.stringify(store.editor));
    if (outcome === "success") old.resolve(config("old A"));
    else old.reject(new Error("old editor unavailable"));
    expect(await first).toBe(false);
    expect(store.editor).toEqual(latest);
    expect(store.editor.current).toBe("B.linka");
    expect(store.editor.temp).toBe("temp-B.linka");
    expect(store.editor.pages[0].id).toBe("temp-B.linka");
    expect(store.editorHasChanges).toBe(false);
  });
}

it("invalidates new-file results when the editor resets to default", async () => {
  const old = deferred<string>();
  vi.mocked(storageService.defaultToTemp).mockReturnValueOnce(old.promise);
  vi.mocked(storageService.getConfigFile).mockResolvedValue(config("old A"));
  const first = store.createSet("A");
  store.resetEditor();
  const latest = JSON.parse(JSON.stringify(store.editor));
  old.resolve("temp-A.linka");
  expect(await first).toBe(false);
  expect(store.editor).toEqual(latest);
  expect(storageService.getConfigFile).not.toHaveBeenCalled();
});

it("does not let an older owner invalidate a newer load", async () => {
  const oldOwner = store.invalidateSetLoad();
  const pending = deferred<ReturnType<typeof config>>();
  vi.mocked(storageService.getConfigFile).mockReturnValueOnce(pending.promise);
  const loading = store.loadEditor("B.linka");
  const newOwner = store.setLoadRevision;
  await flushPromises();
  store.invalidateSetLoad(oldOwner);
  expect(store.setLoadRevision).toBe(newOwner);
  pending.resolve(config("B"));
  expect(await loading).toBe(true);
  expect(store.editor.current).toBe("B.linka");
});

it("does not cancel a new editor load when an already released explorer unmounts", async () => {
  const old = deferred<ReturnType<typeof config>>();
  vi.mocked(storageService.getConfigFile).mockImplementation(async (file) =>
    file === "A.linka" ? old.promise : config(file)
  );
  const wrapper = shallowMount(SetExplorer, { global: { plugins: [pinia] } });
  route.params.path = "";
  await flushPromises();
  const next = deferred<string>();
  vi.mocked(storageService.copyToTemp).mockReturnValueOnce(next.promise);
  const loading = store.loadEditor("B.linka");
  wrapper.unmount();
  next.resolve("temp-B.linka");
  old.resolve(config("old A"));
  expect(await loading).toBe(true);
  expect(store.editor.current).toBe("B.linka");
  expect(store.editor.temp).toBe("temp-B.linka");
});

it("keeps a coherent editor baseline until validation succeeds and reports a current load failure", async () => {
  vi.mocked(storageService.getConfigFile).mockResolvedValueOnce(config("saved"));
  await store.loadEditor("saved.linka");
  const latest = JSON.parse(JSON.stringify(store.editor));
  vi.mocked(storageService.getConfigFile).mockResolvedValueOnce(null);
  expect(await store.loadEditor("invalid.linka")).toBe(false);
  expect(store.editor).toEqual(latest);
  vi.mocked(storageService.copyToTemp).mockRejectedValueOnce(new Error("current unavailable"));
  const error = await store.loadEditor("missing.linka").catch((reason) => reason);
  expect(error.message).toBe("current unavailable");
  expect(store.editor).toEqual(latest);
});

it("publishes a default editor reset as one coherent current/temp/pages/baseline mutation", async () => {
  vi.mocked(storageService.getConfigFile).mockResolvedValueOnce(config("saved"));
  await store.loadEditor("saved.linka");
  const publications: unknown[] = [];
  const unsubscribe = store.$onAction(({ name, after }) => {
    if (name === "resetEditor")
      after(() => {
        publications.push({
          current: store.editor.current,
          temp: store.editor.temp,
          page: store.editor.page,
          dirty: store.editorHasChanges
        });
      });
  });
  store.resetEditor();
  unsubscribe();
  expect(publications).toEqual([{ current: "", temp: "", page: 0, dirty: false }]);
});

it("keeps public view/appbar edit and settings blocked until the matching editor copy is ready", async () => {
  const copy = deferred<string>();
  vi.mocked(storageService.copyToTemp).mockImplementation(async (file) =>
    file === "B.linka" ? copy.promise : `temp-${file}`
  );
  vi.mocked(storageService.getConfigFile).mockImplementation(async (file) => config(file));
  const viewer = shallowMount(SetExplorer, { global: { plugins: [pinia] } });
  await flushPromises();
  const appbar = shallowMount(SetExplorerAppbar, {
    global: {
      plugins: [pinia],
      stubs: {
        VAppBar: { template: "<header><slot /></header>" },
        VBtn: { props: ["disabled"], template: "<button :disabled='disabled'><slot /></button>" },
        VDialog: true,
        VIcon: true,
        VAppBarTitle: true
      }
    }
  });
  route.params.path = "B.linka";
  route.fullPath = "/set/B.linka";
  await flushPromises();
  expect(store.editor.current).toBe("A.linka");
  expect(store.explorer.config).toBeUndefined();
  const settings = appbar.get<HTMLButtonElement>("[aria-label='Настройки отображения']");
  const edit = appbar.get<HTMLButtonElement>("[aria-label='Редактировать набор']");
  expect(settings.element.disabled).toBe(true);
  expect(edit.element.disabled).toBe(true);
  await settings.trigger("click");
  expect(store.layoutSettings.isOpened).toBe(false);
  copy.resolve("temp-B.linka");
  await flushPromises();
  expect(store.explorer.config?.description).toBe("B.linka");
  expect(store.editor.current).toBe("B.linka");
  expect(store.editor.temp).toBe("temp-B.linka");
  expect(store.editor.pages[0].id).toBe("temp-B.linka");
  expect(settings.element.disabled).toBe(false);
  expect(edit.element.disabled).toBe(false);
  appbar.unmount();
  viewer.unmount();
});

for (const outcome of ["success", "error"] as const) {
  it(`keeps B when an older A load finishes with ${outcome} (real store atomicity)`, async () => {
    const old = deferred<ReturnType<typeof config>>();
    vi.mocked(storageService.getConfigFile).mockImplementation(async (file) => {
      if (file === "A.linka") return old.promise;
      return config("B");
    });
    const wrapper = shallowMount(SetExplorer, {
      global: {
        plugins: [pinia],
        stubs: {
          VLayout: { template: "<div><slot /></div>" },
          VIcon: true,
          VProgressCircular: true
        }
      }
    });
    route.params.path = "B.linka";
    await flushPromises();
    expect(store.explorer.config?.description).toBe("B");
    if (outcome === "success") old.resolve(config("A"));
    else old.reject(new Error("old A unavailable"));
    await flushPromises();
    const actual = store.explorer.config?.description;
    wrapper.unmount();
    expect(actual).toBe("B");
  });
}

it("keeps B editor temp/pages when A copyToTemp finishes late (real store atomicity)", async () => {
  const oldCopy = deferred<string>();
  vi.mocked(storageService.copyToTemp).mockImplementation(async (file) =>
    file === "A.linka" ? oldCopy.promise : `temp-${file}`
  );
  vi.mocked(storageService.getConfigFile).mockImplementation(async (file) => config(file));
  const wrapper = shallowMount(SetExplorer, {
    global: {
      plugins: [pinia],
      stubs: { VLayout: { template: "<div><slot /></div>" }, VIcon: true, VProgressCircular: true }
    }
  });
  await flushPromises();
  route.params.path = "B.linka";
  await flushPromises();
  expect(store.editor.current).toBe("B.linka");
  expect(store.editor.temp).toBe("temp-B.linka");
  oldCopy.resolve("temp-A.linka");
  await flushPromises();
  const actual = {
    current: store.editor.current,
    temp: store.editor.temp,
    pageId: store.editor.pages?.[0]?.id
  };
  wrapper.unmount();
  expect(actual).toEqual({ current: "B.linka", temp: "temp-B.linka", pageId: "temp-B.linka" });
});
