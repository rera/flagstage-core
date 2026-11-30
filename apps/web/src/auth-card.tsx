import type { ReactNode } from "react";

import { AppBrand, Card } from "@flagstage/ui";

import { currentBrand } from "./brand";

/** The centered card the sign-in, password reset, and invitation pages share. */
export async function AuthCard({
  title,
  description,
  children,
  landmark = true
}: {
  title: string;
  description?: string;
  children: ReactNode;
  /** Whether this wrapper is the skip-link target. A page already inside one passes false. */
  landmark?: boolean;
}) {
  const brand = await currentBrand();
  return (
    <div
      id={landmark ? "content" : undefined}
      className="relative flex min-h-dvh items-center justify-center bg-[#eef0f5] p-4 sm:p-8"
    >
      <div
        aria-hidden
        className="pointer-events-none absolute inset-0 bg-[radial-gradient(ellipse_at_top,oklch(0.4_0.1_265/0.07),transparent_55%)]"
      />
      <Card className="relative w-full max-w-md p-6 shadow-[0_12px_40px_rgba(17,22,32,0.08)] sm:p-8">
        <div className="flex flex-col gap-6">
          <div className="flex flex-col items-center gap-3 text-center">
            <AppBrand
              variant="auth"
              name={brand.name}
              logoSrc={brand.logoUrl}
              mark={brand.mark}
              showName={brand.showName}
            />
            <div className="space-y-2">
              <h1 className="text-2xl font-semibold tracking-tight">{title}</h1>
              {description ? (
                <p className="text-sm text-balance text-muted-foreground">{description}</p>
              ) : null}
            </div>
          </div>
          {children}
        </div>
      </Card>
    </div>
  );
}
