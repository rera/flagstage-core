-- The import task's size and render settings. NULL means the deployment's own value.
ALTER TABLE "importer_settings" ADD COLUMN "import_task_cpu" integer;
--> statement-breakpoint
ALTER TABLE "importer_settings" ADD COLUMN "import_task_memory" integer;
--> statement-breakpoint
ALTER TABLE "importer_settings" ADD COLUMN "import_render_concurrency" integer;
--> statement-breakpoint
ALTER TABLE "importer_settings" ADD COLUMN "import_render_idle_ms" integer;
