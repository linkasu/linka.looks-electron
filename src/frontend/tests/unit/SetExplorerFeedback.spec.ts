import { flushPromises, shallowMount } from "@vue/test-utils";
import { createLooksTestContext } from "./helpers/looksStore";
import { storageService } from "@/frontend/services/card-storage-service";
import { reactive } from "vue";
import SetExplorer from "@/frontend/views/SetExplorerView.vue";
import SetGrid from "@/frontend/components/SetGrid.vue";
import CategoryGrid from "@/frontend/components/CategoryGrid.vue";
import OutputLine from "@/frontend/components/OutputLine.vue";
import QuizOutputLine from "@/frontend/components/QuizOutputLine.vue";
import MatchOutputLine from "@/frontend/components/MatchOutputLine.vue";
import LayoutSettingsPanel from "@/frontend/components/LayoutSettingsPanel.vue";
import { CardType, type ConfigFile, type Card } from "@/common/interfaces/ConfigFile";

const audio = vi.hoisted(() => ({
  forcePlayText: vi.fn(),
  playCards: vi.fn(),
  stop: vi.fn()
}));
vi.mock("@/frontend/utils/TTS", () => ({ TTS: { instance: audio } }));
vi.mock("@/frontend/utils/Telemetry", () => ({ Telemetry: { product: vi.fn() } }));
const route = reactive({ params: { path: "§quiz.linka" } });
vi.mock("vue-router", () => ({
  useRoute: () => route,
  useRouter: () => ({ push: vi.fn() })
}));

const wrong = { id: "wrong", cardType: CardType.AudioCard, title: "Нет" };
const right: Card = { id: "right", cardType: CardType.AudioCard, title: "Да", answer: true };
const sequenceCards: Card[] = [3, 1, 2].map((sequenceOrder) => ({
  id: `step${sequenceOrder}`,
  cardType: CardType.AudioCard,
  title: `Шаг ${sequenceOrder}`,
  sequenceOrder
}));
const categoryCards: Card[] = [
  {
    id: "forest",
    title: "Лес",
    cardType: CardType.AudioCard,
    categoryId: "forest",
    categoryHeader: true,
    imagePath: "forest.png",
    audioPath: "forest.wav"
  },
  {
    id: "farm",
    title: "Ферма",
    cardType: CardType.AudioCard,
    categoryId: "farm",
    categoryHeader: true,
    imagePath: "farm.png",
    audioPath: "farm.wav"
  },
  { id: "bear", cardType: CardType.AudioCard, categoryId: "forest" },
  { id: "cow", cardType: CardType.AudioCard, categoryId: "farm" }
];

async function mountCategories(
  quizAutoNext = true,
  totalPages = 2,
  cards = categoryCards,
  withLayoutSettings = false
) {
  return mountSet(
    {
      version: "3.0",
      withoutSpace: false,
      quizAutoNext,
      pages: Array.from({ length: totalPages }, (_, index) => ({
        id: `categories-${index}`,
        mode: "categories",
        rows: 1,
        columns: 1,
        cards
      }))
    },
    withLayoutSettings
  );
}

async function mountSequence(
  quizAutoNext = true,
  totalPages = 2,
  cards = sequenceCards,
  withLayoutSettings = false
) {
  return mountSet(
    {
      version: "3.0",
      withoutSpace: false,
      quizAutoNext,
      pages: Array.from({ length: totalPages }, (_, index) => ({
        id: `sequence-${index}`,
        mode: "sequence",
        rows: 1,
        columns: 3,
        cards
      }))
    },
    withLayoutSettings
  );
}

async function mountQuiz(quizAutoNext = false) {
  return mountSet({
    version: "3.0",
    withoutSpace: false,
    quizAutoNext,
    pages: [0, 1].map((index) => ({
      id: `page-${index}`,
      mode: "quiz",
      rows: 1,
      columns: 2,
      cards: [wrong, right]
    }))
  });
}

