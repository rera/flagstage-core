import vm from "node:vm";

import { describe, expect, it } from "vitest";

import { PluginBuild } from "../build";
import { discoverPlugins } from "../discover";
import { getPlugin } from "../registry";
import "../index";
import { customTagFrom, syncThirdPartyScripts } from "./tags-import";

const SOURCE = "https://www.example.com/";

type Tag = {
  id: string;
  inline?: string;
  src?: string;
  attrs?: Record<string, string>;
  enabled: boolean;
  order: number;
  conditions: { include: { paths: string[] } };
};

const find = (pages: Array<{ path: string; html: string }>) =>
  discoverPlugins({ importer: "public", only: ["tags"], sourceUrl: SOURCE, pages });

const tagsOf = (result: ReturnType<typeof find>): Tag[] =>
  (result.config.plugins.tags?.settings as { customTags?: Tag[] } | undefined)?.customTags ?? [];

const widget = (url: string, extra = "") =>
  `<script>window.comments_config={page:'${url}'${extra}};(function(){var s=document.createElement('script');s.src='https://comments.vendor.example/embed.js';document.body.appendChild(s)})()</script>`;

describe("an inline snippet that creates a script element", () => {
  const tag = (code: string) => customTagFrom(`<script>${code}</script>`, SOURCE);

  it("is a tag when the address assigned to the element's src is third-party", () => {
    const found = tag(
      "var s=document.createElement('script');s.src='https://track.vendor.example/t.js';document.head.appendChild(s)"
    );
    expect(found?.name).toBe("track.vendor.example");
    expect(
      tag(
        "var s=document.createElement('script');s.setAttribute('src',\"//track.vendor.example/t.js\");document.head.appendChild(s)"
      )?.name
    ).toBe("track.vendor.example");
    expect(
      tag(
        "var u='https://track.vendor.example/t.js';var s=document.createElement('script');s.src=u;document.head.appendChild(s)"
      )?.name
    ).toBe("track.vendor.example");
    expect(
      tag(
        "var s=document.createElement('script');s.src='https://track.vendor.example/t.js?page='+encodeURIComponent(location.href);document.head.appendChild(s)"
      )?.name
    ).toBe("track.vendor.example");
  });

  it("is not a tag when it only mentions a third-party address", () => {
    const first =
      "var s=document.createElement('script');s.src='/js/widget.js';document.head.appendChild(s)";
    expect(tag(`${first};var docs='https://docs.vendor.example/guide/';`)).toBeNull();
    expect(tag(`${first};fetch('https://api.vendor.example/ping');`)).toBeNull();
    expect(tag(`${first}; // loaded from https://cdn.vendor.example/widget.js`)).toBeNull();
    expect(
      tag(
        "var s=document.createElement('script');s.src='https://static.example.com/app.js';var link='https://other.vendor.example/page';"
      )
    ).toBeNull();
  });

  it("is not a tag when the script element gets no address that can be read", () => {
    expect(
      tag(
        "var s=document.createElement('script');s.text='x()';var link='https://other.vendor.example/page';"
      )
    ).toBeNull();
    expect(
      tag(
        "var s=document.createElement('script');s.src=base+'/x.js';var link='https://other.vendor.example/page';"
      )
    ).toBeNull();
    expect(
      tag(
        "var s=document.createElement('script');s.src=('https:'==location.protocol?'https://a':'http://b')+'.vendor.example/x.js';"
      )
    ).toBeNull();
  });

  it("is not a tag when one of several script elements loads a first-party file", () => {
    expect(
      tag(
        "var a=document.createElement('script');a.src='https://track.vendor.example/t.js';var b=document.createElement('script');b.src='/js/own.js';"
      )
    ).toBeNull();
  });
});

