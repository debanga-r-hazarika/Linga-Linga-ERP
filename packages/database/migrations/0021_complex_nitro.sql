ALTER TABLE "iam_organizational_unit" DROP CONSTRAINT "iam_organization_type";--> statement-breakpoint
ALTER TABLE "iam_organizational_unit" ADD COLUMN "custom_type" text;--> statement-breakpoint
UPDATE "iam_organizational_unit" SET "unit_type" = 'administrative_department' WHERE "unit_type" = 'administrative_unit';--> statement-breakpoint
UPDATE "iam_organizational_unit" SET "unit_type" = 'school' WHERE "unit_type" = 'academic_department';--> statement-breakpoint
UPDATE "iam_organizational_unit" SET "custom_type" = 'Other' WHERE "unit_type" = 'other' AND ("custom_type" IS NULL OR btrim("custom_type") = '');--> statement-breakpoint
UPDATE "iam_university_id_rule" SET "organization_type" = 'administrative_department' WHERE "organization_type" = 'administrative_unit';--> statement-breakpoint
UPDATE "iam_university_id_rule" SET "organization_type" = 'school' WHERE "organization_type" = 'academic_department';--> statement-breakpoint
ALTER TABLE "iam_organizational_unit" ADD CONSTRAINT "iam_organization_custom_type" CHECK ("iam_organizational_unit"."unit_type" <> 'other' or ("iam_organizational_unit"."custom_type" is not null and btrim("iam_organizational_unit"."custom_type") <> ''));--> statement-breakpoint
ALTER TABLE "iam_organizational_unit" ADD CONSTRAINT "iam_organization_type" CHECK ("iam_organizational_unit"."unit_type" in ('institution','administrative_department','school','programme','executive_office','other'));