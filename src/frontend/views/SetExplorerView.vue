<template>
  <v-layout
    v-if="filename && config"
    full-height
    class="root"
    :class="{
      root_settings: isSettingsOpened,
      root_bottom: showStandardOutput && store.ui.outputPosition === 'bottom',
      root_hide: !showStandardOutput && !isAnswerTask && !isMatch && !isSettingsOpened
    }"
  >
    <layout-settings-panel />
    <output-line
      v-if="showStandardOutput"
      :cards="cards"
      :file="filename"
      :config="config"
      @value="(newCards: Card[]) => (cards = newCards)"
    />

    <quiz-output-line
      v-if="isAnswerTask && isValidAnswerTask && !isSettingsOpened"
      :config="config"
      :page="quizFinished ? totalPages : page"
      :errors="answerErrors"
      :waiting-for-next="waitingForNext"
      :feedback="quizFeedback"
      :busy="interactionBusy"
      @restart="restartQuiz"
      @next="advanceQuiz"
      @dialog="quizDialogOpen = $event"
    />

    <match-output-line
      v-if="isMatch && isValidMatch && !isSettingsOpened"
      :errors="matchErrors"
      :message="matchMessage"
      :solved-pairs="solvedPairs"
      :total-pairs="totalPairs"
    />

    <category-grid
      v-if="isCategories && categoryAttempt"
      :attempt="categoryAttempt"
      :file="filename"
      :columns="currentPage.columns"
      :rows="currentPage.rows"
      :placed-item-ids="foundAnswerIds"
      :selected-card-id="selectedCardId"
      :interaction-blocked="interactionBlocked"
      :navigation-blocked="interactionBusy || quizDialogOpen || isSettingsOpened"
      @card="(card: Card) => addCard(card, 0)"
    />
    <set-grid
      v-else-if="!isCategories && (!isMatch || isValidMatch) && isValidAnswerTask"
      :config="config"
      :file="filename"
      :page="page"
      :matched-card-ids="isAnswerTask ? foundAnswerIds : matchedCardIds"
      :sequence-cards="sequenceAttempt?.cards"
      :selected-card-id="selectedCardId"
      :interaction-blocked="interactionBlocked"
      :answer-card-id="answerCardId"
      :answer-correct="answerCorrect"
      @update:page="page = $event"
      @card="addCard"
    />
    <div v-else class="set-state" role="alert">
      <v-icon size="48" color="warning">mdi-link-off</v-icon>
      <template v-if="isCategories">
        <h2>Распределение недоступно</h2>
        <p>
          У каждой категории должен быть один заголовок и хотя бы один предмет. Проверьте непустые
          ссылки на категории и отсутствие дубликатов карточек.
        </p>
      </template>
      <template v-else-if="isSequence">
        <h2>Последовательность недоступна</h2>
        <p>
          Нужны от 2 до 24 карточек, помещающихся в сетку, с уникальным положительным целым порядком
          для каждой. Помощник может проверить задание в редакторе.
        </p>
      </template>
      <template v-else>
        <h2>В этом задании пока нет доступных пар</h2>
        <p>Помощник может проверить связи между карточками в редакторе.</p>
      </template>
    </div>
  </v-layout>
  <div v-else class="set-state" :role="loadError ? 'alert' : 'status'">
    <template v-if="loadError">
      <v-icon size="48" color="warning">mdi-file-alert-outline</v-icon>
      <h2>Не удалось открыть набор</h2>
      <p>Проверьте, доступен ли файл, и попробуйте снова.</p>
      <eye-button
        color="accent"
        class="state-action"
        @click="loadSet(route.params.path.toString())"
      >
        Попробовать снова
      </eye-button>
    </template>
    <template v-else>
      <v-progress-circular indeterminate color="primary" aria-label="Загрузка набора" />
      <p>Открываем набор…</p>
    </template>
  </div>
</template>