describe("per-page snippets", () => {
  const post = (n: number, url = `https://www.example.com/blog/post-${n}/`) => ({
    path: `blog/post-${n}/index.html`,
    html: `<html><head></head><body><p>Post ${n}</p>${widget(url)}</body></html>`
  });

  it("become one tag scoped to the pages where the snippet appeared", () => {
    const result = find([post(1), post(2), post(3)]);
    const custom = tagsOf(result);
    expect(custom).toHaveLength(1);
    expect(custom[0]).toMatchObject({
      enabled: false,
      order: 0,
      conditions: { include: { paths: ["/blog/post-1", "/blog/post-2", "/blog/post-3"] } }
    });
    expect(custom[0]?.inline).toContain(
      "page:(window.location.origin+window.location.pathname.replace("
    );
    expect(custom[0]?.inline).not.toContain("post-1");
    for (const path of ["blog/post-1/index.html", "blog/post-3/index.html"]) {
      expect(result.replaced.get(path)).not.toContain("comments.vendor.example");
    }
  });

  it("parameterize a path as the page's path, and give the same id on every run", () => {
    const pages = [1, 2].map((n) => ({
      path: `blog/post-${n}.html`,
      html: `<body>${widget(`/blog/post-${n}.html`)}</body>`
    }));
    const first = tagsOf(find(pages));
    expect(first).toHaveLength(1);
    expect(first[0]?.inline).toContain("page:(window.location.pathname.replace(");
    expect(first[0]?.conditions.include.paths).toEqual(["/blog/post-1", "/blog/post-2"]);
    expect(tagsOf(find([...pages].reverse()))[0]?.id).toBe(first[0]?.id);
  });

  it("run only on the pages they came from, and read the page's address in the browser", () => {
    const result = find([post(1), post(2)]);
    const custom = tagsOf(result).map((tag) => ({ ...tag, enabled: true }));
    const build = PluginBuild.create({
      configText: JSON.stringify({
        version: 1,
        plugins: {
          seo: { enabled: false },
          tags: { enabled: true, settings: { customTags: custom } }
        }
      }),
      readFile: () => null
    });
    const html = "<html><head></head><body></body></html>";
    expect(build?.page("blog/post-2/index.html", html)).toContain(
      `<meta name="flagstage:scope" content="tags/custom-${custom[0]?.id}">`
    );
    expect(build?.page("about.html", html)).not.toContain("flagstage:scope");
    expect(build?.page("blog/post-3/index.html", html)).not.toContain("flagstage:scope");

    const window: { location: object; comments_config?: { page: string } } = {
      location: { origin: "https://new.example.org", pathname: "/blog/post-2/" }
    };
    vm.runInNewContext(String(custom[0]?.inline), {
      window,
      document: { createElement: () => ({}), body: { appendChild: () => undefined } }
    });
    expect(window.comments_config?.page).toBe("https://new.example.org/blog/post-2/");
  });

  it("do not collapse on another subdomain of the site's domain, or another spelling of the path", () => {
    for (const url of [
      (n: number) => `https://static.example.com/blog/post-${n}/`,
      (n: number) => `http://www.example.com/blog/post-${n}/`,
      (n: number) => `/blog/post-${n}`,
      (n: number) => `/blog/post-${n}/index.html`
    ]) {
      expect(tagsOf(find([post(1, url(1)), post(2, url(2))]))).toHaveLength(2);
    }
  });

  it("read /x, /x/, and /x/index.html as the same page at run time", () => {
    const custom = tagsOf(find([post(1, "/blog/post-1/"), post(2, "/blog/post-2/")]));
    const code = String(custom[0]?.inline);
    const read = (pathname: string) => {
      const window: { location: object; comments_config?: { page: string } } = {
        location: { origin: "https://new.example.org", pathname }
      };
      vm.runInNewContext(code, {
        window,
        document: { createElement: () => ({}), body: { appendChild: () => undefined } }
      });
      return window.comments_config?.page;
    };
    const expected = "/blog/post-2/";
    for (const pathname of ["/blog/post-2", "/blog/post-2/", "/blog/post-2/index.html"]) {
      expect(read(pathname)).toBe(expected);
    }
  });

  it("match a percent-encoded path as the build writes it", () => {
    const encoded = (n: number) => ({
      path: `caf%C3%A9-${n}/index.html`,
      html: `<body>${widget(`/caf%C3%A9-${n}/`)}</body>`
    });
    const custom = tagsOf(find([encoded(1), encoded(2)]));
    expect(custom).toHaveLength(1);
    expect(custom[0]?.conditions.include.paths).toEqual(["/caf%C3%A9-1", "/caf%C3%A9-2"]);
    const decodedForm = (n: number) => ({
      path: `caf%C3%A9-${n}/index.html`,
      html: `<body>${widget(`/café-${n}/`)}</body>`
    });
    expect(tagsOf(find([decodedForm(1), decodedForm(2)]))).toHaveLength(2);
  });

  it("do not collapse a path the browser would not report as written", () => {
    const accented = (n: number) => ({
      path: `café-${n}/index.html`,
      html: `<body>${widget(`/café-${n}/`)}</body>`
    });
    expect(tagsOf(find([accented(1), accented(2)]))).toHaveLength(2);
  });

  it("leave /index.htm as it is at run time, since only /index.html is the directory page", () => {
    const custom = tagsOf(find([post(1, "/blog/post-1/"), post(2, "/blog/post-2/")]));
    const window: { location: object; comments_config?: { page: string } } = {
      location: { origin: "https://new.example.org", pathname: "/blog/post-2/index.htm" }
    };
    vm.runInNewContext(String(custom[0]?.inline), {
      window,
      document: { createElement: () => ({}), body: { appendChild: () => undefined } }
    });
    expect(window.comments_config?.page).toBe("/blog/post-2/index.htm");
  });

  it("never throw on an id that a collapsed tag shares with a plain one", () => {
    const post = (n: number) => ({
      path: `blog/post-${n}/index.html`,
      html: `<body>${widget(`/blog/post-${n}/`)}</body>`
    });
    const result = find([post(1), post(2)]);
    const [collapsed] = tagsOf(result);
    const plain = {
      path: "plain.html",
      html: `<body><script>${collapsed?.inline}</script></body>`
    };
    const again = find([post(1), post(2), plain]);
    const custom = tagsOf(again);
    expect(custom).toHaveLength(3);
    expect(new Set(custom.map((tag) => tag.id)).size).toBe(custom.length);
    expect(custom.every((tag) => tag.conditions === undefined)).toBe(true);
    expect(() =>
      getPlugin("tags")!.settings.parse(again.config.plugins.tags?.settings ?? {})
    ).not.toThrow();
  });

  it("leave a string that is an object key alone", () => {
    const keyed = (n: number) => ({
      path: `blog/post-${n}/index.html`,
      html: `<body><script>window.cfg={'/blog/post-${n}/':1,other:'/blog/post-${n}/'};(function(){var s=document.createElement('script');s.src='https://comments.vendor.example/embed.js';document.body.appendChild(s)})()</script></body>`
    });
    expect(tagsOf(find([keyed(1), keyed(2)]))).toHaveLength(2);
    const loose = (n: number) => ({
      path: `blog/post-${n}/index.html`,
      html: `<body><script>window.cfg={other:'/blog/post-${n}/'};(function(){var s=document.createElement('script');s.src='https://comments.vendor.example/embed.js';document.body.appendChild(s)})()</script></body>`
    });
    expect(tagsOf(find([loose(1), loose(2)]))).toHaveLength(1);
  });

  it("stay separate tags when anything but the page's own address differs", () => {
    const result = find([
      {
        path: "blog/post-1/index.html",
        html: `<body>${widget("https://www.example.com/blog/post-1/", ",id:'post-1'")}</body>`
      },
      {
        path: "blog/post-2/index.html",
        html: `<body>${widget("https://www.example.com/blog/post-2/", ",id:'post-2'")}</body>`
      }
    ]);
    const custom = tagsOf(result);
    expect(custom).toHaveLength(2);
    expect(custom.map((tag) => tag.conditions)).toEqual([undefined, undefined]);
    expect(String(custom[0]?.inline)).toContain("https://www.example.com/blog/post-1/");
  });

  it("stay separate when the value is another page, another site, or has a query", () => {
    for (const url of [
      (n: number) => `https://www.example.com/blog/post-${n}/?ref=x`,
      (n: number) => `https://other.vendor.example/blog/post-${n}/`,
      (n: number) => `https://www.example.com/blog/post-${n + 1}/`,
      (n: number) => `/blog/post-${n}#comments`
    ]) {
      expect(tagsOf(find([post(1, url(1)), post(2, url(2))]))).toHaveLength(2);
    }
  });

  it("never treat the home page's path as a page's own", () => {
    const result = find([
      { path: "index.html", html: `<body>${widget("/")}</body>` },
      { path: "about/index.html", html: `<body>${widget("/about/")}</body>` },
      { path: "visit/index.html", html: `<body>${widget("/visit/")}</body>` }
    ]);
    const custom = tagsOf(result);
    expect(custom).toHaveLength(2);
    expect(custom.find((tag) => tag.conditions?.include.paths.length)?.conditions).toEqual({
      include: { paths: ["/about", "/visit"] }
    });
  });

  it("stay separate when a page's path cannot be a condition", () => {
    const result = find([
      { path: "my page/index.html", html: `<body>${widget("/my%20page/")}</body>` },
      { path: "other page/index.html", html: `<body>${widget("/other%20page/")}</body>` }
    ]);
    expect(tagsOf(result)).toHaveLength(2);
  });

  it("are left as separate tags when the code is not plainly readable", () => {
    const page = (n: number) => ({
      path: `blog/post-${n}/index.html`,
      html: `<body><script>var u=\`https://www.example.com/blog/post-${n}/\`;(function(){var s=document.createElement('script');s.src='https://comments.vendor.example/embed.js';document.body.appendChild(s)})()</script></body>`
    });
    expect(tagsOf(find([page(1), page(2)]))).toHaveLength(2);
  });

  it("keep one tag for a snippet that is the same on every page, and a lone page keeps its own", () => {
    const same = '<script src="https://chat.vendor.example/w.js" async></script>';
    const result = find([
      { path: "a.html", html: `<body>${same}</body>` },
      { path: "b.html", html: `<body>${same}</body>` },
      post(1)
    ]);
    const custom = tagsOf(result);
    expect(custom).toHaveLength(2);
    expect(custom.every((tag) => tag.conditions === undefined)).toBe(true);
    expect(String(custom[1]?.inline)).toContain("https://www.example.com/blog/post-1/");
  });

  it("add to the tags a person set, and keep their conditions", () => {
    const result = discoverPlugins({
      importer: "public",
      only: ["tags"],
      sourceUrl: SOURCE,
      existing: {
        version: 1,
        plugins: {
          tags: {
            enabled: true,
            source: "manual",
            settings: { customTags: [{ id: "mine", inline: "x()", consent: "functional" }] }
          }
        }
      },
      pages: [post(1), post(2)]
    });
    const custom = tagsOf(result);
    expect(custom.map((tag) => tag.id)).toHaveLength(2);
    expect(custom[0]?.id).toBe("mine");
    expect(custom[1]?.conditions.include.paths).toEqual(["/blog/post-1", "/blog/post-2"]);
  });
});

