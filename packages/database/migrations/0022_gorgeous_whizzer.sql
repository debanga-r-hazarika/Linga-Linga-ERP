CREATE TABLE "system_installation" (
	"id" boolean PRIMARY KEY DEFAULT true NOT NULL,
	"bootstrap_closed" boolean DEFAULT false NOT NULL,
	"initialized_at" timestamp with time zone DEFAULT now() NOT NULL,
	"initialized_by_account_id" text,
	"institution_name" text,
	"institution_short_name" text,
	"time_zone" text,
	"locale" text,
	CONSTRAINT "system_installation_singleton" CHECK ("system_installation"."id" = true)
);
--> statement-breakpoint
ALTER TABLE "system_installation" ADD CONSTRAINT "system_installation_initialized_by_account_id_institutional_identity_user_id_fk" FOREIGN KEY ("initialized_by_account_id") REFERENCES "public"."institutional_identity"("user_id") ON DELETE set null ON UPDATE no action;