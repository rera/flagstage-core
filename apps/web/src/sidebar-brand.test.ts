import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { AppBrand } from "@flagstage/ui";

import { SidebarBrand } from "./sidebar-brand";

function sidebar(props: {
  logoSrc?: string | null;
  mark: "logo" | "flagstage" | "name";
  rail?: boolean;
  showName?: boolean;
}) {
  return renderToStaticMarkup(
    createElement(SidebarBrand, { href: "/", name: "Acme Sites", rail: false, ...props })
  );
}

describe("the sidebar logo slot", () => {
  it("holds a logo to a box of at most 48px by 184px, at its own aspect ratio", () => {
    const html = sidebar({ logoSrc: "/brand/logo?v=abc", mark: "logo" });
    expect(html).toContain('<img src="/brand/logo?v=abc"');
    for (const cls of ["h-auto", "w-auto", "max-h-12", "max-w-[184px]", "object-contain"]) {
      expect(html).toContain(cls);
    }
    expect(html).not.toMatch(/\bsize-\d/);
  });

  it("is a block of its own, not inline with the section title", () => {
    expect(sidebar({ logoSrc: "/brand/logo", mark: "logo" })).toMatch(/<a [^>]*class="block /);
  });

  it("shows the product name as text when no logo is set", () => {
    const html = sidebar({ mark: "name" });
    expect(html).toContain(">Acme Sites</span>");
    expect(html).not.toContain("<img");
    expect(html).not.toContain("<svg");
  });

  it("shows the name alongside the mark only when expanded and requested", () => {
    expect(sidebar({ mark: "flagstage", showName: true })).toContain(">Acme Sites</span>");
    expect(sidebar({ mark: "logo", logoSrc: "/brand/logo", showName: false })).not.toContain(
      ">Acme Sites</span>"
    );
    expect(sidebar({ mark: "flagstage", showName: true, rail: true })).not.toContain(
      ">Acme Sites</span>"
    );
  });

  it("shows a monogram, not the Flagstage mark, in the narrow rail", () => {
    const html = sidebar({ mark: "name", rail: true });
    expect(html).toContain(">A</span>");
    expect(html).not.toContain("<svg");
  });

  it("keeps the Flagstage mark while the product is still Flagstage", () => {
    expect(sidebar({ mark: "flagstage" })).toContain("<svg");
  });
});

describe("the sign-in brand", () => {
  const render = (props: Record<string, unknown>) =>
    renderToStaticMarkup(
      createElement(AppBrand, { variant: "auth", name: "Acme Sites", ...props })
    );

  it("holds the logo to a maximum height and width", () => {
    const html = render({ logoSrc: "/brand/logo", mark: "logo" });
    for (const cls of ["h-auto", "w-auto", "max-h-10", "max-w-[14rem]"]) {
      expect(html).toContain(cls);
    }
  });

  it("falls back to the product name text, with no mark, when no logo is set", () => {
    const html = render({ mark: "name", showName: false });
    expect(html).toContain(">Acme Sites</span>");
    expect(html).not.toContain("<img");
    expect(html).not.toContain("<svg");
  });

  it("can hide the name beside a logo", () => {
    const html = render({ logoSrc: "/brand/logo", mark: "logo", showName: false });
    expect(html).not.toContain(">Acme Sites</span>");
  });
});
