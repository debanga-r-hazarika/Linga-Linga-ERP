import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import {
  accessTest,
  requestHarness,
  testPermissions,
} from "./access-test-environment.mjs";
import { inspectAccountAccess } from "../apps/api/dist/iam/access.js";
import { DatabaseService } from "../apps/api/dist/module.js";

const fixture = await accessTest(4186);
const { app, database, authorization, query, ids } = fixture;
const { login, api, request } = requestHarness(fixture);
const studentScope = { type: "institution", targetCategories: ["student"] };
const parentScope = { type: "institution", targetCategories: ["parent"] };
const bca = { type: "resource", scopeType: "programme", resourceId: "bca" };
const mca = { type: "resource", scopeType: "programme", resourceId: "mca" };
const draft = (
  name,
  permissions = ["iam.directory.view"],
  selected = ["staff"],
) => ({
  name,
  description: "Synthetic access operations test",
  categories: selected,
  permissions,
  analystAssignable: false,
  disabled: false,
});
let step = "initialization";
function result(response, code) {
  assert.equal(
    response.statusCode,
    code,
    step +
      ": " +
      (response.statusCode !== code ? response.body.slice(0, 250) : ""),
  );
  return response.json();
}
function expectCode(response, code) {
  assert.equal(response.statusCode, code, step);
}
const post = (path, actor, body) => api("POST", path, actor, body);
const patch = (path, actor, body) => api("PATCH", path, actor, body);
const read = (path, actor) => api("GET", path, actor);
const grant = (
  actor,
  userId,
  profileId,
  scope = studentScope,
  confirmed = false,
) => post("/assignments", actor, { userId, profileId, scope, confirmed });
const revoke = (actor, id, confirmed = false) =>
  post("/assignments/" + id + "/revoke", actor, { confirmed });
const create = async (actor, values) =>
  result(await post("/profiles", actor, values), 201).id;
const account = async (actor, id) =>
  result(await read("/users/" + id, actor), 200);
const profile = async (actor, id) =>
  result(await read("/profiles/" + id, actor), 200);
const access = (id) =>
  inspectAccountAccess(database.db, id, true, authorization.config);
async function sample(metrics, name, count, run, clean) {
  const values = [];
  for (let i = -1; i < count; i++) {
    const start = performance.now();
    const value = await run(i);
    if (i >= 0) values.push(performance.now() - start);
    for (const outcome of Array.isArray(value) ? value : [value]) {
      if (outcome?.statusCode !== undefined)
        assert.ok(
          outcome.statusCode >= 200 && outcome.statusCode < 300,
          name + " returned " + outcome.statusCode,
        );
    }
    if (clean) await clean(value, i);
  }
  values.sort((a, b) => a - b);
  const percentile = (p) =>
    Number(values[Math.ceil(values.length * p) - 1].toFixed(2));
  metrics[name] = {
    n: count,
    median: percentile(0.5),
    p95: percentile(0.95),
    max: percentile(1),
  };
}

