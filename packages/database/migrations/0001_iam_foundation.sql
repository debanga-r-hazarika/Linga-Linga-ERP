CREATE TYPE "public"."iam_assignment_policy" AS ENUM('default_only', 'protected', 'manager', 'analyst');--> statement-breakpoint
CREATE TYPE "public"."iam_profile_kind" AS ENUM('baseline', 'standard', 'custom');--> statement-breakpoint
CREATE TYPE "public"."iam_superuser_environment" AS ENUM('production', 'development');--> statement-breakpoint
CREATE TABLE "iam_access_assignment" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"account_id" text NOT NULL,
	"profile_id" text NOT NULL,
	"scope_type" text NOT NULL,
	"resource_id" text,
	"target_categories" "identity_category"[],
	"granted_by" text NOT NULL,
	"source_assignment_id" uuid,
	"starts_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone,
	"revoked_at" timestamp with time zone,
	CONSTRAINT "iam_access_assignment_id_account_id_unique" UNIQUE("id","account_id"),
	CONSTRAINT "iam_assignment_period" CHECK ("iam_access_assignment"."expires_at" is null or "iam_access_assignment"."expires_at" > "iam_access_assignment"."starts_at"),
	CONSTRAINT "iam_delegation_period" CHECK ("iam_access_assignment"."source_assignment_id" is null or ("iam_access_assignment"."expires_at" is not null and "iam_access_assignment"."granted_by" <> "iam_access_assignment"."account_id" and "iam_access_assignment"."source_assignment_id" <> "iam_access_assignment"."id")),
	CONSTRAINT "iam_scope_shape" CHECK ((
    ("iam_access_assignment"."scope_type" in ('institution', 'self') and "iam_access_assignment"."resource_id" is null)
    or ("iam_access_assignment"."scope_type" ~ '^[a-z][a-z0-9.-]{0,63}$' and "iam_access_assignment"."scope_type" not in ('institution', 'self') and length("iam_access_assignment"."resource_id") between 1 and 128 and "iam_access_assignment"."resource_id" is not null)
  ) and ("iam_access_assignment"."target_categories" is null or ("iam_access_assignment"."scope_type" = 'institution' and cardinality("iam_access_assignment"."target_categories") between 1 and 5 and array_position("iam_access_assignment"."target_categories", null) is null)))
);
--> statement-breakpoint
CREATE TABLE "iam_access_profile" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"description" text NOT NULL,
	"kind" "iam_profile_kind" NOT NULL,
	"eligible_categories" "identity_category"[] NOT NULL,
	"policy" "iam_assignment_policy" NOT NULL,
	"retired_at" timestamp with time zone,
	"revision" uuid DEFAULT gen_random_uuid() NOT NULL,
	CONSTRAINT "iam_profile_eligibility" CHECK (cardinality("iam_access_profile"."eligible_categories") between 1 and 5 and array_position("iam_access_profile"."eligible_categories", null) is null),
	CONSTRAINT "iam_profile_policy" CHECK (("iam_access_profile"."kind" = 'baseline') = ("iam_access_profile"."policy" = 'default_only'))
);
--> statement-breakpoint
CREATE TABLE "iam_assistant_relationship" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"responsibility_id" uuid NOT NULL,
	"assistant_account_id" text NOT NULL,
	"assignment_id" uuid NOT NULL,
	"ended_at" timestamp with time zone,
	CONSTRAINT "iam_assistant_relationship_assignment_id_unique" UNIQUE("assignment_id")
);
--> statement-breakpoint
CREATE TABLE "iam_default_access" (
	"category" "identity_category" PRIMARY KEY NOT NULL,
	"baseline_profile_id" text NOT NULL,
	"supplemental_profile_id" text,
	"revision" uuid DEFAULT gen_random_uuid() NOT NULL,
	CONSTRAINT "iam_default_distinct_profiles" CHECK ("iam_default_access"."supplemental_profile_id" is distinct from "iam_default_access"."baseline_profile_id")
);
--> statement-breakpoint
CREATE TABLE "iam_history" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"actor_id" text NOT NULL,
	"target_account_id" text,
	"target_profile_id" text,
	"operation" text NOT NULL,
	"occurred_at" timestamp with time zone DEFAULT now() NOT NULL,
	"outcome" text NOT NULL,
	"reason_code" text,
	"correlation_id" uuid,
	"context" text
);
--> statement-breakpoint
CREATE TABLE "iam_person" (
	"id" text PRIMARY KEY DEFAULT gen_random_uuid()::text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "iam_profile_entitlement" (
	"profile_id" text NOT NULL,
	"entitlement_id" text NOT NULL,
	CONSTRAINT "iam_profile_entitlement_profile_id_entitlement_id_unique" UNIQUE("profile_id","entitlement_id")
);
--> statement-breakpoint
CREATE TABLE "iam_protected_authority" (
	"environment" "iam_superuser_environment" PRIMARY KEY NOT NULL,
	"account_id" text NOT NULL,
	"state" "account_lifecycle" DEFAULT 'active' NOT NULL,
	"synthetic" boolean NOT NULL,
	"provider" text DEFAULT 'credential' NOT NULL,
	"credential_ready" boolean DEFAULT true NOT NULL,
	CONSTRAINT "iam_protected_authority_account_id_unique" UNIQUE("account_id"),
	CONSTRAINT "iam_protected_anchor" CHECK ("iam_protected_authority"."state" = 'active' and "iam_protected_authority"."synthetic" = ("iam_protected_authority"."environment" = 'development') and "iam_protected_authority"."provider" = 'credential' and "iam_protected_authority"."credential_ready")
);
--> statement-breakpoint
CREATE TABLE "iam_responsibility" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"account_id" text NOT NULL,
	"name" text NOT NULL,
	"source_module" text NOT NULL,
	"source_reference" text NOT NULL,
	"ended_at" timestamp with time zone,
	CONSTRAINT "iam_responsibility_account_id_source_module_source_reference_unique" UNIQUE("account_id","source_module","source_reference")
);
--> statement-breakpoint
ALTER TABLE "auth_account" ADD COLUMN "credential_ready" boolean GENERATED ALWAYS AS ("password" is not null and length("password") > 0) STORED;--> statement-breakpoint
-- Each legacy account starts with its own person. Existing identifiers and credentials remain intact.
ALTER TABLE "institutional_identity" ADD COLUMN "person_id" text;--> statement-breakpoint
UPDATE "institutional_identity" SET "person_id" = gen_random_uuid()::text;--> statement-breakpoint
INSERT INTO "iam_person" ("id") SELECT "person_id" FROM "institutional_identity";--> statement-breakpoint
ALTER TABLE "institutional_identity" ALTER COLUMN "person_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "iam_access_assignment" ADD CONSTRAINT "iam_access_assignment_account_id_institutional_identity_user_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."institutional_identity"("user_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "iam_access_assignment" ADD CONSTRAINT "iam_access_assignment_profile_id_iam_access_profile_id_fk" FOREIGN KEY ("profile_id") REFERENCES "public"."iam_access_profile"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "iam_access_assignment" ADD CONSTRAINT "iam_access_assignment_granted_by_institutional_identity_user_id_fk" FOREIGN KEY ("granted_by") REFERENCES "public"."institutional_identity"("user_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "iam_access_assignment" ADD CONSTRAINT "iam_access_assignment_source_assignment_id_iam_access_assignment_id_fk" FOREIGN KEY ("source_assignment_id") REFERENCES "public"."iam_access_assignment"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "iam_assistant_relationship" ADD CONSTRAINT "iam_assistant_relationship_responsibility_id_iam_responsibility_id_fk" FOREIGN KEY ("responsibility_id") REFERENCES "public"."iam_responsibility"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "iam_assistant_relationship" ADD CONSTRAINT "iam_assistant_relationship_assistant_account_id_institutional_identity_user_id_fk" FOREIGN KEY ("assistant_account_id") REFERENCES "public"."institutional_identity"("user_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "iam_assistant_relationship" ADD CONSTRAINT "iam_assistant_relationship_assignment_id_assistant_account_id_iam_access_assignment_id_account_id_fk" FOREIGN KEY ("assignment_id","assistant_account_id") REFERENCES "public"."iam_access_assignment"("id","account_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "iam_default_access" ADD CONSTRAINT "iam_default_access_baseline_profile_id_iam_access_profile_id_fk" FOREIGN KEY ("baseline_profile_id") REFERENCES "public"."iam_access_profile"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "iam_default_access" ADD CONSTRAINT "iam_default_access_supplemental_profile_id_iam_access_profile_id_fk" FOREIGN KEY ("supplemental_profile_id") REFERENCES "public"."iam_access_profile"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "iam_history" ADD CONSTRAINT "iam_history_actor_id_institutional_identity_user_id_fk" FOREIGN KEY ("actor_id") REFERENCES "public"."institutional_identity"("user_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "iam_history" ADD CONSTRAINT "iam_history_target_account_id_institutional_identity_user_id_fk" FOREIGN KEY ("target_account_id") REFERENCES "public"."institutional_identity"("user_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "iam_history" ADD CONSTRAINT "iam_history_target_profile_id_iam_access_profile_id_fk" FOREIGN KEY ("target_profile_id") REFERENCES "public"."iam_access_profile"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "iam_profile_entitlement" ADD CONSTRAINT "iam_profile_entitlement_profile_id_iam_access_profile_id_fk" FOREIGN KEY ("profile_id") REFERENCES "public"."iam_access_profile"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint


ALTER TABLE "iam_responsibility" ADD CONSTRAINT "iam_responsibility_account_id_institutional_identity_user_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."institutional_identity"("user_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "iam_assignment_account" ON "iam_access_assignment" USING btree ("account_id","starts_at") WHERE "iam_access_assignment"."revoked_at" is null;--> statement-breakpoint
CREATE INDEX "iam_assignment_profile" ON "iam_access_assignment" USING btree ("profile_id");--> statement-breakpoint
CREATE INDEX "iam_assignment_source" ON "iam_access_assignment" USING btree ("source_assignment_id");--> statement-breakpoint
CREATE INDEX "iam_assistant_responsibility" ON "iam_assistant_relationship" USING btree ("responsibility_id");--> statement-breakpoint
CREATE INDEX "iam_assistant_account" ON "iam_assistant_relationship" USING btree ("assistant_account_id");--> statement-breakpoint
CREATE INDEX "iam_default_supplemental_profile" ON "iam_default_access" USING btree ("supplemental_profile_id");--> statement-breakpoint
CREATE INDEX "iam_history_time" ON "iam_history" USING btree ("occurred_at","id");--> statement-breakpoint
CREATE INDEX "iam_history_account" ON "iam_history" USING btree ("target_account_id","occurred_at");--> statement-breakpoint
CREATE INDEX "iam_history_profile" ON "iam_history" USING btree ("target_profile_id","occurred_at");--> statement-breakpoint
ALTER TABLE "institutional_identity" ADD CONSTRAINT "institutional_identity_person_id_iam_person_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."iam_person"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "identity_person" ON "institutional_identity" USING btree ("person_id");--> statement-breakpoint
CREATE INDEX "identity_category_user" ON "institutional_identity" USING btree ("category","user_id");--> statement-breakpoint
ALTER TABLE "auth_account" ADD CONSTRAINT "auth_account_user_id_provider_id_credential_ready_unique" UNIQUE("user_id","provider_id","credential_ready");--> statement-breakpoint
ALTER TABLE "institutional_identity" ADD CONSTRAINT "institutional_identity_user_id_state_synthetic_unique" UNIQUE("user_id","state","synthetic");--> statement-breakpoint
ALTER TABLE "iam_protected_authority" ADD CONSTRAINT "iam_protected_authority_account_id_state_synthetic_institutional_identity_user_id_state_synthetic_fk" FOREIGN KEY ("account_id","state","synthetic") REFERENCES "public"."institutional_identity"("user_id","state","synthetic") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "iam_protected_authority" ADD CONSTRAINT "iam_protected_authority_account_id_provider_credential_ready_auth_account_user_id_provider_id_credential_ready_fk" FOREIGN KEY ("account_id","provider","credential_ready") REFERENCES "public"."auth_account"("user_id","provider_id","credential_ready") ON DELETE no action ON UPDATE no action;--> statement-breakpoint

INSERT INTO iam_access_profile (id, name, description, kind, eligible_categories, policy) VALUES ('base.staff', 'Staff Base Access', 'Self-service access for Staff accounts.', 'baseline', array['staff']::identity_category[], 'default_only');--> statement-breakpoint
INSERT INTO iam_profile_entitlement (profile_id, entitlement_id) VALUES
  ('base.staff', 'workspace.home.view'),
  ('base.staff', 'account.profile.view'),
  ('base.staff', 'account.password.change'),
  ('base.staff', 'account.session.view'),
  ('base.staff', 'account.session.revoke');--> statement-breakpoint
INSERT INTO iam_default_access (category, baseline_profile_id) VALUES ('staff', 'base.staff');--> statement-breakpoint
INSERT INTO iam_access_profile (id, name, description, kind, eligible_categories, policy) VALUES ('base.faculty', 'Faculty Base Access', 'Self-service access for Faculty accounts.', 'baseline', array['faculty']::identity_category[], 'default_only');--> statement-breakpoint
INSERT INTO iam_profile_entitlement (profile_id, entitlement_id) VALUES
  ('base.faculty', 'workspace.home.view'),
  ('base.faculty', 'account.profile.view'),
  ('base.faculty', 'account.password.change'),
  ('base.faculty', 'account.session.view'),
  ('base.faculty', 'account.session.revoke');--> statement-breakpoint
INSERT INTO iam_default_access (category, baseline_profile_id) VALUES ('faculty', 'base.faculty');--> statement-breakpoint
INSERT INTO iam_access_profile (id, name, description, kind, eligible_categories, policy) VALUES ('base.executive', 'Executive Base Access', 'Self-service access for Executive accounts.', 'baseline', array['executive']::identity_category[], 'default_only');--> statement-breakpoint
INSERT INTO iam_profile_entitlement (profile_id, entitlement_id) VALUES
  ('base.executive', 'workspace.home.view'),
  ('base.executive', 'account.profile.view'),
  ('base.executive', 'account.password.change'),
  ('base.executive', 'account.session.view'),
  ('base.executive', 'account.session.revoke');--> statement-breakpoint
INSERT INTO iam_default_access (category, baseline_profile_id) VALUES ('executive', 'base.executive');--> statement-breakpoint
INSERT INTO iam_access_profile (id, name, description, kind, eligible_categories, policy) VALUES ('base.student', 'Student Base Access', 'Self-service access for Student accounts.', 'baseline', array['student']::identity_category[], 'default_only');--> statement-breakpoint
INSERT INTO iam_profile_entitlement (profile_id, entitlement_id) VALUES
  ('base.student', 'workspace.home.view'),
  ('base.student', 'account.profile.view'),
  ('base.student', 'account.password.change'),
  ('base.student', 'account.session.view'),
  ('base.student', 'account.session.revoke');--> statement-breakpoint
INSERT INTO iam_default_access (category, baseline_profile_id) VALUES ('student', 'base.student');--> statement-breakpoint
INSERT INTO iam_access_profile (id, name, description, kind, eligible_categories, policy) VALUES ('base.parent', 'Parent Base Access', 'Self-service access for Parent accounts.', 'baseline', array['parent']::identity_category[], 'default_only');--> statement-breakpoint
INSERT INTO iam_profile_entitlement (profile_id, entitlement_id) VALUES
  ('base.parent', 'workspace.home.view'),
  ('base.parent', 'account.profile.view'),
  ('base.parent', 'account.password.change'),
  ('base.parent', 'account.session.view'),
  ('base.parent', 'account.session.revoke');--> statement-breakpoint
INSERT INTO iam_default_access (category, baseline_profile_id) VALUES ('parent', 'base.parent');--> statement-breakpoint
INSERT INTO iam_access_profile (id, name, description, kind, eligible_categories, policy) VALUES ('iam.manager', 'IAM Manager', 'Manage accounts, profiles and operational access.', 'standard', array['staff', 'faculty', 'executive']::identity_category[], 'protected');--> statement-breakpoint
INSERT INTO iam_profile_entitlement (profile_id, entitlement_id) VALUES
  ('iam.manager', 'iam.overview.view'),
  ('iam.manager', 'iam.directory.view'),
  ('iam.manager', 'iam.account.create'),
  ('iam.manager', 'iam.account.update'),
  ('iam.manager', 'iam.account.reset-password'),
  ('iam.manager', 'iam.account.suspend'),
  ('iam.manager', 'iam.account.reactivate'),
  ('iam.manager', 'iam.account.deactivate'),
  ('iam.manager', 'iam.profile.view'),
  ('iam.manager', 'iam.profile.manage'),
  ('iam.manager', 'iam.assignment.grant'),
  ('iam.manager', 'iam.assignment.revoke'),
  ('iam.manager', 'iam.default.view'),
  ('iam.manager', 'iam.default.configure'),
  ('iam.manager', 'iam.assistant.manage'),
  ('iam.manager', 'iam.delegation.manage'),
  ('iam.manager', 'iam.user-access.view'),
  ('iam.manager', 'iam.bulk.onboard'),
  ('iam.manager', 'iam.bulk.manage'),
  ('iam.manager', 'iam.export.run'),
  ('iam.manager', 'iam.history.view');--> statement-breakpoint
INSERT INTO iam_access_profile (id, name, description, kind, eligible_categories, policy) VALUES ('iam.analyst', 'IAM Analyst', 'Administer ordinary accounts and authorized onboarding.', 'standard', array['staff', 'faculty', 'executive']::identity_category[], 'protected');--> statement-breakpoint
INSERT INTO iam_profile_entitlement (profile_id, entitlement_id) VALUES
  ('iam.analyst', 'iam.overview.view'),
  ('iam.analyst', 'iam.directory.view'),
  ('iam.analyst', 'iam.profile.view'),
  ('iam.analyst', 'iam.account.create'),
  ('iam.analyst', 'iam.account.update'),
  ('iam.analyst', 'iam.account.reset-password'),
  ('iam.analyst', 'iam.bulk.onboard'),
  ('iam.analyst', 'iam.assignment.grant');--> statement-breakpoint
INSERT INTO iam_access_profile (id, name, description, kind, eligible_categories, policy) VALUES ('iam.viewer', 'IAM Viewer', 'Read authorized IAM information.', 'standard', array['staff', 'faculty', 'executive']::identity_category[], 'manager');--> statement-breakpoint
INSERT INTO iam_profile_entitlement (profile_id, entitlement_id) VALUES
  ('iam.viewer', 'iam.overview.view'),
  ('iam.viewer', 'iam.directory.view'),
  ('iam.viewer', 'iam.profile.view'),
  ('iam.viewer', 'iam.user-access.view'),
  ('iam.viewer', 'iam.history.view');

--> statement-breakpoint
-- A provisioned environment changes its recovery account by atomic replacement.
CREATE FUNCTION iam_preserve_recovery_anchor() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP <> 'UPDATE' THEN
    RAISE EXCEPTION 'A provisioned recovery anchor cannot be removed';
  END IF;
  IF OLD.environment IS DISTINCT FROM NEW.environment THEN
    RAISE EXCEPTION 'A recovery anchor cannot change environment';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER iam_protect_recovery_row BEFORE DELETE OR UPDATE ON iam_protected_authority
  FOR EACH ROW EXECUTE FUNCTION iam_preserve_recovery_anchor();
--> statement-breakpoint
CREATE TRIGGER iam_protect_recovery_table BEFORE TRUNCATE ON iam_protected_authority
  FOR EACH STATEMENT EXECUTE FUNCTION iam_preserve_recovery_anchor();
