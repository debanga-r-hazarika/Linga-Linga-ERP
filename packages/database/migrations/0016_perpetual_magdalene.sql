CREATE TABLE "iam_directory_view" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_id" text NOT NULL,
	"name" text NOT NULL,
	"query" jsonb NOT NULL,
	"columns" text[] NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "iam_directory_view_owner_id_name_unique" UNIQUE("owner_id","name")
);
--> statement-breakpoint
ALTER TABLE "iam_directory_view" ADD CONSTRAINT "iam_directory_view_owner_id_institutional_identity_user_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."institutional_identity"("user_id") ON DELETE no action ON UPDATE no action;