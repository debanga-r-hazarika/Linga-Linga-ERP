import { createRequire } from "node:module";
import assert from "node:assert/strict";
import AxeBuilder from "@axe-core/playwright";
import { chromium } from "playwright";
import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import {
  accessTest,
  requestHarness,
  serveWeb,
} from "./access-test-environment.mjs";

const Excel = createRequire(resolve("apps/api/package.json"))("exceljs");
const fixture = await accessTest(4198);
let browser;
const accessibility = [];
async function axe(page, name) {
  const { violations } = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"])
    .analyze();
  accessibility.push({
    name,
    issues: violations.map(({ id, nodes }) => ({
      id,
      nodes: nodes.map(({ target }) => target),
    })),
  });
}
try {
  await mkdir(".tools/stage-02.6", { recursive: true });
  await serveWeb(fixture.server);
  await fixture.app.listen(4198, "127.0.0.1");
  const { login, request } = requestHarness(fixture);
  const admin = await login("admin");
  const create = (payload) =>
    request("POST", "/api/iam/configuration/organization", admin, payload);
  const root = await create({
    name: "University",
    code: "UNI",
    shortName: "University",
    unitType: "institution",
    description: "",
    applicableCategories: [
      "staff",
      "faculty",
      "executive",
      "student",
      "parent",
    ],
  });
  if (root.statusCode !== 201) throw new Error(root.body);
  const school = await create({
    name: "School of Computer Applications",
    code: "SCA",
    shortName: "Computing",
    unitType: "school",
    parentId: root.json().id,
    description: "",
    applicableCategories: ["staff", "faculty", "student"],
  });
  if (school.statusCode !== 201) throw new Error(school.body);
  browser = await chromium.launch({ channel: "msedge", headless: true });
  const context = await browser.newContext({
    viewport: { width: 1440, height: 950 },
  });
  await context.addInitScript(() => {
    window.stage26Perf = { lcp: 0, interaction: [] };
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries())
        window.stage26Perf.lcp = entry.startTime;
    }).observe({ type: "largest-contentful-paint", buffered: true });
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries())
        if (entry.interactionId)
          window.stage26Perf.interaction.push(entry.duration);
    }).observe({ type: "event", buffered: true, durationThreshold: 16 });
  });
  const page = await context.newPage();
  await page.goto(fixture.origin + "/login");
  await page.getByLabel("Username", { exact: true }).fill("admin");
  await page
    .getByLabel("Password", { exact: true })
    .fill(fixture.passwords.get("admin"));
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await page
    .getByRole("heading", { name: "My Workspace", exact: true })
    .waitFor();
  await page.goto(fixture.origin + "/iam/configuration");
  await page
    .getByRole("heading", { name: "Organizational Structure" })
    .waitFor();
  await page
    .getByText("School of Computer Applications", { exact: true })
    .first()
    .waitFor();
  await page.screenshot({
    path: resolve(".tools/stage-02.6/configuration-desktop.png"),
  });
  await axe(page, "Configuration");
  await page.getByRole("button", { name: "Create Unit" }).click();
  await page
    .getByRole("heading", { name: "Create organizational unit" })
    .waitFor();
  await page.screenshot({
    path: resolve(".tools/stage-02.6/configuration-create.png"),
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.screenshot({
    path: resolve(".tools/stage-02.6/configuration-mobile.png"),
  });
  await page.setViewportSize({ width: 1440, height: 950 });
  await page.keyboard.press("Escape");
  await page
    .getByRole("dialog", { name: "Create organizational unit" })
    .waitFor({ state: "hidden" });
  await page.getByRole("button", { name: "Table view" }).click();
  const unitRow = page
    .getByRole("row")
    .filter({ hasText: "School of Computer Applications" });
  await unitRow.getByRole("button", { name: "Edit", exact: true }).click();
  await page
    .getByRole("heading", { name: "Edit organizational unit" })
    .waitFor();
  await page.screenshot({
    path: resolve(".tools/stage-02.6/organization-edit.png"),
  });
  await page.goto(fixture.origin + "/iam/configuration");
  await page.getByRole("button", { name: "Inspect Student sequences" }).click();
  await page
    .getByRole("heading", { name: "Student sequence partitions" })
    .waitFor();
  await page.getByRole("button", { name: "Close inspection" }).click();
  const idRules = page
    .getByRole("heading", { name: "University ID conventions" })
    .locator("..");
  await idRules
    .getByRole("row")
    .filter({ hasText: "Student" })
    .getByRole("button", { name: "Edit" })
    .click();
  await page
    .getByRole("heading", { name: "Edit Student convention" })
    .waitFor();
  await page.screenshot({
    path: resolve(".tools/stage-02.6/university-id-designer.png"),
  });
  await page.goto(fixture.origin + "/iam/configuration");
  await page.getByRole("button", { name: "Create attribute" }).click();
  await page.getByRole("dialog", { name: "Create custom attribute" }).waitFor();
  await page.screenshot({
    path: resolve(".tools/stage-02.6/custom-attribute-configuration.png"),
  });
  await page.keyboard.press("Escape");
  for (const category of [
    "student",
    "staff",
    "faculty",
    "executive",
    "parent",
  ]) {
    await page.goto(
      fixture.origin + "/iam/users/" + fixture.ids.get(category + ".demo"),
    );
    await page
      .getByRole("button", { name: "Institutional information" })
      .click();
    await page
      .getByRole("heading", { name: "Institutional information" })
      .waitFor();
    await page.screenshot({
      path: resolve(".tools/stage-02.6/directory-" + category + "-details.png"),
    });
  }
  await page.goto(fixture.origin + "/iam/users/new");
  await page
    .getByRole("heading", { name: "Create User", exact: true })
    .waitFor();
  await page.getByLabel("Identity category").selectOption("parent");
  await page.getByText(/University ID format:/u).waitFor();
  await page.getByLabel("Full name").fill("Generated Parent");
  await page
    .getByLabel("Username", { exact: true })
    .fill("generated.browser.parent");
  await page
    .getByLabel("Temporary password", { exact: true })
    .fill("temporary-password-123");
  await page
    .getByLabel("Confirm temporary password", { exact: true })
    .fill("temporary-password-123");
  await page.getByText("Personal information", { exact: true }).click();
  await page.getByLabel("Preferred name").fill("First record");
  await page
    .getByRole("button", { name: "Review onboarding", exact: true })
    .click();
  const review = page.getByRole("dialog", { name: "Review onboarding" });
  await review.getByText("First record", { exact: true }).waitFor();
  await page.screenshot({
    path: resolve(".tools/stage-02.6/onboarding-review.png"),
  });
  await axe(page, "Onboarding review");
  await page.getByRole("button", { name: "Create User", exact: true }).click();
  await page.getByText("PRNT/000001", { exact: false }).first().waitFor();
  await page.screenshot({
    path: resolve(".tools/stage-02.6/generated-parent.png"),
  });
  await page
    .getByRole("button", { name: "Personal information", exact: true })
    .click();
  await page.getByRole("button", { name: "Edit personal information" }).click();
  await page.getByLabel("Preferred name").fill("Reviewed name");
  await page.getByRole("button", { name: "Review changes" }).click();
  await page.getByText("Reviewed name", { exact: true }).waitFor();
  await page.screenshot({
    path: resolve(".tools/stage-02.6/directory-profile-review.png"),
  });
  await page.getByRole("button", { name: "Save changes" }).click();
  await page.getByText("Personal information updated.").waitFor();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.screenshot({
    path: resolve(".tools/stage-02.6/directory-profile-mobile.png"),
  });
  await axe(page, "Directory identity on mobile");
  for (const width of [320, 390, 768, 1024, 1440]) {
    await page.setViewportSize({ width, height: 950 });
    assert.ok(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
      "Directory detail reflow at " + width,
    );
  }
  await page.goto(fixture.origin + "/iam/users?category=parent");
  await page.getByRole("button", { name: "Advanced filters" }).click();
  await page.getByLabel("Original enrollment or joining year").fill("2026");
  await page.getByText("Views and columns", { exact: true }).click();
  await page.getByLabel("View name").fill("Review cohort");
  await page.getByRole("button", { name: "Save current view" }).click();
  await page
    .getByText("Review cohort", { exact: true })
    .waitFor({ state: "attached" });
  await page.screenshot({
    path: resolve(".tools/stage-02.6/directory-filters-views.png"),
  });
  await axe(page, "Directory filters and saved views");
  await page.screenshot({
    path: resolve(".tools/stage-02.6/directory-landing.png"),
  });
  await page.goto(fixture.origin + "/iam/bulk");
  await page
    .getByRole("heading", { name: "Bulk Management", exact: true })
    .waitFor();
  await page.screenshot({
    path: resolve(".tools/stage-02.6/bulk-management-landing.png"),
  });
  await page
    .getByRole("button", { name: /start operation|new operation/i })
    .click();
  await page
    .getByLabel("Identity category", { exact: true })
    .selectOption("parent");
  await page.getByLabel("Input source").selectOption("grid");
  await page.getByRole("button", { name: "Add row" }).click();
  await page.getByLabel("Full Name, row 1").fill("Browser Test Parent");
  await page.getByLabel("Row Reference, row 1").fill("browser-grid-test");
  await page
    .getByLabel("Temporary Password, row 1")
    .fill("browser-grid-password");
  await page.screenshot({
    path: resolve(".tools/stage-02.6/bulk-editable-grid.png"),
  });
  await axe(page, "Bulk editable grid");
  await page
    .getByRole("button", { name: "Review Records", exact: true })
    .click();
  await page.screenshot({ path: resolve(".tools/stage-02.6/bulk-review.png") });
  await page.getByRole("button", { name: "Cancel batch", exact: true }).click();
  await page.getByRole("button", { name: "Confirm cancellation" }).click();
  await page.getByRole("heading", { name: "Canceled", exact: true }).waitFor();
  const canceledUrl = page.url();
  await page.goto(fixture.origin + "/iam/bulk");
  await page
    .getByRole("button", { name: "Start New Operation", exact: true })
    .click();
  const builder = page.getByRole("dialog", { name: "Start New Operation" });
  await builder.getByLabel("Operation", { exact: true }).selectOption("update");
  await builder.getByLabel("Input source").selectOption("mapped");
  const inputBook = new Excel.Workbook();
  const foreign = inputBook.addWorksheet("Incoming");
  foreign.addRow(["Full Name", "Institutional ID"]);
  foreign.addRow(["Sample Parent", "PRNT/000001"]);
  await builder.locator('input[type="file"]').setInputFiles({
    name: "mapped-input.xlsx",
    mimeType:
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    buffer: Buffer.from(await inputBook.xlsx.writeBuffer()),
  });
  await builder
    .getByRole("button", { name: "Inspect workbook columns" })
    .click();
  await builder.getByLabel("Source worksheet").waitFor();
  await page.screenshot({
    path: resolve(".tools/stage-02.6/bulk-column-mapping.png"),
  });
  await axe(page, "Excel column mapping");
  await builder.getByLabel("Input source").selectOption("workbook");
  await builder
    .getByLabel("Include per-row affiliation and access overrides")
    .check();
  await page.screenshot({
    path: resolve(".tools/stage-02.6/bulk-combined-operation.png"),
  });
  await page.keyboard.press("Escape");
  await page.goto(canceledUrl);
  await page.getByRole("heading", { name: "Canceled", exact: true }).waitFor();
  await page.evaluate(() =>
    localStorage.setItem("great-erp.appearance", "dark"),
  );
  await page.reload();
  await page.getByRole("heading", { name: "Canceled", exact: true }).waitFor();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.screenshot({
    path: resolve(".tools/stage-02.6/bulk-monitor-dark-mobile.png"),
  });
  await axe(page, "Bulk monitor dark mobile");
  await page.setViewportSize({ width: 1440, height: 950 });

  await fixture.query(`
    insert into iam_person (id) values ('browser26-load-person');
    insert into auth_user (id,name,email,username)
      select 'stage26-browser-'||n,'Stage Load Student '||n,'stage26-browser-'||n||'@identity.invalid','stage26-browser-'||n
      from generate_series(1,12000) n;
    insert into institutional_identity (id,user_id,person_id,institutional_reference,display_name,category,revision,original_year)
      select id,id,'browser26-load-person','BROWSER26-'||substring(id from 17),name,'student','fixture',2026
      from auth_user where username like 'stage26-browser-%';
    analyze institutional_identity;
    analyze auth_user;
  `);
  const cold = [];
  const search = [];
  const events = [];
  for (let iteration = 0; iteration < 5; iteration++) {
    await page.goto(fixture.origin + "/iam/users?category=student");
    await page
      .getByRole("heading", { name: "Central Directory", exact: true })
      .waitFor();
    await page.waitForFunction(() => window.stage26Perf.lcp > 0);
    cold.push(await page.evaluate(() => window.stage26Perf.lcp));
    const start = performance.now();
    await page.getByLabel("Search users").fill("stage26-browser-12000");
    await page
      .getByRole("link", { name: "Stage Load Student 12000", exact: true })
      .waitFor();
    search.push(performance.now() - start);
    events.push(...(await page.evaluate(() => window.stage26Perf.interaction)));
  }
  await page.screenshot({
    path: resolve(".tools/stage-02.6/directory-dark-scale-search.png"),
  });
  console.log(
    JSON.stringify({
      directoryColdDocumentLcpMs: cold,
      browserSearchMs: search,
      interactionSamplesMs: events,
    }),
  );
  console.log(JSON.stringify(accessibility));
  assert.equal(
    accessibility.reduce((total, result) => total + result.issues.length, 0),
    0,
  );
  console.log(
    "Configuration browser smoke passed with desktop and mobile screenshots.",
  );
} finally {
  await browser?.close();
  await fixture.close();
}
