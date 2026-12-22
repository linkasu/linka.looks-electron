import { Card, CardType, type SetPage } from "@/common/interfaces/ConfigFile";

export interface QuizState {
  errors: number;
  page: number;
  quizFinished: boolean;
  totalPages: number;
  waitingForNext: boolean;
  foundAnswerIds?: string[];
  requiredAnswerIds?: string[];
}

export interface QuizResult extends QuizState {
  feedbackText?: string;
  ignored: boolean;
}

export interface SequenceAttempt {
  cards: Card[];
  requiredAnswerIds: string[];
}

function shuffleCards(cards: Card[], random: () => number): Card[] {
  const shuffled = [...cards];
  for (let index = shuffled.length - 1; index > 0; index--) {
    const other = Math.floor(random() * (index + 1));
    [shuffled[index], shuffled[other]] = [shuffled[other], shuffled[index]];
  }
  return shuffled;
}

export interface CategoryAttempt {
  headers: Card[];
  items: Card[];
}

export interface CategoryState extends QuizState {
  selectedCardId: string | null;
}

export interface CategoryResult extends CategoryState {
  ignored: boolean;
  correct?: boolean;
  feedbackText?: string;
}

export function createCategoryAttempt(
  page: SetPage,
  random: () => number = Math.random
): CategoryAttempt | null {
  if (page.mode !== "categories") return null;
  const headers = new Map<string, Card>();
  const items: Card[] = [];
  const ids = new Set<string>();
  for (const card of page.cards) {
    if (card.cardType !== CardType.AudioCard) continue;
    if (
      !card.id ||
      ids.has(card.id) ||
      typeof card.categoryId !== "string" ||
      !card.categoryId.trim()
    ) {
      return null;
    }
    ids.add(card.id);
    if (card.categoryHeader === true) {
      if (headers.has(card.categoryId)) return null;
      headers.set(card.categoryId, card);
    } else {
      items.push(card);
    }
  }
  const usedGroups = new Set(items.map((card) => card.categoryId));
  if (
    !items.length ||
    usedGroups.size !== headers.size ||
    items.some((card) => !headers.has(card.categoryId!))
  ) {
    return null;
  }
  return { headers: [...headers.values()], items: shuffleCards(items, random) };
}

export function getCategoryPortion(cards: Card[], page: number, capacity = 9) {
  const size = Math.min(9, Math.max(1, Math.floor(capacity) || 9));
  const totalPages = Math.max(1, Math.ceil(cards.length / size));
  const current = Math.max(0, Math.min(totalPages - 1, Math.floor(page) || 0));
  return { cards: cards.slice(current * size, (current + 1) * size), page: current, totalPages };
}

export function handleCategoryCard(
  card: Card,
  state: CategoryState,
  attempt: CategoryAttempt,
  quizAutoNext?: boolean
): CategoryResult {
  const found = state.foundAnswerIds ?? [];
  if (
    state.waitingForNext ||
    state.quizFinished ||
    card.cardType !== CardType.AudioCard ||
    found.includes(card.id)
  ) {
    return { ...state, ignored: true };
  }
  const item = attempt.items.find((item) => item.id === card.id);
  if (item) {
    return card.id === state.selectedCardId
      ? { ...state, ignored: true }
      : { ...state, selectedCardId: item.id, ignored: false };
  }
  const header = attempt.headers.find((header) => header.id === card.id);
  const selected = attempt.items.find((item) => item.id === state.selectedCardId);
  if (!header || !selected) return { ...state, ignored: true };
  const correct = header.categoryId === selected.categoryId;
  const foundAnswerIds = correct ? [...found, selected.id] : found;
  const next = {
    ...state,
    errors: state.errors + (correct ? 0 : 1),
    selectedCardId: null,
    foundAnswerIds
  };
  const complete = correct && foundAnswerIds.length === attempt.items.length;
  return {
    ...(complete
      ? quizAutoNext
        ? advanceQuizPage(next)
        : { ...next, waitingForNext: true }
      : next),
    selectedCardId: null,
    correct,
    feedbackText: correct ? "Правильно" : "Неправильно",
    ignored: false
  };
}

