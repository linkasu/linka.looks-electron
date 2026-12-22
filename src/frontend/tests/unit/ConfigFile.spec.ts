import chai from "chai";
import {
  CardType,
  clonePage,
  CURRENT_SET_VERSION,
  DEFAULT_COLUMNS,
  DEFAULT_ROWS,
  getCardGridPlacements,
  getPageSize,
  normalizeConfigFile,
  normalizePage
} from "@/common/interfaces/ConfigFile";

const expect = chai.expect;

describe("config file normalization", () => {
  it("preserves category cards, header media and overflow for in-task paging", () => {
    const page = normalizePage({
      mode: "categories",
      columns: 1,
      rows: 1,
      cards: [
        {
          id: "forest",
          cardType: CardType.AudioCard,
          categoryId: "forest",
          categoryHeader: true,
          imagePath: "forest.png",
          audioPath: "forest.wav"
        },
        { id: "bear", cardType: CardType.AudioCard, categoryId: "forest" }
      ]
    });
    expect(page.mode).to.equal("categories");
    expect(page.cards).to.have.length(2);
    expect(page.cards[0]).to.include({
      categoryId: "forest",
      categoryHeader: true,
      imagePath: "forest.png",
      audioPath: "forest.wav"
    });
    const standard = normalizePage({ ...page, mode: "standard" });
    expect(standard.cards[0]).not.to.have.property("categoryId");
    expect(standard.cards[0]).not.to.have.property("categoryHeader");
  });

  it("preserves sequence order metadata and overflow without making it a standard page", () => {
    const cards = [3, 1, 2].map((sequenceOrder) => ({
      id: `step${sequenceOrder}`,
      cardType: CardType.AudioCard,
      sequenceOrder,
      imagePath: `step${sequenceOrder}.png`,
      audioPath: `step${sequenceOrder}.wav`
    }));
    const page = normalizePage({ mode: "sequence", rows: 1, columns: 2, cards });
    expect(page.mode).to.equal("sequence");
    expect(page.cards.map((card) => card.sequenceOrder)).to.deep.equal([3, 1, 2]);
    expect(normalizePage({ ...page, mode: "standard" }).cards[0]).not.to.have.property(
      "sequenceOrder"
    );
    const config = normalizeConfigFile({
      version: "3.0",
      withoutSpace: false,
      pages: [{ ...page, columns: 3 }]
    });
    expect(config?.pages?.[0].mode).to.equal("sequence");
    expect(config?.pages?.[0].cards[0].imagePath).to.equal("step3.png");
    expect(config?.pages?.[0].cards[0].audioPath).to.equal("step3.wav");
    expect(config?.pages?.[0].cards.map((card) => card.id)).to.deep.equal([
      "step3",
      "step1",
      "step2"
    ]);
  });

  it("migrates legacy quiz config to page-based format", () => {
    const config = normalizeConfigFile({
      version: "2.0",
      columns: 2,
      rows: 2,
      withoutSpace: false,
      quiz: true,
      questions: ["Q1", "Q2"],
      cards: [
        { id: "1", cardType: CardType.AudioCard, title: "one" },
        { id: "2", cardType: CardType.AudioCard, title: "two" },
        { id: "3", cardType: CardType.AudioCard, title: "three" },
        { id: "4", cardType: CardType.AudioCard, title: "four" }
      ]
    });

    expect(config?.version).to.equal(CURRENT_SET_VERSION);
    expect(config?.pages).to.have.length(2);
    expect(config?.pages?.[0].mode).to.equal("quiz");
    expect(config?.pages?.[0].question).to.equal("Q1");
    expect(config?.pages?.[1].question).to.equal("Q2");
  });

  it("forces match pages to two rows and annotates lanes", () => {
    const page = normalizePage({
      mode: "match",
      columns: 3,
      rows: 4,
      cards: [
        { id: "1", cardType: CardType.AudioCard },
        { id: "2", cardType: CardType.AudioCard },
        { id: "3", cardType: CardType.AudioCard },
        { id: "4", cardType: CardType.AudioCard }
      ]
    });

    expect(page.rows).to.equal(2);
    expect(page.cards[0].matchLane).to.equal("top");
    expect(page.cards[3].matchLane).to.equal("bottom");
  });

  it("supports unequal match rows and preserves overflow cards", () => {
    const legacy = normalizePage({
      mode: "match",
      columns: 2,
      rows: 2,
      cards: []
    });
    const page = normalizePage({
      mode: "match",
      columns: 3,
      topColumns: 2,
      bottomColumns: 3,
      rows: 2,
      cards: Array.from({ length: 6 }, (_, index) => ({
        id: String(index),
        cardType: CardType.AudioCard
      }))
    });

    expect(legacy.topColumns).to.equal(2);
    expect(legacy.bottomColumns).to.equal(2);
    expect(page.topColumns).to.equal(2);
    expect(page.bottomColumns).to.equal(3);
    expect(page.cards).to.have.length(6);
    expect(page.cards[1].matchLane).to.equal("top");
    expect(page.cards[2].matchLane).to.equal("bottom");
  });

  it("creates placements for all match cards beyond the legacy grid size", () => {
    const page = normalizePage({
      mode: "match",
      columns: 3,
      topColumns: 4,
      bottomColumns: 4,
      rows: 2,
      cards: Array.from({ length: 8 }, (_, index) => ({
        id: String(index),
        cardType: CardType.AudioCard
      }))
    });

    expect(getCardGridPlacements(page)).to.have.length(8);
  });

  it("drops trailing match placeholders when normalizing a smaller row layout", () => {
    const page = normalizePage({
      mode: "match",
      columns: 3,
      rows: 2,
      cards: [
        { id: "audio", cardType: CardType.AudioCard },
        ...Array.from({ length: 8 }, (_, index) => ({
          id: `new-${index}`,
          cardType: CardType.NewCard
        }))
      ]
    });

    expect(page.cards).to.have.length(6);
    expect(page.cards[0].id).to.equal("audio");
  });

  it("fills missing cards with placeholders up to page size", () => {
    const page = normalizePage({
      mode: "standard",
      columns: 2,
      rows: 2,
      cards: [{ id: "1", cardType: CardType.AudioCard, title: "one" }]
    });

    expect(page.cards).to.have.length(4);
    expect(page.cards[0].cardType).to.equal(CardType.AudioCard);
    expect(page.cards.slice(1).every((card) => card.cardType === CardType.NewCard)).to.equal(true);
  });

  it("trims extra cards beyond normalized page size", () => {
    const page = normalizePage({
      mode: "standard",
      columns: 2,
      rows: 1,
      cards: [
        { id: "1", cardType: CardType.AudioCard },
        { id: "2", cardType: CardType.AudioCard },
        { id: "3", cardType: CardType.AudioCard }
      ]
    });

    expect(page.cards.map((card) => card.id)).to.deep.equal(["1", "2"]);
  });

  it("preserves multi-cell card spans for standard and quiz pages", () => {
    const page = normalizePage({
      mode: "standard",
      columns: 3,
      rows: 2,
      cards: [
        { id: "1", cardType: CardType.AudioCard, width: 2, title: "wide" },
        { id: "2", cardType: CardType.NewCard }
      ]
    });

    expect(page.cards[0].width).to.equal(2);
    expect(page.cards[0].height).to.equal(undefined);
  });

  it("removes multi-cell spans from match pages", () => {
    const page = normalizePage({
      mode: "match",
      columns: 2,
      rows: 2,
      cards: [{ id: "1", cardType: CardType.AudioCard, width: 2, height: 2 }]
    });

    expect(page.cards[0].width).to.equal(undefined);
    expect(page.cards[0].height).to.equal(undefined);
  });

  it("calculates covered grid cells for multi-cell cards", () => {
    const page = normalizePage({
      mode: "standard",
      columns: 3,
      rows: 1,
      cards: [
        { id: "wide", cardType: CardType.AudioCard, width: 2 },
        { id: "covered", cardType: CardType.NewCard },
        { id: "next", cardType: CardType.AudioCard }
      ]
    });

    const placements = getCardGridPlacements(page);

    expect(placements[0]).to.deep.include({
      index: 0,
      column: 1,
      row: 1,
      width: 2,
      height: 1,
      covered: false
    });
    expect(placements[1].covered).to.equal(true);
    expect(placements[2]).to.deep.include({
      index: 2,
      column: 3,
      row: 1,
      width: 1,
      height: 1,
      covered: false
    });
  });

  it("sanitizes unsupported dimensions and mode", () => {
    const page = normalizePage({
      // @ts-expect-error testing runtime normalization of persisted invalid data
      mode: "broken",
      columns: 0,
      rows: Number.NaN,
      cards: []
    });

    expect(page.mode).to.equal("standard");
    expect(page.columns).to.equal(DEFAULT_COLUMNS);
    expect(page.rows).to.equal(DEFAULT_ROWS);
    expect(page.cards).to.have.length(DEFAULT_COLUMNS * DEFAULT_ROWS);
  });

  it("removes match and answer metadata outside their page modes", () => {
    const standard = normalizePage({
      mode: "standard",
      columns: 1,
      rows: 1,
      cards: [
        {
          id: "1",
          cardType: CardType.AudioCard,
          answer: true,
          matchId: "m1",
          matchLane: "top"
        }
      ]
    });
    const quiz = normalizePage({
      mode: "quiz",
      columns: 1,
      rows: 1,
      cards: [
        {
          id: "2",
          cardType: CardType.AudioCard,
          answer: true,
          matchId: "m2",
          matchLane: "bottom"
        }
      ]
    });

    expect(standard.cards[0].answer).to.equal(undefined);
    expect(standard.cards[0].matchId).to.equal(undefined);
    expect(standard.cards[0].matchLane).to.equal(undefined);
    expect(quiz.cards[0].answer).to.equal(true);
    expect(quiz.cards[0].matchId).to.equal(undefined);
    expect(quiz.cards[0].matchLane).to.equal(undefined);
  });

  it("keeps the all-answers flag only on quiz pages", () => {
    const quiz = normalizePage({ mode: "quiz", columns: 1, rows: 1, requireAllAnswers: true });
    const standard = normalizePage({
      mode: "standard",
      columns: 1,
      rows: 1,
      requireAllAnswers: true
    });
    const off = normalizePage({ mode: "quiz", columns: 1, rows: 1, requireAllAnswers: false });

    expect(quiz.requireAllAnswers).to.equal(true);
    expect(standard).not.to.have.property("requireAllAnswers");
    expect(off).not.to.have.property("requireAllAnswers");
  });

  it("splits legacy standard cards into normalized pages", () => {
    const config = normalizeConfigFile({
      version: "2.0",
      columns: 2,
      rows: 2,
      withoutSpace: true,
      cards: Array.from({ length: 5 }, (_, index) => ({
        id: String(index + 1),
        cardType: CardType.AudioCard,
        title: `card ${index + 1}`
      }))
    });

    expect(config?.version).to.equal(CURRENT_SET_VERSION);
    expect(config?.withoutSpace).to.equal(true);
    expect(config?.pages).to.have.length(2);
    expect(config?.pages?.[0].cards.map((card) => card.id)).to.deep.equal(["1", "2", "3", "4"]);
    expect(config?.pages?.[1].cards[0].id).to.equal("5");
    expect(
      config?.pages?.[1].cards.slice(1).every((card) => card.cardType === CardType.NewCard)
    ).to.equal(true);
  });

  it("normalizes existing page-based config without legacy fields", () => {
    const config = normalizeConfigFile({
      version: "3.0",
      columns: 8,
      rows: 8,
      withoutSpace: false,
      directSet: true,
      quizAutoNext: false,
      quizReadQuestion: true,
      description: "hello",
      pages: [
        {
          id: "page-1",
          mode: "quiz",
          columns: 1,
          rows: 1,
          question: "Question?",
          cards: [{ id: "card-1", cardType: CardType.AudioCard, answer: true }]
        }
      ]
    });

    expect(config).to.deep.include({
      version: CURRENT_SET_VERSION,
      withoutSpace: false,
      directSet: true,
      quizAutoNext: false,
      quizReadQuestion: true,
      description: "hello"
    });
    expect(config?.pages?.[0].question).to.equal("Question?");
    expect(config?.pages?.[0].cards[0].answer).to.equal(true);
    expect(config?.cards).to.equal(undefined);
    expect(config?.columns).to.equal(undefined);
    expect(config?.rows).to.equal(undefined);
  });

  it("renews page and card ids when cloning for editor copy", () => {
    const source = normalizePage({
      id: "page-1",
      mode: "standard",
      columns: 1,
      rows: 1,
      cards: [{ id: "card-1", cardType: CardType.AudioCard, title: "one" }]
    });

    const clone = clonePage(source, true);

    expect(clone.id).to.not.equal(source.id);
    expect(clone.cards[0].id).to.not.equal(source.cards[0].id);
    expect(clone.cards[0].title).to.equal("one");
    expect(getPageSize(clone)).to.equal(1);
  });
});