async function mountSet(config: ConfigFile, withLayoutSettings = false, withQuizOutput = false) {
  const { pinia, store } = createLooksTestContext();
  vi.spyOn(storageService, "getConfigFile").mockResolvedValue(config);
  vi.spyOn(storageService, "copyToTemp").mockResolvedValue("temp-quiz.linka");
  vi.spyOn(storageService, "saveSet").mockResolvedValue(undefined);
  store.$patch({
    setLoadRevision: 0,
    explorer: {
      config: undefined as typeof config | undefined,
      page: 0,
      interactionBlocked: false
    },
    layoutSettings: { isOpened: false, fontSize: 24, fontBold: false },
    button: { animation: false, enabled: true, borders: 1, timeout: 1000, clickSound: false },
    ui: { outputLine: true, exitButton: true },
    editor: { pages: config.pages ?? [], current: "§quiz.linka" }
  });
  const wrapper = shallowMount(SetExplorer, {
    global: {
      plugins: [pinia],
      stubs: {
        VLayout: { template: "<div><slot /></div>" },
        VDialog: { name: "VDialog", props: ["modelValue"], template: "<div><slot /></div>" },
        VCard: { template: "<div><slot /></div>" },
        VCardTitle: true,
        VBtn: { template: "<button><slot /></button>" },
        VCardSubtitle: true,
        VCheckbox: true,
        VCardText: true,
        VCol: true,
        VRow: true,
        VTextField: true,
        VForm: true,
        VIcon: true,
        VProgressCircular: true,
        LayoutSettingsPanel: !withLayoutSettings,
        QuizOutputLine: !withQuizOutput,
        EyeButton: !withQuizOutput
      }
    }
  });
  await flushPromises();
  return { wrapper, store };
}

beforeEach(() => {
  route.params.path = "§quiz.linka";
  vi.restoreAllMocks();
  audio.forcePlayText.mockReset().mockResolvedValue(undefined);
  audio.playCards.mockReset().mockResolvedValue(undefined);
  audio.stop.mockReset();
});

it("restores completion and restart after the last category speech finishes inside layout settings", async () => {
  const { wrapper, store } = await mountSet(
    {
      version: "3.0",
      withoutSpace: false,
      quizAutoNext: true,
      pages: [
        {
          id: "last",
          mode: "categories",
          rows: 1,
          columns: 1,
          cards: [categoryCards[0], categoryCards[2]]
        }
      ]
    },
    true,
    true
  );
  const initialOutput = wrapper.getComponent(QuizOutputLine);
  const start = initialOutput.findAll("button").find((button) => button.text() === "Начать");
  await start!.trigger("click");
  await flushPromises();
  wrapper.getComponent(CategoryGrid).vm.$emit("card", categoryCards[2]);
  await flushPromises();
  let complete!: () => void;
  audio.forcePlayText.mockImplementationOnce(
    () =>
      new Promise<void>((resolve) => {
        complete = resolve;
      })
  );
  wrapper.getComponent(CategoryGrid).vm.$emit("card", categoryCards[0]);
  await flushPromises();
  expect(wrapper.getComponent(QuizOutputLine).props("page")).toBe(0);
  expect(wrapper.getComponent(CategoryGrid).props("interactionBlocked")).toBe(true);
  store.layoutSettings.isOpened = true;
  await flushPromises();
  expect(wrapper.findComponent(QuizOutputLine).exists()).toBe(false);
  complete();
  await flushPromises();
  await wrapper.getComponent(LayoutSettingsPanel).get(".btn_close").trigger("click");
  await flushPromises();
  const output = wrapper.getComponent(QuizOutputLine);
  expect(output.props("page")).toBe(1);
  const dialogs = output.findAllComponents({ name: "VDialog" });
  expect(dialogs[0].props("modelValue")).toBe(true);
  expect(dialogs[1].props("modelValue")).toBe(false);
  const restart = output.findAll("button").find((button) => button.text() === "Начать сначала");
  await restart!.trigger("click");
  await flushPromises();
  expect(output.props("page")).toBe(0);
  expect(output.props("errors")).toBe(0);
  expect(wrapper.getComponent(CategoryGrid).props("placedItemIds")).toEqual([]);
  expect(wrapper.getComponent(CategoryGrid).props("interactionBlocked")).toBe(false);
  wrapper.getComponent(CategoryGrid).vm.$emit("card", categoryCards[2]);
  await flushPromises();
  expect(wrapper.getComponent(CategoryGrid).props("selectedCardId")).toBe("bear");
  wrapper.unmount();
});