export function createSequenceAttempt(
  page: SetPage,
  random: () => number = Math.random
): SequenceAttempt | null {
  const playable = page.cards.filter((card) => card.cardType === CardType.AudioCard);
  if (
    page.mode !== "sequence" ||
    page.cards.length > page.rows * page.columns ||
    playable.length < 2 ||
    playable.length > 24 ||
    new Set(playable.map((card) => card.id)).size !== playable.length ||
    new Set(playable.map((card) => card.sequenceOrder)).size !== playable.length ||
    playable.some(
      (card) =>
        !card.id || !Number.isSafeInteger(card.sequenceOrder) || (card.sequenceOrder ?? 0) <= 0
    )
  ) {
    return null;
  }
  const requiredAnswerIds = [...playable]
    .sort((a, b) => a.sequenceOrder! - b.sequenceOrder!)
    .map((card) => card.id);
  const shuffled = shuffleCards(playable, random);
  if (shuffled.every((card, index) => card.id === requiredAnswerIds[index])) {
    [shuffled[0], shuffled[1]] = [shuffled[1], shuffled[0]];
  }
  let index = 0;
  return {
    cards: page.cards.map((card) =>
      card.cardType === CardType.AudioCard ? shuffled[index++] : card
    ),
    requiredAnswerIds
  };
}

export function handleSequenceCard(
  card: Card,
  state: QuizState,
  quizAutoNext?: boolean
): QuizResult {
  const required = state.requiredAnswerIds;
  const found = state.foundAnswerIds ?? [];
  if (
    state.quizFinished ||
    !required ||
    required.length < 2 ||
    card.cardType !== CardType.AudioCard ||
    !required.includes(card.id) ||
    found.includes(card.id)
  ) {
    return { ...state, ignored: true };
  }
  return handleQuizCard(
    { ...card, answer: card.id === required[found.length] ? true : undefined },
    state,
    quizAutoNext
  );
}

export interface MatchState {
  cards: Card[];
  columns: number;
  topColumns?: number;
  bottomColumns?: number;
  matchErrors: number;
  matchedCardIds: string[];
  page: number;
  selectedCardId: string | null;
  solvedPairIds?: string[];
  totalPages: number;
}

export interface MatchResult {
  advancePageAfterSolved: boolean;
  feedbackText?: string;
  ignored: boolean;
  matchErrors: number;
  matchMessage: string;
  matchedCardIds: string[];
  selectedCardId: string | null;
  shouldPlayCard: boolean;
  solvedPairIds: string[];
}

const DEFAULT_MATCH_MESSAGE =
  "Соотнесите каждый элемент верхней строки со всеми подходящими элементами нижней строки";

export function shouldAddCardToStandardOutput(card: Card, withoutSpace?: boolean): boolean {
  return (
    (!!withoutSpace && [CardType.AudioCard, CardType.SpaceCard].includes(card.cardType)) ||
    (!withoutSpace && card.cardType === CardType.AudioCard)
  );
}

export function advanceQuizPage(state: QuizState): QuizState {
  if (state.page < state.totalPages - 1) {
    return {
      ...state,
      page: state.page + 1,
      waitingForNext: false
    };
  }

  return {
    ...state,
    quizFinished: true,
    waitingForNext: false
  };
}

export function handleQuizCard(card: Card, state: QuizState, quizAutoNext?: boolean): QuizResult {
  if (state.waitingForNext) {
    return {
      ...state,
      ignored: true
    };
  }

  let answered = state;
  if (card.answer && state.requiredAnswerIds) {
    const found = state.foundAnswerIds ?? [];
    if (found.includes(card.id)) {
      return {
        ...state,
        ignored: true
      };
    }
    const foundAnswerIds = [...found, card.id];
    answered = { ...state, foundAnswerIds };
    if (state.requiredAnswerIds.some((id) => !foundAnswerIds.includes(id))) {
      return {
        ...answered,
        feedbackText: "Правильный ответ",
        ignored: false
      };
    }
  }

  if (card.answer) {
    const next = quizAutoNext ? advanceQuizPage(answered) : { ...answered, waitingForNext: true };
    return {
      ...next,
      feedbackText: "Правильный ответ",
      ignored: false
    };
  }

  const next = {
    ...state,
    errors: state.errors + 1
  };
  return {
    ...(quizAutoNext && !state.requiredAnswerIds ? advanceQuizPage(next) : next),
    feedbackText: "Неправильный ответ",
    ignored: false
  };
}