try {
  await app.init();
  const [admin, manager, analyst, viewer, holder, aide, peer] =
    await Promise.all(
      [
        "admin",
        "staff.demo",
        "faculty.demo",
        "executive.demo",
        "access-holder",
        "access-aide",
        "access-peer",
      ].map(login),
    );
  const managerId = ids.get("staff.demo");
  step = "scoped profile directory, protected capabilities and Analyst policy";
  const list = await read("/profiles?search=manager", manager);
  assert.equal(list.headers["cache-control"], "private, no-store");
  assert.equal(result(list, 200).count, 1);
  expectCode(await read("/profiles", holder), 403);
  expectCode(
    await post("/profiles", analyst, draft("Denied Analyst profile")),
    403,
  );
  expectCode(
    await post("/profiles", viewer, draft("Denied viewer profile")),
    403,
  );
  for (const invalid of [
    draft("Unknown permission", ["unsupported.permission"]),
    draft("Forbidden permission", ["iam.assignment.grant"]),
    draft("Bad eligibility", ["iam.directory.view"], ["student"]),
  ])
    expectCode(await post("/profiles", admin, invalid), 400);
  expectCode(await post("/profiles", admin, draft("IAM Manager")), 400);
  const approvedInput = {
    ...draft("Scoped directory review"),
    analystAssignable: true,
  };
  const approved = await create(manager, approvedInput);
  const assignment = result(await grant(analyst, "access-aide", approved), 201);
  expectCode(await grant(analyst, "access-aide", approved, parentScope), 403);
  expectCode(await grant(analyst, ids.get("parent.demo"), approved), 403);
  expectCode(await grant(analyst, "access-aide", approved), 409);
  const managerOnly = await create(manager, draft("Manager-only review"));
  expectCode(await grant(analyst, "access-aide", managerOnly), 403);
  const duplicate = await Promise.all([
    grant(manager, "access-aide", managerOnly),
    grant(manager, "access-aide", managerOnly),
  ]);
  assert.deepEqual(duplicate.map((r) => r.statusCode).sort(), [201, 409]);

  step = "ultra-privileged direct assignment and revocation";
  for (const id of ["iam.manager", "iam.analyst"]) {
    expectCode(
      await grant(manager, "access-peer", id, studentScope, true),
      403,
    );
    expectCode(
      await grant(analyst, "access-peer", id, studentScope, true),
      403,
    );
    expectCode(await grant(admin, "access-peer", id), 400);
    const granted = result(
      await grant(admin, "access-peer", id, studentScope, true),
      201,
    );
    expectCode(await revoke(manager, granted.id, true), 403);
    expectCode(await revoke(analyst, granted.id, true), 403);
    expectCode(await revoke(admin, granted.id), 400);
    expectCode(await revoke(admin, granted.id, true), 201);
  }

  step = "profile impact and stale preview";
  let before = await profile(manager, approved);
  const expansion = {
    ...approvedInput,
    permissions: ["iam.directory.view", "iam.profile.view"],
    revision: before.revision,
  };
  const preview = result(
    await post("/profiles/" + approved + "/preview", manager, expansion),
    201,
  );
  assert.equal(preview.affectedAccounts, 1);
  assert.deepEqual(preview.added, ["iam.profile.view"]);
  assert.equal(preview.assignments, 0);
  const peerAssignment = result(
    await grant(manager, "access-peer", approved),
    201,
  );
  expectCode(
    await patch("/profiles/" + approved, manager, {
      ...expansion,
      token: preview.token,
    }),
    409,
  );
  const refreshed = result(
    await post("/profiles/" + approved + "/preview", manager, expansion),
    201,
  );
  assert.equal(refreshed.affectedAccounts, 2);
  expectCode(
    await patch("/profiles/" + approved, manager, {
      ...expansion,
      token: refreshed.token,
    }),
    200,
  );
  assert.equal((await access("access-aide")).has("iam.profile.view"), true);
  expectCode(
    await patch("/profiles/" + approved, manager, {
      ...expansion,
      token: refreshed.token,
    }),
    409,
  );
  before = await profile(manager, approved);
  const disable = { ...expansion, disabled: true, revision: before.revision };
  const disabling = result(
    await post("/profiles/" + approved + "/preview", manager, disable),
    201,
  );
  assert.equal(disabling.assignments, 2);
  expectCode(
    await patch("/profiles/" + approved, manager, {
      ...disable,
      token: disabling.token,
    }),
    200,
  );
  assert.equal((await access("access-aide")).has("iam.profile.view"), false);
  expectCode(await revoke(manager, peerAssignment.id), 201);
  before = await profile(manager, approved);
  const restore = { ...disable, revision: before.revision, disabled: false };
  const restoring = result(
    await post("/profiles/" + approved + "/preview", manager, restore),
    201,
  );
  assert.equal(restoring.affectedAccounts, 1);
  expectCode(
    await patch("/profiles/" + approved, manager, {
      ...restore,
      token: restoring.token,
    }),
    200,
  );
  assert.equal((await access("access-peer")).has("iam.profile.view"), false);
  assert.equal((await access("access-aide")).has("iam.profile.view"), true);
  await query(
    "insert into iam_access_assignment (account_id,profile_id,scope_type,granted_by) values ($1,$2,'self',$1)",
    [managerId, approved],
  );
  before = await profile(manager, approved);
  expectCode(
    await post("/profiles/" + approved + "/preview", manager, {
      ...restore,
      revision: before.revision,
      permissions: [...restore.permissions, "iam.history.view"],
    }),
    403,
  );
  await query(
    "delete from iam_access_assignment where account_id=$1 and profile_id=$2",
    [managerId, approved],
  );
  await query(
    "insert into iam_access_assignment (account_id,profile_id,scope_type,target_categories,granted_by) values ($1,$2,'institution',array['parent']::identity_category[],$1)",
    ["access-peer", approved],
  );
  await query(
    "update iam_access_assignment set target_categories=array['staff','student']::identity_category[] where account_id=$1 and profile_id='iam.manager'",
    [managerId],
  );
  expectCode(
    await post("/profiles/" + approved + "/preview", manager, {
      ...restore,
      revision: before.revision,
      permissions: [...restore.permissions, "iam.history.view"],
      categories: ["staff"],
    }),
    403,
  );
  await query(
    "delete from iam_access_assignment where account_id=$1 and profile_id=$2",
    ["access-peer", approved],
  );
  await query(
    "update iam_access_assignment set target_categories=array['staff','faculty','executive','student','parent']::identity_category[] where account_id=$1 and profile_id='iam.manager'",
    [managerId],
  );
  assert.ok(
    (await profile(manager, approved)).history.some(
      (entry) => entry.action === "Profile restored",
    ),
  );
  expectCode(await revoke(manager, assignment.id), 201);

  step = "independent assistant grants and responsibility history";
  const role = result(
    await post("/responsibilities", manager, {
      accountId: "access-holder",
      name: "Academic Coordinator",
    }),
    201,
  ).id;
  const secondRole = result(
    await post("/responsibilities", manager, {
      accountId: "access-peer",
      name: "Programme Officer",
    }),
    201,
  ).id;
  const assistantPayload = {
    userId: "access-aide",
    profileId: managerOnly,
    responsibilityId: role,
    scope: studentScope,
  };
  const assistant = result(
    await post("/assistants", manager, assistantPayload),
    201,
  );
  const another = result(
    await post("/assistants", manager, {
      ...assistantPayload,
      userId: "access-aide-two",
    }),
    201,
  );
  const otherRole = result(
    await post("/assistants", manager, {
      ...assistantPayload,
      responsibilityId: secondRole,
      scope: parentScope,
    }),
    201,
  );
  expectCode(await post("/assistants", manager, assistantPayload), 409);
  const indie = duplicate
    .find((response) => response.statusCode === 201)
    .json();
  assert.equal((await account(manager, "access-holder")).assistants.length, 2);
  assert.deepEqual(
    new Set((await access("access-aide")).iamCategories("iam.directory.view")),
    new Set(["student", "parent"]),
  );
  expectCode(await post("/assistants/" + assistant.id + "/end", manager), 201);
  assert.ok(
    (await account(manager, "access-aide")).assignments.some(
      (item) => item.id === indie.id && item.status === "Active",
    ),
  );
  assert.ok(
    (await account(manager, "access-aide")).assistants.some(
      (item) => item.id === otherRole.id,
    ),
  );
  const replaceAssistant = result(
    await patch("/assistants/" + another.id, manager, {
      ...assistantPayload,
      userId: "access-aide-two",
      scope: parentScope,
    }),
    200,
  );
  assert.ok(
    (await account(manager, "access-holder")).assistants.some(
      (item) => item.id === replaceAssistant.id,
    ),
  );
  expectCode(await post("/responsibilities/" + role + "/end", manager), 201);
  assert.equal((await account(manager, "access-holder")).assistants.length, 0);
  assert.equal((await account(manager, "access-aide")).assistants.length, 1);

  step = "controlled ordinary delegation through authoritative test scopes";
  const sourceProfile = await create(
    admin,
    draft("Fixture source", [testPermissions.attendance, testPermissions.exam]),
  );
  const delegatedProfile = await create(
    admin,
    draft("Fixture subset", [testPermissions.attendance]),
  );
  const examProfile = await create(
    admin,
    draft("Fixture examinations", [testPermissions.exam]),
  );
  const sourceId = result(
    await grant(admin, "access-holder", sourceProfile, bca),
    201,
  ).id;
  result(await grant(admin, "access-aide", examProfile, mca), 201);
  expectCode(
    await grant(admin, "access-holder", sourceProfile, {
      ...bca,
      resourceId: "missing",
    }),
    403,
  );
  const beforeDelegate = result(await read("/temporary", holder), 200);
  assert.ok(beforeDelegate.sources.some((source) => source.id === sourceId));
  const temp = {
    username: "access-aide",
    sourceId,
    profileId: delegatedProfile,
    expiresAt: new Date(Date.now() + 900000).toISOString(),
  };
  const received = result(await post("/temporary", holder, temp), 201);
  assert.equal(
    (await access("access-aide")).has(testPermissions.attendance),
    true,
  );
  const resolved = await access("access-aide");
  const { sql } = createRequire(resolve("apps/api/package.json"))(
    "drizzle-orm",
  );
  if (sql) {
    for (const [permission, expected] of [
      [testPermissions.attendance, ["a1"]],
      [testPermissions.exam, ["b1"]],
    ]) {
      const rows = await database.db.execute(
        sql`select stage_record.id from stage_record where ${resolved.whereResource(permission, { recordId: sql`stage_record.id` })} order by id`,
      );
      assert.deepEqual(
        rows.rows.map((row) => row.id),
        expected,
      );
    }
  }
  expectCode(await post("/temporary", holder, temp), 409);
  expectCode(
    await post("/temporary", holder, { ...temp, profileId: "iam.manager" }),
    403,
  );
  expectCode(
    await post("/temporary", aide, {
      ...temp,
      sourceId: received.id,
      username: "access-peer",
    }),
    403,
  );
  expectCode(
    await post("/temporary", peer, { ...temp, username: "access-aide-two" }),
    403,
  );
  expectCode(
    await post("/temporary", holder, { ...temp, username: "parent.demo" }),
    403,
  );
  await query(
    "update institutional_identity set state='suspended' where user_id='access-peer'",
  );
  expectCode(
    await post("/temporary", holder, { ...temp, username: "access-peer" }),
    403,
  );
  await query(
    "update institutional_identity set state='active' where user_id='access-peer'",
  );
  const expirySource = result(
    await post("/assignments", admin, {
      userId: "access-peer",
      profileId: sourceProfile,
      scope: bca,
      expiresAt: new Date(Date.now() + 60000).toISOString(),
    }),
    201,
  ).id;
  expectCode(
    await post("/temporary", peer, {
      ...temp,
      sourceId: expirySource,
      username: "access-peer-two",
    }),
    403,
  );
  expectCode(await post("/temporary/" + received.id + "/revoke", holder), 201);
  assert.equal(
    (await access("access-aide")).has(testPermissions.attendance),
    false,
  );
  const sentAgain = result(await post("/temporary", holder, temp), 201);
  await query(
    "update institutional_identity set state='suspended' where user_id='access-holder'",
  );
  assert.equal(
    (await access("access-aide")).has(testPermissions.attendance),
    false,
  );
  await query(
    "update institutional_identity set state='active' where user_id='access-holder'",
  );
  const sourceRevision = (await profile(admin, sourceProfile)).revision;
  const reduce = {
    ...draft("Fixture source", [testPermissions.exam]),
    revision: sourceRevision,
  };
  const lost = result(
    await post("/profiles/" + sourceProfile + "/preview", admin, reduce),
    201,
  );
  assert.equal(lost.delegations, 1);
  expectCode(
    await patch("/profiles/" + sourceProfile, admin, {
      ...reduce,
      token: lost.token,
    }),
    200,
  );
  assert.equal(
    (await access("access-aide")).has(testPermissions.attendance),
    false,
  );
  expectCode(await revoke(admin, sourceId), 201);
  assert.equal(
    result(await read("/temporary", aide), 200).entries.find(
      (row) => row.id === sentAgain.id,
    ).status,
    "Inactive",
  );
  assert.equal(
    result(await read("/temporary", holder), 200).entries.find(
      (row) => row.id === sentAgain.id,
    ).status,
    "Inactive",
  );
  const raceSource = result(
    await grant(admin, "access-holder", delegatedProfile, bca),
    201,
  ).id;
  const [raceDelegate, raceRevoke] = await Promise.all([
    post("/temporary", holder, {
      ...temp,
      sourceId: raceSource,
      username: "access-peer-two",
    }),
    revoke(admin, raceSource),
  ]);
  assert.ok([201, 403].includes(raceDelegate.statusCode));
  expectCode(raceRevoke, 201);
  assert.equal(
    (await access("access-peer-two")).has(testPermissions.attendance),
    false,
  );

  step = "history rollback";
  await query(`create function stage_reject_history() returns trigger language plpgsql as $$ begin
    if new.operation='iam.profile.manage' then raise exception 'fixture history failure'; end if; return new; end $$;
    create trigger stage_reject_history before insert on iam_history for each row execute function stage_reject_history();`);
  expectCode(
    await post("/profiles", manager, draft("Rolled-back profile")),
    500,
  );
  assert.equal(
    (
      await query(
        "select count(*)::int as n from iam_access_profile where name='Rolled-back profile'",
      )
    ).rows[0].n,
    0,
  );
  await query("drop trigger stage_reject_history on iam_history");

  step = "representative student baseline and shared-profile impacts";
  await query(`insert into auth_user (id,name,email,username) select 'impact-'||g,'Student Fixture '||g,'impact-'||g||'@identity.invalid','impact-'||g from generate_series(1,10000) g;
    insert into iam_person (id) select id from auth_user where id like 'impact-%';
    insert into institutional_identity (id,user_id,person_id,institutional_reference,display_name,category,revision,must_change_password)
      select id,id,id,id,name,'student','fixture',false from auth_user where id like 'impact-%';
    analyze institutional_identity;`);
  const defaults = result(await read("/defaults", admin), 200);
  assert.equal(defaults.length, 5);
  const student = defaults.find((row) => row.category === "student");
  expectCode(
    await post("/defaults/student/preview", admin, {
      revision: student.revision,
      permissions: ["iam.assignment.grant"],
    }),
    400,
  );
  const baselineInput = {
    revision: student.revision,
    permissions: [...student.permissions, testPermissions.baseline],
  };
  const baseReview = result(
    await post("/defaults/student/preview", admin, baselineInput),
    201,
  );
  assert.equal(baseReview.affectedAccounts, 10001);
  expectCode(
    await patch("/defaults/student", admin, {
      ...baselineInput,
      token: baseReview.token,
    }),
    200,
  );
  assert.ok((await access("impact-10000")).has(testPermissions.baseline));
  assert.ok((await access("impact-10000")).has("account.profile.view"));
  const next = randomUUID().slice(0, 20);
  const password = randomUUID();
  let studentUnitId = (
    await query(
      "select id from iam_organizational_unit where unit_type='programme' and 'student' = any(applicable_categories) and archived_at is null order by id limit 1",
    )
  ).rows[0]?.id;
  if (!studentUnitId) {
    const institutionId = result(
      await request("POST", "/api/iam/configuration/organization", admin, {
        name: "Baseline Institution",
        code: "UNI",
        shortName: "UNI",
        unitType: "institution",
        applicableCategories: ["student"],
        description: "Baseline verification institution",
      }),
      201,
    ).id;
    studentUnitId = result(
      await request("POST", "/api/iam/configuration/organization", admin, {
        name: "Bachelor of Computer Applications",
        code: "BCA",
        shortName: "BCA",
        unitType: "programme",
        parentId: institutionId,
        applicableCategories: ["student"],
        description: "Baseline verification programme",
      }),
      201,
    ).id;
  }
  const onboarded = result(
    await request("POST", "/api/iam/users", admin, {
      fullName: "Baseline Verification",
      category: "student",
      organizationId: studentUnitId,
      originalYear: 2026,
      username: "base-" + next,
      password,
      confirmPassword: password,
    }),
    201,
  );
  assert.ok(onboarded.accountId);
  await query(
    "update institutional_identity set must_change_password=false where user_id=$1",
    [onboarded.accountId],
  );
  assert.ok((await access(onboarded.accountId)).has(testPermissions.baseline));
  expectCode(
    await patch("/defaults/student", admin, {
      ...baselineInput,
      token: baseReview.token,
    }),
    409,
  );
  const shared = await create(
    admin,
    draft(
      "Student self-service configuration",
      ["account.profile.view"],
      ["student"],
    ),
  );
  await query(
    `insert into iam_access_assignment(account_id,profile_id,scope_type,granted_by)
    select user_id,$1,'self',$2 from institutional_identity where user_id like 'impact-%' and right(user_id,1) not in ('0','9');
    `.trim(),
    [shared, ids.get("admin")],
  );
  await query("analyze iam_access_assignment");
  const sharedProfile = await profile(admin, shared);
  const sharedDraft = {
    ...draft(
      sharedProfile.name,
      ["account.profile.view", "account.session.view"],
      ["student"],
    ),
    revision: sharedProfile.revision,
  };
  const previewLarge = result(
    await post("/profiles/" + shared + "/preview", admin, sharedDraft),
    201,
  );
  assert.equal(previewLarge.affectedAccounts, 8000);
  assert.equal(previewLarge.alreadyInDefaults, 8000);
  assert.equal(previewLarge.sample.length, 8);

  step = "benchmarks";
  const metrics = {};
  await sample(metrics, "directory", 30, () => read("/profiles", admin));
  await sample(metrics, "detail", 30, () => read("/profiles/" + shared, admin));
  await sample(metrics, "catalogue", 30, () => read("/permissions", admin));
  await sample(metrics, "impact8000", 25, () =>
    post("/profiles/" + shared + "/preview", admin, sharedDraft),
  );
  await sample(metrics, "create", 10, (i) =>
    create(admin, draft("Benchmark custom " + i)),
  );
  let genericRevision = (await profile(manager, managerOnly)).revision;
  let genericInput = draft("Manager-only review");
  let genericPreview = result(
    await post("/profiles/" + managerOnly + "/preview", manager, {
      ...genericInput,
      revision: genericRevision,
    }),
    201,
  );
  await sample(
    metrics,
    "modify",
    10,
    async () =>
      expectCode(
        await patch("/profiles/" + managerOnly, manager, {
          ...genericInput,
          revision: genericRevision,
          token: genericPreview.token,
        }),
        200,
      ),
    async (_, i) => {
      genericRevision = (await profile(manager, managerOnly)).revision;
      genericInput = { ...genericInput, description: "Benchmark " + i };
      genericPreview = result(
        await post("/profiles/" + managerOnly + "/preview", manager, {
          ...genericInput,
          revision: genericRevision,
        }),
        201,
      );
    },
  );
  let baselineRevision = result(await read("/defaults", admin), 200).find(
    (row) => row.category === "student",
  ).revision;
  let baselineBenchmark = {
    revision: baselineRevision,
    permissions: student.permissions,
  };
  await sample(metrics, "defaultPreview10000", 25, () =>
    post("/defaults/student/preview", admin, baselineBenchmark),
  );
  let largeInput = sharedDraft;
  let largeReview = previewLarge;
  await sample(
    metrics,
    "modify8000",
    6,
    async () =>
      expectCode(
        await patch("/profiles/" + shared, admin, {
          ...largeInput,
          token: largeReview.token,
        }),
        200,
      ),
    async (_, index) => {
      const updated = await profile(admin, shared);
      largeInput = {
        ...largeInput,
        revision: updated.revision,
        permissions:
          index % 2 === 0
            ? ["account.profile.view", "account.session.view"]
            : ["account.profile.view"],
      };
      largeReview = result(
        await post("/profiles/" + shared + "/preview", admin, largeInput),
        201,
      );
    },
  );
  let baselineReview = result(
    await post("/defaults/student/preview", admin, baselineBenchmark),
    201,
  );
  await sample(
    metrics,
    "defaultApply10000",
    10,
    async () =>
      expectCode(
        await patch("/defaults/student", admin, {
          ...baselineBenchmark,
          token: baselineReview.token,
        }),
        200,
      ),
    async (_, i) => {
      baselineRevision = result(await read("/defaults", admin), 200).find(
        (row) => row.category === "student",
      ).revision;
      baselineBenchmark = {
        revision: baselineRevision,
        permissions:
          i % 2 === 0 ? student.permissions : baselineInput.permissions,
      };
      baselineReview = result(
        await post("/defaults/student/preview", admin, baselineBenchmark),
        201,
      );
    },
  );
  let latest;
  await sample(
    metrics,
    "grant",
    10,
    async () =>
      result(await grant(admin, "access-peer-two", delegatedProfile, bca), 201),
    async (row) => {
      await revoke(admin, row.id);
    },
  );
  let pending = result(
    await grant(admin, "access-peer-two", delegatedProfile, bca),
    201,
  ).id;
  await sample(
    metrics,
    "revoke",
    10,
    async () => expectCode(await revoke(admin, pending), 201),
    async () => {
      pending = result(
        await grant(admin, "access-peer-two", delegatedProfile, bca),
        201,
      ).id;
    },
  );
  await sample(
    metrics,
    "assistant",
    10,
    async () =>
      result(
        await post("/assistants", manager, {
          ...assistantPayload,
          responsibilityId: secondRole,
          userId: "access-aide-two",
        }),
        201,
      ),
    async (row) => {
      await post("/assistants/" + row.id + "/end", manager);
    },
  );
  const liveSource = result(
    await grant(admin, "access-holder", delegatedProfile, bca),
    201,
  ).id;
  const delegation = { ...temp, sourceId: liveSource, username: "access-peer" };
  await sample(
    metrics,
    "temporaryGrant",
    10,
    async () => result(await post("/temporary", holder, delegation), 201),
    async (row) => {
      await post("/temporary/" + row.id + "/revoke", holder);
    },
  );
  latest = result(await post("/temporary", holder, delegation), 201).id;
  await sample(
    metrics,
    "temporaryRevoke",
    10,
    async () =>
      expectCode(await post("/temporary/" + latest + "/revoke", holder), 201),
    async () => {
      latest = result(await post("/temporary", holder, delegation), 201).id;
    },
  );
  await sample(metrics, "accountAccess", 30, () =>
    read("/users/impact-1234", admin),
  );
  await sample(metrics, "resolveAccess", 30, () => access("impact-1234"));
  await sample(metrics, "concurrent8", 25, () =>
    Promise.all(
      Array.from({ length: 8 }, (_, i) =>
        read(i % 2 ? "/profiles" : "/users/impact-1234", admin),
      ),
    ),
  );
  const pool = app.get(DatabaseService).connection.pool;
  const connectOriginal = pool.connect;
  const restoreQueries = new Map();
  const statements = [];
  pool.connect = function (...args) {
    const connected = connectOriginal.apply(this, args);
    if (args.length) return connected;
    return connected.then((client) => {
      if (!restoreQueries.has(client)) {
        const original = client.query;
        restoreQueries.set(client, original);
        client.query = function (statement, ...rest) {
          if (
            /with covered_categories|as fingerprint|as scope from/.test(
              statement?.text ?? "",
            )
          )
            statements.push([statement.text, rest[0] ?? []]);
          return original.call(this, statement, ...rest);
        };
      }
      return client;
    });
  };
  try {
    const currentShared = await profile(admin, shared);
    expectCode(
      await post("/profiles/" + shared + "/preview", admin, {
        ...sharedDraft,
        revision: currentShared.revision,
      }),
      201,
    );
    expectCode(
      await post("/defaults/student/preview", admin, baselineBenchmark),
      201,
    );
  } finally {
    pool.connect = connectOriginal;
    for (const [client, original] of restoreQueries) client.query = original;
  }
  assert.ok(statements.length >= 2);
  const plans = [];
  for (const [statement, parameters] of statements) {
    const result = await query(
      "explain (analyze, buffers, format json) " + statement,
      parameters,
    );
    const describe = result.rows[0]["QUERY PLAN"][0];
    const names = new Set();
    const collect = (node) => {
      if (node["Index Name"]) names.add(node["Index Name"]);
      for (const plan of node.Plans ?? []) collect(plan);
    };
    collect(describe.Plan);
    plans.push({
      executionMs: describe["Execution Time"],
      indexes: [...names],
    });
  }
  console.log(
    "Stage 02.3 access workflows passed. Default impact 10,000+ students. Shared-profile impact 8,000 students.",
  );
  console.log(
    "Actual shared-profile fingerprint, impact and baseline query plans",
    JSON.stringify(plans),
  );
  console.log("Stage 02.3 benchmark ms", JSON.stringify(metrics));
} catch (error) {
  console.error("Stage 02.3 failed at " + step);
  throw error;
} finally {
  await fixture.close();
}
