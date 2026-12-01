import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { StatRow } from "@flagstage/ui";

function render(count: number) {
  return renderToStaticMarkup(
    createElement(StatRow, {
      items: Array.from({ length: count }, (_item, index) => ({
        label: `Figure ${index}`,
        value: index
      }))
    })
  );
}

describe("StatRow", () => {
  it("is one column below the sm breakpoint and one column per figure from it", () => {
    const html = render(3);
    expect(html).toContain("grid-cols-1");
    expect(html).toContain("sm:[grid-template-columns:repeat(var(--stat-columns),minmax(0,1fr))]");
    expect(html).toContain("--stat-columns:3");
  });

  it("puts its hairline between figures on the horizontal axis when stacked", () => {
    const html = render(2);
    expect(html).toContain("divide-y");
    expect(html).toContain("sm:divide-x");
    expect(html).toContain("sm:divide-y-0");
  });

  it("sets no column template that would apply at every width", () => {
    expect(render(2)).not.toMatch(/style="[^"]*grid-template-columns/);
  });
});
