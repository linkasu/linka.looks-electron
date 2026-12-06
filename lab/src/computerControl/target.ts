// Clickable things on the Windows screen, as UI Automation reports them (ТЗ ФТ-04).

export type Point = { x: number; y: number };
export type Rect = { left: number; top: number; width: number; height: number };

export type TargetKind =
  | "button"
  | "link"
  | "menuItem"
  | "tab"
  | "checkBox"
  | "listItem"
  | "treeItem"
  | "edit"
  | "comboBox"
  | "other";

export type Danger = "safe" | "caution" | "danger";

/** What the native UIA provider tells us about one element. Never persisted as is. */
export type TargetDescriptor = {
  processName: string;
  kind: TargetKind;
  automationId?: string;
  name?: string;
  windowClass?: string;
};

/** Hashing is injected so that persisted usage never contains element names in clear text. */
export type KeyHasher = (text: string) => string;

const SEPARATOR = "␟";

/** A stable identity for "the same button" across sessions and window moves. */
export function targetKey(descriptor: TargetDescriptor, hash: KeyHasher): string {
  const label = descriptor.automationId?.trim() || descriptor.name?.trim().toLowerCase() || "";
  return hash(
    [
      descriptor.processName.toLowerCase(),
      descriptor.kind,
      label,
      descriptor.windowClass ?? ""
    ].join(SEPARATOR)
  );
}

export function appKey(processName: string, hash: KeyHasher): string {
  return hash(`app${SEPARATOR}${processName.toLowerCase()}`);
}

const DANGER_WORDS = [
  "удал",
  "delete",
  "remove",
  "закры",
  "close",
  "выход",
  "exit",
  "quit",
  "отправ",
  "send",
  "очист",
  "clear",
  "сброс",
  "reset"
];
const CAUTION_WORDS = ["сохран", "save", "перемест", "move", "заверш", "finish"];

/** Dangerous actions need more confidence or a confirmation (ТЗ ФТ-09, ML-03). */
export function dangerOf(descriptor: Pick<TargetDescriptor, "name" | "automationId">): Danger {
  const text = `${descriptor.name ?? ""} ${descriptor.automationId ?? ""}`.toLowerCase();
  if (DANGER_WORDS.some((word) => text.includes(word))) return "danger";
  if (CAUTION_WORDS.some((word) => text.includes(word))) return "caution";
  return "safe";
}

export function distanceToRect(point: Point, rect: Rect): number {
  const dx = Math.max(rect.left - point.x, 0, point.x - (rect.left + rect.width));
  const dy = Math.max(rect.top - point.y, 0, point.y - (rect.top + rect.height));
  return Math.hypot(dx, dy);
}

export function rectCenter(rect: Rect): Point {
  return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
}
