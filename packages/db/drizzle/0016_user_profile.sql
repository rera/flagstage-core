-- Profile fields. first_name and last_name are null for people created before this; the profile page falls back to splitting name.
ALTER TABLE "user" ADD COLUMN "first_name" text;
--> statement-breakpoint
ALTER TABLE "user" ADD COLUMN "last_name" text;
--> statement-breakpoint
-- Blob store key of an uploaded avatar. Null means the initials avatar.
ALTER TABLE "user" ADD COLUMN "avatar_key" text;
