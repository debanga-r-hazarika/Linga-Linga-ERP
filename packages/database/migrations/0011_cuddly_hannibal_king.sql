CREATE TABLE "iam_identity_attribute" (
	"key" text PRIMARY KEY NOT NULL,
	"label" text NOT NULL,
	"help" text NOT NULL,
	"type" text NOT NULL,
	"applicable_categories" "identity_category"[] NOT NULL,
	"sensitive" boolean NOT NULL,
	"required" boolean NOT NULL,
	"archived" boolean DEFAULT false NOT NULL,
	"default_value" jsonb,
	"options" text[] NOT NULL,
	"minimum" integer,
	"maximum" integer,
	"display_order" integer NOT NULL,
	"section" text NOT NULL,
	"importable" boolean NOT NULL,
	"exportable" boolean NOT NULL,
	"filterable" boolean NOT NULL,
	"revision" uuid DEFAULT gen_random_uuid() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "institutional_identity" ADD COLUMN "attributes" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
CREATE INDEX "identity_attributes_gin" ON "institutional_identity" USING gin ("attributes");
--> statement-breakpoint
INSERT INTO iam_profile_entitlement(profile_id, entitlement_id)
VALUES ('iam.manager', 'iam.identity-attributes.manage')
ON CONFLICT DO NOTHING;
