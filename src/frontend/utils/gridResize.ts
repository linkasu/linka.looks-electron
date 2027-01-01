import {
  CardType,
  getPageSize,
  normalizePage,
  type Card,
  type PageMode,
  type SetPage
} from "@/common/interfaces/ConfigFile";

/** What a page lost when its grid became smaller. Kept in memory only, never in the file. */
export interface HiddenCards {
  /** Cards that did not fit, in page order. */
  cards: Card[];
  /** Original sizes of merged cards that had to shrink, by card id. */
  spans: Record<string, { width: number; height: number }>;
}

export type PageResize = Partial<
  Pick<SetPage, "mode" | "columns" | "rows" | "topColumns" | "bottomColumns">
>;

const isGrid = (mode: PageMode) => mode === "standard" || mode === "quiz";
const span = (value?: number) => value ?? 1;

export function resizePage(
  page: SetPage,
  hidden: HiddenCards | undefined,
  patch: PageResize
): { page: SetPage; hidden?: HiddenCards } {
  const full = [...page.cards, ...(hidden?.cards ?? [])].map((card) =>
    restoreSpan(card, page, hidden?.spans[card.id])
  );
  const next = normalizePage({ ...page, ...patch, cards: full });

  // Only grid modes cut the card list; the other modes keep every card on the page.
  const cards = isGrid(next.mode) ? full.slice(getPageSize(next)) : [];
  while (cards.at(-1)?.cardType === CardType.NewCard) cards.pop();

  const spans: HiddenCards["spans"] = {};
  next.cards.forEach((card, index) => {
    const source = full[index];
    if (!source) return;
    const width = span(source.width);
    const height = span(source.height);
    if (span(card.width) < width || span(card.height) < height) spans[card.id] = { width, height };
  });

  const nothingHidden = !cards.length && !Object.keys(spans).length;
  return { page: next, hidden: nothingHidden ? undefined : { cards, spans } };
}

/** Saving turns free cells into empty cards, so neither kind counts as lost content. */
export function countHiddenCards(hidden: HiddenCards | undefined): number {
  const blank = [CardType.NewCard, CardType.EmptyCard];
  return hidden?.cards.filter((card) => !blank.includes(card.cardType)).length ?? 0;
}

function restoreSpan(card: Card, page: SetPage, original?: { width: number; height: number }) {
  if (!original) return card;
  // A size that differs from the automatic one was chosen by hand, so it wins.
  const untouched =
    !isGrid(page.mode) ||
    (span(card.width) === Math.min(original.width, page.columns) &&
      span(card.height) === Math.min(original.height, page.rows));
  return untouched ? { ...card, ...original } : card;
}