export function getRequiredQuizAnswerIds(page: SetPage): string[] | undefined {
  if (page.mode !== "quiz" || !page.requireAllAnswers) return undefined;
  return page.cards
    .filter((card) => card.answer && card.cardType === CardType.AudioCard)
    .map((card) => card.id);
}

export function getTotalMatchPairs(
  cards: Card[],
  topColumns?: number,
  bottomColumns = topColumns
): number {
  if (
    topColumns !== undefined &&
    bottomColumns !== undefined &&
    cards.length > topColumns + bottomColumns
  )
    return 0;
  const groups = getMatchGroups(cards);
  return [...groups.values()]
    .filter((group) => isValidMatchGroup(group, cards, topColumns))
    .reduce((total, group) => {
      if (topColumns === undefined) return total + 1;
      const top = group.filter((card) => getRow(card, cards, topColumns) === 0).length;
      const bottom = group.length - top;
      return total + top * bottom;
    }, 0);
}

export function getSolvedMatchPairs(matchedCardIds: string[]): number {
  return matchedCardIds.length / 2;
}

export function getSolvedMatchPairCount(solvedPairIds: string[]): number {
  return solvedPairIds.length;
}

export function getCompletedMatchCardIds(
  cards: Card[],
  topColumns: number,
  bottomColumns: number,
  solvedPairIds: string[]
): string[] {
  if (cards.length > topColumns + bottomColumns) return [];
  const solved = new Set(solvedPairIds);
  const completed: string[] = [];

  for (const card of cards) {
    if (card.cardType !== CardType.AudioCard || !card.matchId) continue;
    const group = cards.filter(
      (item) => item.cardType === CardType.AudioCard && item.matchId === card.matchId
    );
    const row = getRow(card, cards, topColumns);
    const opposite = group.filter((item) => getRow(item, cards, topColumns) !== row);
    if (opposite.length && opposite.every((item) => solved.has(getPairId(card.id, item.id)))) {
      completed.push(card.id);
    }
  }

  return completed;
}

export function isPlayableMatchPage(
  cards: Card[],
  topColumns: number,
  bottomColumns: number
): boolean {
  if (cards.length > topColumns + bottomColumns) return false;
  return (
    [...getMatchGroups(cards).values()].every((group) =>
      isValidMatchGroup(group, cards, topColumns)
    ) &&
    cards.every(
      (card) =>
        card.cardType !== CardType.AudioCard ||
        (card.matchId &&
          isValidMatchGroup(
            cards.filter(
              (item) => item.cardType === CardType.AudioCard && item.matchId === card.matchId
            ),
            cards,
            topColumns
          ))
    )
  );
}

