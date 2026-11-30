import type { Metadata } from "next";
import type { ReactNode } from "react";

import { loadConfig } from "@flagstage/config";
import { t } from "@flagstage/ui";
import { plexMono, plexSans } from "@flagstage/ui/fonts";

import { currentBrand } from "../src/brand";
import { brandMetadata } from "../src/brand-metadata";
import "./globals.css";

// The title and icon come from the saved brand, so no page is rendered ahead of time.
export const dynamic = "force-dynamic";

export async function generateMetadata(): Promise<Metadata> {
  let origin: string | undefined;
  try {
    origin = loadConfig().APP_URL;
  } catch {
    // Share-card addresses stay relative when the config cannot be read.
  }
  return brandMetadata(await currentBrand(), t("app.tagline"), origin);
}

export default async function RootLayout({ children }: { children: ReactNode }) {
  const brand = await currentBrand();
  return (
    <html lang="en" className={`${plexSans.variable} ${plexMono.variable}`}>
      {/* The css is built only from colors that passed the #rrggbb check. */}
      {brand.css ? (
        <head>
          <style dangerouslySetInnerHTML={{ __html: brand.css }} />
        </head>
      ) : null}
      <body className={`${plexSans.className} min-h-dvh bg-background text-foreground antialiased`}>
        <a className="skip" href="#content">
          {t("nav.skip")}
        </a>
        {children}
      </body>
    </html>
  );
}