it.each([
  [true, 1],
  [true, 2],
  [false, 1],
  [false, 2]
] as const)(
  "completes category items only after correct placement (auto=%s, pages=%s)",
  async (quizAutoNext, totalPages) => {
    const { wrapper, store } = await mountCategories(quizAutoNext, totalPages);
    const output = wrapper.getComponent(QuizOutputLine);
    const choose = async (id: string) => {
      wrapper.getComponent(CategoryGrid).vm.$emit(
        "card",
        categoryCards.find((card) => card.id === id)!
      );
      await flushPromises();
    };
    await choose("forest");
    expect(output.props("errors")).toBe(0);
    expect(audio.playCards).not.toHaveBeenCalled();
    await choose("bear");
    await choose("farm");
    expect(output.props("errors")).toBe(1);
    expect(output.props("page")).toBe(0);
    expect(output.props("waitingForNext")).toBe(false);
    expect(wrapper.getComponent(CategoryGrid).props("selectedCardId")).toBe(null);
    expect(wrapper.getComponent(CategoryGrid).props("placedItemIds")).toEqual([]);
    await choose("bear");
    await choose("forest");
    expect(wrapper.getComponent(CategoryGrid).props("placedItemIds")).toEqual(["bear"]);
    expect(audio.playCards).toHaveBeenCalledWith(
      "§quiz.linka",
      [expect.objectContaining({ imagePath: "forest.png", audioPath: "forest.wav" })],
      true
    );
    const calls = audio.playCards.mock.calls.length;
    await choose("bear");
    expect(audio.playCards).toHaveBeenCalledTimes(calls);
    await choose("cow");
    await choose("farm");
    expect(output.props("waitingForNext")).toBe(!quizAutoNext);
    if (!quizAutoNext) {
      expect(output.props("page")).toBe(0);
      expect(wrapper.getComponent(CategoryGrid).props("placedItemIds")).toEqual(["bear", "cow"]);
      output.vm.$emit("next");
      await flushPromises();
    }
    expect(output.props("page")).toBe(1);
    expect(output.props("errors")).toBe(totalPages === 1 ? 1 : 0);
    expect(store.explorer.page).toBe(totalPages === 1 ? 0 : 1);
    expect(wrapper.getComponent(CategoryGrid).props("interactionBlocked")).toBe(totalPages === 1);
    output.vm.$emit("restart");
    await flushPromises();
    expect(output.props("page")).toBe(0);
    expect(output.props("errors")).toBe(0);
    expect(wrapper.getComponent(CategoryGrid).props("placedItemIds")).toEqual([]);
    wrapper.unmount();
  }
);

it("preserves placed items, selection and shuffle through unchanged category layout settings", async () => {
  const { wrapper, store } = await mountCategories(true, 2, categoryCards, true);
  store.setExplorerPage(1);
  await flushPromises();
  for (const id of ["bear", "forest", "cow"]) {
    wrapper.getComponent(CategoryGrid).vm.$emit(
      "card",
      categoryCards.find((card) => card.id === id)!
    );
    await flushPromises();
  }
  const attempt = wrapper.getComponent(CategoryGrid).props("attempt");
  store.layoutSettings.isOpened = true;
  await flushPromises();
  await wrapper.getComponent(LayoutSettingsPanel).get(".btn_close").trigger("click");
  await flushPromises();
  expect(store.explorer.page).toBe(1);
  expect(wrapper.getComponent(CategoryGrid).props("placedItemIds")).toEqual(["bear"]);
  expect(wrapper.getComponent(CategoryGrid).props("selectedCardId")).toBe("cow");
  expect(wrapper.getComponent(CategoryGrid).props("attempt")).toEqual(attempt);
  wrapper.unmount();
});

for (const phase of ["card", "feedback"]) {
  it.each(["restart", "page", "file"])(
    `ignores late category ${phase} speech after %s`,
    async (change) => {
      const { wrapper, store } = await mountCategories();
      for (const id of ["bear", "forest", "cow"]) {
        wrapper.getComponent(CategoryGrid).vm.$emit(
          "card",
          categoryCards.find((card) => card.id === id)!
        );
        await flushPromises();
      }
      let complete!: () => void;
      audio.forcePlayText.mockClear();
      (phase === "card" ? audio.playCards : audio.forcePlayText).mockImplementationOnce(
        () =>
          new Promise<void>((resolve) => {
            complete = resolve;
          })
      );
      wrapper.getComponent(CategoryGrid).vm.$emit("card", categoryCards[1]);
      await flushPromises();
      expect(wrapper.getComponent(CategoryGrid).props("interactionBlocked")).toBe(true);
      if (change === "restart") wrapper.getComponent(QuizOutputLine).vm.$emit("restart");
      if (change === "page") store.setExplorerPage(1);
      if (change === "file") route.params.path = "§categories-replacement.linka";
      await flushPromises();
      complete();
      await flushPromises();
      expect(store.explorer.page).toBe(change === "page" ? 1 : 0);
      expect(wrapper.getComponent(CategoryGrid).props("placedItemIds")).toEqual([]);
      expect(wrapper.getComponent(CategoryGrid).props("selectedCardId")).toBe(null);
      expect(wrapper.getComponent(CategoryGrid).props("interactionBlocked")).toBe(false);
      expect(wrapper.getComponent(QuizOutputLine).props("errors")).toBe(0);
      if (phase === "card") expect(audio.forcePlayText).not.toHaveBeenCalled();
      wrapper.unmount();
    }
  );
}

