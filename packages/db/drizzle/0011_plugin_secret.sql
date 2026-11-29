-- Server-side secrets for a site's plugins. The value is encrypted and bound to its slot.
CREATE TABLE "plugin_secret" (
  "site_id" text NOT NULL REFERENCES "site"("id") ON DELETE CASCADE,
  "plugin_id" text NOT NULL,
  "name" text NOT NULL,
  "ciphertext" text NOT NULL,
  "updated_by" text,
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY ("site_id", "plugin_id", "name")
);
