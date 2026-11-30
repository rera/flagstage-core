import { COMMON_LONG_PASSWORDS, COMMON_WORDS } from "./common-passwords";

/*
 * The one password policy. The browser form and every server path that stores a password call
 * evaluatePassword, so what the checklist ticks is exactly what the server enforces. This file
 * has no Node or database imports because the browser loads it.
 *
 * The rules follow NIST SP 800-63B: length first, no required character classes, a short
 * blocklist of what people actually choose, context words, and guidance instead of
 * composition. A strength estimate stands in for composition rules.
 */

export const PASSWORD_MIN_LENGTH = 12;
export const PASSWORD_MAX_LENGTH = 128;
/** The lowest strength score a password may have. Scores run from 0 to 4. */
export const PASSWORD_MIN_SCORE = 3;
/**
 * The shortest single word of the name or email that must stay out of a password. Shorter
 * words are ordinary substrings of ordinary words, so only the whole name and the whole
 * address are checked for them.
 */
const CONTEXT_WORD_MIN_LENGTH = 5;
const CONTEXT_WHOLE_MIN_LENGTH = 4;

export type PasswordProblem =
  "short" | "long" | "contains-email" | "contains-name" | "common" | "weak";

export type PasswordContext = { email?: string; name?: string };

export type PasswordChecks = {
  /** Between the minimum and maximum length, counted in characters rather than bytes. */
  length: boolean;
  /** Does not contain the person's email or name. */
  context: boolean;
  /** Is not one of the commonly used passwords. */
  common: boolean;
  /** Scores at least PASSWORD_MIN_SCORE. */
  strong: boolean;
};

export type PasswordReport = {
  checks: PasswordChecks;
  /** 0 to 4. */
  score: number;
  /** The first rule broken, in the order the form lists them, or null. */
  problem: PasswordProblem | null;
  ok: boolean;
};

export function characterCount(value: string): number {
  return [...value].length;
}

function fold(value: string): string {
  return value.normalize("NFKC").toLowerCase();
}

/** Lowercase letters and digits only, accents removed, so punctuation cannot hide a name. */
function alphanumeric(value: string): string {
  return fold(value)
    .normalize("NFKD")
    .replace(/[^\p{L}\p{N}]/gu, "");
}

function words(value: string): string[] {
  return fold(value)
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);
}

function longEnough(token: string, minimum: number) {
  return characterCount(token) >= minimum;
}

function emailTokens(email: string): string[] {
  const clean = email.trim();
  if (!clean) return [];
  const at = clean.lastIndexOf("@");
  const local = at < 0 ? clean : clean.slice(0, at);
  const untagged = local.split("+")[0] ?? local;
  const tokens = [
    alphanumeric(clean),
    ...[local, untagged]
      .map(alphanumeric)
      .filter((token) => longEnough(token, CONTEXT_WHOLE_MIN_LENGTH)),
    ...words(untagged).filter((word) => longEnough(word, CONTEXT_WORD_MIN_LENGTH))
  ];
  return [...new Set(tokens.filter(Boolean))];
}

function nameTokens(name: string): string[] {
  const parts = words(name);
  const forward = parts.join("");
  const backward = [...parts].reverse().join("");
  const whole = [forward, backward].filter((token) => longEnough(token, CONTEXT_WHOLE_MIN_LENGTH));
  return [
    ...new Set([...whole, ...parts.filter((part) => longEnough(part, CONTEXT_WORD_MIN_LENGTH))])
  ];
}

function contextProblem(
  password: string,
  context: PasswordContext
): "contains-email" | "contains-name" | null {
  const flat = alphanumeric(password);
  if (!flat) return null;
  if (emailTokens(context.email ?? "").some((token) => flat.includes(token))) {
    return "contains-email";
  }
  if (nameTokens(context.name ?? "").some((token) => flat.includes(token))) {
    return "contains-name";
  }
  return null;
}

let wordRank: Map<string, number> | null = null;
let longSet: Set<string> | null = null;

function wordList() {
  if (!wordRank) {
    wordRank = new Map(COMMON_WORDS.split("\n").map((word, index) => [word, index]));
  }
  return wordRank;
}

function longList() {
  longSet ??= new Set(COMMON_LONG_PASSWORDS.split("\n"));
  return longSet;
}

/** Letters people swap for digits and symbols, undone so "p@ssw0rd" reads as "password". */
const LEET: Record<string, string> = {
  "0": "o",
  "1": "i",
  "3": "e",
  "4": "a",
  "5": "s",
  "7": "t",
  "@": "a",
  $: "s",
  "!": "i"
};

function unleet(value: string, one: "i" | "l"): string {
  let out = "";
  for (const char of value) out += char === "1" ? one : (LEET[char] ?? char);
  return out;
}

function isCommon(password: string): boolean {
  const folded = fold(password).trim();
  const long = longList();
  if (long.has(folded)) return true;
  const unleeted = unleet(folded, "i");
  return long.has(unleeted) || long.has(unleet(folded, "l"));
}

