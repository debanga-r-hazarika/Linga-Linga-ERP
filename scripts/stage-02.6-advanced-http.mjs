import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import {
  accessTest,
  requestHarness,
  seedEligibleWard,
} from "./access-test-environment.mjs";

const Excel = createRequire(resolve("apps/api/package.json"))("exceljs");
const fixture = await accessTest(4205);
try {
  await fixture.app.init();
  const { request, login } = requestHarness(fixture);
  const admin = await login("admin");
  const wards = [await seedEligibleWard(fixture, "ADVANCED-BULK-WARD")];
  const viewer = await login("executive.demo");
  const manager = await login("staff.demo");
  const analyst = await login("faculty.demo");
  const config = "/api/iam/configuration/identity-attributes";
  const users = "/api/iam/users";
  const bulk = "/api/iam/bulk";
  const attribute = {
    label: "Directory cohort",
    help: "A reference used by Parent Services.",
    type: "select",
    applicableCategories: ["parent"],
    sensitive: false,
    required: true,
    archived: false,
    options: ["Spring", "Autumn"],
    defaultValue: "Spring",
    displayOrder: 10,
    section: "institutional",
    importable: true,
    exportable: true,
    filterable: true,
  };
  const first = await request(
    "PATCH",
    config + "/service_cohort",
    admin,
    attribute,
  );
  assert.equal(first.statusCode, 200, first.body);
  assert.equal(
    (await request("PATCH", config + "/fullname", admin, attribute)).statusCode,
    400,
  );
  assert.equal(
    (await request("PATCH", config + "/service_cohort", viewer, attribute))
      .statusCode,
    403,
  );
  const updated = await request("PATCH", config + "/private_reference", admin, {
    ...attribute,
    label: "Private reference",
    type: "text",
    defaultValue: null,
    options: [],
    sensitive: true,
    required: false,
    filterable: true,
    importable: false,
  });
  assert.equal(updated.statusCode, 200, updated.body);
  const payload = {
    category: "parent",
    fullName: "Attribute Example",
    username: "attribute.parent",
    password: "attribute-example-password",
    confirmPassword: "attribute-example-password",
    attributes: {
      private_reference: "TESTPRIVATEVALUE",
      service_cohort: "Autumn",
    },
  };
  const create = await request("POST", users, admin, payload);
  assert.equal(create.statusCode, 201, create.body);
  const id = create.json().accountId;
  const detail = await request("GET", users + "/" + id, viewer);
  assert.equal(detail.statusCode, 200, detail.body);
  assert.equal(detail.json().customAttributes.values.service_cohort, "Autumn");
  assert.equal(detail.body.includes("TESTPRIVATEVALUE"), false);
  const filter = await request(
    "GET",
    users +
      "?category=parent&attributeKey=service_cohort&attributeValue=Autumn",
    viewer,
  );
  assert.equal(filter.statusCode, 200, filter.body);
  assert.deepEqual(
    filter.json().users.map((row) => row.accountId),
    [id],
  );
  assert.equal(
    (
      await request(
        "GET",
        users +
          "?attributeKey=private_reference&attributeValue=TESTPRIVATEVALUE",
        viewer,
      )
    ).statusCode,
    400,
  );
  const invalidEdit = await request(
    "PATCH",
    config + "/service_cohort",
    admin,
    { ...attribute, revision: first.json().revision, options: ["Spring"] },
  );
  assert.equal(invalidEdit.statusCode, 409, invalidEdit.body);
  const privilege = await request("POST", users, admin, {
    ...payload,
    username: "forbidden.onboard",
    accessProfileId: "iam.manager",
    accessScope: "institution:parent",
  });
  assert.equal(privilege.statusCode, 403, privilege.body);

  await fixture.query(`
    insert into iam_access_profile(id,name,description,kind,eligible_categories,policy)
    values ('attr.parent.self','Parent support reference','Fixture custom profile','custom',array['parent']::identity_category[],'analyst');
    insert into iam_profile_entitlement(profile_id,entitlement_id) values ('attr.parent.self','workspace.home.view')
  `);
  const template = await request(
    "GET",
    bulk + "/template?operation=create&category=parent",
    admin,
  );
  assert.equal(template.statusCode, 200, template.body);
  const book = new Excel.Workbook();
  await book.xlsx.load(template.rawPayload);
  const input = book.getWorksheet("Input");
  assert.equal(input.getCell("G1").value, "Attribute: service_cohort");
  input.addRow([
    "Combined Parent",
    "combined-row",
    "combined.parent",
    "combined-test-password",
    "",
    "",
    "Autumn",
  ]);
  const workbook = Buffer.from(await book.xlsx.writeBuffer()).toString(
    "base64",
  );
  const review = await request("POST", bulk + "/preview", admin, {
    operation: "create",
    category: "parent",
    wards,
    workbook,
    profileId: "attr.parent.self",
    scope: "self",
  });
  assert.equal(review.statusCode, 201, review.body);
  const batch = bulk + "/batches/" + review.json().id;
  assert.equal(
    review.json().ready,
    1,
    review.json().ready === 1
      ? undefined
      : (await request("GET", batch + "/rows", admin)).body,
  );
  const observed = await request("GET", batch, manager);
  assert.equal(observed.statusCode, 200, observed.body);
  assert.equal(observed.json().canControl, false);
  assert.equal(
    (await request("POST", batch + "/cancel", manager, { confirmed: true }))
      .statusCode,
    404,
  );
  const consoleRows = await request(
    "GET",
    bulk + "/batches?scope=institution&category=parent",
    manager,
  );
  assert.equal(consoleRows.statusCode, 200, consoleRows.body);
  assert.ok(
    consoleRows
      .json()
      .items.some((item) => item.id === review.json().id && !item.canControl),
  );
  assert.equal(
    (await request("GET", bulk + "/batches?scope=institution", analyst))
      .statusCode,
    403,
  );
  const processing = await request("POST", batch + "/confirm", admin, {
    confirmed: true,
  });
  assert.equal(processing.statusCode, 202, processing.body);
  let outcome;
  for (let i = 0; i < 80; i++) {
    outcome = await request("GET", batch, admin);
    if (outcome.json().status !== "processing") break;
    await delay(100);
  }
  assert.equal(outcome.json().succeeded, 1, outcome.body);
  const result = await fixture.query(`
    select i.attributes->>'service_cohort' as cohort, exists (
      select 1 from iam_access_assignment a where a.account_id=i.user_id and profile_id='attr.parent.self'
    ) as assigned from institutional_identity i join auth_user u on u.id=i.user_id
    where u.username='combined.parent'
  `);
  assert.deepEqual(result.rows, [{ cohort: "Autumn", assigned: true }]);
  const exportResponse = await request("POST", bulk + "/export", admin, {
    selection: {
      mode: "filtered",
      filters: {
        category: "parent",
        attributeKey: "service_cohort",
        attributeValue: "Autumn",
      },
    },
    includeIdentityFields: true,
  });
  assert.equal(exportResponse.statusCode, 200, exportResponse.body);
  const exported = new Excel.Workbook();
  await exported.xlsx.load(exportResponse.rawPayload);
  const values = JSON.stringify(
    exported.getWorksheet("Users").getSheetValues(),
  );
  assert.ok(values.includes("Directory cohort") && values.includes("Autumn"));
  assert.ok(
    !values.includes("TESTPRIVATEVALUE") &&
      !values.includes("Private reference"),
  );

  const unit = await request(
    "POST",
    "/api/iam/configuration/organization",
    admin,
    {
      name: "Parent Services",
      code: "ADV-PAR",
      shortName: "Parent Services",
      unitType: "institution",
      applicableCategories: ["parent"],
      description: "",
    },
  );
  assert.equal(unit.statusCode, 201, unit.body);
  const combinedSettings = {
    operation: "update",
    category: "parent",
    profileId: "attr.parent.self",
    scope: "self",
    affiliationUnitId: unit.json().id,
  };
  const preset = await request("POST", bulk + "/presets", admin, {
    name: "Parent affiliation and access",
    settings: combinedSettings,
  });
  assert.equal(preset.statusCode, 201, preset.body);
  assert.equal(
    (await request("GET", bulk + "/presets", manager)).json().length,
    0,
  );
  assert.equal(
    (await request("GET", bulk + "/presets", admin)).json()[0].settings
      .affiliationUnitId,
    unit.json().id,
  );
  const update = await request("POST", bulk + "/preview", admin, {
    ...combinedSettings,
    selection: { mode: "selected", ids: [id] },
  });
  assert.equal(update.statusCode, 201, update.body);
  assert.equal(update.json().ready, 1, update.body);
  const updatePath = bulk + "/batches/" + update.json().id;
  assert.equal(
    (await request("POST", updatePath + "/confirm", admin, { confirmed: true }))
      .statusCode,
    202,
  );
  let updateOutcome;
  for (let i = 0; i < 80; i++) {
    updateOutcome = await request("GET", updatePath, admin);
    if (updateOutcome.json().status !== "processing") break;
    await delay(100);
  }
  assert.equal(updateOutcome.json().succeeded, 1, updateOutcome.body);
  const results = await request("POST", updatePath + "/report", admin, {});
  assert.equal(results.statusCode, 200, results.body.slice(0, 200));
  const report = new Excel.Workbook();
  await report.xlsx.load(results.rawPayload);
  assert.equal(report.getWorksheet("Successful records").rowCount, 2);
  const affiliation = (await request("GET", users + "/" + id, admin)).json();
  assert.ok(
    affiliation.affiliations.some((item) => item.unitId === unit.json().id),
  );
  assert.equal(
    (
      await fixture.query(
        "select count(*)::int as n from iam_access_assignment where account_id = $1 and profile_id = 'attr.parent.self'",
        [id],
      )
    ).rows[0].n,
    1,
  );

  for (const [category, unitType, code, categoryProfile, prefix] of [
    [
      "faculty",
      "academic_department",
      "ADV-FAC",
      { teachingSpecialization: "Distributed computing" },
      "FCLTY",
    ],
    [
      "executive",
      "executive_office",
      "ADV-EXEC",
      { appointmentReference: "APPT-26" },
      "EXEC",
    ],
    [
      "staff",
      "administrative_department",
      "ADV-STF",
      { employmentStatus: "Permanent" },
      "STF",
    ],
    ["student", "programme", "ADV-STU", { cohort: "First year" }, "STDNT"],
  ]) {
    const {
      rows: [unit],
    } = await fixture.query(
      `
      insert into iam_organizational_unit(name,code,short_name,unit_type,applicable_categories,created_by,updated_by)
      values ($1,$2,$2,$3,array[$4]::identity_category[],$5,$5) returning id
    `,
      [
        category + " reference unit",
        code,
        unitType,
        category,
        fixture.ids.get("admin"),
      ],
    );
    const response = await request("POST", users, admin, {
      fullName: "Onboarded " + category,
      category,
      username: "onboarded." + category,
      organizationId: unit.id,
      ...(category === "student" ? { originalYear: 2026 } : {}),
      password: "fixture-onboarding-password",
      confirmPassword: "fixture-onboarding-password",
      profile: categoryProfile,
    });
    assert.equal(response.statusCode, 201, response.body);
    const details = await request(
      "GET",
      users + "/" + response.json().accountId,
      admin,
    );
    assert.equal(details.statusCode, 200, details.body);
    assert.ok(details.json().institutionalReference.startsWith(prefix + "/"));
    assert.deepEqual(details.json().profile, categoryProfile);
  }
  const grid = Array.from({ length: 12 }, (_, i) => [
    "Cancelable Parent " + i,
    "retry-" + i,
    "cancel.parent." + i,
    "cancel-test-password-" + i,
    "",
    "",
  ]);
  const reviewed = await request("POST", bulk + "/preview", admin, {
    operation: "create",
    category: "parent",
    wards,
    grid,
  });
  assert.equal(reviewed.statusCode, 201, reviewed.body);
  assert.equal(reviewed.json().ready, 12, reviewed.body);
  const cancelBatch = bulk + "/batches/" + reviewed.json().id;
  const start = await request("POST", cancelBatch + "/confirm", admin, {
    confirmed: true,
  });
  assert.equal(start.statusCode, 202, start.body);
  const canceled = await request("POST", cancelBatch + "/cancel", admin, {
    confirmed: true,
  });
  assert.equal(canceled.statusCode, 200, canceled.body);
  assert.equal(canceled.json().status, "canceled");
  assert.ok(canceled.json().succeeded < 12);
  const status = await request(
    "GET",
    cancelBatch + "/rows?status=ready",
    admin,
  );
  const remaining = status.json().items.map((row) => row.number);
  const [one] = remaining;
  assert.ok(one);
  const retry = await request("POST", cancelBatch + "/retry", admin, {
    rows: [one],
    grid,
  });
  assert.equal(retry.statusCode, 201, retry.body);
  assert.equal(retry.json().total, 1, retry.body);
  assert.equal(retry.json().ready, 1, retry.body);
  const archive = await request("PATCH", config + "/service_cohort", admin, {
    ...attribute,
    revision: first.json().revision,
    archived: true,
  });
  assert.equal(archive.statusCode, 200, archive.body);
  const afterArchive = (await request("GET", users + "/" + id, admin)).json();
  assert.equal(afterArchive.customAttributes.values.service_cohort, "Autumn");
  assert.equal(
    afterArchive.customAttributes.definitions.find(
      (row) => row.key === "service_cohort",
    ).archived,
    true,
  );
  const student = fixture.ids.get("student.demo");
  const parent = (await request("GET", users + "/" + id, admin)).json();
  const relationshipPath = users + "/" + id + "/relationships";
  const added = await request("POST", relationshipPath, admin, {
    action: "add",
    relatedId: student,
    kind: "guardian",
    revision: parent.revision,
  });
  assert.equal(added.statusCode, 204, added.body);
  const linked = (await request("GET", users + "/" + id, admin)).json();
  assert.equal(linked.relationships[0].relatedId, student);
  assert.equal(
    (await request("GET", users + "/" + id, viewer)).json().relationships
      .length,
    0,
  );
  const ended = await request("POST", relationshipPath, admin, {
    action: "end",
    relationshipId: linked.relationships[0].id,
    revision: linked.revision,
  });
  assert.equal(ended.statusCode, 204, ended.body);
  assert.ok(
    (await request("GET", users + "/" + student, admin)).json().relationships[0]
      .endedAt,
  );
  const generated = await request("POST", bulk + "/preview", admin, {
    operation: "create",
    category: "parent",
    wards,
    generateCredentials: true,
    grid: [
      [
        "Generated Credential Parent",
        "generated-credential-test",
        "generated.credential.parent",
        "",
        "",
        "",
      ],
    ],
  });
  assert.equal(generated.statusCode, 201, generated.body);
  assert.equal(generated.json().ready, 1, generated.body);
  const generatedPath = bulk + "/batches/" + generated.json().id;
  let confirmRes;
  for (let i = 0; i < 20; i++) {
    confirmRes = await request("POST", generatedPath + "/confirm", admin, {
      confirmed: true,
    });
    if (confirmRes.statusCode !== 429) break;
    await delay(100);
  }
  assert.equal(confirmRes.statusCode, 202, confirmRes.body);
  let available;
  for (let i = 0; i < 80; i++) {
    available = await request("GET", generatedPath, admin);
    if (available.json().generatedCredentialsAvailable) break;
    await delay(100);
  }
  assert.ok(available.json().generatedCredentialsAvailable, available.body);
  assert.equal(
    (
      await request("POST", generatedPath + "/credentials", manager, {
        confirmed: true,
      })
    ).statusCode,
    404,
  );
  const delivery = await request(
    "POST",
    generatedPath + "/credentials",
    admin,
    { confirmed: true },
  );
  assert.equal(delivery.statusCode, 200);
  assert.equal(delivery.headers["cache-control"], "private, no-store");
  const [username, credential] = delivery.body
    .trimEnd()
    .split("\n")[1]
    .split("\t");
  assert.equal(username, "generated.credential.parent");
  assert.match(credential, /^Erp\.[A-Za-z0-9_-]{32}$/);
  assert.equal(
    (
      await request("POST", generatedPath + "/credentials", admin, {
        confirmed: true,
      })
    ).statusCode,
    404,
  );
  const authentication = await request(
    "POST",
    "/api/auth/sign-in/username",
    null,
    { username, password: credential },
  );
  assert.equal(authentication.statusCode, 200);
  const evidence = await fixture.query(
    "select count(*)::int as n from iam_history where context like '%' || $1 || '%' or operation like '%' || $1 || '%'",
    [credential],
  );
  assert.equal(evidence.rows[0].n, 0);
  const foreign = new Excel.Workbook();
  const sourceSheet = foreign.addWorksheet("Parent import");
  sourceSheet.addRow(["Login", "Correlation", "Display", "Secret"]);
  sourceSheet.addRow([
    "mapped.parent",
    "mapped-1",
    "Mapped Parent",
    "mapped-test-password",
  ]);
  const foreignWorkbook = Buffer.from(
    await foreign.xlsx.writeBuffer(),
  ).toString("base64");
  const inspect = await request("POST", bulk + "/inspect-workbook", admin, {
    operation: "create",
    category: "parent",
    wards,
    workbook: foreignWorkbook,
  });
  assert.equal(inspect.statusCode, 200, inspect.body);
  assert.deepEqual(inspect.json()[0].columns, [
    "Login",
    "Correlation",
    "Display",
    "Secret",
  ]);
  assert.ok(!inspect.body.includes("mapped-test-password"));
  const mapped = await request("POST", bulk + "/preview", admin, {
    operation: "create",
    category: "parent",
    wards,
    workbook: foreignWorkbook,
    columnMapping: {
      sheetId: inspect.json()[0].id,
      header: true,
      columns: [3, 2, 1, 4, 0, 0],
    },
  });
  assert.equal(mapped.statusCode, 201, mapped.body);
  assert.equal(mapped.json().ready, 1, mapped.body);
  const criteria = JSON.stringify([
    {
      match: "any",
      conditions: [
        { field: "fullName", operator: "contains", value: "Attribute" },
        { field: "username", operator: "starts", value: "combined." },
      ],
    },
    {
      match: "all",
      conditions: [
        { field: "mustChangePassword", operator: "is", value: "true" },
      ],
    },
  ]);
  const conditions = await request(
    "GET",
    users + "?category=parent&criteria=" + encodeURIComponent(criteria),
    viewer,
  );
  assert.equal(conditions.statusCode, 200, conditions.body);
  assert.equal(conditions.json().count, 2);
  const hiddenCriteria = JSON.stringify([
    {
      match: "all",
      conditions: [{ field: "personalEmail", operator: "present", value: "" }],
    },
  ]);
  assert.equal(
    (
      await request(
        "GET",
        users + "?criteria=" + encodeURIComponent(hiddenCriteria),
        viewer,
      )
    ).statusCode,
    400,
  );
  await fixture.query(`
    insert into iam_access_profile(id,name,description,kind,eligible_categories,policy)
    values ('attr.parent.alt','Alternate Parent reference','Alternate fixture','custom',array['parent']::identity_category[],'analyst');
    insert into iam_profile_entitlement(profile_id,entitlement_id) values ('attr.parent.alt','account.profile.view')
  `);
  const templateUpdate = await request(
    "GET",
    bulk +
      "/template?operation=update&category=parent&fields=preferredName&includeReset=true",
    admin,
  );
  assert.equal(
    templateUpdate.statusCode,
    200,
    templateUpdate.body.slice(0, 200),
  );
  const updateBook = new Excel.Workbook();
  await updateBook.xlsx.load(templateUpdate.rawPayload);
  const updateSheet = updateBook.getWorksheet("Input");
  const headers = updateSheet.getRow(1).values;
  const valuesByColumn = {
    "Institutional ID": affiliation.institutionalReference,
    "Full Name": affiliation.fullName,
    "Security: Temporary Password": "combined-explicit-password",
    "Identity: preferredName": "Updated Alias",
  };
  assert.ok(
    headers.includes("Security: Temporary Password") &&
      headers.includes("Identity: preferredName"),
  );
  updateSheet.getRow(2).values = headers
    .slice(1)
    .map((key) => valuesByColumn[key] ?? "");
  await fixture.query(
    "update institutional_identity set must_change_password=false where user_id=$1",
    [id],
  );
  const combined = await request("POST", bulk + "/preview", admin, {
    operation: "update",
    category: "parent",
    profileId: "attr.parent.alt",
    removeProfileId: "attr.parent.self",
    scope: "self",
    workbook: Buffer.from(await updateBook.xlsx.writeBuffer()).toString(
      "base64",
    ),
  });
  assert.equal(combined.statusCode, 201, combined.body);
  assert.equal(combined.json().ready, 1, combined.body);
  assert.equal(combined.json().usesCredentials, true);
  const combinedPath = bulk + "/batches/" + combined.json().id;
  const impact = await request("GET", combinedPath + "/rows/2/impact", admin);
  assert.equal(impact.statusCode, 200, impact.body);
  assert.ok(impact.json().equivalentCoverage.length > 0);
  const safeRows = await request("GET", combinedPath + "/rows", admin);
  assert.ok(!safeRows.body.includes("combined-explicit-password"));
  assert.equal(
    (
      await request("POST", combinedPath + "/confirm", admin, {
        confirmed: true,
      })
    ).statusCode,
    202,
  );
  let finalResult;
  for (let i = 0; i < 80; i++) {
    finalResult = await request("GET", combinedPath, admin);
    if (finalResult.json().status !== "processing") break;
    await delay(100);
  }
  assert.equal(finalResult.json().succeeded, 1, finalResult.body);
  const changed = (await request("GET", users + "/" + id, admin)).json();
  assert.equal(changed.profile.preferredName, "Updated Alias");
  const grants = await fixture.query(
    "select profile_id from iam_access_assignment where account_id=$1 and revoked_at is null",
    [id],
  );
  assert.deepEqual(
    grants.rows.map((row) => row.profile_id),
    ["attr.parent.alt"],
  );
  assert.equal(
    (
      await request("POST", "/api/auth/sign-in/username", null, {
        username: payload.username,
        password: "combined-explicit-password",
      })
    ).statusCode,
    200,
  );
  const multilineAttr = await request(
    "PATCH",
    config + "/parent_notes",
    admin,
    {
      ...attribute,
      label: "Parent notes",
      type: "multiline",
      defaultValue: null,
      options: [],
      required: false,
      filterable: false,
    },
  );
  assert.equal(multilineAttr.statusCode, 200, multilineAttr.body);
  const detailBeforeCrLf = (
    await request("GET", users + "/" + id, admin)
  ).json();
  assert.equal(
    (
      await request("PATCH", users + "/" + id, admin, {
        fullName: detailBeforeCrLf.fullName,
        revision: detailBeforeCrLf.revision,
        attributes: { parent_notes: "Line 1\r\nLine 2" },
      })
    ).statusCode,
    204,
  );
  assert.equal(
    (await request("GET", users + "/" + id, admin)).json().customAttributes
      .values.parent_notes,
    "Line 1\r\nLine 2",
  );
  const mappedAttrBook = new Excel.Workbook();
  const mappedAttrSheet = mappedAttrBook.addWorksheet("Custom Mapped");
  mappedAttrSheet.addRow([
    "Reference",
    "Name",
    "Handle",
    "Cohort Col",
    "Alias Col",
    "Password",
  ]);
  mappedAttrSheet.addRow([
    affiliation.institutionalReference,
    affiliation.fullName,
    payload.username,
    "Mapped multiline\nnote",
    "Mapped Alias",
    "",
  ]);
  const mappedUpdate = await request("POST", bulk + "/preview", admin, {
    operation: "update",
    category: "parent",
    workbook: Buffer.from(await mappedAttrBook.xlsx.writeBuffer()).toString(
      "base64",
    ),
    columnMapping: {
      sheetId: 1,
      header: true,
      columns: [1, 2],
      attributeColumns: { parent_notes: 4 },
      profileColumns: { preferredName: 5 },
    },
  });
  assert.equal(mappedUpdate.statusCode, 201, mappedUpdate.body);
  const mappedRows = (
    await request(
      "GET",
      bulk + "/batches/" + mappedUpdate.json().id + "/rows",
      admin,
    )
  ).json();
  assert.equal(mappedUpdate.json().ready, 1, JSON.stringify(mappedRows));
  assert.ok(mappedRows.items[0].detail.includes("Mapped Alias"));
  console.log(
    "Custom fields, authorization, operation configurations, combined onboarding and updates, cancellation, recovery, protected credential delivery, mapped imports and filter groups passed.",
  );
} finally {
  await fixture.close();
}
