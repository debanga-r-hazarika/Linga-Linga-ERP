import assert from "node:assert/strict";
import { userManagementTest } from "./iam-test-environment.mjs";
import { migrateSyntheticUniversityIds } from "../apps/api/dist/iam/synthetic-id-migration.js";
import { grantDevelopmentSuperuser } from "../apps/api/dist/auth/provision.js";
const fixture = await userManagementTest(4201);
try {
  const { query, database } = fixture;
  const snapshot = async () =>
    (
      await query(`select i.user_id, i.id, i.person_id, i.state, i.synthetic, u.username, a.password
    from institutional_identity i join auth_user u on u.id = i.user_id join auth_account a on a.user_id = i.user_id
    order by i.user_id`)
    ).rows;
  const before = await snapshot();
  const settings = { NODE_ENV: "test", DATABASE_URL: process.env.DATABASE_URL };
  assert.equal(
    (await migrateSyntheticUniversityIds(database, settings)).migrated,
    6,
  );
  assert.deepEqual(await snapshot(), before);
  const mapped = await query(
    "select count(*)::int as count from iam_university_id_history",
  );
  assert.equal(mapped.rows[0].count, 6);
  assert.equal(
    (await migrateSyntheticUniversityIds(database, settings)).migrated,
    0,
  );
  await grantDevelopmentSuperuser(database, settings);
  await assert.rejects(
    migrateSyntheticUniversityIds(database, {
      ...settings,
      NODE_ENV: "production",
    }),
  );
  console.log(
    "Synthetic University ID migration repeatability, account preservation and protected anchor passed.",
  );
} finally {
  await fixture.close();
}
