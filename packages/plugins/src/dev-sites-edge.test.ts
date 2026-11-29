import { describe, expect, it } from "vitest";

import { edgeAction } from "../../../script/dev-sites-edge.mjs";

describe("dev sites edge rules", () => {
  it("canonicalizes unaligned offset requests and preserves unrelated query parameters", () => {
    const action = edgeAction(
      [
        {
          kind: "query-rewrite",
          path: "/stories/all",
          param: "offset",
          mode: "offset",
          size: 12,
          to: "/stories/all/page/{n}/"
        }
      ],
      "/stories/all",
      new URLSearchParams("offset=13&view=grid")
    );

    expect(action).toEqual({
      redirect: "/stories/all?offset=12&view=grid",
      status: 301
    });
  });
});