it("blocks unknown category references rather than rendering a playable or completed task", async () => {
  const { wrapper } = await mountCategories(true, 1, [
    categoryCards[0],
    { ...categoryCards[2], categoryId: "unknown" }
  ]);
  expect(wrapper.findComponent(CategoryGrid).exists()).toBe(false);
  expect(wrapper.findComponent(QuizOutputLine).exists()).toBe(false);
  expect(wrapper.get('[role="alert"]').text()).toContain("Распределение недоступно");
  wrapper.unmount();
});

it("keeps category retry available after header media fails", async () => {
  const { wrapper } = await mountCategories();
  wrapper.getComponent(CategoryGrid).vm.$emit("card", categoryCards[2]);
  await flushPromises();
  audio.playCards.mockRejectedValueOnce(new Error("unavailable"));
  wrapper.getComponent(CategoryGrid).vm.$emit("card", categoryCards[1]);
  await flushPromises();
  expect(wrapper.getComponent(QuizOutputLine).props("errors")).toBe(1);
  expect(wrapper.getComponent(QuizOutputLine).props("feedback")).toContain("Озвучка недоступна");
  expect(wrapper.getComponent(CategoryGrid).props("placedItemIds")).toEqual([]);
  expect(wrapper.getComponent(CategoryGrid).props("selectedCardId")).toBe(null);
  expect(wrapper.getComponent(CategoryGrid).props("interactionBlocked")).toBe(false);
  for (const card of [categoryCards[2], categoryCards[0]]) {
    wrapper.getComponent(CategoryGrid).vm.$emit("card", card);
    await flushPromises();
  }
  expect(wrapper.getComponent(CategoryGrid).props("placedItemIds")).toEqual(["bear"]);
  expect(wrapper.getComponent(QuizOutputLine).props("errors")).toBe(1);
  wrapper.unmount();
});

it("closes unchanged real layout settings without reloading and resetting a later sequence page", async () => {
  const { wrapper, store } = await mountSequence(true, 2, sequenceCards, true);
  store.setExplorerPage(1);
  await flushPromises();
  const grid = wrapper.getComponent(SetGrid);
  grid.vm.$emit("card", sequenceCards[1], 0);
  await flushPromises();
  const shuffled = grid.props("sequenceCards");
  store.layoutSettings.isOpened = true;
  await flushPromises();
  expect(grid.props("matchedCardIds")).toEqual(["step1"]);
  const save = vi.spyOn(store, "saveEditor");
  await wrapper.getComponent(LayoutSettingsPanel).get(".btn_close").trigger("click");
  await flushPromises();
  expect(store.layoutSettings.isOpened).toBe(false);
  expect(store.explorer.page).toBe(1);
  expect(grid.props("matchedCardIds")).toEqual(["step1"]);
  expect(grid.props("sequenceCards")).toEqual(shuffled);
  expect(save).not.toHaveBeenCalled();
  wrapper.unmount();
});

it.each([
  [true, 1],
  [true, 2],
  [false, 1],
  [false, 2]
] as const)(
  "plays sequence steps by order without losing progress on errors (auto=%s, pages=%s)",
  async (quizAutoNext, totalPages) => {
    const { wrapper, store } = await mountSequence(quizAutoNext, totalPages);
    const grid = wrapper.getComponent(SetGrid);
    const output = wrapper.getComponent(QuizOutputLine);
    expect(grid.props("sequenceCards").map((card: Card) => card.id)).not.toEqual([
      "step1",
      "step2",
      "step3"
    ]);
    grid.vm.$emit("card", sequenceCards[1], 0);
    await flushPromises();
    expect(grid.props("matchedCardIds")).toEqual(["step1"]);
    grid.vm.$emit("card", sequenceCards[0], 1);
    await flushPromises();
    expect(grid.props("matchedCardIds")).toEqual(["step1"]);
    expect(output.props("errors")).toBe(1);
    expect(output.props("feedback")).toBe("Попробуйте ещё раз");
    expect(output.props("waitingForNext")).toBe(false);
    expect(output.props("page")).toBe(0);
    const calls = audio.forcePlayText.mock.calls.length;
    grid.vm.$emit("card", sequenceCards[1], 0);
    await flushPromises();
    expect(audio.forcePlayText).toHaveBeenCalledTimes(calls);
    grid.vm.$emit("card", sequenceCards[2], 2);
    await flushPromises();
    expect(grid.props("matchedCardIds")).toEqual(["step1", "step2"]);
    grid.vm.$emit("card", sequenceCards[0], 1);
    await flushPromises();
    expect(output.props("errors")).toBe(quizAutoNext && totalPages === 2 ? 0 : 1);
    expect(output.props("waitingForNext")).toBe(!quizAutoNext);
    if (!quizAutoNext) {
      expect(output.props("page")).toBe(0);
      expect(grid.props("matchedCardIds")).toEqual(["step1", "step2", "step3"]);
      output.vm.$emit("next");
      await flushPromises();
    }
    expect(output.props("page")).toBe(1);
    expect(output.props("errors")).toBe(totalPages === 1 ? 1 : 0);
    expect(store.explorer.page).toBe(totalPages === 1 ? 0 : 1);
    expect(grid.props("matchedCardIds")).toEqual(
      totalPages === 1 ? ["step1", "step2", "step3"] : []
    );
    output.vm.$emit("restart");
    await flushPromises();
    expect(output.props("page")).toBe(0);
    expect(output.props("errors")).toBe(0);
    expect(grid.props("matchedCardIds")).toEqual([]);
    wrapper.unmount();
  }
);

