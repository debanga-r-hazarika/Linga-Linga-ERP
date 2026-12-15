CREATE TABLE "iam_identity_relationship" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"account_id" text NOT NULL,
	"related_id" text NOT NULL,
	"kind" text NOT NULL,
	"starts_at" timestamp with time zone NOT NULL,
	"expires_at" timestamp with time zone,
	"ended_at" timestamp with time zone,
	CONSTRAINT "identity_relationship_no_self" CHECK ("iam_identity_relationship"."account_id" <> "iam_identity_relationship"."related_id"),
	CONSTRAINT "identity_relationship_kind" CHECK ("iam_identity_relationship"."kind" in ('parent','guardian','reports_to')),
	CONSTRAINT "identity_relationship_validity" CHECK ("iam_identity_relationship"."expires_at" is null or "iam_identity_relationship"."expires_at" > "iam_identity_relationship"."starts_at")
);
--> statement-breakpoint
ALTER TABLE "iam_identity_relationship" ADD CONSTRAINT "iam_identity_relationship_account_id_institutional_identity_user_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."institutional_identity"("user_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "iam_identity_relationship" ADD CONSTRAINT "iam_identity_relationship_related_id_institutional_identity_user_id_fk" FOREIGN KEY ("related_id") REFERENCES "public"."institutional_identity"("user_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "identity_relationship_source" ON "iam_identity_relationship" USING btree ("account_id","kind","starts_at");--> statement-breakpoint
CREATE INDEX "identity_relationship_target" ON "iam_identity_relationship" USING btree ("related_id","kind","starts_at");
--> statement-breakpoint
INSERT INTO iam_profile_entitlement(profile_id, entitlement_id)
VALUES ('iam.manager', 'iam.identity-relationships.manage')
ON CONFLICT DO NOTHING;