describe("scripts that load in place from a third party", () => {
  const found = (html: string) => syncThirdPartyScripts(html, SOURCE).map((item) => item.src);

  it("lists a script with a third-party address and no async, defer, or module type", () => {
    expect(
      found(
        '<script src="https://js.payments.example/v3/"></script><script src="//ads.vendor.example/a.js"></script><script src="http://old.vendor.example/a.js"></script>'
      )
    ).toEqual([
      "https://js.payments.example/v3/",
      "https://ads.vendor.example/a.js",
      "http://old.vendor.example/a.js"
    ]);
  });

  it("lists a document.write snippet that writes a third-party script", () => {
    expect(
      found(
        `<script>document.write('<script src="https://ads.vendor.example/a.js"><\\/script>');</script>`
      )
    ).toEqual(["https://ads.vendor.example/a.js"]);
  });

  it("lists a loader snippet whose script address is passed in as an argument", () => {
    const hotjar =
      "<script>(function(h,o,t,j,a,r){h.hj=h.hj||function(){(h.hj.q=h.hj.q||[]).push(arguments)};a=o.getElementsByTagName('head')[0];r=o.createElement('script');r.async=1;r.src=t+h.id+j;a.appendChild(r);})(window,document,'https://static.vendor.example/c/hot-','.js?sv=6');</script>";
    expect(found(hotjar)).toEqual(["https://static.vendor.example/c/hot-"]);
    expect(customTagFrom(hotjar, SOURCE)).toBeNull();
  });

  it("leaves out a loader snippet that loads a first-party file and only mentions another address", () => {
    expect(
      found(
        "<script>var s=document.createElement('script');s.src='/js/widget.js';document.head.appendChild(s);var docs='https://docs.vendor.example/guide/';</script>"
      )
    ).toEqual([]);
  });

  it("leaves out what is first-party, async, deferred, a module, a library, a consent manager, or not live", () => {
    expect(
      found(`
<script src="/local.js"></script>
<script src="https://static.example.com/app.js"></script>
<script async src="https://a.vendor.example/a.js"></script>
<script defer src="https://b.vendor.example/b.js"></script>
<script type="module" src="https://c.vendor.example/c.js"></script>
<script src="https://cdn.jsdelivr.net/npm/lib@1/lib.min.js"></script>
<script src="https://consent.cookiebot.com/uc.js"></script>
<script type="application/ld+json">{"url":"https://d.vendor.example/"}</script>
<script>var link='https://e.vendor.example/page';</script>
<script>document.write('<p>hello</p>');</script>
<!-- <script src="https://f.vendor.example/f.js"></script> -->
<noscript><script src="https://g.vendor.example/g.js"></script></noscript>`)
    ).toEqual([]);
  });

  it("finds nothing without the address of the source site", () => {
    expect(
      syncThirdPartyScripts('<script src="https://js.payments.example/v3/"></script>', undefined)
    ).toEqual([]);
  });
});
