CREATE TABLE "iam_bulk_draft" (
	"id" uuid PRIMARY KEY NOT NULL,
	"owner_id" text NOT NULL,
	"operation" text NOT NULL,
	"name" text NOT NULL,
	"revision" uuid NOT NULL,
	"data" jsonb NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "iam_bulk_draft" ADD CONSTRAINT "iam_bulk_draft_owner_id_institutional_identity_user_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."institutional_identity"("user_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "iam_bulk_draft_owner_id_updated_at_index" ON "iam_bulk_draft" USING btree ("owner_id","updated_at");