import assert from "node:assert/strict";
import AxeBuilder from "@axe-core/playwright";
import { chromium } from "playwright";
import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import {
  accessTest,
  requestHarness,
  serveWeb,
  testPermissions,
} from "./access-test-environment.mjs";

const fixture = await accessTest(4208);
let browser;
const accessibility = [];

async function axe(page, name) {
  const { violations } = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"])
    .analyze();
  accessibility.push({
    name,
    issues: violations.map(({ id, impact, nodes }) => ({
      id,
      impact,
      nodes: nodes.map(({ target }) => target),
    })),
  });
}

try {
  await mkdir(".tools/stage-02.7", { recursive: true });
  await serveWeb(fixture.server);
  await fixture.app.listen(4208, "127.0.0.1");

  const { login, request } = requestHarness(fixture);
  const admin = await login("admin");

  // Seed realistic hierarchy & profile/assignment/batch so every visualization renders real data
  const uni = await request(
    "POST",
    "/api/iam/configuration/organization",
    admin,
    {
      name: "Crimson Chancellor University",
      code: "CCU",
      shortName: "University",
      unitType: "institution",
      description: "Main academic institution",
      applicableCategories: [
        "staff",
        "faculty",
        "executive",
        "student",
        "parent",
      ],
    },
  );
  assert.equal(uni.statusCode, 201);
  const uniId = uni.json().id;

  const school = await request(
    "POST",
    "/api/iam/configuration/organization",
    admin,
    {
      name: "School of Engineering & Technology",
      code: "SET",
      shortName: "Engineering",
      unitType: "school",
      parentId: uniId,
      description: "",
      applicableCategories: ["staff", "faculty", "student"],
    },
  );
  assert.equal(school.statusCode, 201);
  const schoolId = school.json().id;

  await request("POST", "/api/iam/configuration/organization", admin, {
    name: "Department of Computer Science",
    code: "CSE",
    shortName: "Computer Sci",
    unitType: "academic_department",
    parentId: schoolId,
    description: "",
    applicableCategories: ["staff", "faculty", "student"],
  });

  const p1 = await request("POST", "/api/iam/access/profiles", admin, {
    name: "Academic Coordinator",
    description: "Attendance & programme records",
    categories: ["staff", "faculty"],
    permissions: [testPermissions.attendance],
    analystAssignable: true,
    disabled: false,
  });
  assert.equal(p1.statusCode, 201);
  const p1Id = p1.json().id;

  const p2 = await request("POST", "/api/iam/access/profiles", admin, {
    name: "Examination Board",
    description: "Attendance & examination review",
    categories: ["staff"],
    permissions: [testPermissions.attendance, testPermissions.exam],
    analystAssignable: true,
    disabled: false,
  });
  assert.equal(p2.statusCode, 201);
  const p2Id = p2.json().id;

  const holderId = fixture.ids.get("access-holder");
  await request("POST", "/api/iam/access/assignments", admin, {
    userId: holderId,
    profileId: p1Id,
    scope: { type: "resource", scopeType: "programme", resourceId: "bca" },
  });

  const batchPreview = await request("POST", "/api/iam/bulk/preview", admin, {
    operation: "update",
    category: "staff",
    grid: [[holderId, "Ananya Rao Renamed"]],
  });
  assert.equal(batchPreview.statusCode, 201);
  const batchId = batchPreview.json().id;

  browser = await chromium.launch({ channel: "msedge", headless: true });
  const context = await browser.newContext({
    viewport: { width: 1440, height: 950 },
  });
  await context.addInitScript(() => {
    window.stage27Perf = { lcp: 0, interactions: [] };
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        window.stage27Perf.lcp = entry.startTime;
      }
    }).observe({ type: "largest-contentful-paint", buffered: true });
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        if (entry.interactionId) {
          window.stage27Perf.interactions.push(entry.duration);
        }
      }
    }).observe({ type: "event", buffered: true, durationThreshold: 16 });
  });

  const page = await context.newPage();
  const consoleErrors = [];
  page.on("pageerror", (err) => {
    console.error("PAGEERROR:", err);
    consoleErrors.push(err.message);
  });
  page.on("response", (res) => {
    if (res.status() >= 400 && !res.url().endsWith("/api/auth/session-state")) {
      console.error("HTTP_ERR:", res.status(), res.url());
    }
  });

  await page.goto(fixture.origin + "/login");
  await page.getByLabel("Username", { exact: true }).fill("admin");
  await page
    .getByLabel("Password", { exact: true })
    .fill(fixture.passwords.get("admin"));
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await page
    .getByRole("heading", { name: "My Workspace", exact: true })
    .waitFor();

  // 1. Overview (Desktop Light, Dark, Mobile)
  await page.goto(fixture.origin + "/iam/overview");
  await page.getByRole("heading", { name: "Overview" }).waitFor();
  await page.waitForTimeout(250);
  const initialLcpMs = await page.evaluate(() =>
    Math.round(window.stage27Perf?.lcp ?? 0),
  );
  await page.screenshot({
    path: resolve(".tools/stage-02.7/01-overview-desktop-light.png"),
  });
  await axe(page, "Overview light");

  await page.evaluate(() =>
    localStorage.setItem("great-erp.appearance", "dark"),
  );
  await page.reload();
  await page.getByRole("heading", { name: "Overview" }).waitFor();
  await page.waitForTimeout(200);
  await page.screenshot({
    path: resolve(".tools/stage-02.7/01-overview-desktop-dark.png"),
  });
  await axe(page, "Overview dark");
  await page.evaluate(() =>
    localStorage.setItem("great-erp.appearance", "light"),
  );

  await page.setViewportSize({ width: 390, height: 844 });
  await page.reload();
  await page.getByRole("heading", { name: "Overview" }).waitFor();
  const mobileOverflow = await page.evaluate(
    () => document.documentElement.scrollWidth <= window.innerWidth + 2,
  );
  assert(mobileOverflow, "Overview mobile horizontal overflow check");
  await page.screenshot({
    path: resolve(".tools/stage-02.7/01-overview-mobile.png"),
  });
  await page.setViewportSize({ width: 1440, height: 950 });

  // 2. Central Directory & User Details
  await page.goto(fixture.origin + "/iam/users");
  await page.getByRole("heading", { name: "Central Directory" }).waitFor();
  await page
    .getByRole("region", { name: "Directory summary" })
    .or(page.getByLabel("Directory summary"))
    .waitFor();
  await page.screenshot({
    path: resolve(".tools/stage-02.7/02-directory-desktop.png"),
  });
  await axe(page, "Central Directory");

  await page.goto(fixture.origin + "/iam/users/" + holderId);
  await page.getByRole("heading", { name: "Ananya Rao" }).waitFor();
  await page.screenshot({
    path: resolve(".tools/stage-02.7/02-user-details.png"),
  });
  await axe(page, "User Details");

  // 3. Bulk Management Dashboard, Operation Builder, Batch Impact
  await page.goto(fixture.origin + "/iam/bulk");
  await page.getByRole("heading", { name: "Bulk Management" }).waitFor();
  await page.getByLabel("Bulk processing dashboard").waitFor();
  await page.screenshot({
    path: resolve(".tools/stage-02.7/03-bulk-dashboard.png"),
  });
  await axe(page, "Bulk Dashboard");

  await page.goto(fixture.origin + "/iam/bulk/new/create");
  await page
    .getByRole("heading", { name: "Create Users", exact: true })
    .waitFor();
  await page.screenshot({
    path: resolve(".tools/stage-02.7/03-bulk-builder.png"),
  });
  await axe(page, "Bulk Operation Builder");
  await page.keyboard.press("Escape");

  await page.goto(fixture.origin + "/iam/bulk/" + batchId);
  await page.getByRole("button", { name: "Paginated impact review" }).click();
  await page
    .getByRole("region", { name: "Paginated batch impact records" })
    .waitFor();
  await page.waitForTimeout(220);
  await page.screenshot({
    path: resolve(".tools/stage-02.7/03-bulk-batch-impact.png"),
  });
  await axe(page, "Bulk Impact Review");

  // 4. Configuration: Interactive Hierarchy Explorer & University ID Designer
  await page.goto(fixture.origin + "/iam/configuration");
  await page
    .getByRole("heading", { name: "Organizational Structure" })
    .waitFor();
  await page
    .getByText("Crimson Chancellor University", { exact: true })
    .first()
    .waitFor();
  await page.screenshot({
    path: resolve(".tools/stage-02.7/04-configuration-org-chart.png"),
  });
  await axe(page, "Configuration Hierarchy Chart");

  const idSection = page
    .getByRole("heading", { name: "University ID conventions" })
    .locator("..");
  await idSection
    .getByRole("row")
    .filter({ hasText: "Student" })
    .getByRole("button", { name: "Edit" })
    .click();
  await page
    .getByRole("heading", { name: "Edit Student convention" })
    .waitFor();
  await page.screenshot({
    path: resolve(".tools/stage-02.7/04-configuration-id-designer.png"),
  });
  await axe(page, "University ID Format Designer");

  // 5. Access Profiles + Compare + Detail
  await page.goto(fixture.origin + "/iam/profiles");
  await page.getByRole("heading", { name: "Access Profiles" }).waitFor();
  await page.screenshot({
    path: resolve(".tools/stage-02.7/05-profiles-directory.png"),
  });
  await axe(page, "Access Profiles");

  await page.getByRole("button", { name: "Compare profiles" }).click();
  const compareSection = page.getByLabel("Compare two access profiles");
  await compareSection.getByLabel("Left profile").selectOption(p1Id);
  await compareSection.getByLabel("Right profile").selectOption(p2Id);
  await compareSection.getByText("Shared permissions").waitFor();
  await page.screenshot({
    path: resolve(".tools/stage-02.7/05-profiles-compare.png"),
  });
  await axe(page, "Profile Comparison");

  await page.goto(fixture.origin + "/iam/profiles/" + p1Id);
  await page.getByRole("button", { name: "Export assignees Excel" }).waitFor();
  await page.screenshot({
    path: resolve(".tools/stage-02.7/05-profile-detail.png"),
  });

  // 6. Access Assignments Landscape & 6-Step Builder
  await page.goto(fixture.origin + "/iam/assignments");
  await page
    .getByRole("heading", { name: "Institutional assignment landscape" })
    .waitFor();
  await page.screenshot({
    path: resolve(".tools/stage-02.7/06-assignments-landscape.png"),
  });
  await axe(page, "Assignment Landscape");

  await page.goto(fixture.origin + "/iam/assignments?user=" + holderId);
  await page.getByRole("button", { name: "Assign Access" }).click();
  await page.getByRole("dialog", { name: "Assign Access" }).waitFor();
  await page.screenshot({
    path: resolve(".tools/stage-02.7/06-assignments-builder.png"),
  });
  await page.keyboard.press("Escape");

  // 7. Full Interactive Access Intelligence (Graph, Matrix, Simulator, Timeline, Compare)
  await page.goto(fixture.origin + `/iam/user-access/${holderId}?view=graph`);
  await page
    .getByRole("heading", { name: "Interactive access relationship graph" })
    .waitFor();
  await page.waitForTimeout(200);
  await page.screenshot({
    path: resolve(".tools/stage-02.7/07-user-access-graph.png"),
  });
  await axe(page, "Access Relationship Graph");

  await page.goto(fixture.origin + `/iam/user-access/${holderId}?view=matrix`);
  await page
    .getByRole("heading", { name: "Effective access matrix" })
    .waitFor();
  await page.screenshot({
    path: resolve(".tools/stage-02.7/07-user-access-matrix.png"),
  });
  await axe(page, "Effective Access Matrix");

  await page.goto(
    fixture.origin + `/iam/user-access/${holderId}?view=simulate`,
  );
  await page
    .getByRole("heading", { name: "Access impact simulator" })
    .waitFor();
  await page.getByLabel("Proposed profile").selectOption(p2Id);
  await page.getByLabel("Proposed scope").selectOption("resource");
  await page.getByLabel("Resource scope type").fill("programme");
  await page.getByLabel("Resource ID").fill("bca");
  await page.getByRole("button", { name: "Run impact simulation" }).click();
  await page.getByText("Gained effective permissions").waitFor();
  await page.screenshot({
    path: resolve(".tools/stage-02.7/07-user-access-simulator.png"),
  });
  await axe(page, "Access Impact Simulator");

  await page.goto(
    fixture.origin + `/iam/user-access/${holderId}?view=timeline`,
  );
  await page
    .getByRole("heading", { name: "Recorded access timeline" })
    .waitFor();
  await page.screenshot({
    path: resolve(".tools/stage-02.7/07-user-access-timeline.png"),
  });

  await page.goto(fixture.origin + "/iam/user-access?mode=compare");
  await page.screenshot({
    path: resolve(".tools/stage-02.7/07-user-access-compare.png"),
  });

  // 8. Audit Logs (Table, Timeline, Dark Mode)
  await page.goto(fixture.origin + "/iam/activity");
  await page.getByRole("heading", { name: "Audit Logs" }).waitFor();
  await page.getByLabel("Audit analytics").waitFor();
  await page.screenshot({
    path: resolve(".tools/stage-02.7/08-audit-logs-desktop.png"),
  });
  await axe(page, "Audit Logs Desktop");

  await page.getByRole("button", { name: "Timeline view" }).click();
  await page.waitForTimeout(220);
  await page.screenshot({
    path: resolve(".tools/stage-02.7/08-audit-logs-timeline.png"),
  });
  const measuredInteractions = await page.evaluate(
    () => window.stage27Perf?.interactions ?? [],
  );

  await page.evaluate(() =>
    localStorage.setItem("great-erp.appearance", "dark"),
  );
  await page.reload();
  await page.getByRole("heading", { name: "Audit Logs" }).waitFor();
  await page.waitForTimeout(220);
  await page.screenshot({
    path: resolve(".tools/stage-02.7/08-audit-logs-dark.png"),
  });
  await axe(page, "Audit Logs Dark");

  // Check metrics + a11y + no runtime pageerrors
  const maxInp = measuredInteractions.length
    ? Math.max(...measuredInteractions)
    : 0;
  const failingAxe = accessibility.filter((entry) => entry.issues.length > 0);
  await writeFile(
    resolve(".tools/stage-02.7/report.json"),
    JSON.stringify(
      {
        perf: {
          lcpMs: initialLcpMs,
          maxInteractionMs: Math.round(maxInp),
          samples: measuredInteractions.length,
        },
        consoleErrors,
        accessibility,
      },
      null,
      2,
    ),
  );
  assert.equal(
    consoleErrors.length,
    0,
    "Unexpected runtime page errors: " + consoleErrors.join("; "),
  );
  assert.equal(
    failingAxe.length,
    0,
    "WCAG 2.2 AA violations found: " + JSON.stringify(failingAxe, null, 2),
  );
  console.log(
    JSON.stringify({
      ok: true,
      lcpMs: initialLcpMs,
      maxInteractionMs: Math.round(maxInp),
      samples: measuredInteractions.length,
      accessibilityChecked: accessibility.length,
    }),
  );
} finally {
  if (browser) await browser.close();
  await fixture.close();
}
