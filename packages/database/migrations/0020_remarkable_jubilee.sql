CREATE TABLE "iam_bulk_import_mapping" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_id" text NOT NULL,
	"operation" text NOT NULL,
	"category" "identity_category",
	"name" text NOT NULL,
	"mapping" jsonb NOT NULL,
	"revision" uuid DEFAULT gen_random_uuid() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "iam_bulk_import_mapping" ADD CONSTRAINT "iam_bulk_import_mapping_owner_id_institutional_identity_user_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."institutional_identity"("user_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "iam_bulk_import_mapping_owner_id_operation_category_index" ON "iam_bulk_import_mapping" USING btree ("owner_id","operation","category");