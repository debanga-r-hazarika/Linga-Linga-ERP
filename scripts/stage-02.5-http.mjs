import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import {
  accessTest,
  requestHarness,
  testPermissions,
} from "./access-test-environment.mjs";
import { inspectAccountAccess } from "../apps/api/dist/iam/access.js";

const fixture = await accessTest(4195);
const { app, database, authorization, query, ids } = fixture;
const { login, request } = requestHarness(fixture);
const require = createRequire(resolve("apps/api/package.json"));
const { sql } = require("drizzle-orm");
const { Client } = createRequire(resolve("packages/database/package.json"))(
  "pg",
);
const originalQuery = Client.prototype.query;
const traced = new Map();
const matchPlan = [
  ["overview assignments", "with grants as materialized"],
  ["reverse inspection", "matching_profiles as materialized"],
  ["activity filtering", 'from "iam_history" h'],
  ["profile cohort", "select candidate.id from ("],
];
function capturePlans(...args) {
  const statement =
    typeof args[0] === "string" ? { text: args[0], values: args[1] } : args[0];
  for (const [name, fragment] of matchPlan) {
    if (statement?.text?.includes(fragment))
      traced.set(name, {
        text: statement.text,
        values: statement.values ?? args[1],
      });
  }
  return originalQuery.apply(this, args);
}

let step = "initialization";
const checked = (response, status) => {
  assert.equal(
    response.statusCode,
    status,
    step + " � " + response.body.slice(0, 240),
  );
  if (status < 300)
    assert.equal(response.headers["cache-control"], "private, no-store");
  return response.json();
};
const route = (path, cookie) => request("GET", "/api/iam/" + path, cookie);
const send = (method, path, cookie, body) =>
  request(method, "/api/iam/" + path, cookie, body);
const bca = { type: "resource", scopeType: "programme", resourceId: "bca" };
const mca = { ...bca, resourceId: "mca" };

