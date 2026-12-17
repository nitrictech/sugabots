UPDATE "invitation" SET "status" = 'canceled' WHERE "role" = 'viewer' AND "status" = 'pending';
--> statement-breakpoint
ALTER TABLE "invitation" DROP CONSTRAINT "invitation_role_check", ADD CONSTRAINT "invitation_role_check" CHECK ("role" in ('admin', 'editor') or ("role" = 'viewer' and "status" <> 'pending'));
