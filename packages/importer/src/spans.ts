/**
 * The range to cut so that removing `[start, end)` does not leave an empty line
 * behind. A span that is alone on its line takes the line break with it.
 */
export function cutRange(html: string, start: number, end: number): [number, number] {
  let from = start;
  while (from > 0 && (html[from - 1] === " " || html[from - 1] === "\t")) from -= 1;
  const atLineStart = from === 0 || html[from - 1] === "\n";
  if (!atLineStart) return [start, end];
  let to = end;
  while (to < html.length && (html[to] === " " || html[to] === "\t")) to += 1;
  if (html.startsWith("\r\n", to)) return [from, to + 2];
  if (html[to] === "\n") return [from, to + 1];
  return [start, end];
}
