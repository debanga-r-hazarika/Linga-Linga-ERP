import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import {
  accessTest,
  requestHarness,
  testPermissions,
} from "./access-test-environment.mjs";

const Excel = createRequire(resolve("apps/api/package.json"))("exceljs");
const fixture = await accessTest(4207);

try {
  await fixture.app.init();
  const { login, request } = requestHarness(fixture);
  const admin = await login("admin");

  const viewer = await login(
    "access-peer",
    fixture.passwords.get("access-peer"),
  );

  // Seed organizational tree nodes
  const rootOrg = await request(
    "POST",
    "/api/iam/configuration/organization",
    admin,
    {
      name: "Gili Institutional Root",
      code: "GIR",
      shortName: "Root",
      unitType: "institution",
      description: "",
      applicableCategories: [
        "staff",
        "faculty",
        "executive",
        "student",
        "parent",
      ],
    },
  );
  assert.equal(rootOrg.statusCode, 201);
  const rootOrgId = rootOrg.json().id;

  const schoolOrg = await request(
    "POST",
    "/api/iam/configuration/organization",
    admin,
    {
      name: "School of Computing Sciences",
      code: "SCS",
      shortName: "Computing",
      unitType: "school",
      parentId: rootOrgId,
      description: "",
      applicableCategories: ["staff", "faculty", "student"],
    },
  );
  assert.equal(schoolOrg.statusCode, 201);
  const schoolOrgId = schoolOrg.json().id;

  // 1. Overview extended analytics + viewer boundary
  const overview = await request("GET", "/api/iam/overview", admin);
  assert.equal(overview.statusCode, 200);
  const ov = overview.json();
  assert(Array.isArray(ov.organizations), "overview.organizations array");
  assert(Array.isArray(ov.topProfiles), "overview.topProfiles array");
  assert(
    ov.bulk &&
      typeof ov.bulk.ready === "number" &&
      Array.isArray(ov.bulk.recent),
    "overview.bulk summary",
  );
  assert(Array.isArray(ov.activityTrend), "overview.activityTrend array");

  const viewerOverview = await request("GET", "/api/iam/overview", viewer);
  assert.equal(viewerOverview.statusCode, 403);

  // 2. Organizational Hierarchy Tree endpoint
  const orgTree = await request(
    "GET",
    "/api/iam/configuration/organization/tree",
    admin,
  );
  assert.equal(orgTree.statusCode, 200);
  const treeData = orgTree.json();
  assert(treeData.nodes.some((n) => n.id === rootOrgId));
  assert(Array.isArray(treeData.nodes[0]?.applicableCategories));
  const childTree = await request(
    "GET",
    `/api/iam/configuration/organization/tree?parentId=${schoolOrgId}`,
    admin,
  );
  assert.equal(childTree.statusCode, 200);
  assert(
    childTree.json().ancestors.some((a) => a.id === rootOrgId),
    "breadcrumb ancestors returned",
  );

  // 3. Create two custom access profiles, compare, assign, export affected
  const p1Res = await request("POST", "/api/iam/access/profiles", admin, {
    name: "Attendance Lead 27",
    description: "Stage 02.7 profile one",
    categories: ["staff"],
    permissions: [testPermissions.attendance],
    analystAssignable: true,
    disabled: false,
  });
  assert.equal(p1Res.statusCode, 201);
  const p1Id = p1Res.json().id;

  const p2Res = await request("POST", "/api/iam/access/profiles", admin, {
    name: "Exam Reviewer 27",
    description: "Stage 02.7 profile two",
    categories: ["staff"],
    permissions: [testPermissions.attendance, testPermissions.exam],
    analystAssignable: true,
    disabled: false,
  });
  assert.equal(p2Res.statusCode, 201);
  const p2Id = p2Res.json().id;

  const cmpProfiles = await request(
    "GET",
    `/api/iam/access/profiles/compare?left=${p1Id}&right=${p2Id}`,
    admin,
  );
  assert.equal(cmpProfiles.statusCode, 200);
  assert.equal(cmpProfiles.json().sharedPermissions.length, 1);
  assert.equal(cmpProfiles.json().rightOnlyPermissions.length, 1);

  const holderId = fixture.ids.get("access-holder");
  const peerId = fixture.ids.get("access-peer");
  const grant1 = await request("POST", "/api/iam/access/assignments", admin, {
    userId: holderId,
    profileId: p1Id,
    scope: { type: "resource", scopeType: "programme", resourceId: "bca" },
  });
  assert.equal(grant1.statusCode, 201);
  const grant1Id = grant1.json().id;

  const affectedRes = await request(
    "GET",
    `/api/iam/access/profiles/${p1Id}/affected?page=1`,
    admin,
  );
  assert.equal(affectedRes.statusCode, 200);
  assert.equal(affectedRes.json().count, 1);

  const profileExport = await fixture.server.inject({
    method: "POST",
    url: `/api/iam/access/profiles/${p1Id}/export`,
    headers: { cookie: admin },
  });
  assert.equal(profileExport.statusCode, 200);
  const profileWb = new Excel.Workbook();
  await profileWb.xlsx.load(profileExport.rawPayload);
  assert.equal(profileWb.worksheets[0]?.name, "Profile Assignees");

  // 4. Assignment Landscape & Export
  const landscape = await request(
    "GET",
    `/api/iam/access/assignments?profileId=${p1Id}&status=active`,
    admin,
  );
  assert.equal(landscape.statusCode, 200);
  assert(
    landscape.json().items.some((i) => i.accountId === holderId && i.canRevoke),
  );

  const landscapeExport = await fixture.server.inject({
    method: "POST",
    url: `/api/iam/access/assignments/export?profileId=${p1Id}`,
    headers: { cookie: admin },
  });
  assert.equal(landscapeExport.statusCode, 200);
  const assignWb = new Excel.Workbook();
  await assignWb.xlsx.load(landscapeExport.rawPayload);
  assert.equal(assignWb.worksheets[0]?.name, "Access Assignments");

  // 5. Full Interactive Access Intelligence (Graph, Matrix, Timeline, Compare, Simulate, Export)
  const graphRes = await request(
    "GET",
    `/api/iam/user-access/${holderId}/graph`,
    admin,
  );
  assert.equal(graphRes.statusCode, 200);
  assert(graphRes.json().nodes.some((n) => n.kind === "entitlement"));
  assert(graphRes.json().edges.length > 0);

  const matrixRes = await request(
    "GET",
    `/api/iam/user-access/${holderId}/matrix`,
    admin,
  );
  assert.equal(matrixRes.statusCode, 200);
  assert(
    matrixRes
      .json()
      .rows.some((r) => r.entitlementId === testPermissions.attendance),
  );

  const matrixExport = await fixture.server.inject({
    method: "POST",
    url: `/api/iam/user-access/${holderId}/export`,
    headers: { cookie: admin },
  });
  assert.equal(matrixExport.statusCode, 200);
  const matrixWb = new Excel.Workbook();
  await matrixWb.xlsx.load(matrixExport.rawPayload);
  assert.equal(matrixWb.worksheets[0]?.name, "Effective Access Matrix");

  const timelineRes = await request(
    "GET",
    `/api/iam/user-access/${holderId}/timeline`,
    admin,
  );
  assert.equal(timelineRes.statusCode, 200);
  assert(timelineRes.json().items.length > 0);

  const cmpUsers = await request(
    "GET",
    `/api/iam/user-access/compare?left=${holderId}&right=${peerId}`,
    admin,
  );
  assert.equal(cmpUsers.statusCode, 200);
  assert(cmpUsers.json().summary.leftOnly >= 1);

  const simGrant = await request(
    "POST",
    "/api/iam/user-access/simulate",
    admin,
    {
      userId: holderId,
      mode: "grant",
      profileId: p2Id,
      scope: { type: "resource", scopeType: "programme", resourceId: "bca" },
    },
  );
  assert.equal(simGrant.statusCode, 200);
  assert.equal(
    simGrant
      .json()
      .gained.some((g) => g.entitlementId === testPermissions.exam),
    true,
  );
  assert.equal(
    simGrant
      .json()
      .retained.some((r) => r.entitlementId === testPermissions.attendance),
    true,
  );

  // Verify non-mutating guarantee
  const matrixAfterSim = await request(
    "GET",
    `/api/iam/user-access/${holderId}/matrix`,
    admin,
  );
  assert.equal(
    matrixAfterSim
      .json()
      .rows.some((r) => r.entitlementId === testPermissions.exam),
    false,
  );

  const simRevoke = await request(
    "POST",
    "/api/iam/user-access/simulate",
    admin,
    {
      userId: holderId,
      mode: "revoke",
      assignmentId: grant1Id,
    },
  );
  assert.equal(simRevoke.statusCode, 200);
  assert(
    simRevoke
      .json()
      .lost.some((l) => l.entitlementId === testPermissions.attendance),
  );

  // 6. Audit Logs analytics, alias route & Excel export
  const auditSummary = await request(
    "GET",
    "/api/iam/audit-logs/summary",
    admin,
  );
  assert.equal(auditSummary.statusCode, 200);
  assert(auditSummary.json().total > 0);
  const auditAlias = await request("GET", "/api/iam/audit-logs", admin);
  assert.equal(auditAlias.statusCode, 200);

  const auditExport = await fixture.server.inject({
    method: "POST",
    url: "/api/iam/activity/export",
    headers: { cookie: admin },
  });
  assert.equal(auditExport.statusCode, 200);
  const auditWb = new Excel.Workbook();
  await auditWb.xlsx.load(auditExport.rawPayload);
  assert.equal(auditWb.worksheets[0]?.name, "Audit Logs");

  // 7. Bulk Management Summary, Batch Impact & Row Exclusion/Restoration
  const preview = await request("POST", "/api/iam/bulk/preview", admin, {
    operation: "update",
    category: "staff",
    grid: [
      [holderId, "Ananya Rao Renamed"],
      [peerId, "Mira Nair Renamed"],
    ],
  });
  assert.equal(preview.statusCode, 201);
  const batchId = preview.json().id;

  const bulkSummary = await request("GET", "/api/iam/bulk/summary", admin);
  assert.equal(bulkSummary.statusCode, 200);
  assert(bulkSummary.json().batchesTotal >= 1);

  const batchImpact = await request(
    "GET",
    `/api/iam/bulk/batches/${batchId}/impact?page=1`,
    admin,
  );
  assert.equal(batchImpact.statusCode, 200);
  assert.equal(batchImpact.json().total, 2);

  const excludeRow = await request(
    "PATCH",
    `/api/iam/bulk/batches/${batchId}/rows/1`,
    admin,
    { excluded: true },
  );
  assert.equal(excludeRow.statusCode, 200);
  assert.equal(excludeRow.json().ready, 1);
  assert.equal(excludeRow.json().skipped, 1);

  const restoreRow = await request(
    "PATCH",
    `/api/iam/bulk/batches/${batchId}/rows/1`,
    admin,
    { excluded: false },
  );
  assert.equal(restoreRow.statusCode, 200);
  assert.equal(restoreRow.json().ready, 2);

  // Authorization isolation check
  assert.equal(
    (await request("GET", "/api/iam/bulk/summary", viewer)).statusCode,
    403,
  );
  assert.equal(
    (await request("GET", `/api/iam/user-access/${holderId}/graph`, viewer))
      .statusCode,
    403,
  );
  assert.equal(
    (await request("GET", "/api/iam/audit-logs/summary", viewer)).statusCode,
    403,
  );

  console.log("Stage 02.7 HTTP & Access Intelligence verification passed.");
} finally {
  await fixture.close();
}
