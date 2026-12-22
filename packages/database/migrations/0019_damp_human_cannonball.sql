CREATE TABLE "iam_bulk_onboarding_form" (
	"category" "identity_category" PRIMARY KEY NOT NULL,
	"revision" uuid NOT NULL,
	"fields" jsonb NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
