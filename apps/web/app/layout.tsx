import type { Metadata } from "next";
import type { ReactNode } from "react";

import { t } from "@flagstage/ui";
import { plexMono, plexSans } from "@flagstage/ui/fonts";

import { currentBrand } from "../src/brand";
import "./globals.css";

// The title and icon come from the saved brand, so no page is rendered ahead of time.
export const dynamic = "force-dynamic";

export async function generateMetadata(): Promise<Metadata> {
  const brand = await currentBrand();
  return {
    title: brand.title,
    description: t("app.tagline"),
    icons: brand.faviconUrl ? { icon: brand.faviconUrl } : undefined
  };
}

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" className={`${plexSans.variable} ${plexMono.variable}`}>
      <body className={`${plexSans.className} min-h-dvh bg-background text-foreground antialiased`}>
        <a className="skip" href="#content">
          {t("nav.skip")}
        </a>
        {children}
      </body>
    </html>
  );
}
