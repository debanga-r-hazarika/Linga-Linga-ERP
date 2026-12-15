CREATE TABLE "iam_organizational_unit" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"code" text NOT NULL,
	"short_name" text NOT NULL,
	"unit_type" text NOT NULL,
	"parent_id" uuid,
	"description" text DEFAULT '' NOT NULL,
	"applicable_categories" "identity_category"[] NOT NULL,
	"archived_at" timestamp with time zone,
	"effective_from" timestamp with time zone,
	"effective_until" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" text NOT NULL,
	"updated_by" text NOT NULL,
	"revision" uuid DEFAULT gen_random_uuid() NOT NULL,
	CONSTRAINT "iam_organizational_unit_code_unique" UNIQUE("code"),
	CONSTRAINT "iam_organization_code" CHECK ("iam_organizational_unit"."code" ~ '^[A-Z0-9][A-Z0-9_-]{0,31}$'),
	CONSTRAINT "iam_organization_type" CHECK ("iam_organizational_unit"."unit_type" in ('institution','school','academic_department','programme','administrative_department','administrative_unit','executive_office','other')),
	CONSTRAINT "iam_organization_categories" CHECK (cardinality("iam_organizational_unit"."applicable_categories") between 1 and 5 and array_position("iam_organizational_unit"."applicable_categories", null) is null),
	CONSTRAINT "iam_organization_period" CHECK ("iam_organizational_unit"."effective_until" is null or "iam_organizational_unit"."effective_from" is null or "iam_organizational_unit"."effective_until" > "iam_organizational_unit"."effective_from"),
	CONSTRAINT "iam_organization_self_parent" CHECK ("iam_organizational_unit"."parent_id" is distinct from "iam_organizational_unit"."id")
);
--> statement-breakpoint
ALTER TABLE "iam_organizational_unit" ADD CONSTRAINT "iam_organizational_unit_parent_id_iam_organizational_unit_id_fk" FOREIGN KEY ("parent_id") REFERENCES "public"."iam_organizational_unit"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "iam_organizational_unit" ADD CONSTRAINT "iam_organizational_unit_created_by_institutional_identity_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."institutional_identity"("user_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "iam_organizational_unit" ADD CONSTRAINT "iam_organizational_unit_updated_by_institutional_identity_user_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."institutional_identity"("user_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "iam_organization_parent" ON "iam_organizational_unit" USING btree ("parent_id");
--> statement-breakpoint
INSERT INTO iam_profile_entitlement(profile_id, entitlement_id)
SELECT id, 'iam.organization.view' FROM iam_access_profile WHERE id IN ('iam.manager','iam.analyst','iam.viewer')
ON CONFLICT DO NOTHING;
--> statement-breakpoint
INSERT INTO iam_profile_entitlement(profile_id, entitlement_id)
SELECT id, 'iam.organization.manage' FROM iam_access_profile WHERE id = 'iam.manager'
ON CONFLICT DO NOTHING;