try {
  await app.init();
  const [admin, analyst, viewer, ordinary, holder] = await Promise.all(
    [
      "admin",
      "faculty.demo",
      "executive.demo",
      "student.demo",
      "access-holder",
    ].map(login),
  );
  const adminId = ids.get("admin");
  const draft = (name, permissions) => ({
    name,
    description: "Isolated verification profile",
    categories: ["staff"],
    permissions,
    analystAssignable: false,
    disabled: false,
  });
  const create = async (values) =>
    checked(await send("POST", "access/profiles", admin, values), 201).id;
  const assign = async (accountId, profileId, scope, dates = {}) =>
    checked(
      await send("POST", "access/assignments", admin, {
        userId: accountId,
        profileId,
        scope,
        ...dates,
      }),
      201,
    ).id;
  const getAccess = async (id, cookie = admin) =>
    checked(await route("user-access/" + id, cookie), 200);
  const profile = async (id) =>
    checked(await route("access/profiles/" + id, admin), 200);
  const preview = async (id, values) =>
    checked(
      await send("POST", "access/profiles/" + id + "/preview", admin, values),
      201,
    );

  step = "authorized Overview figures and navigation";
  const overview = checked(await route("overview", admin), 200);
  assert.equal(
    overview.accounts.reduce((sum, row) => sum + row.active, 0),
    11,
  );
  assert.equal(
    overview.accounts.find((row) => row.category === "staff").active,
    7,
  );
  assert.equal(overview.access.effectiveAssignments, 3);
  assert.equal(overview.access.protected, 2);
  const analystOverview = checked(await route("overview", analyst), 200);
  assert.ok(
    analystOverview.accounts.every((row) =>
      ["staff", "student"].includes(row.category),
    ),
  );
  assert.equal(analystOverview.access.protected, undefined);
  assert.ok(analystOverview.actions.includes("create-user"));
  assert.ok(!analystOverview.actions.includes("create-profile"));
  assert.deepEqual(checked(await route("overview", viewer), 200).actions, [
    "inspect",
    "history",
  ]);
  for (const path of [
    "overview",
    "activity",
    "user-access",
    "user-access/filters",
  ]) {
    checked(await route(path, ordinary), 403);
    checked(await route(path), 401);
  }
  checked(await route("user-access/" + ids.get("faculty.demo"), viewer), 404);
  checked(await route("user-access?pageSize=500", admin), 400);
  checked(await route("activity?start=2026-02-30", admin), 400);

  step =
    "independent resources, duplicate permission sources and protected visibility";
  const attendanceDraft = draft("Programme Attendance", [
    testPermissions.attendance,
  ]);
  const attendance = await create(attendanceDraft);
  const attendanceAlternative = await create(
    draft("Attendance Backup", [testPermissions.attendance]),
  );
  const exams = await create(
    draft("Programme Examination", [testPermissions.exam]),
  );
  const one = await assign("access-holder", attendance, bca);
  const backup = await assign("access-holder", attendanceAlternative, bca);
  const examAssignment = await assign("access-holder", exams, mca);
  await assign("access-peer", attendance, bca);
  await assign("access-peer", attendanceAlternative, mca);
  const future = await assign("access-holder", exams, bca, {
    startsAt: new Date(Date.now() + 86400000).toISOString(),
  });
  let inspection = await getAccess("access-holder");
  assert.deepEqual(
    new Set(
      inspection.sources
        .filter(
          (item) =>
            item.status === "Effective" && item.scope?.type === "resource",
        )
        .map((item) => item.scope.resourceId),
    ),
    new Set(["bca", "mca"]),
  );
  assert.equal(
    inspection.sources.filter((item) =>
      item.effectivePermissionIds.includes(testPermissions.attendance),
    ).length,
    2,
  );
  assert.equal(
    inspection.sources.find((item) => item.id === future).status,
    "Scheduled",
  );
  const resolved = await inspectAccountAccess(
    database.db,
    "access-holder",
    true,
    authorization.config,
  );
  for (const [permission, expected] of [
    [testPermissions.attendance, "a1"],
    [testPermissions.exam, "b1"],
  ]) {
    const { rows } = await database.db.execute(
      sql`select id from stage_record where ${resolved.whereResource(permission, { recordId: sql`stage_record.id` })}`,
    );
    assert.deepEqual(
      rows.map(({ id }) => id),
      [expected],
    );
  }
  assert.equal((await getAccess(adminId)).superuser, true);
  assert.equal((await getAccess(adminId, viewer)).superuser, false);
  const protectedStaff = await getAccess(ids.get("staff.demo"), viewer);
  assert.ok(!JSON.stringify(protectedStaff).includes("IAM Manager"));
  assert.ok(!JSON.stringify(protectedStaff).includes("Demo Administrator"));

  step = "reverse inspection and cross-profile stale review";
  let candidates = checked(
    await route("user-access?profile=" + attendance + "&status=active", admin),
    200,
  );
  assert.equal(candidates.count, 2);
  assert.ok(
    candidates.items.every((item) =>
      item.grants.every((grant) => grant.scope.resourceId === "bca"),
    ),
  );
  candidates = checked(
    await route("user-access?permission=" + testPermissions.attendance, viewer),
    200,
  );
  assert.equal(
    candidates.items.find((item) => item.accountId === "access-peer").grants
      .length,
    2,
  );
  const revision = (await profile(attendance)).revision;
  const disable = { ...attendanceDraft, revision, disabled: true };
  const review = await preview(attendance, disable);
  assert.equal(review.effective.retained, 1);
  assert.equal(review.effective.lost, 1);
  assert.equal(review.effective.scopeChanged, 1);
  await query(
    "update iam_access_assignment set revoked_at = now() where id = $1",
    [backup],
  );
  checked(
    await send("PATCH", "access/profiles/" + attendance, admin, {
      ...disable,
      token: review.token,
    }),
    409,
  );
  const fresh = await preview(attendance, disable);
  assert.equal(fresh.effective.lost, 2);
  checked(
    await send("PATCH", "access/profiles/" + attendance, admin, {
      ...disable,
      token: fresh.token,
    }),
    200,
  );
  assert.equal(
    (await getAccess("access-holder")).sources.find((item) => item.id === one)
      .status,
    "Inactive",
  );
  const restore = {
    ...attendanceDraft,
    revision: (await profile(attendance)).revision,
  };
  assert.equal((await preview(attendance, restore)).effective.gained, 2);

  step = "temporary source loss, expiration and account restrictions";
  const delegation = checked(
    await send("POST", "access/temporary", holder, {
      username: "access-aide",
      profileId: exams,
      sourceId: examAssignment,
      expiresAt: new Date(Date.now() + 3600000).toISOString(),
    }),
    201,
  );
  const pick = (data, id) => data.sources.find((item) => item.id === id);
  assert.equal(
    pick(await getAccess("access-aide"), delegation.id).status,
    "Effective",
  );
  const examBackupDraft = draft("Examination Backup", [testPermissions.exam]);
  const examBackup = await create(examBackupDraft);
  await assign("access-aide", examBackup, mca);
  const retainedByTemporary = await preview(examBackup, {
    ...examBackupDraft,
    revision: (await profile(examBackup)).revision,
    disabled: true,
  });
  assert.equal(retainedByTemporary.effective.retained, 1);
  assert.equal(retainedByTemporary.effective.lost, 0);
  const sourceReview = await preview(exams, {
    ...draft("Programme Examination", [testPermissions.exam]),
    revision: (await profile(exams)).revision,
    disabled: true,
  });
  assert.equal(sourceReview.effective.effectiveDelegationsInvalid, 1);
  assert.equal(sourceReview.effective.retained, 1);
  await query(
    "update iam_access_assignment set revoked_at = now() where id = $1",
    [examAssignment],
  );
  assert.equal(
    pick(await getAccess("access-aide"), delegation.id).status,
    "Inactive",
  );
  await query(
    "update iam_access_assignment set starts_at = now() - interval '2 hours', expires_at = now() - interval '1 hour' where id = $1",
    [delegation.id],
  );
  assert.equal(
    pick(await getAccess("access-aide"), delegation.id).status,
    "Expired",
  );
  for (const restriction of ["suspended", "deactivated", "password"]) {
    if (restriction === "password") {
      await query(
        "update institutional_identity set state = 'active', must_change_password = true where user_id = 'access-holder'",
      );
    } else
      await query(
        "update institutional_identity set state = $1 where user_id = 'access-holder'",
        [restriction],
      );
    inspection = await getAccess("access-holder");
    assert.ok(
      inspection.sources.every(
        (source) => !source.effectivePermissionIds.length,
      ),
    );
  }

  step = "assistant end, unresolved resource and linked-account isolation";
  const role = checked(
    await send("POST", "access/responsibilities", admin, {
      accountId: "access-peer",
      name: "Programme Reviews",
    }),
    201,
  );
  const assistant = checked(
    await send("POST", "access/assistants", admin, {
      userId: "access-aide-two",
      responsibilityId: role.id,
      profileId: attendanceAlternative,
      scope: mca,
    }),
    201,
  );
  const assistantAccount = await getAccess("access-aide-two");
  assert.equal(
    assistantAccount.sources.find((source) => source.type === "assistant")
      .relationship,
    "Programme Reviews",
  );
  const ended = await send(
    "POST",
    "access/assistants/" + assistant.id + "/end",
    admin,
  );
  checked(ended, 201);
  assert.equal(
    (await getAccess("access-aide-two")).sources.find(
      (source) => source.type === "assistant",
    ).status,
    "Revoked",
  );
  const missing = await assign("access-peer-two", attendanceAlternative, bca);
  await query(
    "update iam_access_assignment set resource_id = 'missing-programme' where id = $1",
    [missing],
  );
  assert.equal(
    pick(await getAccess("access-peer-two"), missing).status,
    "Inactive",
  );

  const parent = ids.get("parent.demo");
  await query(
    "update institutional_identity set person_id = (select person_id from institutional_identity where user_id = 'access-peer-two') where user_id = $1",
    [parent],
  );
  const parentAccount = await getAccess(parent);
  assert.equal(parentAccount.account.category, "parent");
  assert.ok(parentAccount.sources.every((source) => source.type === "default"));
  assert.equal(parentAccount.sources[0].profile, "Parent Base Access");
  assert.equal((await getAccess("access-peer-two")).account.category, "staff");

  step = "activity search, event details, scope and redaction";
  const list = checked(
    await route("activity?operation=iam.assignment.grant&pageSize=10", admin),
    200,
  );
  assert.ok(list.count >= 6 && list.items.length <= 10);
  const event = checked(
    await route("activity/" + list.items[0].id, admin),
    200,
  );
  assert.equal(event.operation, "iam.assignment.grant");
  assert.ok(!("context" in event));
  assert.ok(!("password" in event));
  checked(await route("activity/" + list.items[0].id, ordinary), 403);

  step = "representative 10,000-student dataset";
  await query(`
    insert into iam_person(id) select 'stage25-student-' || n from generate_series(1, 10000) n;
    insert into auth_user(id,name,email,username)
      select 'stage25-student-' || n, 'Stage Student ' || n, 'stage25-student-' || n || '@identity.invalid', 'stage25-student-' || n
        from generate_series(1, 10000) n;
    insert into institutional_identity(id,user_id,person_id,institutional_reference,display_name,category,revision,must_change_password)
      select 'stage25-student-' || n, 'stage25-student-' || n, 'stage25-student-' || n, 'Stage25-' || n, 'Stage Student ' || n, 'student', 'fixture', false
        from generate_series(1, 10000) n;
    analyze institutional_identity; analyze iam_access_assignment;
  `);
  const sharedDraft = {
    ...draft("Shared Student Access", [testPermissions.baseline]),
    categories: ["student"],
  };
  const shared = await create(sharedDraft);
  await query(
    `insert into iam_access_assignment(account_id, profile_id, scope_type, granted_by)
    select 'stage25-student-' || n, $1, 'self', $2 from generate_series(1, 8000) n`,
    [shared, adminId],
  );
  await query("analyze iam_access_assignment");
  const sharedRevision = (await profile(shared)).revision;
  const defaults = checked(await route("access/defaults", admin), 200).find(
    (item) => item.category === "student",
  );
  const defaultDraft = {
    revision: defaults.revision,
    permissions: [...defaults.permissions, testPermissions.baseline],
  };
  const metrics = {};
  async function measure(name, iterations, run) {
    const elapsed = [];
    for (let sample = 0; sample <= iterations; sample++) {
      const now = performance.now();
      await run();
      if (sample) elapsed.push(performance.now() - now);
    }
    elapsed.sort((a, b) => a - b);
    const p = (percentile) =>
      Number(elapsed[Math.ceil(elapsed.length * percentile) - 1].toFixed(2));
    metrics[name] = { n: iterations, median: p(0.5), p95: p(0.95), max: p(1) };
  }
  Client.prototype.query = capturePlans;
  await measure("overview", 10, async () => {
    const metrics = checked(await route("overview", admin), 200);
    assert.equal(
      metrics.accounts.find((row) => row.category === "student").active,
      10001,
    );
    assert.ok(metrics.access.effectiveAssignments >= 8003);
  });
  for (const path of [
    "activity?pageSize=10",
    "activity?operation=iam.assignment.grant&page=2&pageSize=10",
    "user-access?search=stage25-student-299",
    "user-access/access-peer",
    "user-access?profile=" + shared,
    "user-access?permission=" + testPermissions.baseline,
  ])
    await measure(path.replace(shared, "shared-profile"), 15, async () =>
      checked(await route(path, admin), 200),
    );
  await measure("sharedProfile8000", 5, async () => {
    const review = await preview(shared, {
      ...sharedDraft,
      revision: sharedRevision,
      disabled: true,
    });
    assert.equal(review.affectedAccounts, 8000);
    assert.equal(review.effective.lost, 8000);
  });
  await measure("defaultAccess10001", 5, async () => {
    const review = checked(
      await send(
        "POST",
        "access/defaults/student/preview",
        admin,
        defaultDraft,
      ),
      201,
    );
    assert.equal(review.affectedAccounts, 10001);
    assert.equal(review.effective.retained, 8000);
    assert.equal(review.effective.gained, 2001);
  });
  Client.prototype.query = originalQuery;
  const plans = {};
  for (const [name, statement] of traced) {
    const { rows } = await query(
      "explain (analyze, buffers, format json) " + statement.text,
      statement.values,
    );
    const [explain] = rows[0]["QUERY PLAN"];
    const indexes = new Set();
    function visit(node) {
      if (node["Index Name"]) indexes.add(node["Index Name"]);
      for (const child of node.Plans ?? []) visit(child);
    }
    visit(explain.Plan);
    plans[name] = {
      executionMs: explain["Execution Time"],
      indexes: [...indexes],
    };
  }
  assert.equal(traced.size, matchPlan.length);
  console.log("Stage 02.5 SQL plans", JSON.stringify(plans));
  console.log(
    "Stage 02.5 HTTP results (milliseconds)",
    JSON.stringify(metrics),
  );
} catch (error) {
  console.error("Stage 02.5 HTTP failed during", step);
  throw error;
} finally {
  Client.prototype.query = originalQuery;
  await fixture.close();
}