const KEYBOARD_ROWS = ["qwertyuiop", "asdfghjkl", "zxcvbnm", "1234567890"];
const KEYBOARD_RUNS = KEYBOARD_ROWS.flatMap((row) => [row, [...row].reverse().join("")]);

function poolSize(value: string): number {
  let pool = 0;
  if (/\p{Ll}/u.test(value)) pool += 26;
  if (/\p{Lu}/u.test(value)) pool += 26;
  if (/\p{N}/u.test(value)) pool += 10;
  if (/[\p{P}\p{S}\p{Z}]/u.test(value)) pool += 33;
  if (/[\p{Lo}\p{M}]/u.test(value)) pool += 100;
  return Math.max(pool, 10);
}

/**
 * Estimates how many bits of guessing work a password is worth. Each character costs
 * log2(pool) bits unless it sits in a pattern an attacker tries first: a run of one
 * character, a run that steps through the alphabet or the digits, a keyboard row, or a
 * common word. The cheapest split of the whole password is the estimate. This is a
 * heuristic with the same shape as zxcvbn's, at a small fraction of the size.
 */
export function estimateBits(password: string): number {
  const chars = [...fold(password)];
  const n = chars.length;
  if (n === 0) return 0;
  const perChar = Math.log2(poolSize(password));
  const ranks = wordList();
  const cost = new Array<number>(n + 1).fill(Number.POSITIVE_INFINITY);
  cost[0] = 0;
  const relax = (from: number, to: number, bits: number) => {
    const total = (cost[from] ?? Number.POSITIVE_INFINITY) + bits;
    if (total < (cost[to] ?? Number.POSITIVE_INFINITY)) cost[to] = total;
  };
  for (let i = 0; i < n; i += 1) {
    if (!Number.isFinite(cost[i])) continue;
    relax(i, i + 1, perChar);

    let run = 1;
    while (i + run < n && chars[i + run] === chars[i]) run += 1;
    for (let length = 3; length <= run; length += 1) {
      relax(i, i + length, perChar + Math.log2(length));
    }

    for (const step of [1, -1]) {
      let end = i + 1;
      while (
        end < n &&
        (chars[end]?.codePointAt(0) ?? 0) - (chars[end - 1]?.codePointAt(0) ?? 0) === step
      ) {
        end += 1;
      }
      for (let length = 3; length <= end - i; length += 1) {
        relax(i, i + length, perChar + 2 + Math.log2(length));
      }
    }

    for (let length = 4; length <= Math.min(n - i, 24); length += 1) {
      const slice = chars.slice(i, i + length).join("");
      if (KEYBOARD_RUNS.some((row) => row.includes(slice))) {
        relax(i, i + length, perChar + 3 + Math.log2(length));
      }
      if (length <= 11) {
        for (const variant of new Set([slice, unleet(slice, "i"), unleet(slice, "l")])) {
          const rank = ranks.get(variant);
          if (rank !== undefined) relax(i, i + length, Math.log2(rank + 2) + 1);
        }
      }
    }
  }
  return cost[n] ?? 0;
}

export function scoreFromBits(bits: number): number {
  if (bits < 28) return 0;
  if (bits < 40) return 1;
  if (bits < 50) return 2;
  if (bits < 64) return 3;
  return 4;
}

export function evaluatePassword(password: string, context: PasswordContext = {}): PasswordReport {
  const count = characterCount(password);
  const typed = count > 0;
  const lengthOk = count >= PASSWORD_MIN_LENGTH && count <= PASSWORD_MAX_LENGTH;
  // The estimate is quadratic in the worst case, and a form post can carry a megabyte, so only
  // the first PASSWORD_MAX_LENGTH characters are scored. Anything longer is refused anyway.
  const scored =
    count > PASSWORD_MAX_LENGTH ? [...password].slice(0, PASSWORD_MAX_LENGTH).join("") : password;
  const contextProblemFound = typed ? contextProblem(scored, context) : null;
  const common = typed && isCommon(scored);
  const score = typed ? scoreFromBits(estimateBits(scored)) : 0;
  const checks: PasswordChecks = {
    length: lengthOk,
    context: typed && !contextProblemFound,
    common: typed && !common,
    strong: typed && score >= PASSWORD_MIN_SCORE
  };
  let problem: PasswordProblem | null = null;
  if (count < PASSWORD_MIN_LENGTH) problem = "short";
  else if (count > PASSWORD_MAX_LENGTH) problem = "long";
  else if (contextProblemFound) problem = contextProblemFound;
  else if (common) problem = "common";
  else if (score < PASSWORD_MIN_SCORE) problem = "weak";
  return { checks, score, problem, ok: problem === null };
}

export function passwordProblem(
  password: string,
  context: PasswordContext = {}
): PasswordProblem | null {
  return evaluatePassword(password, context).problem;
}
