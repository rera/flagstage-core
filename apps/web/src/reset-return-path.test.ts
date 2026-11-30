import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  reset: vi.fn(),
  create: vi.fn()
}));

class Redirect extends Error {
  constructor(readonly to: string) {
    super(`redirect ${to}`);
  }
}

vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Redirect(to);
  }
}));

vi.mock("next/cache", () => ({ revalidatePath: () => undefined }));
vi.mock("next/server", () => ({ after: () => undefined }));

vi.mock("./guard", () => ({ database: () => ({}), requirePrincipal: async () => ({}) }));
vi.mock("./auth", () => ({ currentSession: async () => null }));
vi.mock("./brand", () => ({ brandNow: async () => ({}) }));

vi.mock("@flagstage/auth", () => ({
  AVATAR_MAX_BYTES: 1,
  changePassword: vi.fn(),
  createPasswordResetToken: mocks.create,
  removeAvatar: vi.fn(),
  resetPasswordWithToken: mocks.reset,
  setAvatar: vi.fn(),
  updateProfileNames: vi.fn()
}));

const { requestPasswordReset, resetPasswordAction } = await import("./profile-actions");

async function outcome(run: () => Promise<unknown>) {
  try {
    await run();
  } catch (error) {
    if (error instanceof Redirect) return error.to;
    throw error;
  }
  return "returned";
}

function form(fields: Record<string, string>) {
  const data = new FormData();
  for (const [name, value] of Object.entries(fields)) data.set(name, value);
  return data;
}

describe("password reset keeps the return path", () => {
  beforeEach(() => mocks.reset.mockReset());

  it("after asking for a reset link", async () => {
    const to = await outcome(() =>
      requestPasswordReset(form({ email: "mia@example.com", next: "/invitations/tok" }))
    );
    expect(to).toBe("/sign-in?reset=sent&next=%2Finvitations%2Ftok");
  });

  it("after choosing a new password", async () => {
    mocks.reset.mockResolvedValue("ok");
    const to = await outcome(() =>
      resetPasswordAction(
        form({ token: "t", password: "p", confirm: "p", next: "/invitations/tok" })
      )
    );
    expect(to).toBe("/sign-in?reset=done&next=%2Finvitations%2Ftok");
  });

  it("when the new password is refused", async () => {
    mocks.reset.mockResolvedValue("short");
    const to = await outcome(() =>
      resetPasswordAction(
        form({ token: "t", password: "p", confirm: "p", next: "/invitations/tok" })
      )
    );
    expect(to).toBe("/reset-password/t?error=short&next=%2Finvitations%2Ftok");
  });

  it("without a return path, or with an unsafe one, as before", async () => {
    mocks.reset.mockResolvedValue("ok");
    expect(
      await outcome(() => resetPasswordAction(form({ token: "t", password: "p", confirm: "p" })))
    ).toBe("/sign-in?reset=done");
    expect(
      await outcome(() =>
        resetPasswordAction(
          form({ token: "t", password: "p", confirm: "p", next: "//evil.example.org" })
        )
      )
    ).toBe("/sign-in?reset=done");
  });
});
