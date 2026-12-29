import { flushPromises, mount } from "@vue/test-utils";
import { createLooksTestContext } from "./helpers/looksStore";
import { PageWatcher } from "@linkasu/tobii-electron/renderer";
import CategoryGrid from "@/frontend/components/CategoryGrid.vue";
import SetGridButton from "@/frontend/components/SetGridButton.vue";
import { CardType, type Card } from "@/common/interfaces/ConfigFile";
import { storageService } from "@/frontend/services/card-storage-service";

vi.mock("@/frontend/services/card-storage-service", () => ({
  storageService: { getImage: vi.fn().mockResolvedValue(undefined) }
}));

beforeAll(() =>
  Object.defineProperty(navigator, "getGamepads", { configurable: true, value: () => [] })
);
afterAll(() => Reflect.deleteProperty(navigator, "getGamepads"));

function mountGrid(count = 10) {
  const headers: Card[] = Array.from({ length: count }, (_, index) => ({
    id: `header-${index}`,
    title: `Категория ${index}`,
    cardType: CardType.AudioCard,
    categoryId: String(index),
    categoryHeader: true,
    imagePath: `${index}.png`,
    audioPath: `${index}.wav`
  }));
  const items: Card[] = headers.map((header, index) => ({
    id: `item-${index}`,
    title: `Предмет ${index}`,
    cardType: CardType.AudioCard,
    categoryId: header.categoryId
  }));
  const { pinia, store } = createLooksTestContext();
  store.$patch({
    button: {
      enabled: true,
      eyeSelect: true,
      eyeActivation: true,
      keyboardActivation: true,
      joystickActivation: true,
      clickSound: false,
      timeout: 1000,
      borders: 1
    },
    layoutSettings: { fontSize: 24, fontBold: false }
  });
  const wrapper = mount(CategoryGrid, {
    attachTo: document.body,
    props: {
      attempt: { headers, items },
      file: "categories.linka",
      columns: 3,
      rows: 3,
      placedItemIds: [],
      selectedCardId: items[0].id,
      interactionBlocked: false
    },
    global: { plugins: [pinia], stubs: { VIcon: true } }
  });
  return { wrapper, store, headers, items };
}

