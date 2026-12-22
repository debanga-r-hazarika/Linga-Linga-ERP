ALTER TABLE "institutional_identity" ADD COLUMN "hidden_from_directory" boolean DEFAULT false NOT NULL;--> statement-breakpoint
UPDATE "institutional_identity" SET "hidden_from_directory" = true WHERE "user_id" IN (SELECT "account_id" FROM "iam_protected_authority");
