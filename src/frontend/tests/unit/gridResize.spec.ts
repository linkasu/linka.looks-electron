import {
  CardType,
  normalizePage,
  type PageMode,
  type SetPage
} from "@/common/interfaces/ConfigFile";
import {
  countHiddenCards,
  resizePage,
  type HiddenCards,
  type PageResize
} from "@/frontend/utils/gridResize";

function page(columns: number, rows: number, mode: PageMode = "standard"): SetPage {
  return normalizePage({
    id: "page",
    mode,
    columns,
    rows,
    cards: Array.from({ length: columns * rows }, (_, index) => ({
      id: `c${index}`,
      cardType: CardType.AudioCard,
      title: `${index + 1}`
    }))
  });
}

function run(source: SetPage, ...patches: PageResize[]) {
  return patches.reduce<{ page: SetPage; hidden?: HiddenCards }>(
    (state, patch) => resizePage(state.page, state.hidden, patch),
    { page: source }
  );
}

describe("reversible page resize", () => {
  it.each([
    [5, 1],
    [5, 5],
    [10, 5]
  ])("restores a %sx%s page after shrinking", (columns, rows) => {
    const source = page(columns, rows);
    expect(run(source, { columns: 1 }, { columns: 3 }, { columns })).toEqual({
      page: source,
      hidden: undefined
    });
  });

  it("counts only filled cards", () => {
    const { page: small, hidden } = run(page(5, 5), { columns: 3 });
    expect(small.cards).toHaveLength(15);
    expect(countHiddenCards(hidden)).toBe(10);
    expect(countHiddenCards(undefined)).toBe(0);
  });

  it("does not report empty cells as hidden", () => {
    const source = normalizePage({
      mode: "standard",
      columns: 5,
      rows: 1,
      cards: page(3, 1).cards
    });
    expect(run(source, { columns: 3 }).hidden).toBeUndefined();
  });

  it("keeps the place of an empty cell between hidden cards without counting it", () => {
    const source = page(5, 1);
    source.cards[3] = { id: "gap", cardType: CardType.NewCard };
    const small = run(source, { columns: 3 });
    expect(countHiddenCards(small.hidden)).toBe(1);
    expect(run(source, { columns: 3 }, { columns: 5 }).page).toEqual(source);
  });

  it("restores blank cells of a saved set without counting them", () => {
    const source = page(3, 3);
    // Saving turns every free cell into an empty card.
    for (let index = 4; index < 9; index++)
      source.cards[index] = { id: `blank${index}`, cardType: CardType.EmptyCard };
    source.cards[8] = { id: "space", cardType: CardType.SpaceCard };
    expect(countHiddenCards(run(source, { rows: 2 }).hidden)).toBe(1);
    expect(run(source, { rows: 2 }, { rows: 3 }).page).toEqual(source);
  });

  it("restores cards after a match round trip", () => {
    const source = page(4, 4);
    const back = run(source, { mode: "match" }, { mode: "standard" });
    expect(countHiddenCards(back.hidden)).toBe(8);
    const restored = run(source, { mode: "match" }, { mode: "standard" }, { rows: 4 });
    expect(restored.page.cards.map((card) => card.id)).toEqual(source.cards.map((card) => card.id));
  });

  it("restores merged card size", () => {
    const source = page(5, 2);
    Object.assign(source.cards[0], { width: 4, height: 2 });
    const back = run(source, { columns: 1 }, { rows: 1 }, { columns: 5 }, { rows: 2 });
    expect(back.page.cards[0]).toMatchObject({ width: 4, height: 2 });
  });

  it("keeps a card size changed by hand while the grid was small", () => {
    const source = page(5, 1);
    source.cards[0].width = 4;
    const small = run(source, { columns: 3 });
    small.page.cards[0].width = 2;
    expect(resizePage(small.page, small.hidden, { columns: 5 }).page.cards[0].width).toBe(2);
  });

  it("does not change its arguments", () => {
    const source = page(5, 2);
    source.cards[0].width = 4;
    const small = run(source, { columns: 2 });
    const before = JSON.stringify([source, small]);
    resizePage(source, undefined, { columns: 1 });
    resizePage(small.page, small.hidden, { columns: 5 });
    expect(JSON.stringify([source, small])).toBe(before);
  });
});
