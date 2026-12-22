import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { userManagementTest } from "./iam-test-environment.mjs";
import { hashTemporaryPassword } from "../apps/api/dist/auth/routes.js";
import { DatabaseService } from "../apps/api/dist/module.js";

const fixture = await userManagementTest(4184);
const { app, origin, server, query, ids, passwords } = fixture;
const path = "/api/iam/users";
let step = "initialization";
const call = (method, url, actor, payload, requestOrigin = origin) =>
  server.inject({
    method,
    url,
    ...(payload ? { payload } : {}),
    headers: { origin: requestOrigin, ...(actor ? { cookie: actor } : {}) },
  });
const get = (url, actor) => call("GET", path + url, actor);
const status = (response, expected) =>
  assert.equal(response.statusCode, expected, step);
const signIn = (username, password) =>
  call("POST", "/api/auth/sign-in/username", null, {
    username,
    password,
    rememberMe: true,
  });
const cookie = (response) =>
  response.cookies.map(({ name, value }) => name + "=" + value).join("; ");
const organizations = new Map();
const newUser = (label, category = "student") => {
  const value = randomUUID();
  return {
    fullName: label,
    category,
    ...(organizations.has(category)
      ? { organizationId: organizations.get(category) }
      : {}),
    ...(category === "student" ? { originalYear: 2026 } : {}),
    username: "verify-" + value.slice(0, 20),
    password: randomUUID(),
    confirmPassword: "",
  };
};
const ready = (user) => ({ ...user, confirmPassword: user.password });
const create = (actor, input) => call("POST", path, actor, input);
async function detail(id, actor) {
  const result = await get("/" + id, actor);
  status(result, 200);
  return result.json();
}
const lifecycle = (id, actor, revision, action) =>
  call("POST", path + "/" + id + "/lifecycle", actor, {
    revision,
    action,
    reasonCode: "institutional_change",
  });
const resetPassword = (id, actor, revision, password) =>
  call("POST", path + "/" + id + "/reset-password", actor, {
    revision,
    password,
    confirmPassword: password,
  });

async function sample(metrics, name, count, operation, next) {
  const times = [];
  for (let index = -2; index < count; index++) {
    const start = performance.now();
    await operation(index);
    if (index >= 0) times.push(performance.now() - start);
    if (next) await next();
  }
  times.sort((left, right) => left - right);
  const score = (percentile) =>
    Number(times[Math.ceil(times.length * percentile) - 1].toFixed(2));
  metrics[name] = {
    n: count,
    median: score(0.5),
    p95: score(0.95),
    max: score(1),
  };
}

