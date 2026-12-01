import { redirect } from "next/navigation";

import { accountHome, requireAccountScope } from "../../../../src/guard";

export default async function AccountHomePage({
  params
}: {
  params: Promise<{ accountSlug: string }>;
}) {
  const { accountSlug } = await params;
  const { principal, account: found } = await requireAccountScope(accountSlug);
  redirect(await accountHome(principal, found));
}
