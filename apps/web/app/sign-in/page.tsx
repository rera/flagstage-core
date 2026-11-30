import { AppBrand, Card, t } from "@flagstage/ui";

import { currentBrand } from "../../src/brand";
import { Page } from "../../src/page";
import { safeReturnPath } from "../../src/return-path";
import { SignInForm } from "../../src/sign-in-form";

export default async function SignInPage({
  searchParams
}: {
  searchParams: Promise<{ error?: string; reset?: string; next?: string }>;
}) {
  const params = await searchParams;
  const brand = await currentBrand();
  return (
    <div id="content" className="flex min-h-dvh flex-col bg-[var(--wash)]">
      <Page className="flex flex-1 items-center justify-center">
        <Card className="w-full max-w-md rounded-[10px] p-6 sm:p-8">
          <div className="flex flex-col gap-6">
            <div className="flex flex-col items-center gap-4 text-center">
              <AppBrand
                variant="auth"
                name={brand.name}
                logoSrc={brand.logoUrl}
                mark={brand.mark}
                showName={brand.showName}
              />
              <div className="space-y-2">
                <h1 className="text-[22px] leading-tight font-semibold tracking-tight">
                  {t("nav.signIn")}
                </h1>
                <p className="text-sm text-balance text-muted-foreground">
                  {t("signIn.description")}
                </p>
              </div>
            </div>
            <SignInForm
              failed={Boolean(params.error)}
              reset={params.reset === "done" ? "done" : params.reset ? "sent" : undefined}
              next={safeReturnPath(params.next, "")}
            />
          </div>
        </Card>
      </Page>
    </div>
  );
}
