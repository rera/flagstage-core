import { describe, expect, it } from "vitest";

import { accountHomePath } from "./account-home";

const pier = { id: "site-pier", name: "Pier" };
const waterfront = { id: "site-waterfront", name: "Waterfront" };

describe("accountHomePath", () => {
  it("lists the sites for someone who can read the account and has several", () => {
    expect(
      accountHomePath({ slug: "harbor", canReadAccount: true, sites: [waterfront, pier] })
    ).toBe("/a/harbor/sites");
  });

  it("opens the only site that can be opened", () => {
    expect(accountHomePath({ slug: "harbor", canReadAccount: true, sites: [pier] })).toBe(
      "/a/harbor/sites/site-pier"
    );
    expect(accountHomePath({ slug: "harbor", canReadAccount: false, sites: [pier] })).toBe(
      "/a/harbor/sites/site-pier"
    );
  });

  it("opens the remembered site while it can still be opened", () => {
    expect(
      accountHomePath({
        slug: "harbor",
        canReadAccount: true,
        sites: [pier, waterfront],
        remembered: "site-waterfront"
      })
    ).toBe("/a/harbor/sites/site-waterfront");
    expect(
      accountHomePath({
        slug: "harbor",
        canReadAccount: true,
        sites: [pier, waterfront],
        remembered: "site-gone"
      })
    ).toBe("/a/harbor/sites");
  });

  it("never sends someone without account access to the All sites page", () => {
    expect(
      accountHomePath({ slug: "harbor", canReadAccount: false, sites: [waterfront, pier] })
    ).toBe("/a/harbor/sites/site-pier");
    expect(
      accountHomePath({
        slug: "harbor",
        canReadAccount: false,
        sites: [waterfront, pier],
        remembered: "site-waterfront"
      })
    ).toBe("/a/harbor/sites/site-waterfront");
  });

  it("has nowhere to go when nothing can be opened and the account page is closed too", () => {
    expect(accountHomePath({ slug: "harbor", canReadAccount: false, sites: [] })).toBe(
      "/no-access"
    );
  });
});
