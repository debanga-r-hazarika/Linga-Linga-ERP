ALTER TABLE "iam_batch" DROP CONSTRAINT "iam_batch_operation";--> statement-breakpoint
ALTER TABLE "iam_batch" ADD CONSTRAINT "iam_batch_operation" CHECK ("iam_batch"."operation" in ('create','update','grant','revoke','reset','suspend','reactivate','deactivate'));
--> statement-breakpoint
INSERT INTO iam_profile_entitlement(profile_id, entitlement_id)
VALUES ('iam.manager', 'iam.bulk.monitor')
ON CONFLICT DO NOTHING;
