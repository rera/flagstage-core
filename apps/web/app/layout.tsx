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

// Next's development overlay pins an issues badge to the bottom-left corner once a page logs an
// error, and it sits over the user menu. The browser tests turn it off so a stray dev error cannot
// make a click on the menu miss. A production build has no overlay, so this does nothing there.
const hideDevOverlay = process.env.FLAGSTAGE_E2E === "1";

export default async function RootLayout({ children }: { children: ReactNode }) {
  const brand = await currentBrand();
  return (
    <html lang="en" className={`${plexSans.variable} ${plexMono.variable}`}>
      {/* The css is built only from colors that passed the #rrggbb check. */}
      {brand.css || hideDevOverlay ? (
        <head>
          {brand.css ? <style dangerouslySetInnerHTML={{ __html: brand.css }} /> : null}
          {hideDevOverlay ? (
            <style
              dangerouslySetInnerHTML={{ __html: "nextjs-portal { display: none !important; }" }}
            />
          ) : null}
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
