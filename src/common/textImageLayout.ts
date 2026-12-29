export interface TextImageSize {
  width: number;
  height: number;
}

export type TextImageMode = "single-line" | "wrap";

/** Self-contained: also serialized into the sandboxed image-generation window. */
export function layoutTextImage(
  text: string,
  width: number,
  height: number,
  measure: (text: string, fontSize: number) => number,
  mode: TextImageMode = "single-line"
) {
  const padding = Math.min(width, height) * 0.04;
  const maxWidth = width - padding * 2;
  const maxHeight = height - padding * 2;

  const paragraphs = text.split(/\r\n?|\n/);
  const segmenter = mode === "wrap" ? new Intl.Segmenter("ru", { granularity: "grapheme" }) : null;
  function wrap(fontSize: number): string[] | null {
    const lines: string[] = [];
    for (const paragraph of paragraphs) {
      let line = "";
      for (const word of paragraph.trim().split(/\s+/)) {
        if (measure(word, fontSize) > maxWidth) {
          // Break a word only if keeping it whole would require an unreadable font.
          if (measure(word, 24) <= maxWidth) return null;
          if (line) lines.push(line);
          line = "";
          for (const { segment } of segmenter!.segment(word)) {
            if (measure(segment, fontSize) > maxWidth) return null;
            if (measure(line + segment, fontSize) > maxWidth) {
              lines.push(line);
              line = "";
            }
            line += segment;
          }
        } else {
          const next = line ? `${line} ${word}` : word;
          if (measure(next, fontSize) > maxWidth) {
            lines.push(line);
            line = word;
          } else {
            line = next;
          }
        }
      }
      lines.push(line);
    }
    return lines;
  }
  let high = Math.floor(maxHeight / (paragraphs.length * 1.2));
  let low = mode === "wrap" ? 24 : 1;
  let result: { fontSize: number; lines: string[]; lineHeight: number; padding: number } | null =
    null;
  while (low <= high) {
    const fontSize = Math.floor((low + high) / 2);
    const lineHeight = fontSize * 1.2;
    const lines = mode === "wrap" ? wrap(fontSize) : paragraphs;
    if (
      lines &&
      lines.length * lineHeight <= maxHeight &&
      lines.every((line) => measure(line, fontSize) <= maxWidth)
    ) {
      result = { fontSize, lines, lineHeight, padding };
      low = fontSize + 1;
    } else {
      high = fontSize - 1;
    }
  }
  if (!result) throw new Error("Текст не помещается в картинку. Сократите текст.");
  return result;
}
