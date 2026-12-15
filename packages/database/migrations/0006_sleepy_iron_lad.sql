CREATE TABLE "iam_university_id_history" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"account_id" text NOT NULL,
	"previous_id" text NOT NULL,
	"university_id" text NOT NULL,
	"rule_revision" uuid NOT NULL,
	"changed_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "iam_university_id_history_account_id_previous_id_unique" UNIQUE("account_id","previous_id"),
	CONSTRAINT "iam_university_id_history_university_id_unique" UNIQUE("university_id")
);
--> statement-breakpoint
CREATE TABLE "iam_university_id_rule" (
	"category" "identity_category" PRIMARY KEY NOT NULL,
	"prefix" text NOT NULL,
	"separator" text DEFAULT '/' NOT NULL,
	"include_year" boolean DEFAULT false NOT NULL,
	"organization_type" text,
	"serial_length" integer DEFAULT 6 NOT NULL,
	"starting_serial" integer DEFAULT 1 NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"revision" uuid DEFAULT gen_random_uuid() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "iam_id_prefix" CHECK ("iam_university_id_rule"."prefix" ~ '^[A-Z][A-Z0-9]{0,15}$'),
	CONSTRAINT "iam_id_separator" CHECK ("iam_university_id_rule"."separator" in ('/', '-', '.')),
	CONSTRAINT "iam_id_serial_length" CHECK ("iam_university_id_rule"."serial_length" between 3 and 9),
	CONSTRAINT "iam_id_starting_serial" CHECK ("iam_university_id_rule"."starting_serial" between 1 and 999999999)
);
--> statement-breakpoint
CREATE TABLE "iam_university_id_sequence" (
	"category" "identity_category" NOT NULL,
	"partition" text NOT NULL,
	"last_serial" integer NOT NULL,
	CONSTRAINT "iam_university_id_sequence_category_partition_pk" PRIMARY KEY("category","partition"),
	CONSTRAINT "iam_id_sequence_positive" CHECK ("iam_university_id_sequence"."last_serial" > 0)
);
--> statement-breakpoint
ALTER TABLE "iam_university_id_history" ADD CONSTRAINT "iam_university_id_history_account_id_institutional_identity_user_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."institutional_identity"("user_id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
INSERT INTO iam_university_id_rule (category, prefix, include_year, organization_type)
VALUES ('student', 'STDNT', true, 'programme'),
       ('staff', 'STF', false, 'administrative_department'),
       ('faculty', 'FCLTY', false, 'academic_department'),
       ('executive', 'EXEC', false, 'executive_office'),
       ('parent', 'PRNT', false, NULL)
ON CONFLICT (category) DO NOTHING;
