import { describe, expect, it } from "vitest";

import { COMMON_LONG_PASSWORDS, COMMON_WORDS } from "./common-passwords";
import {
  PASSWORD_MAX_LENGTH,
  PASSWORD_MIN_LENGTH,
  PASSWORD_MIN_SCORE,
  characterCount,
  estimateBits,
  evaluatePassword,
  passwordProblem,
  scoreFromBits
} from "./password-policy";

const context = { email: "mia.park@example.com", name: "Mia Park" };

describe("length", () => {
  it("asks for 12 to 128 characters", () => {
    expect(PASSWORD_MIN_LENGTH).toBe(12);
    expect(PASSWORD_MAX_LENGTH).toBe(128);
    expect(passwordProblem("short", context)).toBe("short");
    expect(passwordProblem("", context)).toBe("short");
    expect(passwordProblem("zq8Lm2vXp9a", context)).toBe("short");
    expect(passwordProblem("zq8Lm2vXp9aT", context)).toBeNull();
    const long = "zq8Lm2vXp9aT".repeat(11);
    expect(passwordProblem(long.slice(0, 128), context)).toBeNull();
    expect(passwordProblem(long.slice(0, 129), context)).toBe("long");
  });

  it("counts characters, not UTF-16 units, so a short emoji password is still short", () => {
    expect(characterCount("😀😀😀😀😀😀")).toBe(6);
    expect(passwordProblem("😀😀😀😀😀😀", context)).toBe("short");
  });
});

describe("composition", () => {
  it("does not require a character class", () => {
    for (const password of [
      "correct horse battery staple",
      "violetgraniteumbrellapaper",
      "ZQ8LM2VXP9AT7KRW",
      "zqlmvxpatkrwhgfd"
    ]) {
      expect(passwordProblem(password, context), password).toBeNull();
    }
  });

  it("accepts spaces and non-ASCII characters", () => {
    expect(passwordProblem("la contraseña más larga 2", context)).toBeNull();
    expect(passwordProblem("紫色花岗岩伞纸张蓝天白云绿草", context)).toBeNull();
  });
});

describe("the email and the name", () => {
  it("refuses a password that holds the email, in any case or with punctuation", () => {
    for (const password of [
      "mia.park@example.com",
      "MIA.PARK@EXAMPLE.COM",
      "xx-mia.park-xx-1957",
      "m-i-a-p-a-r-k-2024-ok",
      "violet-MiaPark-granite"
    ]) {
      expect(passwordProblem(password, context), password).toBe("contains-email");
    }
  });

  it("ignores a +tag when looking for the local part", () => {
    const tagged = { email: "mia.park+news@example.com" };
    expect(passwordProblem("violet-MiaPark-granite", tagged)).toBe("contains-email");
    expect(passwordProblem("violet-miaparknews-granite", tagged)).toBe("contains-email");
  });

  it("refuses a password that holds the name, in either order, or a long part of it", () => {
    const named = { email: "x@example.org", name: "Mia Parkinson" };
    for (const password of [
      "violet-MiaParkinson-granite",
      "violet-parkinson-mia-granite",
      "violet-PARKINSON-granite"
    ]) {
      expect(passwordProblem(password, named), password).toBe("contains-name");
    }
  });

  it("lets a short part of a name appear, since it is an ordinary substring", () => {
    expect(passwordProblem("violet-park-granite-umbrella", { name: "Mia Park" })).toBeNull();
    expect(passwordProblem("violet-mia-granite-umbrella", { name: "Mia Park" })).toBeNull();
    expect(passwordProblem("violet-ed-granite-umbrella-9", { email: "ed@example.com" })).toBeNull();
  });

  it("checks the whole address even when the local part is short", () => {
    expect(passwordProblem("ED@Example.com", { email: "ed@example.com" })).toBe("contains-email");
    expect(passwordProblem("ED@Example.com-ok-1", { email: "ed@example.com" })).toBe(
      "contains-email"
    );
  });

  it("does nothing without a name or email", () => {
    expect(passwordProblem("violet-MiaPark-granite", {})).toBeNull();
    expect(passwordProblem("violet-MiaPark-granite")).toBeNull();
  });
});