it("keeps the sequence shuffle and prefix when opening and saving unchanged layout settings", async () => {
  const random = vi.spyOn(Math, "random").mockReturnValue(0);
  const { wrapper, store } = await mountSequence();
  const grid = wrapper.getComponent(SetGrid);
  const shuffled = grid.props("sequenceCards");
  grid.vm.$emit("card", sequenceCards[1], 0);
  await flushPromises();
  const calls = random.mock.calls.length;
  store.layoutSettings.isOpened = true;
  await flushPromises();
  store.explorer.config = JSON.parse(JSON.stringify(store.explorer.config));
  store.layoutSettings.isOpened = false;
  await flushPromises();
  expect(grid.props("sequenceCards")).toEqual(shuffled);
  expect(grid.props("matchedCardIds")).toEqual(["step1"]);
  expect(random).toHaveBeenCalledTimes(calls);
  wrapper.unmount();
});

it.each(["restart", "page", "file"])("ignores late sequence speech after %s", async (change) => {
  const { wrapper, store } = await mountSequence();
  const grid = wrapper.getComponent(SetGrid);
  grid.vm.$emit("card", sequenceCards[0], 0);
  await flushPromises();
  expect(wrapper.getComponent(QuizOutputLine).props("errors")).toBe(1);
  for (const card of [sequenceCards[1], sequenceCards[2]]) {
    grid.vm.$emit("card", card, 0);
    await flushPromises();
  }
  let complete!: () => void;
  audio.forcePlayText.mockImplementationOnce(
    () =>
      new Promise<void>((resolve) => {
        complete = resolve;
      })
  );
  grid.vm.$emit("card", sequenceCards[0], 0);
  await flushPromises();
  expect(grid.props("interactionBlocked")).toBe(true);
  if (change === "restart") wrapper.getComponent(QuizOutputLine).vm.$emit("restart");
  if (change === "page") store.setExplorerPage(1);
  if (change === "file") {
    route.params.path = "§replacement.linka";
  }
  await flushPromises();
  complete();
  await flushPromises();
  expect(store.explorer.page).toBe(change === "page" ? 1 : 0);
  expect(wrapper.getComponent(SetGrid).props("matchedCardIds")).toEqual([]);
  expect(wrapper.getComponent(SetGrid).props("interactionBlocked")).toBe(false);
  expect(wrapper.getComponent(QuizOutputLine).props("waitingForNext")).toBe(false);
  expect(wrapper.getComponent(QuizOutputLine).props("errors")).toBe(0);
  wrapper.unmount();
});

it.each([
  { cards: [] },
  { cards: [{ ...sequenceCards[0], sequenceOrder: undefined }, sequenceCards[1]] },
  { cards: [{ ...sequenceCards[0], sequenceOrder: 1 }, sequenceCards[1]] }
])(
  "shows an unavailable sequence rather than completing invalid cards $cards",
  async ({ cards }) => {
    const { wrapper } = await mountSequence(true, 1, cards);
    expect(wrapper.findComponent(SetGrid).exists()).toBe(false);
    expect(wrapper.findComponent(QuizOutputLine).exists()).toBe(false);
    expect(wrapper.get('[role="alert"]').text()).toContain("Последовательность недоступна");
    expect(wrapper.get('[role="alert"]').text()).toContain("поряд");
    wrapper.unmount();
  }
);

