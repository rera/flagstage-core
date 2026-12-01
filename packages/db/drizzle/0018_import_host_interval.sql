-- The pause between two requests to the imported site, in milliseconds. NULL means the code default.
ALTER TABLE "importer_settings" ADD COLUMN "host_interval_ms" integer;
