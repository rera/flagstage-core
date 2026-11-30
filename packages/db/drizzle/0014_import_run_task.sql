-- The ECS task that runs an import, so a run whose task died can be failed.
ALTER TABLE "import_run" ADD COLUMN "task_arn" text;
