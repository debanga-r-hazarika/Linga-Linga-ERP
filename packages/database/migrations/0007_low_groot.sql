ALTER TABLE "institutional_identity" ADD COLUMN "original_organization_id" uuid;--> statement-breakpoint
ALTER TABLE "institutional_identity" ADD COLUMN "original_year" integer;--> statement-breakpoint
ALTER TABLE "institutional_identity" ADD COLUMN "university_id_rule_revision" uuid;--> statement-breakpoint
ALTER TABLE "institutional_identity" ADD CONSTRAINT "institutional_identity_original_organization_id_iam_organizational_unit_id_fk" FOREIGN KEY ("original_organization_id") REFERENCES "public"."iam_organizational_unit"("id") ON DELETE no action ON UPDATE no action;