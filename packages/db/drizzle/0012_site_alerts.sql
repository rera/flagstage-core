-- Site-wide alerts, managed in the admin. The time window is read when a page is viewed.
CREATE TABLE "site_alert" (
  "site_id" text NOT NULL REFERENCES "site"("id") ON DELETE CASCADE,
  "id" text NOT NULL,
  "message" text NOT NULL,
  "level" text NOT NULL DEFAULT 'info',
  "href" text,
  "starts_at" timestamptz,
  "ends_at" timestamptz,
  "created_by" text,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY ("site_id", "id")
);