<script lang="ts" setup>
import type { Ref } from "vue";
import { computed, ref, watch, onUnmounted } from "vue";
import { useLooksStore } from "@/frontend/store";
import { useRoute } from "vue-router";
import OutputLine from "@/frontend/components/OutputLine.vue";
import QuizOutputLine from "@/frontend/components/QuizOutputLine.vue";
import MatchOutputLine from "@/frontend/components/MatchOutputLine.vue";
import SetGrid from "@/frontend/components/SetGrid.vue";
import CategoryGrid from "@/frontend/components/CategoryGrid.vue";
import { normalizePage, type Card } from "@/common/interfaces/ConfigFile";
import { TTS } from "@/frontend/utils/TTS";
import EyeButton from "@/frontend/components/EyeButton.vue";
import { Telemetry } from "@/frontend/utils/Telemetry";
import LayoutSettingsPanel from "../components/LayoutSettingsPanel.vue";
import {
  advanceQuizPage,
  createCategoryAttempt,
  createSequenceAttempt,
  getRequiredQuizAnswerIds,
  getSolvedMatchPairCount,
  getTotalMatchPairs,
  isPlayableMatchPage,
  handleMatchCard,
  handleQuizCard,
  handleCategoryCard,
  handleSequenceCard,
  type SequenceAttempt,
  type CategoryAttempt,
  shouldAddCardToStandardOutput
} from "@/frontend/utils/setGameLogic";

const store = useLooksStore();
const route = useRoute();

const filename: Ref<string | null> = ref(null);
const cards: Ref<Card[]> = ref([]);
const quizErrors = ref(0);
const sequenceErrors = ref(0);
const categoryErrors = ref(0);
const waitingForNext = ref(false);
const quizFinished = ref(false);
const quizDialogOpen = ref(false);
const quizFeedback = ref("");
const answerCardId = ref<string | null>(null);
const answerCorrect = ref(false);
const foundAnswerIds = ref<string[]>([]);
const sequenceAttempt = ref<SequenceAttempt | null>(null);
const categoryAttempt = ref<CategoryAttempt | null>(null);
const interactionBusy = ref(false);
let interactionRevision = 0;
let cardSpeech: Promise<void> | undefined;
let advanceTimer: ReturnType<typeof setTimeout> | undefined;
const loadError = ref(false);
let loadOwner: number | undefined;
const matchErrors = ref(0);
const matchMessage = ref("Найдите все связи между верхней и нижней строками");
const selectedCardId = ref<string | null>(null);
const matchedCardIds = ref<string[]>([]);
const solvedMatchPairIds = ref<string[]>([]);

const isSettingsOpened = computed(() => store.layoutSettings.isOpened);

const config = computed(() => {
  if (isSettingsOpened.value && store.explorer.config) {
    return {
      ...store.explorer.config,
      pages: store.editor.pages
    };
  }
  return store.explorer.config;
});

const totalPages = computed(() => Math.max(1, config.value?.pages?.length ?? 0));

const page = computed({
  get(): number {
    return Math.max(0, Math.min(totalPages.value - 1, store.explorer.page ?? 0));
  },
  set(value: number) {
    const next = Math.max(0, Math.min(totalPages.value - 1, value));
    store.setExplorerPage(next);
  }
});

const currentPage = computed(() => {
  return normalizePage(
    config.value?.pages?.[page.value] ?? {
      mode: "standard",
      columns: 3,
      rows: 3,
      cards: []
    }
  );
});

const interfaceOutputLine = computed(() => store.ui.outputLine);
const isQuiz = computed(() => currentPage.value.mode === "quiz");
const isSequence = computed(() => currentPage.value.mode === "sequence");
const isCategories = computed(() => currentPage.value.mode === "categories");
const isAnswerTask = computed(() => isQuiz.value || isSequence.value || isCategories.value);
const isValidAnswerTask = computed(
  () =>
    (!isSequence.value || !!sequenceAttempt.value) &&
    (!isCategories.value || !!categoryAttempt.value)
);
const answerErrors = computed(() =>
  isCategories.value
    ? categoryErrors.value
    : isSequence.value
      ? sequenceErrors.value
      : quizErrors.value
);
const isMatch = computed(() => currentPage.value.mode === "match");
const matchTopColumns = computed(() => currentPage.value.topColumns ?? currentPage.value.columns);
const matchBottomColumns = computed(
  () => currentPage.value.bottomColumns ?? currentPage.value.columns
);
const isValidMatch = computed(
  () =>
    !isMatch.value ||
    isPlayableMatchPage(currentPage.value.cards, matchTopColumns.value, matchBottomColumns.value)
);
const quizAutoNext = computed(() => config.value?.quizAutoNext);

