import { describe, expect, it } from "vitest";

import { NAME_MAX_LENGTH } from "@flagstage/auth";

import { INVITE_NAME_MAX_LENGTH } from "./invite-limits";

describe("invitation limits", () => {
  it("allows the longest name the profile page saves", () => {
    expect(INVITE_NAME_MAX_LENGTH).toBe(NAME_MAX_LENGTH * 2 + 1);
  });
});
