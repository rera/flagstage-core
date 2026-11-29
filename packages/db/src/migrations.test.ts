import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

const root = join(dirname(fileURLToPath(import.meta.url)), "../drizzle");

describe("migrations", () => {
  const files = readdirSync(root)
    .filter((name) => name.endsWith(".sql"))
    .sort();

  it("have one file per number, with no gaps", () => {
    const numbers = files.map((name) => Number(name.slice(0, 4)));
    expect(numbers).toEqual(numbers.map((_, index) => index));
  });

  it("are all in the journal, in order, so two branches cannot both add the same number", () => {
    const journal = JSON.parse(readFileSync(join(root, "meta/_journal.json"), "utf8")) as {
      entries: Array<{ idx: number; tag: string }>;
    };
    expect(journal.entries.map((entry) => entry.tag)).toEqual(
      files.map((name) => name.replace(/\.sql$/, ""))
    );
    expect(journal.entries.map((entry) => entry.idx)).toEqual(files.map((_, index) => index));
  });
});