describe("common passwords", () => {
  it("bundles a compact list", () => {
    expect(COMMON_WORDS.length + COMMON_LONG_PASSWORDS.length).toBeLessThan(120_000);
    expect(COMMON_LONG_PASSWORDS.split("\n").every((entry) => [...entry].length >= 12)).toBe(true);
  });

  it("refuses a listed password however it is cased or leet-spelled", () => {
    const listed = COMMON_LONG_PASSWORDS.split("\n").find((entry) => /^[a-z0-9]+$/.test(entry));
    expect(listed).toBeDefined();
    expect(passwordProblem(listed as string, context)).toBe("common");
    expect(passwordProblem((listed as string).toUpperCase(), context)).toBe("common");
    expect(passwordProblem("1q2w3e4r5t6y", context)).toBe("common");
    expect(passwordProblem("1Q2W3E4R5T6Y", context)).toBe("common");
  });

  it("refuses a keyboard run, a repeat, and a counting sequence", () => {
    for (const password of ["qwertyuiopas", "aaaaaaaaaaaa", "123456789012", "abcdefghijkl"]) {
      expect(passwordProblem(password, context), password).not.toBeNull();
    }
  });
});

describe("strength", () => {
  it("scores patterns an attacker tries first as weak", () => {
    for (const password of [
      "passwordpassword",
      "Password1234!",
      "iloveyou1234567",
      "Welcome2024Welcome",
      "monkeyMonkey!7x",
      "hunter2hunter2",
      "bluebluebluebluebl",
      "vwxyzabcdefg"
    ]) {
      const report = evaluatePassword(password, context);
      expect(report.score, password).toBeLessThan(PASSWORD_MIN_SCORE);
      expect(report.problem, password).not.toBeNull();
    }
  });

  it("scores long phrases and random strings as strong", () => {
    for (const password of [
      "violet-granite-umbrella-42",
      "correct horse battery staple",
      "zq8Lm2vXp9aT",
      "g7#kP2$mQ9!xL4"
    ]) {
      const report = evaluatePassword(password, context);
      expect(report.score, password).toBeGreaterThanOrEqual(PASSWORD_MIN_SCORE);
      expect(report.ok, password).toBe(true);
    }
  });

  it("is monotone in the bit estimate and the score thresholds", () => {
    expect(scoreFromBits(0)).toBe(0);
    expect(scoreFromBits(27.9)).toBe(0);
    expect(scoreFromBits(28)).toBe(1);
    expect(scoreFromBits(40)).toBe(2);
    expect(scoreFromBits(50)).toBe(3);
    expect(scoreFromBits(64)).toBe(4);
    expect(estimateBits("")).toBe(0);
    expect(estimateBits("zq8Lm2vXp9aT")).toBeLessThan(estimateBits("zq8Lm2vXp9aTkR4w"));
  });

  it("stays fast for the longest accepted password", () => {
    const started = performance.now();
    evaluatePassword("zq8Lm2vXp9aT".repeat(11).slice(0, PASSWORD_MAX_LENGTH), context);
    expect(performance.now() - started).toBeLessThan(500);
  });

  it("refuses an oversized post quickly instead of scoring all of it", () => {
    const started = performance.now();
    expect(evaluatePassword("a".repeat(1_000_000), context).problem).toBe("long");
    expect(performance.now() - started).toBeLessThan(500);
  });
});

describe("the report", () => {
  it("shows every check unmet for an empty password", () => {
    expect(evaluatePassword("", context)).toEqual({
      checks: { length: false, context: false, common: false, strong: false },
      score: 0,
      problem: "short",
      ok: false
    });
  });

  it("reports each check on its own, so a checklist can tick them independently", () => {
    const tooShortButFine = evaluatePassword("zq8Lm2vXp9a", context);
    expect(tooShortButFine.checks).toMatchObject({ length: false, context: true, common: true });
    const named = evaluatePassword("violet-MiaPark-granite", context);
    expect(named.checks).toMatchObject({ length: true, context: false, common: true });
    const weak = evaluatePassword("bluebluebluebluebl", context);
    expect(weak.checks).toMatchObject({ length: true, context: true, common: true, strong: false });
  });

  it("names the first broken rule in the order the form lists them", () => {
    expect(evaluatePassword("mia.park@x", context).problem).toBe("short");
    expect(evaluatePassword("qwertyuiopmia.park", context).problem).toBe("contains-email");
  });
});