try {
  const { rows: units } = await query(
    `
    insert into iam_organizational_unit(name,code,short_name,unit_type,applicable_categories,created_by,updated_by)
    values ('Staff office','HTTP-STAFF','Staff','administrative_department',array['staff']::identity_category[],$1,$1),
           ('Student programme','HTTP-STUDENT','Student','programme',array['student']::identity_category[],$1,$1)
    returning id, applicable_categories[1] as category
  `,
    [ids.get("admin")],
  );
  for (const unit of units) organizations.set(unit.category, unit.id);
  await app.init();
  const actors = new Map();
  step = "fixture actor sign-in";
  for (const username of [
    "admin",
    "staff.demo",
    "faculty.demo",
    "executive.demo",
    "student.demo",
  ]) {
    const response = await signIn(username, passwords.get(username));
    status(response, 200);
    actors.set(username, cookie(response));
  }
  const superuser = actors.get("admin");
  const manager = actors.get("staff.demo");
  const analyst = actors.get("faculty.demo");
  const viewer = actors.get("executive.demo");
  const student = actors.get("student.demo");
  const targetManager = ids.get("staff.demo");
  const targetAnalyst = ids.get("faculty.demo");

  step = "directory capability, scoped detail and private cache";
  status(await get("", undefined), 401);
  status(await get("", student), 403);
  status(await get("/" + ids.get("parent.demo"), analyst), 404);
  status(await get("/" + ids.get("parent.demo") + "/activity", analyst), 403);
  const accessible = await get("", analyst);
  status(accessible, 200);
  assert.equal(accessible.headers["cache-control"], "private, no-store");
  assert.deepEqual(accessible.json().categories, ["staff", "student"]);
  assert.ok(
    accessible
      .json()
      .users.every((row) => ["staff", "student"].includes(row.category)),
  );
  assert.deepEqual(
    accessible
      .json()
      .users.map(({ accountId }) => accountId)
      .sort(),
    [ids.get("staff.demo"), ids.get("student.demo")].sort(),
  );
  assert.equal((await get("?category=parent", analyst)).json().count, 0);
  assert.deepEqual((await get("", viewer)).json().createCategories, []);
  assert.equal(
    (await call("GET", "/api/auth/identity", superuser)).json().userManagement,
    true,
  );
  assert.equal(
    (await call("GET", "/api/auth/identity", student)).json().userManagement,
    undefined,
  );
  status(await get("?sort=bypass", manager), 400);
  status(await get("?unexpected=value", manager), 400);

  step = "provisioning, username alternatives and conflict rollback";
  const staffInput = ready(newUser("Verification Staff", "staff"));
  const superCreated = await create(superuser, staffInput);
  status(superCreated, 201);
  const staffId = superCreated.json().accountId;
  const parentInput = {
    ...ready(newUser("Verification Parent", "parent")),
    linkAccountId: staffId,
  };
  const parentCreated = await create(manager, parentInput);
  status(parentCreated, 201);
  const parentId = parentCreated.json().accountId;
  const studentInput = ready(newUser("Verification Student", "student"));
  const analystCreated = await create(analyst, studentInput);
  status(analystCreated, 201);
  status(
    await create(analyst, {
      ...ready(newUser("Scope blocked", "parent")),
      linkAccountId: staffId,
    }),
    403,
  );
  status(
    await create(viewer, ready(newUser("Viewer blocked", "student"))),
    403,
  );
  status(await create(manager, newUser("Confirmation mismatch", "staff")), 400);
  const question = await get(
    "?search=" + encodeURIComponent(staffInput.username),
    manager,
  );
  assert.equal(question.json().count, 1);
  const suggestion = await get(
    "/username?category=staff&fullName=Amara%20Patel",
    analyst,
  );
  assert.equal(suggestion.json().suggestion, "amara.patel");
  const collision = await get(
    "/username?category=student&username=" + staffInput.username.toUpperCase(),
    analyst,
  );
  assert.equal(collision.json().available, false);
  assert.ok(collision.json().suggestion);
  const before = (await query("select count(*)::int as n from iam_person"))
    .rows[0].n;
  const conflict = await create(manager, {
    ...ready(newUser("Duplicate username", "staff")),
    username: staffInput.username,
  });
  status(conflict, 409);
  assert.equal(conflict.json().field, "username");
  const duplicateReference = await create(manager, {
    ...ready(newUser("Duplicate reference", "staff")),
    institutionalReference: "EXPLICIT-BYPASS",
  });
  status(duplicateReference, 400);
  assert.match(duplicateReference.json().message, /allocated automatically/);
  assert.equal(
    (await query("select count(*)::int as n from iam_person")).rows[0].n,
    before,
  );
  const race = ready(newUser("Concurrent duplicate", "staff"));
  const races = await Promise.all([
    create(manager, race),
    create(manager, race),
  ]);
  assert.deepEqual(
    races.map((response) => response.statusCode).sort(),
    [201, 409],
  );
  assert.equal(
    (await query("select count(*)::int as n from iam_person")).rows[0].n,
    before + 1,
  );
  assert.equal(
    (
      await query(
        "select count(distinct person_id)::int as n from institutional_identity where user_id in ($1,$2)",
        [staffId, parentId],
      )
    ).rows[0].n,
    1,
  );
  assert.equal(
    (await detail(staffId, superuser)).defaultAccess,
    "Staff Base Access",
  );
  assert.equal(
    (await detail(parentId, superuser)).defaultAccess,
    "Parent Base Access",
  );
  assert.ok(!superCreated.body.includes(staffInput.password));
  assert.ok(!parentCreated.body.includes(parentInput.password));

  step = "initial password and account isolation";
  const restricted = await signIn(staffInput.username, staffInput.password);
  status(restricted, 200);
  assert.equal(restricted.json().mustChangePassword, true);
  status(await get("", cookie(restricted)), 403);
  const permanent = randomUUID();
  status(
    await call("POST", "/api/auth/password", cookie(restricted), {
      currentPassword: staffInput.password,
      newPassword: permanent,
    }),
    204,
  );
  const firstSession = await signIn(staffInput.username, permanent);
  status(firstSession, 200);
  assert.equal(firstSession.json().mustChangePassword, false);
  status(await signIn(parentInput.username, permanent), 401);
  assert.equal(
    (await signIn(parentInput.username, parentInput.password)).json()
      .mustChangePassword,
    true,
  );

  step = "edits and ultra-privileged target boundaries";
  const version = (await detail(staffId, manager)).revision;
  status(
    await call("PATCH", path + "/" + staffId, manager, {
      fullName: "Verification Staff Revised",
      revision: version,
    }),
    204,
  );
  status(
    await call("PATCH", path + "/" + staffId, manager, {
      fullName: "Stale revision",
      revision: version,
    }),
    409,
  );
  const current = await detail(staffId, manager);
  status(
    await call("PATCH", path + "/" + staffId, manager, {
      fullName: current.fullName,
      revision: current.revision,
      category: "faculty",
    }),
    400,
  );
  assert.equal(current.fullName, "Verification Staff Revised");
  assert.equal(
    (await call("GET", "/api/auth/identity", cookie(firstSession))).json()
      .displayName,
    current.fullName,
  );
  const managerRevision = (await detail(targetManager, superuser)).revision;
  const analystRevision = (await detail(targetAnalyst, superuser)).revision;
  const anchorRevision = (await detail(ids.get("admin"), superuser)).revision;
  status(
    await create(manager, {
      ...ready(newUser("Protected link attempt", "parent")),
      linkAccountId: targetAnalyst,
    }),
    403,
  );
  status(
    await resetPassword(targetManager, analyst, managerRevision, randomUUID()),
    403,
  );
  status(
    await resetPassword(targetAnalyst, manager, analystRevision, randomUUID()),
    403,
  );
  status(
    await lifecycle(targetAnalyst, manager, analystRevision, "suspend"),
    403,
  );
  status(
    await lifecycle(ids.get("admin"), manager, anchorRevision, "deactivate"),
    403,
  );
  status(
    await resetPassword(
      ids.get("admin"),
      manager,
      anchorRevision,
      randomUUID(),
    ),
    403,
  );
  status(
    await lifecycle(
      parentId,
      viewer,
      (await detail(parentId, superuser)).revision,
      "suspend",
    ),
    403,
  );
  status(await lifecycle(staffId, analyst, current.revision, "suspend"), 403);

  step = "atomic reset, session revocation and private history";
  const temporary = randomUUID();
  const rejectedTemporary = randomUUID();
  await query(`create function fixture_reject_history() returns trigger language plpgsql as
    $$ begin if new.operation='iam.account.reset-password' then raise exception 'Fixture history failure'; end if; return new; end $$;
    create trigger fixture_reject_history before insert on iam_history for each row execute function fixture_reject_history();`);
  const rollback = await resetPassword(
    staffId,
    manager,
    current.revision,
    rejectedTemporary,
  );
  status(rollback, 500);
  assert.ok(!rollback.body.includes(rejectedTemporary));
  status(
    await call("GET", "/api/auth/session-state", cookie(firstSession)),
    200,
  );
  assert.equal((await detail(staffId, manager)).revision, current.revision);
  await query("drop trigger fixture_reject_history on iam_history");
  status(
    await call(
      "POST",
      path + "/" + staffId + "/reset-password",
      manager,
      {
        revision: current.revision,
        password: temporary,
        confirmPassword: temporary,
      },
      "https://untrusted.invalid",
    ),
    403,
  );
  const reset = await resetPassword(
    staffId,
    analyst,
    current.revision,
    temporary,
  );
  status(reset, 204);
  assert.equal(reset.body, "");
  status(
    await call("GET", "/api/auth/session-state", cookie(firstSession)),
    401,
  );
  status(await signIn(staffInput.username, permanent), 401);
  const resetSession = await signIn(staffInput.username, temporary);
  assert.equal(resetSession.json().mustChangePassword, true);
  const changedPassword = randomUUID();
  status(
    await call("POST", "/api/auth/password", cookie(resetSession), {
      currentPassword: temporary,
      newPassword: changedPassword,
    }),
    204,
  );
  const currentSession = await signIn(staffInput.username, changedPassword);
  status(currentSession, 200);
  assert.equal(currentSession.json().mustChangePassword, false);
  const history = await get("/" + staffId + "/activity", manager);
  status(history, 200);
  assert.deepEqual(
    history.json().map((entry) => entry.operation),
    ["iam.account.reset-password", "iam.account.update", "iam.account.create"],
  );
  assert.equal(
    (
      await query(
        "select count(*)::int as n from iam_history where target_account_id=$1 and operation='iam.account.reset-password'",
        [staffId],
      )
    ).rows[0].n,
    1,
  );
  assert.ok(
    !history.body.includes(temporary) &&
      !history.body.includes(rejectedTemporary),
  );
  const changes = (
    await query("select string_agg(context, '|') as value from iam_history")
  ).rows[0].value;
  assert.ok(
    !changes.includes(staffInput.password) &&
      !changes.includes(temporary) &&
      !changes.includes(rejectedTemporary),
  );

  step = "lifecycle state transitions and assignment retention";
  await query(
    `insert into iam_access_assignment (account_id,profile_id,scope_type,target_categories,granted_by)
    values ($1,'iam.viewer','institution',array['staff']::identity_category[],$2)`,
    [staffId, ids.get("admin")],
  );
  assert.deepEqual(
    (await get("/" + staffId + "/access", manager)).json().profiles,
    ["IAM Viewer"],
  );
  status(
    await lifecycle(
      staffId,
      manager,
      (await detail(staffId, manager)).revision,
      "suspend",
    ),
    204,
  );
  status(await call("GET", "/api/auth/identity", cookie(currentSession)), 401);
  status(await signIn(staffInput.username, changedPassword), 401);
  assert.equal((await detail(staffId, manager)).status, "suspended");
  assert.equal(
    (
      await query(
        "select count(*)::int as n from iam_access_assignment where account_id=$1 and revoked_at is null",
        [staffId],
      )
    ).rows[0].n,
    1,
  );
  status(
    await lifecycle(
      staffId,
      manager,
      (await detail(staffId, manager)).revision,
      "reactivate",
    ),
    204,
  );
  status(
    await call("GET", "/api/auth/session-state", cookie(currentSession)),
    401,
  );
  const resumed = await signIn(staffInput.username, changedPassword);
  status(resumed, 200);
  status(
    await lifecycle(
      staffId,
      manager,
      (await detail(staffId, manager)).revision,
      "deactivate",
    ),
    204,
  );
  status(await call("GET", "/api/auth/session-state", cookie(resumed)), 401);
  status(await signIn(staffInput.username, changedPassword), 401);
  assert.equal((await detail(staffId, manager)).status, "deactivated");
  status(
    await lifecycle(
      staffId,
      manager,
      (await detail(staffId, manager)).revision,
      "suspend",
    ),
    409,
  );
  status(
    await lifecycle(
      staffId,
      manager,
      (await detail(staffId, manager)).revision,
      "reactivate",
    ),
    204,
  );
  assert.equal(
    (
      await query(
        "select count(*)::int as n from iam_access_assignment where account_id=$1 and revoked_at is null",
        [staffId],
      )
    ).rows[0].n,
    0,
  );
  assert.deepEqual(
    (await get("/" + staffId + "/access", manager)).json().profiles,
    [],
  );
  assert.ok(
    (await get("/" + staffId + "/activity", manager))
      .json()
      .some((entry) => entry.operation === "iam.account.deactivate"),
  );
  console.log(
    "Stage 02.2 HTTP workflows passed, including validated DTOs, denial paths, credential/history rollback and account isolation.",
  );

  step = "representative directory fixture";
  await query(`insert into auth_user (id,name,email,username)
    select 'fixture-' || g, 'University Fixture ' || lpad(g::text, 5, '0'), 'fixture-' || g || '@identity.invalid', 'fixture-' || g
      from generate_series(1,10400) g;
    insert into iam_person (id) select id from auth_user where id like 'fixture-%';
    insert into institutional_identity (id,user_id,person_id,institutional_reference,display_name,category,state,revision,must_change_password)
    select id,id,id,'INST-' || substring(id from 9),name,
      (case when substring(id from 9)::int <= 10000 then 'student' when substring(id from 9)::int <= 10200 then 'staff' else 'parent' end)::identity_category,
      (case when right(id,1)='9' then 'suspended' else 'active' end)::account_lifecycle,'fixture',false
    from auth_user where id like 'fixture-%';
    analyze institutional_identity;
    analyze auth_user;`);
  const p1 = (
    await get(
      "?category=student&status=suspended&sort=reference&direction=desc&pageSize=25",
      analyst,
    )
  ).json();
  const p2 = (
    await get(
      "?category=student&status=suspended&sort=reference&direction=desc&pageSize=25&page=2",
      analyst,
    )
  ).json();
  assert.equal(p1.count, 1000);
  assert.equal(p1.users.length, 25);
  assert.ok(
    p1.users.every(
      (row) => row.status === "suspended" && row.category === "student",
    ),
  );
  assert.ok(
    p2.users.every(
      (row) =>
        !p1.users.some((previous) => previous.accountId === row.accountId),
    ),
  );
  assert.deepEqual(
    p1.users.map((row) => row.institutionalReference),
    [...p1.users.map((row) => row.institutionalReference)].sort().reverse(),
  );
  assert.equal(
    (await get("?search=University%20Fixture%2004321", analyst)).json().count,
    1,
  );
  assert.equal((await get("?search=INST-10400", analyst)).json().count, 0);
  assert.equal((await get("?search=fixture-10400", manager)).json().count, 1);
  assert.equal((await get("?search=%25", manager)).json().count, 0);

  const metrics = {};
  const reads = {
    initial: "",
    page2: "?page=2",
    filtering: "?category=student&status=suspended",
    username: "?search=fixture-5432",
    institutionalId: "?search=INST-5432",
    name: "?search=University%20Fixture%2005432",
    detail: "/fixture-5432",
  };
  for (const [name, url] of Object.entries(reads)) {
    step = name;
    await sample(metrics, name, 40, async () =>
      status(await get(url, manager), 200),
    );
  }
  step = "concurrent reads";
  await sample(metrics, "concurrent8", 40, async () => {
    const requests = await Promise.all(
      [...Object.values(reads), "?page=3"].map((url) => get(url, manager)),
    );
    for (const response of requests) status(response, 200);
  });
  step = "provision benchmark";
  await sample(metrics, "provision", 12, async (index) =>
    status(
      await create(manager, ready(newUser("Benchmark User " + index, "staff"))),
      201,
    ),
  );
  let revision = (await detail(staffId, manager)).revision;
  const refreshRevision = async () => {
    revision = (await detail(staffId, manager)).revision;
  };
  step = "update benchmark";
  await sample(
    metrics,
    "update",
    12,
    async (index) => {
      status(
        await call("PATCH", path + "/" + staffId, manager, {
          fullName: "Benchmark Renaming " + index,
          revision,
        }),
        204,
      );
    },
    refreshRevision,
  );
  step = "reset benchmark";
  await sample(
    metrics,
    "reset",
    12,
    async () => {
      status(
        await resetPassword(staffId, manager, revision, randomUUID()),
        204,
      );
    },
    refreshRevision,
  );
  step = "lifecycle benchmark";
  await sample(
    metrics,
    "lifecycle",
    12,
    async (index) => {
      status(
        await lifecycle(
          staffId,
          manager,
          revision,
          index % 2 === 0 ? "suspend" : "reactivate",
        ),
        204,
      );
    },
    refreshRevision,
  );
  await sample(metrics, "hashOnly", 12, async () => {
    await hashTemporaryPassword(randomUUID());
  });
  const runtimePool = app.get(DatabaseService).connection.pool;
  const originalQuery = runtimePool.query;
  const statements = [];
  runtimePool.query = function (statement, ...args) {
    if (statement?.text?.includes("with page_rows as"))
      statements.push({ text: statement.text, parameters: args[0] ?? [] });
    return originalQuery.call(this, statement, ...args);
  };
  try {
    for (const url of [
      "",
      "?category=student&status=suspended",
      "?search=University%20Fixture%2005432",
    ])
      status(await get(url, manager), 200);
  } finally {
    runtimePool.query = originalQuery;
  }
  assert.equal(statements.length, 3);
  const plans = [];
  for (const { text, parameters } of statements) {
    const explain = await query(
      "explain (analyze, buffers) " + text,
      parameters,
    );
    const indexes = [
      ...new Set(
        explain.rows.flatMap((row) =>
          [
            ...row["QUERY PLAN"].matchAll(
              /(?:using|Bitmap Index Scan on) ([a-z0-9_]+)/gi,
            ),
          ].map((match) => match[1]),
        ),
      ),
    ];
    plans.push(indexes);
  }
  console.log(
    "Authorization-filtered directory and pagination passed with 10,000 student identities and 400 staff/parent fixtures.",
  );
  console.log(
    "Index names from actual initial, filtered and search plans",
    JSON.stringify(plans),
  );
  console.log("Stage 02.2 HTTP benchmark in ms", JSON.stringify(metrics));
} catch (error) {
  console.error("HTTP verification failed at " + step);
  throw error;
} finally {
  await fixture.close();
}
