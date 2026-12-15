ALTER TABLE "iam_university_id_rule" ADD COLUMN "segment_order" text[] DEFAULT ARRAY['prefix','year','organization','serial']::text[] NOT NULL;
--> statement-breakpoint
INSERT INTO iam_profile_entitlement(profile_id, entitlement_id)
SELECT id, 'iam.university-id.view' FROM iam_access_profile WHERE id IN ('iam.manager','iam.analyst','iam.viewer')
ON CONFLICT DO NOTHING;
--> statement-breakpoint
INSERT INTO iam_profile_entitlement(profile_id, entitlement_id)
SELECT id, 'iam.university-id.manage' FROM iam_access_profile WHERE id = 'iam.manager'
ON CONFLICT DO NOTHING;
