import {
  BRAND_NAME_MAX,
  DEFAULT_BRAND_NAME,
  describeBrandImageRules,
  type BrandImageKind
} from "@flagstage/config";
import { getBrandSettings } from "@flagstage/core";
import { AppBrand, Button, Field, Panel, SettingsSection } from "@flagstage/ui";

import { resetBrandAction, saveBrandAction } from "../../../../../src/actions";
import { brandNow } from "../../../../../src/brand";
import { database } from "../../../../../src/guard";
import { SettingsPage } from "../../../../../src/settings-nav";

const problems: Record<string, string> = {
  productName: `Use a product name of ${BRAND_NAME_MAX} characters or fewer, without line breaks, quotes, or < >.`,
  logo: `The logo was not saved. ${describeBrandImageRules("logo")}`,
  favicon: `The favicon was not saved. ${describeBrandImageRules("favicon")}`,
  primaryColor:
    "The primary color was not saved. Use a #rrggbb color that is readable on white, or leave it blank.",
  accentColor: "The accent color was not saved. Use a #rrggbb color, or leave it blank.",
  unknown: "Branding was not saved. Try again."
};

function Check({
  name,
  label,
  checked,
  disabled
}: {
  name: string;
  label: string;
  checked: boolean;
  disabled?: boolean;
}) {
  return (
    <label className="flex items-center gap-3 text-sm">
      <input
        type="checkbox"
        name={name}
        defaultChecked={checked}
        disabled={disabled}
        className="size-4"
      />
      {label}
    </label>
  );
}

export default async function BrandSettingsPage({
  searchParams
}: {
  searchParams: Promise<{ error?: string; saved?: string }>;
}) {
  const query = await searchParams;
  const saved = await getBrandSettings(database());
  const brand = await brandNow();
  const images: Array<{ kind: BrandImageKind; label: string; has: boolean }> = [
    { kind: "logo", label: "Logo", has: Boolean(saved.logo) },
    { kind: "favicon", label: "Favicon (optional)", has: Boolean(saved.favicon) }
  ];
  return (
    <SettingsPage
      current="brand"
      description="The name and logo people see in place of the Flagstage defaults."
    >
      {query.error ? (
        <p role="alert" className="text-sm text-destructive">
          {problems[query.error] ?? problems.unknown}
        </p>
      ) : null}
      {query.saved ? (
        <p role="status" className="text-sm text-muted-foreground">
          Branding saved.
        </p>
      ) : null}
      <Panel title="Now showing">
        <AppBrand
          variant="auth"
          name={brand.name}
          logoSrc={brand.logoUrl}
          mark={brand.mark}
          showName={brand.showName}
          href="/admin/settings/brand"
        />
      </Panel>
      <form action={saveBrandAction} className="space-y-6">
        <SettingsSection
          title="Identity"
          description="The name and logo people see in place of the Flagstage defaults."
        >
          <Field
            id="productName"
            name="productName"
            label="Product name"
            maxLength={BRAND_NAME_MAX}
            defaultValue={saved.productName ?? ""}
            placeholder={DEFAULT_BRAND_NAME}
            hint="Shown on the sign-in page, in page titles, and in email. Leave blank to use the deployment config, then Flagstage."
          />
          {images.map((image) => (
            <div key={image.kind} className="space-y-2">
              <Field
                id={image.kind}
                name={image.kind}
                label={image.label}
                type="file"
                accept={
                  image.kind === "logo" ? "image/png,image/jpeg,image/webp" : "image/png,.ico"
                }
                hint={describeBrandImageRules(image.kind)}
              />
              {image.has ? (
                <Check
                  name={`remove${image.kind === "logo" ? "Logo" : "Favicon"}`}
                  label={`Remove the saved ${image.kind}`}
                  checked={false}
                />
              ) : null}
            </div>
          ))}
          <Check
            name="hideWordmark"
            label="Show only the logo, without the name beside it"
            checked={saved.hideWordmark ?? !brand.showName}
          />
          <p className="text-xs text-muted-foreground">
            Hiding the name needs a logo. Without one, the name stays.
          </p>
        </SettingsSection>
        <SettingsSection title="Colors" description="Optional. Blank keeps the neutral defaults.">
          {(["primary", "accent"] as const).map((kind) => (
            <Field
              key={kind}
              id={`${kind}Color`}
              name={`${kind}Color`}
              label={kind === "primary" ? "Primary color (optional)" : "Accent color (optional)"}
              defaultValue={saved[`${kind}Color`] ?? ""}
              placeholder="#1f4d3a"
              maxLength={7}
              pattern="#[0-9a-fA-F]{6}"
              autoComplete="off"
              spellCheck={false}
              hint={
                kind === "primary"
                  ? "Buttons, links, and focus rings. Must be readable on white. Blank keeps the neutral default."
                  : "Highlights and hover washes. Blank keeps the neutral default."
              }
            />
          ))}
        </SettingsSection>
        <div className="flex justify-end">
          <Button type="submit">Save</Button>
        </div>
      </form>
      <form action={resetBrandAction}>
        <Button type="submit" variant="outline">
          Reset to the deployment defaults
        </Button>
      </form>
    </SettingsPage>
  );
}
