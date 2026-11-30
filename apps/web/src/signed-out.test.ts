import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  session: null as { user: { id: string; email: string; name: string } } | null
}));

vi.mock("./auth", () => ({ currentSession: async () => mocks.session }));
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: () => undefined }),
  headers: async () => new Headers()
}));
vi.mock("next/navigation", () => ({
  redirect: (path: string) => {
    throw new Error(`redirect:${path}`);
  },
  notFound: () => {
    throw new Error("not-found");
  }
}));
vi.mock("./actions", () => ({ signOut: async () => undefined }));
vi.mock("./app-shell", () => ({ AppShell: "app-shell" }));

const { requirePrincipal, requireSession } = await import("./guard");
const { ShellFrame } = await import("./shell-frame");
const { default: HomePage } = await import("../app/(app)/page");
const { default: NoAccessPage } = await import("../app/(app)/no-access/page");

describe("signed-out requests", () => {
  beforeEach(() => {
    mocks.session = null;
  });

  it("redirect the home page to sign-in", async () => {
    await expect(HomePage()).rejects.toThrow("redirect:/sign-in");
  });

  it("redirect the no-access page to sign-in", async () => {
    await expect(NoAccessPage()).rejects.toThrow("redirect:/sign-in");
  });

  it("redirect every guarded page to sign-in", async () => {
    await expect(requireSession()).rejects.toThrow("redirect:/sign-in");
    await expect(requirePrincipal()).rejects.toThrow("redirect:/sign-in");
  });

  it("never render the app shell, so there is no sidebar or Sign out", async () => {
    const element = await ShellFrame({ children: "invitation" });
    expect(element.type).toBe("main");
    expect(element.props.children).toBe("invitation");
  });

  it("keep the shell for a signed-in person", async () => {
    mocks.session = { user: { id: "user", email: "mia@example.com", name: "Mia" } };
    const element = await ShellFrame({ children: "page" });
    expect(element.type).toBe("app-shell");
    expect(element.props.person).toBe("Mia");
  });
});