export function handleMatchCard(card: Card, index: number, state: MatchState): MatchResult {
  const topColumns = state.topColumns ?? state.columns;
  const bottomColumns = state.bottomColumns ?? state.columns;
  const usingLegacyMatchedIds = state.solvedPairIds === undefined;
  const solvedPairIds =
    state.solvedPairIds ?? getLegacySolvedPairIds(state.cards, state.matchedCardIds);
  const matchedCardIds = usingLegacyMatchedIds
    ? state.matchedCardIds
    : getCompletedMatchCardIds(state.cards, topColumns, bottomColumns, solvedPairIds);

  if (card.cardType !== CardType.AudioCard || matchedCardIds.includes(card.id)) {
    return ignoredMatchResult(state, matchedCardIds, solvedPairIds);
  }

  const row = index < topColumns ? 0 : 1;
  const previous = state.cards.find((item) => item.id === state.selectedCardId);

  if (!state.selectedCardId) {
    return {
      advancePageAfterSolved: false,
      ignored: false,
      matchErrors: state.matchErrors,
      matchMessage: "Выберите карточку из другой строки",
      matchedCardIds,
      selectedCardId: card.id,
      shouldPlayCard: true,
      solvedPairIds
    };
  }

  if (state.selectedCardId === card.id) {
    return {
      advancePageAfterSolved: false,
      ignored: false,
      matchErrors: state.matchErrors,
      matchMessage: DEFAULT_MATCH_MESSAGE,
      matchedCardIds,
      selectedCardId: null,
      shouldPlayCard: true,
      solvedPairIds
    };
  }

  const previousIndex = state.cards.findIndex((item) => item.id === state.selectedCardId);
  const previousRow = previousIndex < topColumns ? 0 : 1;
  if (!previous || previousRow === row) {
    return {
      advancePageAfterSolved: false,
      ignored: false,
      matchErrors: state.matchErrors,
      matchMessage: "Выберите карточку из другой строки",
      matchedCardIds,
      selectedCardId: card.id,
      shouldPlayCard: true,
      solvedPairIds
    };
  }

  const matchGroup = state.cards.filter(
    (item) => item.cardType === CardType.AudioCard && item.matchId === card.matchId
  );
  if (
    previous.matchId &&
    card.matchId &&
    previous.matchId === card.matchId &&
    isValidMatchGroup(matchGroup, state.cards, topColumns)
  ) {
    const pairId = getPairId(previous.id, card.id);
    if (solvedPairIds.includes(pairId)) {
      return {
        advancePageAfterSolved: false,
        ignored: true,
        matchErrors: state.matchErrors,
        matchMessage: DEFAULT_MATCH_MESSAGE,
        matchedCardIds,
        selectedCardId: null,
        shouldPlayCard: false,
        solvedPairIds
      };
    }

    const nextSolvedPairIds = [...solvedPairIds, pairId];
    const nextMatchedCardIds = usingLegacyMatchedIds
      ? [...new Set([...state.matchedCardIds, previous.id, card.id])]
      : getCompletedMatchCardIds(state.cards, topColumns, bottomColumns, nextSolvedPairIds);
    const totalPairs = getTotalMatchPairs(state.cards, topColumns, bottomColumns);
    const allPairsSolved = nextSolvedPairIds.length >= totalPairs;
    return {
      advancePageAfterSolved: allPairsSolved && state.page < state.totalPages - 1,
      feedbackText: "Правильно",
      ignored: false,
      matchErrors: state.matchErrors,
      matchMessage: allPairsSolved ? "Все связи найдены" : "Верно",
      matchedCardIds: nextMatchedCardIds,
      selectedCardId: null,
      shouldPlayCard: true,
      solvedPairIds: nextSolvedPairIds
    };
  }

  return {
    advancePageAfterSolved: false,
    feedbackText: "Неправильно",
    ignored: false,
    matchErrors: state.matchErrors + 1,
    matchMessage: "Неверная пара",
    matchedCardIds,
    selectedCardId: state.selectedCardId,
    shouldPlayCard: true,
    solvedPairIds
  };
}

function getMatchGroups(cards: Card[]): Map<string, Card[]> {
  const groups = new Map<string, Card[]>();
  for (const card of cards) {
    if (card.cardType !== CardType.AudioCard || !card.matchId) continue;
    const group = groups.get(card.matchId) ?? [];
    group.push(card);
    groups.set(card.matchId, group);
  }
  return groups;
}

function isValidMatchGroup(group: Card[], cards: Card[], topColumns?: number): boolean {
  if (topColumns === undefined) return group.length === 2;
  if (!group.length) return false;
  const rows = group.map((card) => getRow(card, cards, topColumns));
  return rows.includes(0) && rows.includes(1);
}

function getRow(card: Card, cards: Card[], topColumns: number): 0 | 1 {
  return cards.findIndex((item) => item.id === card.id) < topColumns ? 0 : 1;
}

function getPairId(firstId: string, secondId: string): string {
  return [firstId, secondId].sort().join("::");
}

function getLegacySolvedPairIds(cards: Card[], matchedCardIds: string[]): string[] {
  const matched = new Set(matchedCardIds);
  return [...getMatchGroups(cards).values()]
    .filter((group) => group.length === 2 && group.every((card) => matched.has(card.id)))
    .map((group) => getPairId(group[0].id, group[1].id));
}

function ignoredMatchResult(
  state: MatchState,
  matchedCardIds: string[],
  solvedPairIds: string[]
): MatchResult {
  return {
    advancePageAfterSolved: false,
    ignored: true,
    matchErrors: state.matchErrors,
    matchMessage: DEFAULT_MATCH_MESSAGE,
    matchedCardIds,
    selectedCardId: state.selectedCardId,
    shouldPlayCard: false,
    solvedPairIds
  };
}
