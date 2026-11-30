import type { createAuth } from "./create-auth";
import { passwordProblem, type PasswordProblem } from "./password-policy";

type Auth = ReturnType<typeof createAuth>;

export type InvitedUserResult =
  { status: "created"; userId: string } | { status: "exists" } | { status: PasswordProblem };

/**
 * Creates the person an invitation was written for. The public sign-up endpoint
 * refuses every request, so this goes through Better Auth's own adapter and
 * hasher instead of writing rows. The address is trusted because the caller read
 * it from a pending invitation, never from a form; it is marked verified because
 * only the holder of the invitation link can reach this.
 *
 * Returns "exists" when the address already belongs to someone, including when
 * another request created it a moment earlier, so the caller can send the person
 * to sign in.
 */
export async function createInvitedUser(
  auth: Auth,
  input: { email: string; name: string; password: string }
): Promise<InvitedUserResult> {
  const email = input.email.trim().toLowerCase();
  const problem = passwordProblem(input.password, { email, name: input.name });
  if (problem) return { status: problem };
  const context = await auth.$context;
  if ((await context.internalAdapter.findUserByEmail(email))?.user) return { status: "exists" };
  const hash = await context.password.hash(input.password);
  let created;
  try {
    created = await context.internalAdapter.createUser(
      { email, name: input.name, emailVerified: true },
      { method: "email-password" }
    );
  } catch (error) {
    if ((await context.internalAdapter.findUserByEmail(email))?.user) return { status: "exists" };
    throw error;
  }
  try {
    await context.internalAdapter.linkAccount({
      userId: created.id,
      providerId: "credential",
      accountId: created.id,
      password: hash
    });
  } catch (error) {
    await context.internalAdapter.deleteUser(created.id).catch(() => undefined);
    throw error;
  }
  return { status: "created", userId: created.id };
}