it("keeps visible wrong-answer feedback and allows retry even when speech fails", async () => {
  const { wrapper, store } = await mountQuiz();
  audio.forcePlayText.mockRejectedValueOnce(new Error("unavailable"));
  wrapper.getComponent(SetGrid).vm.$emit("card", wrong, 0);
  await flushPromises();
  expect(wrapper.getComponent(QuizOutputLine).props("feedback")).toContain("Озвучка недоступна");
  expect(wrapper.getComponent(QuizOutputLine).props("errors")).toBe(1);
  expect(wrapper.getComponent(SetGrid).props("interactionBlocked")).toBe(false);
  expect(store.explorer.page).toBe(0);
  wrapper.unmount();
});

it("waits for every correct answer on an all-answers quiz page", async () => {
  const second: Card = {
    id: "second",
    cardType: CardType.AudioCard,
    title: "Тоже да",
    answer: true
  };
  const { wrapper, store } = await mountSet({
    version: "3.0",
    withoutSpace: false,
    quizAutoNext: true,
    pages: [0, 1].map((index) => ({
      id: `page-${index}`,
      mode: "quiz",
      rows: 1,
      columns: 3,
      requireAllAnswers: true,
      cards: [wrong, right, second]
    }))
  });
  const grid = wrapper.getComponent(SetGrid);
  grid.vm.$emit("card", right, 1);
  await flushPromises();
  expect(store.explorer.page).toBe(0);
  expect(grid.props("matchedCardIds")).toEqual(["right"]);
  expect(wrapper.getComponent(QuizOutputLine).props("feedback")).toBe(
    "Верно. Найдите остальные правильные ответы"
  );
  grid.vm.$emit("card", wrong, 0);
  await flushPromises();
  expect(store.explorer.page).toBe(0);
  expect(wrapper.getComponent(QuizOutputLine).props("errors")).toBe(1);
  expect(wrapper.getComponent(QuizOutputLine).props("feedback")).toBe("Попробуйте ещё раз");
  expect(grid.props("matchedCardIds")).toEqual(["right"]);
  const speechCalls = audio.forcePlayText.mock.calls.length;
  grid.vm.$emit("card", right, 1);
  await flushPromises();
  expect(audio.forcePlayText).toHaveBeenCalledTimes(speechCalls);
  expect(wrapper.getComponent(QuizOutputLine).props("errors")).toBe(1);
  expect(grid.props("matchedCardIds")).toEqual(["right"]);
  grid.vm.$emit("card", second, 2);
  await flushPromises();
  expect(store.explorer.page).toBe(1);
  expect(wrapper.getComponent(SetGrid).props("matchedCardIds")).toEqual([]);
  wrapper.unmount();
});

it.each([true, false])(
  "finishes the last all-answers page only when solved and resets on restart (auto=%s)",
  async (quizAutoNext) => {
    const second: Card = { ...right, id: "second" };
    const { wrapper, store } = await mountSet({
      version: "3.0",
      withoutSpace: false,
      quizAutoNext,
      pages: [
        {
          id: "last",
          mode: "quiz",
          rows: 1,
          columns: 3,
          requireAllAnswers: true,
          cards: [wrong, right, second]
        }
      ]
    });
    const grid = wrapper.getComponent(SetGrid);
    const output = wrapper.getComponent(QuizOutputLine);
    grid.vm.$emit("card", right, 1);
    await flushPromises();
    grid.vm.$emit("card", wrong, 0);
    await flushPromises();
    expect(output.props("page")).toBe(0);
    expect(output.props("waitingForNext")).toBe(false);
    expect(output.props("feedback")).toBe("Попробуйте ещё раз");
    expect(grid.props("matchedCardIds")).toEqual(["right"]);
    grid.vm.$emit("card", second, 2);
    await flushPromises();
    expect(output.props("waitingForNext")).toBe(!quizAutoNext);
    expect(grid.props("matchedCardIds")).toEqual(["right", "second"]);
    expect(grid.props("interactionBlocked")).toBe(true);
    if (!quizAutoNext) {
      expect(output.props("page")).toBe(0);
      output.vm.$emit("next");
      await flushPromises();
    }
    expect(output.props("page")).toBe(1);
    expect(output.props("errors")).toBe(1);
    expect(store.explorer.page).toBe(0);
    output.vm.$emit("restart");
    await flushPromises();
    expect(output.props("page")).toBe(0);
    expect(output.props("errors")).toBe(0);
    expect(grid.props("matchedCardIds")).toEqual([]);
    expect(grid.props("interactionBlocked")).toBe(false);
    wrapper.unmount();
  }
);

