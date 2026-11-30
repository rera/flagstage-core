-- Platform branding. One row; null columns fall back to the deployment config.
-- Image bytes are in blob storage under brand/.
CREATE TABLE "brand_settings" (
  "id" text PRIMARY KEY,
  "product_name" text,
  "hide_wordmark" boolean,
  "logo_type" text,
  "logo_version" text,
  "favicon_type" text,
  "favicon_version" text,
  "primary_color" text,
  "accent_color" text,
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  "updated_by" text
);
