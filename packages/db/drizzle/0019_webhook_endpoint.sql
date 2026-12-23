CREATE TABLE "webhook_endpoint" (
  "id" text PRIMARY KEY,
  "site_id" text NOT NULL REFERENCES "site" ("id") ON DELETE CASCADE,
  "name" text NOT NULL,
  "url" text NOT NULL,
  "enabled" boolean NOT NULL DEFAULT false,
  "events" text[] NOT NULL,
  "deliveries" jsonb NOT NULL DEFAULT '[]'
);
--> statement-breakpoint
CREATE INDEX "webhook_endpoint_site" ON "webhook_endpoint" ("site_id");
