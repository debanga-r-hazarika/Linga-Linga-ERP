import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import {
  accessTest,
  requestHarness,
  seedEligibleWard,
} from "./access-test-environment.mjs";
import { template } from "../apps/api/dist/iam/bulk-workbook.js";
const ExcelJS = createRequire(resolve("apps/api/package.json"))("exceljs");
const fixture = await accessTest(4200);
try {
  await fixture.app.init();
  const { request, login } = requestHarness(fixture);
  const admin = await login("admin");
  const call = (method, path, payload) =>
    request(method, "/api/iam/bulk" + path, admin, payload);
  const book = new ExcelJS.Workbook();
  await book.xlsx.load(await template("create", "parent"));
  book
    .getWorksheet("Input")
    .addRow([
      "Parent One",
      "batch-row-1",
      "batch.parent.one",
      "test-password-123",
      "",
      "",
    ]);
  book
    .getWorksheet("Input")
    .addRow([
      "Parent Two",
      "batch-row-2",
      "batch.parent.two",
      "test-password-456",
      "",
      "",
    ]);
  const workbook = Buffer.from(await book.xlsx.writeBuffer()).toString(
    "base64",
  );
  const missingWard = await call("POST", "/preview", {
    operation: "create",
    category: "parent",
    workbook,
  });
  assert.equal(missingWard.statusCode, 201, missingWard.body);
  assert.equal(missingWard.json().invalid, 2, missingWard.body);
  const wards = [
    await seedEligibleWard(fixture, "STUDENT-EXISTING-0001"),
    await seedEligibleWard(fixture, "STUDENT-EXISTING-0002"),
  ];
  const preview = await call("POST", "/preview", {
    operation: "create",
    category: "parent",
    workbook,
    wards,
  });
  assert.equal(preview.statusCode, 201, preview.body);
  assert.equal(preview.json().ready, 2);
  const id = preview.json().id;
  const confirmed = await call("POST", "/batches/" + id + "/confirm", {
    confirmed: true,
  });
  assert.equal(confirmed.statusCode, 202, confirmed.body);
  let result;
  for (let i = 0; i < 150; i++) {
    result = await call("GET", "/batches/" + id);
    if (result.json().status !== "processing") break;
    await delay(100);
  }
  assert.equal(result.json().succeeded, 2, result.body);
  const { rows } = await fixture.query(
    "select institutional_reference from institutional_identity i join auth_user u on u.id=i.user_id where u.username in ('batch.parent.one','batch.parent.two') order by institutional_reference",
  );
  assert.deepEqual(
    rows.map((row) => row.institutional_reference),
    ["PRNT/000001", "PRNT/000002"],
  );
  const relationshipCount = await fixture.query(
    "select count(*)::int as count from iam_identity_relationship where related_id = any($1::text[]) and kind = 'guardian'",
    [wards.map(({ id }) => id)],
  );
  assert.equal(relationshipCount.rows[0].count, 4);
  const bypass = await request("POST", "/api/iam/users", admin, {
    fullName: "Unsafe Parent",
    category: "parent",
    institutionalReference: "MANUAL",
    username: "manual.parent",
    password: "test-password-123",
    confirmPassword: "test-password-123",
  });
  assert.equal(bypass.statusCode, 400, bypass.body);
  const {
    rows: [unit],
  } = await fixture.query(
    "insert into iam_organizational_unit(name,code,short_name,unit_type,applicable_categories,created_by,updated_by) values ('Computing','BCA','Computing','programme',array['student']::identity_category[],$1,$1) returning id",
    [fixture.ids.get("admin")],
  );
  assert.ok(unit.id);
  const students = new ExcelJS.Workbook();
  await students.xlsx.load(await template("create", "student"));
  students
    .getWorksheet("Input")
    .addRow([
      "Student One",
      "student-row-1",
      "batch.student.one",
      "test-password-123",
      "BCA",
      "2026",
    ]);
  const studentFile = Buffer.from(await students.xlsx.writeBuffer()).toString(
    "base64",
  );
  const studentReview = await call("POST", "/preview", {
    operation: "create",
    category: "student",
    workbook: studentFile,
  });
  assert.equal(studentReview.statusCode, 201, studentReview.body);
  assert.equal(studentReview.json().ready, 1);
  await fixture.query(
    "update iam_university_id_rule set revision = gen_random_uuid() where category='student'",
  );
  const stale = await call(
    "POST",
    "/batches/" + studentReview.json().id + "/confirm",
    { confirmed: true },
  );
  assert.equal(stale.statusCode, 409, stale.body);
  const fresh = await call("POST", "/preview", {
    operation: "create",
    category: "student",
    workbook: studentFile,
  });
  assert.equal(fresh.statusCode, 201, fresh.body);
  const freshId = fresh.json().id;
  const started = await call("POST", "/batches/" + freshId + "/confirm", {
    confirmed: true,
  });
  assert.equal(started.statusCode, 202, started.body);
  let studentResult;
  for (let i = 0; i < 150; i++) {
    studentResult = await call("GET", "/batches/" + freshId);
    if (studentResult.json().status !== "processing") break;
    await delay(100);
  }
  assert.equal(studentResult.json().succeeded, 1, studentResult.body);
  const {
    rows: [student],
  } = await fixture.query(
    "select i.institutional_reference, i.original_organization_id, i.original_year from institutional_identity i join auth_user u on u.id=i.user_id where u.username='batch.student.one'",
  );
  assert.equal(student.institutional_reference, "STDNT/2026/BCA/000001");
  assert.equal(student.original_organization_id, unit.id);
  assert.equal(student.original_year, 2026);
  const {
    rows: [target],
  } = await fixture.query(
    "select id from auth_user where username='batch.student.one'",
  );
  const detail = await request("GET", "/api/iam/users/" + target.id, admin);
  assert.equal(detail.statusCode, 200, detail.body);
  assert.equal(detail.json().originalAffiliation.code, "BCA");
  assert.equal(detail.json().originalYear, 2026);
  const viewer = await login("executive.demo");
  const viewed = await request("GET", "/api/iam/users/" + target.id, viewer);
  assert.equal(viewed.statusCode, 200, viewed.body);
  assert.equal(viewed.json().originalAffiliation.code, "BCA");
  await fixture.query(
    "update iam_organizational_unit set applicable_categories=array['student','faculty']::identity_category[] where id=$1",
    [unit.id],
  );
  const restricted = await request(
    "GET",
    "/api/iam/users/" + target.id,
    viewer,
  );
  assert.equal(restricted.statusCode, 200, restricted.body);
  assert.equal(restricted.json().originalAffiliation, undefined);

  console.log(
    "Automatic bulk University ID creation and explicit-ID rejection passed.",
  );
} finally {
  await fixture.close();
}
