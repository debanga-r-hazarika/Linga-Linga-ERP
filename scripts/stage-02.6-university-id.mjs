import assert from "node:assert/strict";
import { userManagementTest } from "./iam-test-environment.mjs";
import { allocateUniversityId } from "../apps/api/dist/iam/university-id.js";
const fixture = await userManagementTest(4199);
try {
  const { query, database } = fixture;
  await query(
    "update iam_university_id_rule set prefix='STDNT', include_year=true, organization_type='programme', serial_length=6, starting_serial=1 where category='student'",
  );
  const actor = fixture.ids.get("admin");
  const {
    rows: [institution],
  } = await query(
    "insert into iam_organizational_unit(name,code,short_name,unit_type,applicable_categories,created_by,updated_by) values ('University','UNI','University','institution',array['student']::identity_category[],$1,$1) returning id",
    [actor],
  );
  const {
    rows: [programme],
  } = await query(
    "insert into iam_organizational_unit(name,code,short_name,unit_type,parent_id,applicable_categories,created_by,updated_by) values ('Computing','BTC','Computing','programme',$1,array['student']::identity_category[],$2,$2) returning id",
    [institution.id, actor],
  );
  const input = {
    category: "student",
    year: 2026,
    organizationId: programme.id,
  };
  const ids = await Promise.all(
    Array.from({ length: 20 }, () =>
      database.db.transaction((tx) => allocateUniversityId(tx, input)),
    ),
  );
  assert.equal(new Set(ids.map((item) => item.universityId)).size, 20);
  assert.ok(
    ids.every((item) => /^STDNT\/2026\/BTC\/\d{6}$/.test(item.universityId)),
  );
  await assert.rejects(
    database.db.transaction(async (tx) => {
      await allocateUniversityId(tx, input);
      throw new Error("rollback");
    }),
  );
  const next = await database.db.transaction((tx) =>
    allocateUniversityId(tx, input),
  );
  assert.equal(next.universityId, "STDNT/2026/BTC/000021");
  await assert.rejects(
    database.db.transaction((tx) =>
      allocateUniversityId(tx, { category: "student", year: 2026 }),
    ),
  );
  await query(
    "insert into iam_university_id_history(account_id, previous_id, university_id, rule_revision) select $1, 'STDNT/2026/BTC/000022', 'OLD-RENAMED', revision from iam_university_id_rule where category='student'",
    [actor],
  );
  const afterReserved = await database.db.transaction((tx) =>
    allocateUniversityId(tx, input),
  );
  assert.equal(afterReserved.universityId, "STDNT/2026/BTC/000023");
  await query(
    `insert into iam_university_id_history(account_id, previous_id, university_id, rule_revision)
      select $1, 'STDNT/2026/BTC/' || lpad(n::text, 6, '0'), 'reserved-' || n,
        (select revision from iam_university_id_rule where category='student')
      from generate_series(24, 1023) n`,
    [actor],
  );
  const afterGap = await database.db.transaction((tx) =>
    allocateUniversityId(tx, input),
  );
  assert.equal(afterGap.universityId, "STDNT/2026/BTC/001024");
  await query(
    "update iam_university_id_rule set segment_order = array['prefix','serial','year','organization'] where category='student'",
  );
  const reordered = await database.db.transaction((tx) =>
    allocateUniversityId(tx, input),
  );
  assert.equal(reordered.universityId, "STDNT/001025/2026/BTC");
  await query(
    "update iam_organizational_unit set archived_at = now() where id = $1",
    [programme.id],
  );
  await assert.rejects(
    database.db.transaction((tx) => allocateUniversityId(tx, input)),
  );
  await fixture.app.init();
  const response = await fixture.server.inject({
    method: "POST",
    url: "/api/auth/sign-in/username",
    payload: { username: "admin", password: fixture.passwords.get("admin") },
    headers: { origin: fixture.origin },
  });
  assert.equal(response.statusCode, 200);
  const cookie = response.cookies
    .map(({ name, value }) => name + "=" + value)
    .join("; ");
  const create = await fixture.server.inject({
    method: "POST",
    url: "/api/iam/users",
    headers: { origin: fixture.origin, cookie },
    payload: {
      fullName: "Generated Parent",
      category: "parent",
      username: "generated.parent",
      password: "temporary-test-password",
      confirmPassword: "temporary-test-password",
    },
  });
  assert.equal(create.statusCode, 201, create.body);
  const {
    rows: [created],
  } = await query(
    "select institutional_reference, university_id_rule_revision from institutional_identity where user_id=$1",
    [create.json().accountId],
  );
  assert.equal(created.institutional_reference, "PRNT/000001");
  assert.ok(created.university_id_rule_revision);
  const rules = await fixture.server.inject({
    method: "GET",
    url: "/api/iam/configuration/university-ids",
    headers: { cookie },
  });
  assert.equal(rules.statusCode, 200, rules.body);
  assert.equal(rules.json().rules.length, 5);
  const parentRule = rules
    .json()
    .rules.find((rule) => rule.category === "parent");
  const patch = {
    revision: parentRule.revision,
    prefix: "FAMILY",
    separator: "-",
    includeYear: false,
    segmentOrder: ["prefix", "year", "organization", "serial"],
    organizationType: null,
    serialLength: 6,
    startingSerial: 4,
    active: true,
  };
  const update = await fixture.server.inject({
    method: "PATCH",
    url: "/api/iam/configuration/university-ids/parent",
    headers: { origin: fixture.origin, cookie },
    payload: patch,
  });
  assert.equal(update.statusCode, 200, update.body);
  const stale = await fixture.server.inject({
    method: "PATCH",
    url: "/api/iam/configuration/university-ids/parent",
    headers: { origin: fixture.origin, cookie },
    payload: patch,
  });
  assert.equal(stale.statusCode, 409);
  const second = await fixture.server.inject({
    method: "POST",
    url: "/api/iam/users",
    headers: { origin: fixture.origin, cookie },
    payload: {
      fullName: "Second Parent",
      category: "parent",
      username: "generated.parent.two",
      password: "temporary-test-password",
      confirmPassword: "temporary-test-password",
    },
  });
  assert.equal(second.statusCode, 201, second.body);
  const {
    rows: [nextParent],
  } = await query(
    "select institutional_reference from institutional_identity where user_id=$1",
    [second.json().accountId],
  );
  assert.equal(nextParent.institutional_reference, "FAMILY-000004");
  const {
    rows: [oldParent],
  } = await query(
    "select institutional_reference from institutional_identity where user_id=$1",
    [create.json().accountId],
  );
  assert.equal(oldParent.institutional_reference, "PRNT/000001");
  console.log(
    "University ID allocation concurrency, rollback and affiliation validation passed.",
  );
} finally {
  await fixture.close();
}
