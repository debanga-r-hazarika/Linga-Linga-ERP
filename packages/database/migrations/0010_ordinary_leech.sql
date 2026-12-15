CREATE TABLE "iam_identity_affiliation" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"account_id" text NOT NULL,
	"unit_id" uuid NOT NULL,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"ended_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "iam_identity_affiliation" ADD CONSTRAINT "iam_identity_affiliation_account_id_institutional_identity_user_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."institutional_identity"("user_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "iam_identity_affiliation" ADD CONSTRAINT "iam_identity_affiliation_unit_id_iam_organizational_unit_id_fk" FOREIGN KEY ("unit_id") REFERENCES "public"."iam_organizational_unit"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "identity_affiliation_account" ON "iam_identity_affiliation" USING btree ("account_id","started_at");--> statement-breakpoint
CREATE INDEX "identity_affiliation_current_unit" ON "iam_identity_affiliation" USING btree ("unit_id","account_id") WHERE "iam_identity_affiliation"."ended_at" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "identity_affiliation_current_pair" ON "iam_identity_affiliation" USING btree ("account_id","unit_id") WHERE "iam_identity_affiliation"."ended_at" is null;
--> statement-breakpoint
INSERT INTO iam_profile_entitlement(profile_id, entitlement_id)
SELECT id, 'iam.identity.view' FROM iam_access_profile WHERE id IN ('iam.manager','iam.analyst','iam.viewer')
ON CONFLICT DO NOTHING;
--> statement-breakpoint
INSERT INTO iam_profile_entitlement(profile_id, entitlement_id) VALUES
  ('iam.manager', 'iam.identity-sensitive.view'),
  ('iam.manager', 'iam.identity-sensitive.edit'),
  ('iam.manager', 'iam.affiliation.manage')
ON CONFLICT DO NOTHING;
