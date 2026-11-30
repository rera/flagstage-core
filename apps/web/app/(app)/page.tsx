import { redirect } from "next/navigation";

import { landingPath, requirePrincipal } from "../../src/guard";

export default async function HomePage() {
  redirect(await landingPath(await requirePrincipal()));
}
