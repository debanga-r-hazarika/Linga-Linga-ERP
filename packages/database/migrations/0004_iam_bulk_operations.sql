CREATE TABLE "iam_batch" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"actor_id" text NOT NULL,
	"operation" text NOT NULL,
	"status" text DEFAULT 'ready' NOT NULL,
	"settings" jsonb NOT NULL,
	"selection" jsonb,
	"source" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"completed_at" timestamp with time zone,
	"lease_until" timestamp with time zone,
	"lease" uuid,
	"retry_of" uuid,
	"protected_change" boolean DEFAULT false NOT NULL,
	CONSTRAINT "iam_batch_status" CHECK ("iam_batch"."status" in ('ready','processing','completed','completed_with_errors','interrupted')),
	CONSTRAINT "iam_batch_operation" CHECK ("iam_batch"."operation" in ('create','update','grant','revoke','reset','suspend','deactivate'))
);
--> statement-breakpoint
CREATE TABLE "iam_batch_row" (
	"batch_id" uuid NOT NULL,
	"number" integer NOT NULL,
	"input" jsonb,
	"status" text NOT NULL,
	"code" text,
	"target_account_id" text,
	"result_reference" text,
	CONSTRAINT "iam_batch_row_batch_id_number_pk" PRIMARY KEY("batch_id","number"),
	CONSTRAINT "iam_batch_row_status" CHECK ("iam_batch_row"."status" in ('ready','invalid','skipped','succeeded','failed'))
);
--> statement-breakpoint
ALTER TABLE "iam_batch" ADD CONSTRAINT "iam_batch_actor_id_institutional_identity_user_id_fk" FOREIGN KEY ("actor_id") REFERENCES "public"."institutional_identity"("user_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "iam_batch" ADD CONSTRAINT "iam_batch_retry_of_iam_batch_id_fk" FOREIGN KEY ("retry_of") REFERENCES "public"."iam_batch"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "iam_batch_row" ADD CONSTRAINT "iam_batch_row_batch_id_iam_batch_id_fk" FOREIGN KEY ("batch_id") REFERENCES "public"."iam_batch"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "iam_batch_row" ADD CONSTRAINT "iam_batch_row_target_account_id_institutional_identity_user_id_fk" FOREIGN KEY ("target_account_id") REFERENCES "public"."institutional_identity"("user_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "iam_batch_actor_created" ON "iam_batch" USING btree ("actor_id","created_at","id");--> statement-breakpoint
CREATE INDEX "iam_batch_row_status" ON "iam_batch_row" USING btree ("batch_id","status","number");