import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import {
  accessTest,
  requestHarness,
  seedEligibleWard,
} from "./access-test-environment.mjs";

const fixture = await accessTest(4228);
const root = "/api/iam/bulk";
try {
  await fixture.app.init();
  const { request, login } = requestHarness(fixture);
  const admin = await login("admin");
  const viewer = await login("executive.demo");
  const manager = await login("staff.demo");
  const call = (method, path, data) =>
    request(method, root + path, admin, data);
  const checked = (response, code) => {
    assert.equal(response.statusCode, code, response.body);
    return code === 204 ? undefined : response.json();
  };

  const draftId = randomUUID();
  const draftPath = "/drafts/" + draftId;
  const draft = {
    operation: "reset",
    name: "Scheduled resets",
    data: {
      gridMode: true,
      grid: [["WARD-02.8-0001", "test-plaintext-must-not-persist"]],
    },
  };
  const created = checked(await call("POST", draftPath, draft), 201);
  assert.deepEqual(created.data.grid, [["WARD-02.8-0001", ""]]);
  assert.deepEqual(
    checked(await request("GET", root + draftPath, manager), 200),
    [],
  );
  assert.deepEqual(
    checked(await request("GET", root + draftPath, viewer), 200),
    [],
  );
  checked(await request("POST", root + draftPath, viewer, draft), 403);
  checked(await call("POST", draftPath, draft), 409);
  checked(
    await call("POST", draftPath, {
      ...draft,
      name: "Verified resets",
      revision: created.revision,
    }),
    201,
  );
  checked(
    await call("DELETE", draftPath + "?revision=" + created.revision),
    409,
  );
  assert.equal(
    checked(await call("GET", draftPath), 200)[0].name,
    "Verified resets",
  );
  const page = checked(await call("GET", draftPath + "/records?page=1"), 200);
  assert.deepEqual(page.items, [["WARD-02.8-0001", ""]]);
  const editedPage = checked(
    await call("PATCH", draftPath + "/records", {
      page: 1,
      revision: page.revision,
      grid: [["WARD-02.8-0002", "test-plaintext-redaction"]],
    }),
    200,
  );
  assert.deepEqual(editedPage.items, [["WARD-02.8-0002", ""]]);
  checked(
    await call("PATCH", draftPath + "/records", {
      page: 1,
      revision: page.revision,
      grid: [],
    }),
    409,
  );
  checked(
    await call("DELETE", draftPath + "?revision=" + editedPage.revision),
    204,
  );
  assert.deepEqual(checked(await call("GET", draftPath), 200), []);

  const formPath = "/forms/onboarding/staff";
  const original = checked(await call("GET", formPath), 200);
  const guarded = {
    revision: original.revision,
    fields: [{ field: "username", hidden: true, defaultValue: "" }],
  };
  checked(await call("POST", formPath, guarded), 400);
  const settings = {
    revision: original.revision,
    fields: [
      {
        field: "designation",
        hidden: false,
        defaultValue: "Fixture technician",
      },
    ],
  };
  const configuration = checked(await call("POST", formPath, settings), 201);
  checked(await call("POST", formPath, settings), 409);
  checked(
    await call("POST", formPath, {
      revision: configuration.revision,
      fields: [],
    }),
    201,
  );

  const selectedWard = await seedEligibleWard(fixture, "WARD-02.8-0001");
  const anotherWard = await seedEligibleWard(fixture, "WARD-02.8-0002");
  const csv = Buffer.from(
    "Full Name;Row Reference;Username;Ward University IDs;Ward Relationship;Same Person University ID\r\n" +
      "Mapped Parent;PARENT-02.8-0001;parent.stage028;WARD-02.8-0001|WARD-02.8-0002;guardian;access-holder\r\n",
  ).toString("base64");
  const source = {
    operation: "create",
    category: "parent",
    workbook: csv,
    fileFormat: "csv",
    delimiter: ";",
  };
  const sheets = checked(await call("POST", "/inspect-workbook", source), 200);
  assert.equal(sheets[0].columns[3], "Ward University IDs");
  const preview = checked(
    await call("POST", "/preview", {
      ...source,
      studioReview: true,
      generateCredentials: true,
      columnMapping: {
        sheetId: 1,
        header: true,
        columns: [1, 2, 3, 0, 0, 0],
        wardColumns: [4, 5, 0],
        existingPersonColumn: 6,
      },
    }),
    201,
  );
  const batch = "/batches/" + preview.id;
  assert.equal(
    preview.ready,
    1,
    preview.ready === 1 ? undefined : (await call("GET", batch + "/rows")).body,
  );
  checked(await call("POST", batch + "/confirm", { confirmed: true }), 409);
  checked(await call("PATCH", batch + "/rows/2", { excluded: true }), 200);
  const restored = checked(
    await call("PATCH", batch + "/rows/2", { excluded: false }),
    200,
  );
  checked(
    await call("POST", batch + "/confirm", {
      confirmed: true,
      reviewRevision: preview.reviewRevision,
    }),
    409,
  );
  checked(
    await call("POST", batch + "/confirm", {
      confirmed: true,
      reviewRevision: restored.reviewRevision,
    }),
    202,
  );
  let result;
  for (let attempt = 0; attempt < 120; attempt++) {
    result = checked(await call("GET", batch), 200);
    if (result.status !== "processing") break;
    await delay(100);
  }
  assert.equal(result?.succeeded, 1, JSON.stringify(result));
  assert.deepEqual(
    (
      await fixture.query(
        "select related_id from iam_identity_relationship r join auth_user u on r.account_id=u.id where u.username='parent.stage028'",
      )
    ).rows
      .map(({ related_id }) => related_id)
      .sort(),
    [selectedWard.id, anotherWard.id].sort(),
  );
  const template = await call(
    "GET",
    "/template?operation=create&category=parent&format=csv",
  );
  assert.equal(template.statusCode, 200, template.body);
  assert.match(template.headers["content-type"], /text\/csv/);
  assert.match(template.body, /Ward University IDs/);
  const linked = await fixture.query(
    "select count(*)::int as count from institutional_identity parent join auth_user u on parent.user_id=u.id join institutional_identity staff on staff.person_id=parent.person_id where u.username='parent.stage028' and staff.user_id='access-holder' and staff.category='staff' and parent.user_id<>staff.user_id",
  );
  assert.equal(linked.rows[0].count, 1);
  const parent = (
    await fixture.query(
      "select i.institutional_reference as reference from institutional_identity i join auth_user u on i.user_id=u.id where u.username='parent.stage028'",
    )
  ).rows[0];
  const thirdWard = await seedEligibleWard(fixture, "WARD-02.8-0003");
  const linkSettings = {
    operation: "update",
    category: "parent",
    grid: [[parent.reference, ""]],
    wards: [thirdWard],
    studioReview: true,
  };
  const link = checked(await call("POST", "/preview", linkSettings), 201);
  assert.equal(link.ready, 1);
  const linking = "/batches/" + link.id;
  checked(
    await call("POST", linking + "/confirm", {
      confirmed: true,
      reviewRevision: link.reviewRevision,
    }),
    202,
  );
  for (let attempt = 0; attempt < 120; attempt++) {
    const check = checked(await call("GET", linking), 200);
    if (check.status !== "processing") {
      assert.equal(check.succeeded, 1, JSON.stringify(check));
      break;
    }
    await delay(100);
  }
  const duplicateLink = checked(
    await call("POST", "/preview", linkSettings),
    201,
  );
  assert.equal(duplicateLink.invalid, 1);

  const incorrect = checked(
    await call("POST", "/preview", {
      operation: "reset",
      grid: [["access-peer", "short"]],
      studioReview: true,
    }),
    201,
  );
  assert.equal(incorrect.invalid, 1);
  const incorrectPath = "/batches/" + incorrect.id;
  const correction = checked(
    await call("GET", incorrectPath + "/rows/1/correction"),
    200,
  );
  assert.deepEqual(correction.cells, ["access-peer", ""]);
  checked(
    await request("GET", root + incorrectPath + "/rows/1/correction", manager),
    404,
  );
  const corrected = checked(
    await call("POST", incorrectPath + "/correct", {
      grid: [["access-peer", "GENERATE"]],
    }),
    201,
  );
  assert.equal(corrected.ready, 1);
  const additionalGrid = checked(
    await call("POST", "/preview", {
      operation: "update",
      category: "staff",
      studioReview: true,
      gridFields: ["Identity: preferredName"],
      grid: [
        ["access-holder", "Ananya Rao", "New name"],
        ["access-aide", "Ishaan Kumar", "Diverted"],
      ],
      excludedGridRows: [2],
    }),
    201,
  );
  assert.equal(additionalGrid.ready, 1);
  assert.equal(additionalGrid.skipped, 1);
  const gridImpact = checked(
    await call(
      "GET",
      "/batches/" + additionalGrid.id + "/rows/1/identity-impact",
    ),
    200,
  );
  assert.deepEqual(gridImpact.changes, [
    { field: "Preferred name", before: null, after: "New name" },
  ]);
  checked(
    await call("POST", "/preview", {
      operation: "update",
      category: "staff",
      gridFields: ["Identity: birthDate"],
      grid: [["access-holder", "", "2000-01-01"]],
    }),
    403,
  );
  const existingRules = (
    await fixture.query(
      "select category, organization_type, include_year from iam_university_id_rule where category in ('student','staff','faculty','executive') order by category",
    )
  ).rows;
  assert.equal(existingRules.length, 4);
  for (const rule of existingRules) {
    const code = "STUDIO" + rule.category.toUpperCase();
    if (rule.organization_type) {
      await fixture.query(
        "insert into iam_organizational_unit(name,code,short_name,unit_type,applicable_categories,created_by,updated_by) values ($1,$2,$2,$3,array[$4]::identity_category[],$5,$5)",
        [
          rule.category + " fixture",
          code,
          rule.organization_type,
          rule.category,
          fixture.ids.get("admin"),
        ],
      );
    }
    const createdReview = checked(
      await call("POST", "/preview", {
        operation: "create",
        category: rule.category,
        grid: [
          [
            rule.category + " Fixture",
            "studio-fixture-" + rule.category,
            "stage028." + rule.category,
            "GENERATE",
            rule.organization_type ? code : "",
            rule.include_year ? "2026" : "",
          ],
        ],
      }),
      201,
    );
    assert.equal(createdReview.ready, 1, JSON.stringify(createdReview));
    const reviewed = "/batches/" + createdReview.id;
    checked(
      await call("POST", reviewed + "/confirm", { confirmed: true }),
      202,
    );
    let result;
    for (let attempt = 0; attempt < 120; attempt++) {
      result = checked(await call("GET", reviewed), 200);
      if (result.status !== "processing") break;
      await delay(100);
    }
    assert.equal(result?.succeeded, 1, JSON.stringify(result));
    assert.equal(
      (await call("POST", reviewed + "/credentials", { confirmed: true }))
        .statusCode,
      200,
    );
  }
  const mappingPath = "/mapping-templates";
  const mapping = {
    operation: "create",
    category: "parent",
    name: "Ward CSV",
    mapping: {
      columns: [1, 2, 3, 0, 0, 0],
      wards: [4, 5, 0],
      headerRow: 1,
      delimiter: ";",
    },
  };
  const mappingTemplate = checked(
    await call("POST", mappingPath, mapping),
    201,
  );
  assert.deepEqual(mappingTemplate.mapping.wards, [4, 5, 0]);
  const scope = "?operation=create&category=parent";
  assert.deepEqual(
    checked(await request("GET", root + mappingPath + scope, manager), 200),
    [],
  );
  checked(
    await call("POST", mappingPath, {
      ...mapping,
      id: mappingTemplate.id,
      revision: randomUUID(),
    }),
    409,
  );
  checked(
    await call(
      "DELETE",
      mappingPath +
        "/" +
        mappingTemplate.id +
        scope +
        "&revision=" +
        mappingTemplate.revision,
    ),
    204,
  );
  const targets = checked(
    await call("GET", batch + "/reuse-targets?operation=suspend"),
    200,
  );
  assert.equal(targets.ids.length, 1);
  const combined = checked(
    await call("POST", "/preview", {
      operation: "update",
      combinedLifecycle: "suspend",
      reasonCode: "access_review",
      grid: [["access-peer", "Combined Fixture"]],
      studioReview: true,
    }),
    201,
  );
  assert.equal(combined.ready, 1, JSON.stringify(combined));
  const combinedPath = "/batches/" + combined.id;
  checked(
    await call("POST", combinedPath + "/confirm", {
      confirmed: true,
      reviewRevision: combined.reviewRevision,
    }),
    202,
  );
  for (let attempt = 0; attempt < 120; attempt++) {
    const check = checked(await call("GET", combinedPath), 200);
    if (check.status !== "processing") {
      assert.equal(check.succeeded, 1, JSON.stringify(check));
      break;
    }
    await delay(100);
  }
  assert.deepEqual(
    (
      await fixture.query(
        "select display_name, state from institutional_identity where user_id='access-peer'",
      )
    ).rows,
    [{ display_name: "Combined Fixture", state: "suspended" }],
  );
  await fixture.query(`
    insert into iam_access_profile(id,name,description,kind,eligible_categories,policy) values
      ('studio.028.one','Studio one','Test','custom',array['staff']::identity_category[],'manager'),
      ('studio.028.two','Studio two','Test','custom',array['staff']::identity_category[],'manager');
    insert into iam_profile_entitlement(profile_id,entitlement_id) values
      ('studio.028.one','fixture.attendance.manage'), ('studio.028.two','fixture.exam.review');
  `);
  const grants = checked(
    await call("POST", "/preview", {
      operation: "grant",
      selection: { mode: "selected", ids: ["access-aide"] },
      grants: [
        { profileId: "studio.028.one", scope: "resource:programme:bca" },
        { profileId: "studio.028.two", scope: "resource:programme:mca" },
      ],
    }),
    201,
  );
  assert.equal(grants.ready, 2);
  const grantPath = "/batches/" + grants.id;
  checked(await call("POST", grantPath + "/confirm", { confirmed: true }), 202);
  for (let attempt = 0; attempt < 120; attempt++) {
    const check = checked(await call("GET", grantPath), 200);
    if (check.status !== "processing") {
      assert.equal(check.succeeded, 2, JSON.stringify(check));
      break;
    }
    await delay(100);
  }
  const direct = checked(
    await call("POST", "/preview", {
      operation: "revoke",
      revokeAllDirect: true,
      selection: { mode: "selected", ids: ["access-aide"] },
    }),
    201,
  );
  assert.equal(direct.ready, 2);
  const sourceAssignment = (
    await fixture.query(
      "select id from iam_access_assignment where account_id='access-aide' and profile_id='studio.028.one'",
    )
  ).rows[0];
  const temporary = (
    await fixture.query(
      "insert into iam_access_assignment(account_id,profile_id,scope_type,resource_id,granted_by,source_assignment_id,expires_at) values('access-peer-two','studio.028.one','programme','bca','access-aide',$1,now() + interval '1 hour') returning id",
      [sourceAssignment.id],
    )
  ).rows[0];
  const delegated = checked(
    await call("POST", "/preview", {
      operation: "revoke",
      grid: [["access-peer-two", temporary.id]],
    }),
    201,
  );
  assert.equal(delegated.ready, 1);
  const delegatedPath = "/batches/" + delegated.id;
  checked(
    await call("POST", delegatedPath + "/confirm", { confirmed: true }),
    202,
  );
  for (let attempt = 0; attempt < 120; attempt++) {
    const check = checked(await call("GET", delegatedPath), 200);
    if (check.status !== "processing") {
      assert.equal(check.succeeded, 1, JSON.stringify(check));
      break;
    }
    await delay(100);
  }
  const responsibility = (
    await fixture.query(
      "insert into iam_responsibility(account_id, name, source_module, source_reference) values ('access-holder','Studio responsibility','iam','stage-02.8') returning id",
    )
  ).rows[0];
  const assistant = (
    await fixture.query(
      "insert into iam_assistant_relationship (responsibility_id,assistant_account_id,assignment_id) values($1,'access-aide',$2) returning id",
      [responsibility.id, sourceAssignment.id],
    )
  ).rows[0];
  const assistantReview = checked(
    await call("POST", "/preview", {
      operation: "revoke",
      grid: [["access-aide", sourceAssignment.id]],
    }),
    201,
  );
  assert.equal(assistantReview.ready, 1);
  const assistantPath = "/batches/" + assistantReview.id;
  checked(
    await call("POST", assistantPath + "/confirm", { confirmed: true }),
    202,
  );
  for (let attempt = 0; attempt < 120; attempt++) {
    const check = checked(await call("GET", assistantPath), 200);
    if (check.status !== "processing") {
      assert.equal(check.succeeded, 1, JSON.stringify(check));
      break;
    }
    await delay(100);
  }
  assert(
    (
      await fixture.query(
        "select ended_at from iam_assistant_relationship where id=$1",
        [assistant.id],
      )
    ).rows[0].ended_at,
  );
  console.log(
    "Stage 02.8 draft and mapping CRUD, isolation and revision checks, governed forms, CSV onboarding, multi-ward creation and linking, duplicate ward rejection, redacted inline correction, stale-impact rejection, previous-record sourcing combined execution, multi-profile grants, direct assignment selection, delegation revocation, and assistant termination passed.",
  );
} finally {
  await fixture.close();
}
