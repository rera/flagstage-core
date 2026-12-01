export type CodeToken = {
  kind: "plain" | "comment" | "string" | "number" | "keyword";
  text: string;
};

const KEYWORDS =
  "async|await|break|case|catch|class|const|continue|do|else|false|finally|for|function|if|in|instanceof|let|new|null|of|return|switch|this|throw|true|try|typeof|undefined|var|void|while";

const PATTERN = new RegExp(
  [
    "(\\/\\*[\\s\\S]*?(?:\\*\\/|$)|\\/\\/[^\\n]*)",
    "(\"(?:\\\\.|[^\"\\\\\\n])*\"?|'(?:\\\\.|[^'\\\\\\n])*'?|`(?:\\\\[\\s\\S]|[^`\\\\])*`?)",
    "(\\b(?:0x[\\da-f]+|\\d+(?:\\.\\d+)?)\\b)",
    `(\\b(?:${KEYWORDS})\\b)`
  ].join("|"),
  "gi"
);

const KINDS = ["comment", "string", "number", "keyword"] as const;

/**
 * Split JavaScript into runs for coloring: comments, strings, numbers, and
 * keywords, with everything else plain. It reads one token at a time and does
 * not check the code, so it colors half-typed code without failing.
 */
export function highlightJs(code: string): CodeToken[] {
  const tokens: CodeToken[] = [];
  let at = 0;
  for (const match of code.matchAll(PATTERN)) {
    if (match.index > at) tokens.push({ kind: "plain", text: code.slice(at, match.index) });
    const group = match.findIndex((part, index) => index > 0 && part !== undefined) - 1;
    tokens.push({ kind: KINDS[group] ?? "plain", text: match[0] });
    at = match.index + match[0].length;
  }
  if (at < code.length) tokens.push({ kind: "plain", text: code.slice(at) });
  return tokens;
}