it("pages headers and pool independently through the real gaze/button input path", async () => {
  const { wrapper, store, headers, items } = mountGrid();
  const watcher = new PageWatcher({
    getSettings: () => store.button,
    ipcRenderer: { on: vi.fn(), off: vi.fn(), send: vi.fn() }
  });
  const refresh = vi.spyOn(watcher, "watchElementsChange");
  try {
    await flushPromises();
    expect(storageService.getImage).toHaveBeenCalledWith("categories.linka", "0.png");
    expect(wrapper.findAllComponents(SetGridButton)).toHaveLength(18);
    expect(wrapper.findAllComponents(SetGridButton)[0].props("card")).toEqual(headers[0]);
    refresh.mockClear();
    const nextHeaders = wrapper.get('[aria-label="Следующие категории"]');
    watcher.enterWatch(nextHeaders.element as HTMLElement);
    watcher.clickWatch(nextHeaders.element as HTMLElement, true);
    await flushPromises();
    expect(wrapper.get('[aria-label="Категории"]').text()).toContain("Категория 9");
    expect(refresh).toHaveBeenCalledWith(true);
    expect(wrapper.get('[aria-label="Предметы"]').text()).toContain("Предмет 0");
    expect(wrapper.emitted("card")).toBeUndefined();
    expect(wrapper.emitted("update:page")).toBeUndefined();
    const lastHeader = wrapper.get('[aria-label="Категория 9"]');
    watcher.enterWatch(lastHeader.element as HTMLElement);
    watcher.clickWatch(lastHeader.element as HTMLElement, true);
    await flushPromises();
    expect(wrapper.emitted("card")).toEqual([[headers[9]]]);
    const nextItems = wrapper.get('[aria-label="Следующие предметы"]');
    watcher.enterWatch(nextItems.element as HTMLElement);
    watcher.clickWatch(nextItems.element as HTMLElement, true);
    await flushPromises();
    expect(wrapper.get('[aria-label="Предметы"]').text()).toContain("Предмет 9");
    expect(wrapper.props("selectedCardId")).toBe(items[0].id);
    expect(wrapper.get('[aria-label="Категории"]').text()).toContain("Категория 9");
    const lastItem = wrapper.get('[aria-label="Предмет 9"]');
    watcher.enterWatch(lastItem.element as HTMLElement);
    watcher.clickWatch(lastItem.element as HTMLElement, false);
    await flushPromises();
    expect(wrapper.emitted("card")).toEqual([[headers[9]], [items[9]]]);
    await wrapper.setProps({
      placedItemIds: items.map((item) => item.id),
      interactionBlocked: true
    });
    const placed = wrapper.get('[aria-label="Распределённые предметы"]');
    expect(placed.text()).toContain("Категория 0");
    expect(placed.findAllComponents(SetGridButton)).toHaveLength(9);
    expect(placed.findAll("button.eye")).toHaveLength(1);
    for (const button of placed.findAllComponents(SetGridButton)) {
      expect(button.props("disabled")).toBe(true);
    }
    const nextPlaced = wrapper.get('[aria-label="Следующие распределённые предметы"]');
    watcher.enterWatch(nextPlaced.element as HTMLElement);
    watcher.clickWatch(nextPlaced.element as HTMLElement, true);
    await flushPromises();
    expect(placed.text()).toContain("Предмет 9");
    expect(placed.text()).toContain("Категория 9");
    expect(wrapper.findAllComponents(SetGridButton)).toHaveLength(2);
    const placedCard = placed.get('[aria-label="Предмет 9"]');
    watcher.clickWatch(placedCard.element as HTMLElement, true);
    expect(wrapper.emitted("card")).toEqual([[headers[9]], [items[9]]]);
    await wrapper.setProps({
      attempt: { headers: [...headers], items: [...items] },
      placedItemIds: []
    });
    expect(wrapper.get('[aria-label="Категории"]').text()).toContain("Категория 0");
    expect(wrapper.get('[aria-label="Предметы"]').text()).toContain("Предмет 0");
  } finally {
    watcher.destroy();
    wrapper.unmount();
  }
});

it("supports one header and one item at 1x1 and bounds a large rendered task", async () => {
  const { wrapper, headers, items } = mountGrid(1);
  await wrapper.setProps({ rows: 1, columns: 1 });
  expect(wrapper.findAllComponents(SetGridButton)).toHaveLength(2);
  expect(wrapper.findAll('[aria-label^="Следующие"]')).toHaveLength(0);
  expect(wrapper.findAllComponents(SetGridButton)[0].props("card")).toEqual(headers[0]);
  const largeItems = Array.from({ length: 10000 }, (_, index) => ({
    ...items[0],
    id: `large-${index}`
  }));
  await wrapper.setProps({
    rows: 3,
    columns: 3,
    attempt: { headers, items: largeItems },
    placedItemIds: largeItems.slice(0, 100).map((item) => item.id)
  });
  expect(wrapper.findAllComponents(SetGridButton)).toHaveLength(19);
  expect(wrapper.get('[aria-label="Предметы"]').findAllComponents(SetGridButton)).toHaveLength(9);
  expect(
    wrapper.get('[aria-label="Распределённые предметы"]').findAllComponents(SetGridButton)
  ).toHaveLength(9);
  wrapper.unmount();
});

it("does not retain a late header image after paging the card out of the DOM", async () => {
  let finish!: (buffer: Buffer) => void;
  vi.mocked(storageService.getImage).mockImplementationOnce(
    () =>
      new Promise<Buffer>((resolve) => {
        finish = resolve;
      })
  );
  const createUrl = vi.spyOn(URL, "createObjectURL");
  const { wrapper } = mountGrid();
  try {
    await wrapper.get('[aria-label="Следующие категории"]').trigger("click");
    finish(Buffer.from("header-image"));
    await flushPromises();
    expect(createUrl).not.toHaveBeenCalled();
  } finally {
    wrapper.unmount();
    createUrl.mockRestore();
  }
});