it("marks only direct user speech, not exercise feedback, as an utterance", async () => {
  const { wrapper, store } = await mountSet({
    version: "3.0",
    withoutSpace: false,
    pages: [{ id: "direct", mode: "standard", rows: 1, columns: 1, cards: [right] }]
  });
  store.ui.outputLine = false;
  await flushPromises();
  wrapper.getComponent(SetGrid).vm.$emit("card", right, 0);
  await flushPromises();
  expect(audio.playCards).toHaveBeenCalledExactlyOnceWith("§quiz.linka", [right], true, "direct");
  expect(audio.forcePlayText).not.toHaveBeenCalled();
  wrapper.unmount();
});

async function mountDirectSet() {
  const { wrapper, store } = await mountSet({
    version: "3.0",
    withoutSpace: false,
    pages: [{ id: "direct", mode: "standard", rows: 1, columns: 2, cards: [right, wrong] }]
  });
  store.ui.outputLine = false;
  await flushPromises();
  const select = (card: Card) => wrapper.getComponent(SetGrid).vm.$emit("card", card, 0);
  return { wrapper, store, select };
}

it.each(["finishes", "fails"])(
  "ignores other cards until the spoken card %s, keeping gaze targets in place",
  async (end) => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { wrapper, select } = await mountDirectSet();
    let settle!: () => void;
    audio.playCards.mockImplementationOnce(
      () =>
        new Promise<void>((resolve, reject) => {
          settle = end === "fails" ? () => reject(new Error("unavailable")) : resolve;
        })
    );
    select(right);
    select(wrong);
    select(right);
    await flushPromises();
    expect(audio.playCards).toHaveBeenCalledOnce();
    // Re-enabled buttons restart dwell, so a resting gaze would repeat the phrase forever.
    expect(wrapper.getComponent(SetGrid).props("interactionBlocked")).toBe(false);

    settle();
    await flushPromises();
    select(wrong);
    expect(audio.playCards).toHaveBeenCalledTimes(2);
    expect(audio.playCards).toHaveBeenLastCalledWith("§quiz.linka", [wrong], true, "direct");
    wrapper.unmount();
  }
);

it("still collects cards in the output line while a card is spoken", async () => {
  const { wrapper, store, select } = await mountDirectSet();
  audio.playCards.mockReturnValueOnce(new Promise(() => {}));
  select(right);
  store.ui.outputLine = true;
  await flushPromises();
  select(wrong);
  await flushPromises();
  expect(wrapper.getComponent(OutputLine).props("cards")).toEqual([wrong]);
  wrapper.unmount();
});

it.each(["leaving the set", "opening another set"])("stops speech when %s", async (action) => {
  const { wrapper, select } = await mountDirectSet();
  audio.playCards.mockReturnValueOnce(new Promise(() => {}));
  select(right);
  audio.stop.mockClear();
  if (action === "leaving the set") wrapper.unmount();
  else route.params.path = "§next.linka";
  await flushPromises();
  expect(audio.stop).toHaveBeenCalledOnce();
  wrapper.unmount();
});

it("does not start answer feedback after leaving during card speech", async () => {
  const { wrapper } = await mountCategories();
  audio.playCards.mockImplementationOnce(
    () => new Promise<void>((resolve) => audio.stop.mockImplementationOnce(resolve))
  );
  wrapper.getComponent(CategoryGrid).vm.$emit("card", categoryCards[1]);
  await flushPromises();
  wrapper.unmount();
  await flushPromises();
  expect(audio.stop).toHaveBeenCalled();
  expect(audio.forcePlayText).not.toHaveBeenCalled();
});

it("does not hold cards of the next set for speech from the previous one", async () => {
  const { wrapper, store, select } = await mountDirectSet();
  audio.playCards.mockReturnValueOnce(new Promise(() => {}));
  select(right);
  route.params.path = "§next.linka";
  await flushPromises();
  store.ui.outputLine = false;
  await flushPromises();
  select(wrong);
  expect(audio.playCards).toHaveBeenLastCalledWith("§next.linka", [wrong], true, "direct");
  wrapper.unmount();
});

it("does not apply old answer speech completion to a replacement set", async () => {
  const { wrapper, store } = await mountQuiz(true);
  let complete!: () => void;
  audio.forcePlayText.mockImplementationOnce(
    () =>
      new Promise<void>((resolve) => {
        complete = resolve;
      })
  );
  wrapper.getComponent(SetGrid).vm.$emit("card", wrong, 0);
  store.explorer.config = { ...store.explorer.config!, description: "B" };
  await flushPromises();
  complete();
  await flushPromises();
  expect(store.explorer.page).toBe(0);
  expect(wrapper.getComponent(QuizOutputLine).props("feedback")).toBe("");
  expect(wrapper.getComponent(SetGrid).props("interactionBlocked")).toBe(false);
  wrapper.unmount();
});

