import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { accessTest, requestHarness } from "./access-test-environment.mjs";
import { readWorkbook, template } from "../apps/api/dist/iam/bulk-workbook.js";

const requireApi = createRequire(resolve("apps/api/package.json"));
const ExcelJS = requireApi("exceljs");
const { Client } = createRequire(resolve("packages/database/package.json"))(
  "pg",
);
const clientQuery = Client.prototype.query;
let queryCount = 0;
Client.prototype.query = function (...args) {
  queryCount++;
  return clientQuery.apply(this, args);
};
const fixture = await accessTest(4188);
const { app, query, ids } = fixture;
const { login, request } = requestHarness(fixture);
const path = "/api/iam/bulk";
let step = "startup";
const timing = {};

function checked(response, code) {
  assert.equal(
    response.statusCode,
    code,
    step + " " + response.body.slice(0, 400),
  );
  return response;
}

async function workbook(operation, rows, category, transform) {
  const book = new ExcelJS.Workbook();
  await book.xlsx.load(await template(operation, category));
  const input = book.getWorksheet("Input");
  rows.forEach((cells) =>
    input.addRow(
      operation === "create" && category === "student"
        ? [...cells, "BULK-PROG", "2026"]
        : cells,
    ),
  );
  transform?.(book);
  return Buffer.from(await book.xlsx.writeBuffer()).toString("base64");
}

