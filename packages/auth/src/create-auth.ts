import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { betterAuth } from "better-auth";

import { user as userTable, type Database } from "@flagstage/db";

import * as schema from "@flagstage/db";

import { PASSWORD_MAX_LENGTH } from "./password-policy";

const authTables = {
  user: schema.user,
  session: schema.session,
  verification: schema.verification,
  auth_account: schema.authAccount
};

export type CreateAuthInput = {
  database: Database;
  secret: string;
  baseURL: string;
  emailAndPassword: boolean;
  trustedOrigins?: string[];
};

export function createAuth(input: CreateAuthInput) {
  return betterAuth({
    secret: input.secret,
    baseURL: input.baseURL,
    trustedOrigins: input.trustedOrigins,
    // Passwords are set only through the app's own reset, profile, and invitation actions, which
    // apply the password policy. Better Auth's endpoints would accept any 8 to 128 characters.
    disabledPaths: ["/change-password", "/reset-password", "/request-password-reset"],
    database: drizzleAdapter(input.database, {
      provider: "pg",
      camelCase: true,
      schema: authTables
    }),
    account: {
      modelName: "auth_account"
    },
    user: {
      additionalFields: {
        orgRole: {
          type: "string",
          required: false,
          defaultValue: "none",
          input: false,
          fieldName: "org_role"
        },
        orgRoleSource: {
          type: "string",
          required: false,
          defaultValue: "none",
          input: false,
          fieldName: "org_role_source"
        }
      }
    },
    emailAndPassword: {
      enabled: input.emailAndPassword,
      // Accounts exist only by invitation, the first-admin bootstrap, or the CLI. The public
      // sign-up endpoint would let anyone claim an address before its owner accepts an invite.
      disableSignUp: true,
      // Better Auth measures UTF-16 code units and the policy counts characters, which can take
      // two units each, so sign-in must allow twice the policy's maximum.
      maxPasswordLength: PASSWORD_MAX_LENGTH * 2
    }
  });
}

export async function countUsers(database: Database): Promise<number> {
  const rows = await database.select({ id: userTable.id }).from(userTable);
  return rows.length;
}
