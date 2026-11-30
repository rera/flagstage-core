-- A publish that runs in the background. One queued or running run per site.
CREATE TABLE "publish_run" (
  "id" text PRIMARY KEY NOT NULL,
  "site_id" text NOT NULL REFERENCES "site"("id") ON DELETE CASCADE,
  "kind" text NOT NULL,
  "status" text NOT NULL,
  "step" text,
  "input" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "timings" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "actor_user_id" text,
  "error" text,
  "started_at" timestamp with time zone,
  "finished_at" timestamp with time zone,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX "publish_run_one_active" ON "publish_run" ("site_id") WHERE "status" in ('queued', 'running');