const showStandardOutput = computed(() => {
  return (
    interfaceOutputLine.value && !isAnswerTask.value && !isMatch.value && !isSettingsOpened.value
  );
});

const interactionBlocked = computed(
  () =>
    interactionBusy.value ||
    (isAnswerTask.value && (quizDialogOpen.value || waitingForNext.value || quizFinished.value)) ||
    !isValidAnswerTask.value
);
watch(interactionBlocked, (blocked) => store.setExplorerBlocked(blocked), {
  immediate: true,
  flush: "sync"
});

const totalPairs = computed(() => {
  return getTotalMatchPairs(
    currentPage.value.cards,
    matchTopColumns.value,
    matchBottomColumns.value
  );
});

const solvedPairs = computed(() => getSolvedMatchPairCount(solvedMatchPairIds.value));

watch(
  () => {
    const source = store.explorer.config?.pages?.[page.value];
    // Layout previews and an unchanged settings save are not a new task attempt.
    return source?.mode === "sequence" || source?.mode === "categories"
      ? JSON.stringify([page.value, source])
      : currentPage.value;
  },
  resetInteractivePageState,
  { flush: "sync" }
);
watch(
  () => route.params.path,
  async (value) => {
    if (!value) {
      if (loadOwner !== undefined) store.invalidateSetLoad(loadOwner);
      loadOwner = undefined;
      filename.value = null;
      return;
    }
    await loadSet(value.toString());
  },
  { immediate: true }
);

function resetInteractivePageState() {
  interactionRevision++;
  clearTimeout(advanceTimer);
  interactionBusy.value = false;
  quizFeedback.value = "";
  answerCardId.value = null;
  foundAnswerIds.value = [];
  sequenceErrors.value = 0;
  categoryErrors.value = 0;
  const source = store.explorer.config?.pages?.[page.value];
  sequenceAttempt.value =
    source?.mode === "sequence" ? createSequenceAttempt(normalizePage(source)) : null;
  categoryAttempt.value =
    source?.mode === "categories" ? createCategoryAttempt(normalizePage(source)) : null;
  waitingForNext.value = false;
  quizFinished.value = false;
  selectedCardId.value = null;
  matchedCardIds.value = [];
  solvedMatchPairIds.value = [];
  matchErrors.value = 0;
  matchMessage.value = "Найдите все связи между верхней и нижней строками";
}

onUnmounted(() => {
  store.setExplorerBlocked(false);
  if (loadOwner !== undefined) store.invalidateSetLoad(loadOwner);
  loadOwner = undefined;
  interactionRevision++;
  clearTimeout(advanceTimer);
  // Other screens have no control to stop speech started here.
  TTS.instance.stop();
});

function restartQuiz() {
  if (page.value === 0) resetInteractivePageState();
  else page.value = 0;
  quizErrors.value = 0;
}

async function loadSet(nextFilename: string) {
  const owner = store.invalidateSetLoad();
  loadOwner = owner;
  TTS.instance.stop();
  cardSpeech = undefined;
  filename.value = null;
  loadError.value = false;
  store.$patch({ explorer: { config: undefined } });
  cards.value = [];
  quizErrors.value = 0;
  resetInteractivePageState();
  try {
    const opened = await store.loadExplorer({
      file: nextFilename,
      owner,
      withEditor: true
    });
    if (owner !== store.setLoadRevision || owner !== loadOwner) return;
    if (opened === false || !store.explorer.config) {
      loadError.value = true;
      return;
    }
    filename.value = nextFilename;
    Telemetry.product("openSet");
  } catch {
    if (owner !== store.setLoadRevision || owner !== loadOwner) return;
    store.$patch({ explorer: { config: undefined } });
    loadError.value = true;
  }
}

