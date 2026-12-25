// Keep complete URLs and image sets together, even in minified rules. A
// single long literal (such as a data URI) cannot pin the whole stylesheet.
const WINDOW = 64 * 1024;
function boundary(text: string) {
  const starts = /@import\s*url\(|(?:-webkit-)?image-set\(|url\(|(?:https?:)?\/\//gi;
  let match;
  while ((match = starts.exec(text)) && match.index <= 2 * WINDOW) {
    if (match.index >= WINDOW) return match.index;
    // Skip nested URLs so the next cut cannot separate them from their
    // surrounding url(), image-set() or @import.
    if (match[0].endsWith("(")) {
      let depth = 1;
      while (depth && starts.lastIndex < text.length) {
        const char = text[starts.lastIndex++];
        if (char === "(") depth++;
        if (char === ")") depth--;
      }
    } else {
      while (starts.lastIndex < text.length && !/[\s"'<>()\\]/.test(text[starts.lastIndex] ?? ""))
        starts.lastIndex++;
    }
  }
  const cut = 2 * WINDOW;
  return /[\uDC00-\uDFFF]/.test(text[cut] ?? "") ? cut - 1 : cut;
}

export async function* cssParts(body: AsyncIterable<Uint8Array>) {
  const decoder = new TextDecoder("utf8", { ignoreBOM: true, fatal: true });
  let pending = "";
  for await (const chunk of body) {
    for (let offset = 0; offset < chunk.length; offset += WINDOW) {
      pending += decoder.decode(chunk.subarray(offset, offset + WINDOW), { stream: true });
      while (pending.length > 2 * WINDOW + 32) {
        const cut = boundary(pending);
        yield pending.slice(0, cut);
        pending = pending.slice(cut);
      }
    }
  }
  yield pending + decoder.decode();
}

// Match the inline editor's treatment of non-UTF-8 files. Keep their original
// bytes instead of replacing invalid sequences during a rewrite.
export async function scanCss(parts: AsyncIterable<string>, visit: (text: string) => void) {
  try {
    for await (const part of parts) visit(part);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === "ERR_ENCODING_INVALID_ENCODED_DATA")
      return false;
    throw error;
  }
}
