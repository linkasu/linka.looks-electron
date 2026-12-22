import chai from "chai";
import { Card, CardType, normalizePage } from "@/common/interfaces/ConfigFile";
import {
  advanceQuizPage,
  createCategoryAttempt,
  createSequenceAttempt,
  getCategoryPortion,
  getRequiredQuizAnswerIds,
  getSolvedMatchPairCount,
  getSolvedMatchPairs,
  getTotalMatchPairs,
  handleMatchCard,
  handleQuizCard,
  handleCategoryCard,
  handleSequenceCard,
  shouldAddCardToStandardOutput
} from "@/frontend/utils/setGameLogic";

const expect = chai.expect;

describe("setGameLogic", () => {
  const categoryCards: Card[] = [
    { id: "forest", cardType: CardType.AudioCard, categoryId: "forest", categoryHeader: true },
    { id: "farm", cardType: CardType.AudioCard, categoryId: "farm", categoryHeader: true },
    { id: "bear", cardType: CardType.AudioCard, categoryId: "forest" },
    { id: "cow", cardType: CardType.AudioCard, categoryId: "farm" }
  ];

  for (const quizAutoNext of [true, false]) {
    for (const totalPages of [1, 2]) {
      it(`places category items without losing progress on a wrong header (auto=${quizAutoNext}, pages=${totalPages})`, () => {
        const attempt = createCategoryAttempt(
          normalizePage({ mode: "categories", rows: 1, columns: 1, cards: categoryCards })
        )!;
        let state = {
          errors: 0,
          page: 0,
          totalPages,
          quizFinished: false,
          waitingForNext: false,
          selectedCardId: null as string | null,
          foundAnswerIds: [] as string[]
        };
        const choose = (id: string) => {
          const result = handleCategoryCard(
            categoryCards.find((card) => card.id === id)!,
            state,
            attempt,
            quizAutoNext
          );
          state = { ...result, foundAnswerIds: result.foundAnswerIds ?? [] };
          return result;
        };
        expect(choose("forest").errors).to.equal(0);
        choose("bear");
        choose("farm");
        expect(state.errors).to.equal(1);
        expect(state.selectedCardId).to.equal(null);
        expect(state.foundAnswerIds).to.deep.equal([]);
        expect(state.page).to.equal(0);
        choose("bear");
        choose("forest");
        expect(state.foundAnswerIds).to.deep.equal(["bear"]);
        expect(choose("bear").ignored).to.equal(true);
        choose("cow");
        choose("forest");
        expect(state.foundAnswerIds).to.deep.equal(["bear"]);
        expect(state.errors).to.equal(2);
        expect(state.selectedCardId).to.equal(null);
        choose("cow");
        choose("farm");
        expect(state.foundAnswerIds).to.deep.equal(["bear", "cow"]);
        expect(state.page).to.equal(quizAutoNext && totalPages === 2 ? 1 : 0);
        expect(state.quizFinished).to.equal(quizAutoNext && totalPages === 1);
        expect(state.waitingForNext).to.equal(!quizAutoNext);
        expect(choose("cow").ignored).to.equal(true);
      });
    }
  }

  it("blocks malformed category groups instead of accepting an empty solution", () => {
    for (const cards of [
      [],
      [categoryCards[0]],
      [categoryCards[2]],
      [categoryCards[0], { ...categoryCards[2], categoryId: "" }],
      [categoryCards[0], { ...categoryCards[2], categoryId: "  " }],
      [categoryCards[0], { ...categoryCards[2], categoryId: undefined }],
      [categoryCards[0], { ...categoryCards[2], categoryId: "unknown" }],
      [...categoryCards, { ...categoryCards[0], id: "duplicate-header" }],
      [...categoryCards, { ...categoryCards[2], categoryId: "farm" }]
    ]) {
      expect(
        createCategoryAttempt(normalizePage({ mode: "categories", rows: 1, columns: 1, cards }))
      ).to.equal(null);
    }
    const attempt = createCategoryAttempt(
      normalizePage({
        mode: "categories",
        rows: 1,
        columns: 1,
        cards: [
          categoryCards[0],
          categoryCards[2],
          { id: "space", cardType: CardType.SpaceCard },
          { id: "empty", cardType: CardType.EmptyCard },
          { id: "padding", cardType: CardType.NewCard }
        ]
      })
    );
    expect(attempt?.headers.map((card) => card.id)).to.deep.equal(["forest"]);
    expect(attempt?.items.map((card) => card.id)).to.deep.equal(["bear"]);
  });

  it("keeps all 100 by 100 category items while paging at most nine cards", () => {
    const cards: Card[] = Array.from({ length: 100 }, (_, category) => [
      {
        id: `header-${category}`,
        cardType: CardType.AudioCard,
        categoryId: String(category),
        categoryHeader: true as const
      },
      ...Array.from({ length: 100 }, (_, item) => ({
        id: `${category}-${item}`,
        cardType: CardType.AudioCard,
        categoryId: String(category)
      }))
    ]).flat();
    const original = cards.map((card) => card.id);
    const attempt = createCategoryAttempt(
      normalizePage({ mode: "categories", rows: 3, columns: 3, cards }),
      () => 0
    )!;
    expect(attempt.headers).to.have.length(100);
    expect(attempt.items).to.have.length(10000);
    const visited: string[] = [];
    for (let page = 0; page < getCategoryPortion(attempt.items, 0).totalPages; page++) {
      const portion = getCategoryPortion(attempt.items, page);
      expect(portion.cards.length).to.be.at.most(9);
      visited.push(...portion.cards.map((card) => card.id));
    }
    expect(new Set(visited).size).to.equal(10000);
    expect(visited).to.include("99-99");
    expect(getCategoryPortion(attempt.headers, 1000).cards).to.have.length(1);
    expect(getCategoryPortion(attempt.items, -1, 100).cards).to.have.length(9);
    expect(getCategoryPortion(attempt.items, 1, 1).cards).to.have.length(1);
    expect(cards.map((card) => card.id)).to.deep.equal(original);
  });

  it("shuffles a sequence away from the solution even when random produces sorted order", () => {
    const cards = [3, 1, 2].map((sequenceOrder) => ({
      id: `step${sequenceOrder}`,
      cardType: CardType.AudioCard,
      sequenceOrder
    }));
    const page = normalizePage({ mode: "sequence", rows: 2, columns: 2, cards });
    const attempt = createSequenceAttempt(page, () => 0);
    expect(attempt?.requiredAnswerIds).to.deep.equal(["step1", "step2", "step3"]);
    expect(attempt?.cards.slice(0, 3).map((card) => card.id)).to.deep.equal([
      "step2",
      "step1",
      "step3"
    ]);
    expect(attempt?.cards[3].cardType).to.equal(CardType.NewCard);
    expect(cards.map((card) => card.id)).to.deep.equal(["step3", "step1", "step2"]);
  });

  it("rejects invalid sequence metadata and sizes instead of accepting an empty solution", () => {
    for (const orders of [
      [],
      [1],
      [1, undefined],
      [1, 1],
      [0, 2],
      [-1, 2],
      [1.5, 2],
      [NaN, 2],
      [Infinity, 2],
      Array.from({ length: 25 }, (_, index) => index + 1)
    ]) {
      const page = normalizePage({
        mode: "sequence",
        rows: 5,
        columns: 5,
        cards: orders.map((sequenceOrder, index) => ({
          id: String(index),
          cardType: CardType.AudioCard,
          sequenceOrder
        }))
      });
      expect(createSequenceAttempt(page), JSON.stringify(orders)).to.equal(null);
    }
    for (const size of [2, 24]) {
      const page = normalizePage({
        mode: "sequence",
        rows: 5,
        columns: 5,
        cards: Array.from({ length: size }, (_, index) => ({
          id: String(index),
          cardType: CardType.AudioCard,
          sequenceOrder: (index + 1) * 10
        }))
      });
      expect(createSequenceAttempt(page)?.requiredAnswerIds).to.have.length(size);
      expect(createSequenceAttempt({ ...page, rows: 1, columns: 1 })).to.equal(null);
      expect(
        createSequenceAttempt({
          ...page,
          cards: page.cards.map((card) => ({ ...card, id: "duplicate" }))
        })
      ).to.equal(null);
    }
  });

  it("ignores standard placeholders when validating and playing a sequence", () => {
    const page = normalizePage({
      mode: "sequence",
      rows: 1,
      columns: 5,
      cards: [
        { id: "one", cardType: CardType.AudioCard, sequenceOrder: 1 },
        { id: "space", cardType: CardType.SpaceCard },
        { id: "empty", cardType: CardType.EmptyCard },
        { id: "two", cardType: CardType.AudioCard, sequenceOrder: 2 }
      ]
    });
    const attempt = createSequenceAttempt(page);
    expect(attempt?.requiredAnswerIds).to.deep.equal(["one", "two"]);
    for (const card of page.cards.filter((card) => card.cardType !== CardType.AudioCard)) {
      const state = {
        errors: 0,
        page: 0,
        quizFinished: false,
        totalPages: 1,
        waitingForNext: false,
        requiredAnswerIds: attempt?.requiredAnswerIds
      };
      expect(handleSequenceCard(card, state, true)).to.deep.equal({ ...state, ignored: true });
    }
  });

  for (const quizAutoNext of [true, false]) {
    for (const totalPages of [1, 2]) {
      it(`keeps a sequence prefix after errors and completes once (auto=${quizAutoNext}, pages=${totalPages})`, () => {
        const cards = [3, 1, 2].map((sequenceOrder) => ({
          id: `step${sequenceOrder}`,
          cardType: CardType.AudioCard,
          sequenceOrder
        }));
        const attempt = createSequenceAttempt(
          normalizePage({ mode: "sequence", rows: 1, columns: 3, cards })
        );
        const state = {
          errors: 0,
          page: 0,
          quizFinished: false,
          totalPages,
          waitingForNext: false,
          requiredAnswerIds: attempt?.requiredAnswerIds,
          foundAnswerIds: []
        };
        const first = handleSequenceCard(cards[1], state, quizAutoNext);
        const wrong = handleSequenceCard(cards[0], first, quizAutoNext);
        expect(wrong.errors).to.equal(1);
        expect(wrong.page).to.equal(0);
        expect(wrong.quizFinished).to.equal(false);
        expect(wrong.waitingForNext).to.equal(false);
        expect(wrong.foundAnswerIds).to.deep.equal(["step1"]);
        const repeated = handleSequenceCard(cards[1], wrong, quizAutoNext);
        expect(repeated).to.deep.equal({ ...wrong, ignored: true });
        const second = handleSequenceCard(cards[2], wrong, quizAutoNext);
        const last = handleSequenceCard(cards[0], second, quizAutoNext);
        expect(last.foundAnswerIds).to.deep.equal(["step1", "step2", "step3"]);
        expect(last.errors).to.equal(1);
        expect(last.page).to.equal(quizAutoNext && totalPages === 2 ? 1 : 0);
        expect(last.quizFinished).to.equal(quizAutoNext && totalPages === 1);
        expect(last.waitingForNext).to.equal(!quizAutoNext);
        expect(handleSequenceCard(cards[0], last, quizAutoNext).ignored).to.equal(true);
      });
    }
  }

  it("decides which cards go to standard output", () => {
    expect(
      shouldAddCardToStandardOutput({ id: "audio", cardType: CardType.AudioCard }, false)
    ).to.equal(true);
    expect(
      shouldAddCardToStandardOutput({ id: "space", cardType: CardType.SpaceCard }, false)
    ).to.equal(false);
    expect(
      shouldAddCardToStandardOutput({ id: "space", cardType: CardType.SpaceCard }, true)
    ).to.equal(true);
    expect(
      shouldAddCardToStandardOutput({ id: "empty", cardType: CardType.EmptyCard }, true)
    ).to.equal(false);
  });

  it("advances quiz page or finishes quiz", () => {
    const next = advanceQuizPage({
      errors: 0,
      page: 0,
      quizFinished: false,
      totalPages: 2,
      waitingForNext: true
    });
    const finished = advanceQuizPage({
      errors: 0,
      page: 1,
      quizFinished: false,
      totalPages: 2,
      waitingForNext: true
    });

    expect(next.page).to.equal(1);
    expect(next.waitingForNext).to.equal(false);
    expect(next.quizFinished).to.equal(false);
    expect(finished.page).to.equal(1);
    expect(finished.waitingForNext).to.equal(false);
    expect(finished.quizFinished).to.equal(true);
  });

  it("handles correct quiz answer with auto next", () => {
    const result = handleQuizCard(
      { id: "answer", cardType: CardType.AudioCard, answer: true },
      { errors: 0, page: 0, quizFinished: false, totalPages: 2, waitingForNext: false },
      true
    );

    expect(result.ignored).to.equal(false);
    expect(result.feedbackText).to.equal("Правильный ответ");
    expect(result.page).to.equal(1);
    expect(result.waitingForNext).to.equal(false);
  });

  it("handles correct quiz answer with manual next", () => {
    const result = handleQuizCard(
      { id: "answer", cardType: CardType.AudioCard, answer: true },
      { errors: 0, page: 0, quizFinished: false, totalPages: 2, waitingForNext: false },
      false
    );

    expect(result.page).to.equal(0);
    expect(result.waitingForNext).to.equal(true);
    expect(result.feedbackText).to.equal("Правильный ответ");
  });

  it("handles wrong quiz answer and ignores clicks while waiting for next", () => {
    const wrong = handleQuizCard(
      { id: "wrong", cardType: CardType.AudioCard },
      { errors: 1, page: 0, quizFinished: false, totalPages: 2, waitingForNext: false },
      false
    );
    const ignored = handleQuizCard(
      { id: "answer", cardType: CardType.AudioCard, answer: true },
      { errors: 2, page: 0, quizFinished: false, totalPages: 2, waitingForNext: true },
      true
    );

    expect(wrong.errors).to.equal(2);
    expect(wrong.page).to.equal(0);
    expect(wrong.feedbackText).to.equal("Неправильный ответ");
    expect(ignored.ignored).to.equal(true);
    expect(ignored.errors).to.equal(2);
  });

  it("requires every correct answer when the page asks for all answers", () => {
    const state = {
      errors: 0,
      page: 0,
      quizFinished: false,
      totalPages: 2,
      waitingForNext: false,
      requiredAnswerIds: ["a", "b"]
    };
    const first = handleQuizCard(
      { id: "a", cardType: CardType.AudioCard, answer: true },
      state,
      true
    );
    const repeated = handleQuizCard(
      { id: "a", cardType: CardType.AudioCard, answer: true },
      first,
      true
    );
    const wrong = handleQuizCard({ id: "c", cardType: CardType.AudioCard }, first, false);
    const last = handleQuizCard(
      { id: "b", cardType: CardType.AudioCard, answer: true },
      wrong,
      false
    );

    expect(first.ignored).to.equal(false);
    expect(first.page).to.equal(0);
    expect(first.waitingForNext).to.equal(false);
    expect(first.foundAnswerIds).to.deep.equal(["a"]);
    expect(repeated.ignored).to.equal(true);
    expect(repeated.errors).to.equal(0);
    expect(wrong.errors).to.equal(1);
    expect(wrong.foundAnswerIds).to.deep.equal(["a"]);
    expect(last.foundAnswerIds).to.deep.equal(["a", "b"]);
    expect(last.waitingForNext).to.equal(true);
  });

  it("advances an all-answers page with auto next only after the last answer", () => {
    const result = handleQuizCard(
      { id: "b", cardType: CardType.AudioCard, answer: true },
      {
        errors: 0,
        page: 0,
        quizFinished: false,
        totalPages: 2,
        waitingForNext: false,
        foundAnswerIds: ["a"],
        requiredAnswerIds: ["a", "b"]
      },
      true
    );

    expect(result.page).to.equal(1);
  });

  for (const quizAutoNext of [true, false]) {
    for (const totalPages of [1, 2]) {
      it(`keeps all-answers progress after a wrong answer (auto=${quizAutoNext}, pages=${totalPages})`, () => {
        const state = {
          errors: 0,
          page: 0,
          quizFinished: false,
          totalPages,
          waitingForNext: false,
          foundAnswerIds: ["cat"],
          requiredAnswerIds: ["cat", "dog"]
        };
        const wrong = handleQuizCard(
          { id: "table", cardType: CardType.AudioCard },
          state,
          quizAutoNext
        );
        expect(wrong).to.include({
          page: 0,
          errors: 1,
          waitingForNext: false,
          quizFinished: false
        });
        expect(wrong.foundAnswerIds).to.deep.equal(["cat"]);
        const repeated = handleQuizCard(
          { id: "cat", cardType: CardType.AudioCard, answer: true },
          wrong,
          quizAutoNext
        );
        expect(repeated).to.deep.equal({ ...wrong, ignored: true });
        const completed = handleQuizCard(
          { id: "dog", cardType: CardType.AudioCard, answer: true },
          repeated,
          quizAutoNext
        );
        expect(completed.errors).to.equal(1);
        expect(completed.foundAnswerIds).to.deep.equal(["cat", "dog"]);
        expect(completed.page).to.equal(quizAutoNext && totalPages === 2 ? 1 : 0);
        expect(completed.waitingForNext).to.equal(!quizAutoNext);
        expect(completed.quizFinished).to.equal(quizAutoNext && totalPages === 1);
        if (!quizAutoNext) {
          const next = advanceQuizPage(completed);
          expect(next.page).to.equal(totalPages - 1);
          expect(next.quizFinished).to.equal(totalPages === 1);
          expect(next.waitingForNext).to.equal(false);
        }
      });
    }
  }

  it("completes an all-answers page with one correct card", () => {
    const result = handleQuizCard(
      { id: "cat", cardType: CardType.AudioCard, answer: true },
      {
        errors: 0,
        page: 0,
        quizFinished: false,
        totalPages: 1,
        waitingForNext: false,
        requiredAnswerIds: ["cat"]
      },
      true
    );
    expect(result.quizFinished).to.equal(true);
    expect(result.foundAnswerIds).to.deep.equal(["cat"]);
  });

  it("lists required quiz answers only for all-answers quiz pages", () => {
    const cards = [
      { id: "a", cardType: CardType.AudioCard, answer: true as const },
      { id: "b", cardType: CardType.AudioCard },
      { id: "c", cardType: CardType.AudioCard, answer: true as const }
    ];
    const page = { id: "p", mode: "quiz" as const, columns: 3, rows: 1, cards };

    expect(getRequiredQuizAnswerIds(page)).to.equal(undefined);
    expect(getRequiredQuizAnswerIds({ ...page, requireAllAnswers: true })).to.deep.equal([
      "a",
      "c"
    ]);
    expect(
      getRequiredQuizAnswerIds({ ...page, mode: "standard", requireAllAnswers: true })
    ).to.equal(undefined);
  });

  it("counts total and solved match pairs", () => {
    expect(getTotalMatchPairs([{ id: "card", cardType: CardType.AudioCard }])).to.equal(0);
    expect(
      getTotalMatchPairs([
        { id: "top-1", cardType: CardType.AudioCard, matchId: "m1" },
        { id: "bottom-1", cardType: CardType.AudioCard, matchId: "m1" },
        { id: "top-2", cardType: CardType.AudioCard, matchId: "m2" }
      ])
    ).to.equal(1);
    expect(getSolvedMatchPairs(["top-1", "bottom-1"])).to.equal(1);
  });

  it("requires every cross-row pair in a many-to-many group", () => {
    const cards: Card[] = [
      { id: "top-1", cardType: CardType.AudioCard, matchId: "group" },
      { id: "top-2", cardType: CardType.AudioCard, matchId: "group" },
      { id: "bottom-1", cardType: CardType.AudioCard, matchId: "group" },
      { id: "bottom-2", cardType: CardType.AudioCard, matchId: "group" }
    ];
    let state = createMatchState(cards, { solvedPairIds: [] });

    expect(getTotalMatchPairs(cards, 2, 2)).to.equal(4);
    state = applyMatch(state, cards[0], 0);
    state = applyMatch(state, cards[2], 2);
    expect(state.matchedCardIds).to.deep.equal([]);
    expect(getSolvedMatchPairCount(state.solvedPairIds ?? [])).to.equal(1);

    const duplicate = handleMatchCard(cards[2], 2, { ...state, selectedCardId: cards[0].id });
    expect(duplicate.ignored).to.equal(true);

    state = applyMatch(state, cards[0], 0);
    state = applyMatch(state, cards[3], 3);
    state = applyMatch(state, cards[1], 1);
    state = applyMatch(state, cards[2], 2);
    state = applyMatch(state, cards[1], 1);
    state = applyMatch(state, cards[3], 3);
    expect(state.matchedCardIds).to.have.length(4);
    expect(state.solvedPairIds).to.have.length(4);
  });

  it("handles first match selection and repeated click", () => {
    const cards = createMatchCards();
    const first = handleMatchCard(cards[0], 0, createMatchState(cards));
    const repeated = handleMatchCard(
      cards[0],
      0,
      createMatchState(cards, { selectedCardId: "top-1" })
    );

    expect(first.shouldPlayCard).to.equal(true);
    expect(first.selectedCardId).to.equal("top-1");
    expect(first.matchMessage).to.equal("Выберите карточку из другой строки");
    expect(repeated.selectedCardId).to.equal(null);
    expect(repeated.matchMessage).to.equal(
      "Соотнесите каждый элемент верхней строки со всеми подходящими элементами нижней строки"
    );
  });

  it("switches selection when the second card is in the same row", () => {
    const cards = createMatchCards();
    const result = handleMatchCard(
      cards[1],
      1,
      createMatchState(cards, { selectedCardId: "top-1" })
    );

    expect(result.selectedCardId).to.equal("top-2");
    expect(result.matchErrors).to.equal(0);
    expect(result.feedbackText).to.equal(undefined);
  });

  it("marks correct match pair and requests page advance when all pairs are solved", () => {
    const cards = createMatchCards();
    const result = handleMatchCard(
      cards[2],
      2,
      createMatchState(cards, {
        matchedCardIds: ["top-2", "bottom-2"],
        selectedCardId: "top-1"
      })
    );

    expect(result.feedbackText).to.equal("Правильно");
    expect(result.matchMessage).to.equal("Все связи найдены");
    expect(result.matchedCardIds).to.deep.equal(["top-2", "bottom-2", "top-1", "bottom-1"]);
    expect(result.selectedCardId).to.equal(null);
    expect(result.advancePageAfterSolved).to.equal(true);
  });

  it("keeps the first match selection after a wrong pair for a direct retry", () => {
    const cards = createMatchCards();
    const result = handleMatchCard(
      cards[3],
      3,
      createMatchState(cards, { selectedCardId: "top-1" })
    );

    expect(result.feedbackText).to.equal("Неправильно");
    expect(result.matchErrors).to.equal(1);
    expect(result.matchMessage).to.equal("Неверная пара");
    expect(result.selectedCardId).to.equal("top-1");
    const retry = handleMatchCard(
      cards[2],
      2,
      createMatchState(cards, {
        selectedCardId: result.selectedCardId,
        matchErrors: result.matchErrors
      })
    );
    expect(retry.feedbackText).to.equal("Правильно");
    expect(retry.matchErrors).to.equal(1);
  });

  it("ignores disabled match cards", () => {
    const cards = createMatchCards();
    const empty = handleMatchCard(
      { id: "empty", cardType: CardType.EmptyCard },
      0,
      createMatchState(cards)
    );
    const matched = handleMatchCard(
      cards[0],
      0,
      createMatchState(cards, { matchedCardIds: ["top-1"] })
    );

    expect(empty.ignored).to.equal(true);
    expect(empty.shouldPlayCard).to.equal(false);
    expect(matched.ignored).to.equal(true);
    expect(matched.shouldPlayCard).to.equal(false);
  });
});

function createMatchCards(): Card[] {
  return [
    { id: "top-1", cardType: CardType.AudioCard, matchId: "m1" },
    { id: "top-2", cardType: CardType.AudioCard, matchId: "m2" },
    { id: "bottom-1", cardType: CardType.AudioCard, matchId: "m1" },
    { id: "bottom-2", cardType: CardType.AudioCard, matchId: "m2" }
  ];
}

function createMatchState(
  cards: Card[],
  overrides: Partial<Parameters<typeof handleMatchCard>[2]> = {}
): Parameters<typeof handleMatchCard>[2] {
  return {
    cards,
    columns: 2,
    matchErrors: 0,
    matchedCardIds: [],
    page: 0,
    selectedCardId: null,
    totalPages: 2,
    ...overrides
  };
}

function applyMatch(state: Parameters<typeof handleMatchCard>[2], card: Card, index: number) {
  const result = handleMatchCard(card, index, state);
  return {
    ...state,
    matchedCardIds: result.matchedCardIds,
    selectedCardId: result.selectedCardId,
    solvedPairIds: result.solvedPairIds
  };
}