function advancePage() {
  const result = advanceQuizPage({
    errors: answerErrors.value,
    page: page.value,
    quizFinished: quizFinished.value,
    totalPages: totalPages.value,
    waitingForNext: waitingForNext.value
  });
  page.value = result.page;
  waitingForNext.value = result.waitingForNext;
  quizFinished.value = result.quizFinished;
}

function advanceQuiz() {
  if (interactionBusy.value || quizDialogOpen.value || !waitingForNext.value || quizFinished.value)
    return;
  advancePage();
}

async function addCard(card: Card, index: number) {
  if (
    interactionBlocked.value ||
    ((isSequence.value || isCategories.value) && isSettingsOpened.value)
  ) {
    return;
  }
  Telemetry.product("cardClick");
  if (isCategories.value) {
    await onCategoryCard(card);
    return;
  }
  if (isAnswerTask.value) {
    await onQuizCard(card);
    return;
  }
  if (isMatch.value) {
    await onMatchCard(card, index);
    return;
  }
  if (showStandardOutput.value) {
    if (shouldAddCardToStandardOutput(card, config.value?.withoutSpace)) {
      cards.value.push(card);
    }
  } else if (filename.value) {
    await speakCard(filename.value, card);
  }
}

// Clicks are ignored instead of disabling the cards: re-enabled buttons restart dwell,
// and a gaze resting on the card would repeat its phrase forever.
async function speakCard(file: string, card: Card) {
  if (cardSpeech) return;
  const speech = TTS.instance.playCards(file, [card], true, "direct");
  cardSpeech = speech;
  try {
    await speech;
  } catch (error) {
    console.error(error);
  } finally {
    if (cardSpeech === speech) cardSpeech = undefined;
  }
}

async function onQuizCard(card: Card) {
  const handleAnswer = isSequence.value ? handleSequenceCard : handleQuizCard;
  const result = handleAnswer(
    card,
    {
      errors: isSequence.value ? sequenceErrors.value : quizErrors.value,
      page: page.value,
      quizFinished: quizFinished.value,
      totalPages: totalPages.value,
      waitingForNext: waitingForNext.value,
      foundAnswerIds: foundAnswerIds.value,
      requiredAnswerIds: isSequence.value
        ? sequenceAttempt.value?.requiredAnswerIds
        : getRequiredQuizAnswerIds(currentPage.value)
    },
    quizAutoNext.value
  );
  if (result.ignored) return;
  const revision = interactionRevision;
  interactionBusy.value = true;
  answerCardId.value = card.id;
  answerCorrect.value = isSequence.value
    ? !!result.foundAnswerIds?.includes(card.id)
    : !!card.answer;
  const answerPending = answerCorrect.value && !result.waitingForNext && result.page === page.value;
  foundAnswerIds.value = result.foundAnswerIds ?? [];
  quizFeedback.value = answerCorrect.value
    ? answerPending && !result.quizFinished
      ? isSequence.value
        ? "Верно. Выберите следующий шаг"
        : "Верно. Найдите остальные правильные ответы"
      : "Верно. Можно продолжить"
    : result.page !== page.value || result.quizFinished
      ? "Неверный ответ. Переходим дальше"
      : "Попробуйте ещё раз";
  if (isSequence.value) sequenceErrors.value = result.errors;
  else quizErrors.value = result.errors;
  waitingForNext.value = result.waitingForNext;
  try {
    if (result.feedbackText) await TTS.instance.forcePlayText(result.feedbackText);
  } catch {
    if (revision === interactionRevision) quizFeedback.value += ". Озвучка недоступна";
  } finally {
    if (revision === interactionRevision) {
      page.value = result.page;
      quizFinished.value = result.quizFinished;
      interactionBusy.value = false;
    }
  }
}