try {
  await query(
    `insert into iam_organizational_unit(name,code,short_name,unit_type,applicable_categories,created_by,updated_by)
    values ('Bulk programme','BULK-PROG','Bulk','programme',array['student']::identity_category[],$1,$1)`,
    [fixture.ids.get("admin")],
  );
  await app.init();
  const [admin, manager, viewer, analyst] = await Promise.all(
    ["admin", "staff.demo", "executive.demo", "faculty.demo"].map(login),
  );
  const post = (url, body, actor = admin) =>
    request("POST", path + url, actor, body);
  const get = (url, actor = admin) => request("GET", path + url, actor);
  const preview = async (body, actor = admin) =>
    checked(await post("/preview", body, actor), 201).json();
  const confirm = (id, body = { confirmed: true }, actor = admin) =>
    post("/batches/" + id + "/confirm", body, actor);
  async function wait(id, actor = admin) {
    for (let attempt = 0; attempt < 1600; attempt++) {
      const batch = checked(await get("/batches/" + id, actor), 200).json();
      if (batch.status !== "processing") return batch;
      await delay(100);
    }
    throw new Error("Batch failed to finish in test deadline");
  }
  async function run(review, confirmation = { confirmed: true }) {
    const start = performance.now();
    checked(await confirm(review.id, confirmation), 202);
    const result = await wait(review.id);
    return { result, milliseconds: performance.now() - start };
  }

  step = "capabilities and private API";
  assert.equal(
    checked(await get("/operations", viewer), 200).json().operations.length,
    0,
  );
  assert.deepEqual(
    checked(await get("/operations", analyst), 200).json().operations,
    ["create"],
  );
  assert.equal(
    checked(await get("/operations", manager), 200).json().operations.length,
    8,
  );
  checked(await post("/export", { selection: { mode: "all" } }, viewer), 403);
  checked(
    await get("/template?operation=create&category=student", manager),
    200,
  );
  checked(
    await get("/template?operation=create&category=parent", analyst),
    403,
  );

  step = "workbook parsing and validation";
  const sharedPassword = randomUUID();
  const sharedPasswordReview = await preview({
    operation: "create",
    category: "student",
    workbook: await workbook(
      "create",
      [
        ["Shared Password One", "SHARED-PASSWORD-001", "", sharedPassword],
        ["Shared Password Two", "SHARED-PASSWORD-002", "", sharedPassword],
      ],
      "student",
    ),
  });
  assert.equal(sharedPasswordReview.ready, 2);
  assert.deepEqual(sharedPasswordReview.warnings, [
    { code: "shared_temporary_password", rows: [2, 3] },
  ]);
  assert.equal((await run(sharedPasswordReview)).result.succeeded, 2);

  let reference = "0000012300000000123";
  const password = randomUUID();
  const source = await workbook(
    "create",
    [
      ["विद्या  Nair", reference, "", password],
      ["Alpha", "002", "alpha-learner", ""],
      ["Incorrect number", 92020, "", randomUUID()],
    ],
    "student",
  );
  await assert.rejects(readWorkbook(source, "create", "parent"));
  await assert.rejects(
    readWorkbook(
      Buffer.from("not Excel").toString("base64"),
      "create",
      "student",
    ),
  );
  await assert.rejects(
    readWorkbook(await workbook("create", [], "student"), "create", "student"),
  );
  await assert.rejects(
    readWorkbook(
      await workbook("create", [], "student", (book) => {
        book.getWorksheet("Input").getCell("A2").value = {
          formula: "1+1",
          result: 2,
        };
      }),
      "create",
      "student",
    ),
  );
  const parseStart = performance.now();
  assert.equal((await readWorkbook(source, "create", "student")).length, 3);
  timing.smallParseMs = performance.now() - parseStart;
  const review = await preview({
    operation: "create",
    category: "student",
    workbook: source,
    filename: "provisioning.xlsx",
  });
  assert.equal(review.ready, 1);
  assert.equal(review.invalid, 2);
  const listed = checked(await get("/batches/" + review.id + "/rows"), 200);
  assert.equal(listed.headers["cache-control"], "private, no-store");
  assert.ok(!listed.body.includes(password));
  assert.equal(listed.json().items[0].reference, reference);
  assert.equal(
    checked(await get("/batches/" + review.id, manager), 200).json().canControl,
    false,
  );
  checked(await confirm(review.id), 400);
  const duplicate = await Promise.all([
    confirm(review.id, { confirmed: true, excludeInvalid: true }),
    confirm(review.id, { confirmed: true, excludeInvalid: true }),
  ]);
  assert.ok(duplicate.some((response) => response.statusCode === 202));
  assert.ok(
    duplicate.every((response) =>
      [202, 429, 409].includes(response.statusCode),
    ),
  );
  const result = await wait(review.id);
  assert.equal(result.succeeded, 1);
  assert.equal(result.status, "completed_with_errors");
  checked(await request("DELETE", path + "/batches/" + review.id, admin), 409);
  const [created] = (
    await query(
      "select user_id, must_change_password, display_name, institutional_reference from institutional_identity where display_name=$1",
      ["विद्या Nair"],
    )
  ).rows;
  assert.equal(created.display_name, "विद्या Nair");
  reference = created.institutional_reference;
  assert.match(reference, /^STDNT\/2026\/BULK-PROG\/\d+$/);
  assert.equal(created.must_change_password, true);

  step = "delete incomplete batch while preserving completed history";
  const incomplete = await preview({
    operation: "create",
    category: "student",
    workbook: await workbook(
      "create",
      [["Discarded Draft", "DELETE-DRAFT-001", "", randomUUID()]],
      "student",
    ),
  });
  assert.equal(incomplete.status, "ready");
  checked(
    await request("DELETE", path + "/batches/" + incomplete.id, manager),
    404,
  );
  const removed = checked(
    await request("DELETE", path + "/batches/" + incomplete.id, admin),
    200,
  ).json();
  assert.deepEqual(removed, { id: incomplete.id, deleted: true });
  checked(await get("/batches/" + incomplete.id), 404);
  assert.equal(
    (
      await query(
        "select count(*)::int as count from iam_batch_row where batch_id=$1",
        [incomplete.id],
      )
    ).rows[0].count,
    0,
  );
  assert.equal(
    (
      await query(
        "select count(*)::int as count from iam_batch_row where input::text like $1",
        ["%" + password + "%"],
      )
    ).rows[0].count,
    0,
  );
  checked(await confirm(review.id), 202);
  const reportStart = performance.now();
  const report = checked(await get("/batches/" + review.id + "/errors"), 200);
  timing.errorReportMs = performance.now() - reportStart;
  const errors = new ExcelJS.Workbook();
  await errors.xlsx.load(report.rawPayload);
  assert.equal(errors.getWorksheet("Record errors").rowCount, 3);
  assert.equal(
    checked(await get("/batches?search=provisioning"), 200).json().total,
    1,
  );

  step = "account updates reject stale reviews";
  const update = await preview({
    operation: "update",
    workbook: await workbook("update", [[reference, "विद्या Revised"]]),
  });
  await query(
    "update institutional_identity set revision=$1 where user_id=$2",
    [randomUUID(), created.user_id],
  );
  checked(await confirm(update.id), 409);
  const revised = await preview({
    operation: "update",
    workbook: await workbook("update", [[reference, "विद्या Revised"]]),
  });
  assert.equal((await run(revised)).result.succeeded, 1);

  step = "profiles respect protected grant and explicit removal";
  const selection = { mode: "selected", ids: ["access-aide"] };
  const protectedGrant = {
    operation: "grant",
    selection,
    profileId: "iam.analyst",
    scope: "institution:student",
  };
  assert.equal((await preview(protectedGrant, manager)).invalid, 1);
  const grant = await preview(protectedGrant);
  assert.equal(grant.ready, 1);
  assert.equal(grant.protectedChange, true);
  checked(await confirm(grant.id), 400);
  assert.equal(
    (await run(grant, { confirmed: true, protectedConfirmed: true })).result
      .succeeded,
    1,
  );
  const removal = await preview({
    operation: "revoke",
    selection,
    profileId: "IAM Analyst",
  });
  assert.equal(removal.ready, 1);
  assert.equal(
    (await run(removal, { confirmed: true, protectedConfirmed: true })).result
      .succeeded,
    1,
  );
  assert.equal(
    (
      await query(
        "select count(*)::int as count from iam_access_assignment where account_id = 'access-aide' and profile_id = 'iam.analyst' and revoked_at is not null",
      )
    ).rows[0].count,
    1,
  );

  step =
    "reset replaces credentials, ends sessions and requires password change";
  await login("access-aide");
  const temporaryPassword = randomUUID();
  const reset = await preview({
    operation: "reset",
    selection,
    workbook: await workbook("reset", [["access-aide", temporaryPassword]]),
  });
  assert.equal(reset.ready, 1);
  assert.equal((await run(reset)).result.succeeded, 1);
  const [resetState] = (
    await query(`select must_change_password, (select count(*)::int from auth_session s
    where s.user_id = i.user_id) as sessions from institutional_identity i where user_id='access-aide'`)
  ).rows;
  assert.deepEqual(resetState, { must_change_password: true, sessions: 0 });

  step = "lifecycle and filtered population changes";
  const protectedSelection = { mode: "selected", ids: [ids.get("admin")] };
  assert.equal(
    (await preview({ operation: "suspend", selection: protectedSelection }))
      .invalid,
    1,
  );
  const filtered = {
    mode: "filtered",
    filters: { search: "access-", category: "staff", status: "active" },
  };
  const stalePopulation = await preview({
    operation: "suspend",
    selection: filtered,
  });
  await query(
    "update institutional_identity set state='suspended' where user_id='access-aide'",
  );
  checked(await confirm(stalePopulation.id), 409);
  const lifecycle = { mode: "selected", ids: [created.user_id] };
  assert.equal(
    (await run(await preview({ operation: "suspend", selection: lifecycle })))
      .result.succeeded,
    1,
  );
  assert.equal(
    (
      await run(
        await preview({ operation: "deactivate", selection: lifecycle }),
      )
    ).result.succeeded,
    1,
  );

  step = "transactional failure and retry";
  const failure = await preview({
    operation: "update",
    workbook: await workbook("update", [[reference, "=Text export"]]),
  });
  await query(`create function block_bulk_row() returns trigger language plpgsql as $$begin
    if new.operation='iam.account.update' then raise exception 'synthetic history failure'; end if;
    return new; end$$; create trigger block_bulk_row before insert on iam_history for each row execute function block_bulk_row()`);
  const partial = (await run(failure)).result;
  assert.equal(partial.failed, 1);
  assert.equal(
    (
      await query(
        "select display_name from institutional_identity where user_id=$1",
        [created.user_id],
      )
    ).rows[0].display_name,
    "विद्या Revised",
  );
  await query("drop trigger block_bulk_row on iam_history");
  const retry = checked(
    await post("/batches/" + failure.id + "/retry", {}),
    201,
  ).json();
  assert.equal(retry.retryOf, failure.id);
  assert.equal((await run(retry)).result.succeeded, 1);

  step = "authorized export, text identifiers, formula safety";
  for (const selection of [
    { mode: "selected", ids: [created.user_id] },
    { mode: "filtered", filters: { search: reference } },
    { mode: "all" },
  ]) {
    const exported = checked(
      await post("/export", { selection }, manager),
      200,
    );
    assert.equal(exported.headers["cache-control"], "private, no-store");
    const book = new ExcelJS.Workbook();
    await book.xlsx.load(exported.rawPayload);
    const users = book.getWorksheet("Users");
    const row = users
      .getRows(2, users.rowCount - 1)
      .find((row) => row.getCell(2).value === reference);
    assert.equal(row?.getCell(1).value, "=Text export");
    assert.equal(row?.getCell(2).type, ExcelJS.ValueType.String);
    assert.equal(users.columnCount, 5);
  }

  step =
    "session loss interrupts password resets and retry preserves completed rows";
  const interruptedWorkbook = await workbook("reset", [
    ["access-peer", randomUUID()],
    ["access-peer-two", randomUUID()],
  ]);
  const interrupted = await preview(
    { operation: "reset", workbook: interruptedWorkbook },
    manager,
  );
  assert.equal(interrupted.ready, 2);
  await query(`create function expire_bulk_actor() returns trigger language plpgsql as $$begin
    if new.operation='iam.account.reset-password' then delete from auth_session where user_id=new.actor_id; end if;
    return new; end$$; create trigger expire_bulk_actor after insert on iam_history for each row execute function expire_bulk_actor()`);
  checked(await confirm(interrupted.id, { confirmed: true }, manager), 202);
  let observed;
  for (let tries = 0; tries < 80; tries++) {
    const { rows } = await query("select status from iam_batch where id=$1", [
      interrupted.id,
    ]);
    observed = rows[0].status;
    if (observed === "interrupted") break;
    await delay(100);
  }
  assert.equal(observed, "interrupted");
  await query("drop trigger expire_bulk_actor on iam_history");
  assert.equal(
    (
      await query(
        "select count(*)::int as count from auth_session where user_id=$1",
        [ids.get("staff.demo")],
      )
    ).rows[0].count,
    0,
  );
  const refreshedManager = await login("staff.demo");
  const restarted = checked(
    await get("/batches/" + interrupted.id, refreshedManager),
    200,
  ).json();
  assert.equal(restarted.succeeded, 1);
  assert.equal(
    (
      await request(
        "DELETE",
        "/api/iam/bulk/batches/" + interrupted.id,
        refreshedManager,
      )
    ).statusCode,
    409,
    "An interrupted batch with a successful password reset must retain the row",
  );

  assert.equal(restarted.ready, 1);
  const revision = () =>
    query(
      "select i.revision from iam_batch_row r join institutional_identity i on i.user_id=r.target_account_id where batch_id=$1 and r.status='succeeded'",
      [interrupted.id],
    ).then((data) => data.rows[0].revision);
  const previousRevision = await revision();
  await query(
    "update iam_batch set status='processing', lease=$2, lease_until=now()-interval '1 second' where id=$1",
    [interrupted.id, randomUUID()],
  );
  assert.equal(
    checked(
      await get("/batches/" + interrupted.id, refreshedManager),
      200,
    ).json().status,
    "interrupted",
  );
  checked(
    await post("/batches/" + interrupted.id + "/retry", {}, refreshedManager),
    400,
  );
  const restartedReview = checked(
    await post(
      "/batches/" + interrupted.id + "/retry",
      { workbook: interruptedWorkbook },
      refreshedManager,
    ),
    201,
  ).json();
  assert.equal(restartedReview.ready, 1);
  checked(
    await confirm(restartedReview.id, { confirmed: true }, refreshedManager),
    202,
  );
  assert.equal((await wait(restartedReview.id, refreshedManager)).succeeded, 1);
  assert.equal(await revision(), previousRevision);

  step = "representative fixture scale";
  await query(`insert into auth_user(id,name,email,username)
    select 'bulk-scale-'||n,'Bulk Scale '||n,n||'@scale.invalid','bulk-scale-'||n from generate_series(1,10000) n;
    insert into iam_person(id) select 'bulk-scale-'||n from generate_series(1,10000) n;
    insert into institutional_identity(id,user_id,person_id,institutional_reference,display_name,category,revision,must_change_password)
    select 'bulk-scale-'||n,'bulk-scale-'||n,'bulk-scale-'||n,'BULK-SCALE-'||n,'Bulk Scale '||n,'student','fixture',false
    from generate_series(1,10000) n`);
  timing.workloads = [];
  const profile = checked(
    await request("POST", "/api/iam/access/profiles", admin, {
      name: "Bulk Test Profile",
      description: "Isolated student profile",
      categories: ["student"],
      permissions: ["fixture.self.read"],
      analystAssignable: false,
      disabled: false,
    }),
    201,
  ).json();
  async function measure(operation, rows, settings = {}) {
    const count = rows.length;
    const input = await workbook(operation, rows, settings.category);
    let start = performance.now();
    await readWorkbook(input, operation, settings.category);
    const parseMs = performance.now() - start;
    start = performance.now();
    const queriesBeforeReview = queryCount;
    const sample = await preview({ operation, workbook: input, ...settings });
    const reviewMs = performance.now() - start;
    const validationQueries = queryCount - queriesBeforeReview;
    const beforePreview = performance.now();
    checked(await get("/batches/" + sample.id + "/rows"), 200);
    const previewMs = performance.now() - beforePreview;
    start = performance.now();
    const queriesBeforeExecution = queryCount;
    checked(await confirm(sample.id), 202);
    const initiationMs = performance.now() - start;
    const progressTimes = [];
    const directoryTimes = [];
    let outcome;
    for (let check = 0; check < 1800; check++) {
      const progressStart = performance.now();
      outcome = checked(await get("/batches/" + sample.id), 200).json();
      progressTimes.push(performance.now() - progressStart);
      if (outcome.status !== "processing") break;
      const directoryStart = performance.now();
      checked(
        await request("GET", "/api/iam/users?category=student", admin),
        200,
      );
      directoryTimes.push(performance.now() - directoryStart);
      await delay(250);
    }
    assert.equal(outcome?.succeeded, count);
    const executionMs = performance.now() - start;
    const p95 = (samples) =>
      samples.sort((a, b) => a - b)[Math.ceil(samples.length * 0.95) - 1];
    const metrics = {
      operation,
      count,
      parseMs,
      reviewMs,
      validationQueries,
      previewMs,
      initiationMs,
      executionMs,
      recordsPerSecond: (count * 1000) / executionMs,
      progressP95: p95(progressTimes),
      directoryP95DuringBatch: p95(directoryTimes),
      concurrentSampleCount: directoryTimes.length,
      executionAndInspectionQueries: queryCount - queriesBeforeExecution,
      memoryMB: process.memoryUsage().rss / 2 ** 20,
    };
    timing.workloads.push(metrics);
    console.log("Workload", JSON.stringify(metrics));
    return sample;
  }

  for (const count of [100, 500, 1000]) {
    await measure(
      "update",
      Array.from({ length: count }, (_, index) => [
        "BULK-SCALE-" + (index + 1),
        "Updated " + count + " User " + index,
      ]),
    );
  }
  const expanded = process.argv.includes("--extended");
  for (const count of expanded ? [100, 500, 1000] : [100]) {
    const refs = Array.from(
      { length: count },
      (_, index) => "BULK-SCALE-" + (index + 2001 + count * 2),
    );
    const createdRefs = Array.from(
      { length: count },
      (_, index) => "BULK-CREDENTIAL-" + count + "-" + index,
    );
    await measure(
      "create",
      createdRefs.map((id) => [
        "Credential Fixture " + id,
        id,
        "",
        randomUUID(),
      ]),
      { category: "student" },
    );
    const { rows: generated } = await query(
      "select institutional_reference from institutional_identity where display_name = any($1::text[])",
      [createdRefs.map((id) => "Credential Fixture " + id)],
    );
    assert.equal(generated.length, count);
    await measure(
      "reset",
      generated.map((row) => [row.institutional_reference, randomUUID()]),
    );
    await measure(
      "grant",
      refs.map((id) => [id, profile.id, "self"]),
    );
    const { rows: assignments } = await query(
      `select a.id, i.institutional_reference
      from iam_access_assignment a join institutional_identity i on i.user_id=a.account_id
      where a.profile_id=$1 and a.revoked_at is null`,
      [profile.id],
    );
    await measure(
      "revoke",
      assignments.map((item) => [item.institutional_reference, item.id]),
    );
    await measure(
      "suspend",
      refs.map((id) => [id]),
    );
    await measure(
      "deactivate",
      refs.map((id) => [id]),
    );
  }
  const start = performance.now();
  const largeExport = checked(
    await post("/export", {
      selection: { mode: "filtered", filters: { search: "bulk-scale-" } },
    }),
    200,
  );
  timing.export10000Ms = performance.now() - start;
  timing.memoryMB = process.memoryUsage().rss / 2 ** 20;
  const exported = new ExcelJS.Workbook();
  await exported.xlsx.load(largeExport.rawPayload);
  assert.equal(exported.getWorksheet("Users").rowCount, 10_001);
  console.log(JSON.stringify(timing, null, 2));
  console.log("Stage 02.4 HTTP and workbook checks passed");
} finally {
  Client.prototype.query = clientQuery;
  await fixture.close();
}