it("retains first match selection, counts one error and recovers when card speech fails", async () => {
  const cards: Card[] = [
    { id: "top-a", cardType: CardType.AudioCard, matchId: "a" },
    { id: "top-b", cardType: CardType.AudioCard, matchId: "b" },
    { id: "bottom-a", cardType: CardType.AudioCard, matchId: "a" },
    { id: "bottom-b", cardType: CardType.AudioCard, matchId: "b" }
  ];
  const { wrapper, store } = await mountSet({
    version: "3.0",
    withoutSpace: false,
    pages: [{ id: "match", mode: "match", rows: 2, columns: 2, cards }]
  });
  const grid = wrapper.getComponent(SetGrid);
  grid.vm.$emit("card", cards[0], 0);
  expect(store.explorer.interactionBlocked).toBe(true);
  await flushPromises();
  expect(store.explorer.interactionBlocked).toBe(false);
  audio.playCards.mockRejectedValueOnce(new Error("unavailable"));
  grid.vm.$emit("card", cards[3], 3);
  grid.vm.$emit("card", cards[3], 3);
  await flushPromises();
  expect(grid.props("selectedCardId")).toBe("top-a");
  expect(wrapper.getComponent(MatchOutputLine).props("errors")).toBe(1);
  expect(wrapper.getComponent(MatchOutputLine).props("message")).toContain("Озвучка недоступна");
  expect(grid.props("interactionBlocked")).toBe(false);
  grid.vm.$emit("card", cards[2], 2);
  await flushPromises();
  expect(wrapper.getComponent(MatchOutputLine).props("solvedPairs")).toBe(1);
  expect(wrapper.getComponent(MatchOutputLine).props("totalPairs")).toBe(2);
  expect(wrapper.getComponent(MatchOutputLine).props("errors")).toBe(1);
  wrapper.unmount();
});

it("serializes answer feedback and preserves configured auto-next for a wrong answer", async () => {
  const { wrapper, store } = await mountQuiz(true);
  let complete!: () => void;
  audio.forcePlayText.mockImplementationOnce(
    () =>
      new Promise<void>((resolve) => {
        complete = resolve;
      })
  );
  wrapper.getComponent(SetGrid).vm.$emit("card", wrong, 0);
  wrapper.getComponent(SetGrid).vm.$emit("card", right, 1);
  await flushPromises();
  expect(audio.forcePlayText).toHaveBeenCalledOnce();
  expect(wrapper.getComponent(SetGrid).props("interactionBlocked")).toBe(true);
  expect(store.explorer.interactionBlocked).toBe(true);
  expect(store.explorer.page).toBe(0);
  complete();
  await flushPromises();
  expect(store.explorer.page).toBe(1);
  expect(store.explorer.interactionBlocked).toBe(false);
  expect(wrapper.getComponent(QuizOutputLine).props("errors")).toBe(1);
  wrapper.unmount();
});

it("does not allow manual next before feedback or repeated next to skip an unanswered question", async () => {
  const { wrapper, store } = await mountQuiz();
  let complete!: () => void;
  audio.forcePlayText.mockImplementationOnce(
    () =>
      new Promise<void>((resolve) => {
        complete = resolve;
      })
  );
  wrapper.getComponent(SetGrid).vm.$emit("card", right, 1);
  expect(store.explorer.interactionBlocked).toBe(true);
  wrapper.getComponent(QuizOutputLine).vm.$emit("next");
  await flushPromises();
  expect(store.explorer.page).toBe(0);
  complete();
  await flushPromises();
  expect(store.explorer.interactionBlocked).toBe(true);
  wrapper.getComponent(QuizOutputLine).vm.$emit("next");
  wrapper.getComponent(QuizOutputLine).vm.$emit("next");
  await flushPromises();
  expect(store.explorer.page).toBe(1);
  expect(wrapper.getComponent(QuizOutputLine).props("page")).toBe(1);
  expect(store.explorer.interactionBlocked).toBe(false);
  wrapper.getComponent(QuizOutputLine).vm.$emit("dialog", true);
  expect(store.explorer.interactionBlocked).toBe(true);
  wrapper.unmount();
  expect(store.explorer.interactionBlocked).toBe(false);
});