async function onCategoryCard(card: Card) {
  const attempt = categoryAttempt.value;
  if (!attempt || !filename.value) return;
  const result = handleCategoryCard(
    card,
    {
      errors: categoryErrors.value,
      page: page.value,
      totalPages: totalPages.value,
      quizFinished: quizFinished.value,
      waitingForNext: waitingForNext.value,
      foundAnswerIds: foundAnswerIds.value,
      selectedCardId: selectedCardId.value
    },
    attempt,
    quizAutoNext.value
  );
  if (result.ignored) return;
  const revision = interactionRevision;
  interactionBusy.value = true;
  categoryErrors.value = result.errors;
  selectedCardId.value = result.selectedCardId;
  foundAnswerIds.value = result.foundAnswerIds ?? [];
  waitingForNext.value = result.waitingForNext;
  quizFeedback.value =
    result.correct === undefined
      ? "Выберите категорию"
      : result.correct
        ? foundAnswerIds.value.length === attempt.items.length
          ? "Все предметы распределены. Можно продолжить"
          : "Верно. Выберите следующий предмет"
        : "Неверная категория. Выберите предмет ещё раз";
  try {
    await TTS.instance.playCards(filename.value, [card], true);
    if (revision !== interactionRevision) return;
    if (result.feedbackText) await TTS.instance.forcePlayText(result.feedbackText);
  } catch {
    if (revision === interactionRevision) quizFeedback.value += ". Озвучка недоступна";
  } finally {
    if (revision === interactionRevision) {
      page.value = result.page;
      quizFinished.value = result.quizFinished;
      interactionBusy.value = false;
    }
  }
}

async function onMatchCard(card: Card, index: number) {
  if (!filename.value) return;
  const result = handleMatchCard(card, index, {
    cards: currentPage.value.cards,
    columns: matchTopColumns.value,
    bottomColumns: matchBottomColumns.value,
    matchErrors: matchErrors.value,
    matchedCardIds: matchedCardIds.value,
    page: page.value,
    selectedCardId: selectedCardId.value,
    solvedPairIds: solvedMatchPairIds.value,
    totalPages: totalPages.value
  });
  if (result.ignored) return;
  const revision = interactionRevision;
  interactionBusy.value = true;
  selectedCardId.value = result.selectedCardId;
  matchedCardIds.value = result.matchedCardIds;
  solvedMatchPairIds.value = result.solvedPairIds;
  matchErrors.value = result.matchErrors;
  matchMessage.value = result.matchMessage;

  try {
    if (result.shouldPlayCard) await TTS.instance.playCards(filename.value, [card], true);
    if (revision !== interactionRevision) return;
    if (result.feedbackText) await TTS.instance.forcePlayText(result.feedbackText);
  } catch {
    if (revision === interactionRevision) matchMessage.value += ". Озвучка недоступна";
  } finally {
    if (revision === interactionRevision) {
      interactionBusy.value = false;
      if (result.advancePageAfterSolved) {
        advanceTimer = setTimeout(() => {
          if (revision === interactionRevision) page.value++;
        }, 700);
      }
    }
  }
}
</script>
<style scoped>
.root {
  display: grid;
  grid-template-rows: auto minmax(0, 1fr);
  height: 100%;
  min-height: 0;
}
.root_settings {
  grid-template-rows: auto minmax(0, 1fr);
}
.root_bottom {
  grid-template-rows: minmax(0, 1fr) auto;
}
.root_bottom > .output-line {
  order: 1;
}
.root_hide {
  grid-template-rows: minmax(0, 1fr);
}
.root > div {
  width: 100%;
}
.set-state {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 16px;
  min-height: 0;
  height: 100%;
  padding: 24px;
  text-align: center;
  color: var(--linka-text);
}
.state-action {
  width: min(100%, 320px);
  height: 96px;
  font-size: 20px;
}
</style>
