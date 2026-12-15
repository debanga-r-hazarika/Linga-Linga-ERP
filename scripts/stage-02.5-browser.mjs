import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { chromium } from "playwright";
import AxeBuilder from "@axe-core/playwright";
import {
  accessTest,
  requestHarness,
  serveWeb,
  testPermissions,
} from "./access-test-environment.mjs";
import { template } from "../apps/api/dist/iam/bulk-workbook.js";

const ExcelJS = createRequire(resolve("apps/api/package.json"))("exceljs");
const fixture = await accessTest(4196);
const { app, origin, server, passwords, query, ids } = fixture;
const { request, login } = requestHarness(fixture);
const output = resolve(".tools/stage-02.5");
const heading = (page, name) =>
  page.getByRole("heading", { name, exact: true });
const button = (page, name) => page.getByRole("button", { name, exact: true });
const nav = (page, name) =>
  page
    .getByRole("navigation", { name: "Main navigation" })
    .getByRole("link", { name, exact: true });
const screenshot = (page, name) =>
  page.screenshot({
    path: resolve(output, name + ".png"),
    animations: "disabled",
  });
const accessibility = [];
const api = (method, path, cookie, body) =>
  request(method, "/api/iam/" + path, cookie, body);
let browser;
let step = "setup";

function checked(response, status) {
  assert.equal(response.statusCode, status, response.body.slice(0, 250));
  return response.json();
}
async function axe(page, name) {
  const result = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"])
    .analyze();
  assert.deepEqual(
    result.violations.map(({ id, nodes }) => ({
      id,
      nodes: nodes.map(({ target }) => target),
    })),
    [],
    name,
  );
  accessibility.push(name);
}
async function widths(page) {
  for (const width of [320, 390, 768, 1024, 1440, 1728]) {
    await page.setViewportSize({ width, height: 950 });
    assert.equal(
      await page.evaluate(
        () => document.documentElement.scrollWidth > innerWidth + 1,
      ),
      false,
      "horizontal reflow at " + width,
    );
  }
  await page.setViewportSize({ width: 1440, height: 950 });
}

try {
  await mkdir(output, { recursive: true });
  await query(
    `insert into iam_organizational_unit(name,code,short_name,unit_type,applicable_categories,created_by,updated_by)
    values ('Review programme','REV-PROG','Review','programme',array['student']::identity_category[],$1,$1)`,
    [ids.get("admin")],
  );
  await serveWeb(server);
  await app.listen(4196, "127.0.0.1");
  const admin = await login("admin");
  const draft = {
    name: "Attendance Operations",
    description: "Programme access for the attendance team.",
    categories: ["staff"],
    permissions: [testPermissions.attendance],
    disabled: false,
    analystAssignable: false,
  };
  const profile = checked(
    await api("POST", "access/profiles", admin, draft),
    201,
  ).id;
  const backup = checked(
    await api("POST", "access/profiles", admin, {
      ...draft,
      name: "Attendance Backup",
    }),
    201,
  ).id;
  for (const profileId of [profile, backup])
    checked(
      await api("POST", "access/assignments", admin, {
        userId: "access-holder",
        profileId,
        scope: { type: "resource", scopeType: "programme", resourceId: "bca" },
      }),
      201,
    );
  const exam = checked(
    await api("POST", "access/profiles", admin, {
      ...draft,
      name: "Examination Review",
      permissions: [testPermissions.exam],
    }),
    201,
  ).id;
  checked(
    await api("POST", "access/assignments", admin, {
      userId: "access-holder",
      profileId: exam,
      scope: { type: "resource", scopeType: "programme", resourceId: "mca" },
    }),
    201,
  );
  await query(`insert into iam_person(id) select 'stage25-browser-' || n from generate_series(1, 10000) n;
    insert into auth_user(id,name,email,username)
      select 'stage25-browser-' || n, 'Student Account ' || n, 'stage25-browser-' || n || '@identity.invalid', 'stage25-browser-' || n
      from generate_series(1, 10000) n;
    insert into institutional_identity(id,user_id,person_id,institutional_reference,display_name,category,revision,must_change_password)
      select 'stage25-browser-' || n, 'stage25-browser-' || n, 'stage25-browser-' || n, 'Browser-' || n, 'Student Account ' || n, 'student', 'fixture', false
      from generate_series(1, 10000) n;
    update institutional_identity set state='suspended' where user_id='stage25-browser-1';
    update institutional_identity set state='deactivated' where user_id='stage25-browser-2';
    update institutional_identity set must_change_password=true where user_id='stage25-browser-3';
    analyze institutional_identity;`);

  browser = await chromium.launch({ channel: "msedge", headless: true });
  const context = await browser.newContext({
    viewport: { width: 1440, height: 950 },
    reducedMotion: "reduce",
  });
  const page = await context.newPage();
  page.setDefaultTimeout(9000);
  function observePerformance() {
    window.stage25 = { lcp: 0, events: [] };
    new PerformanceObserver((report) => {
      for (const entry of report.getEntries())
        window.stage25.lcp = entry.startTime;
    }).observe({ type: "largest-contentful-paint", buffered: true });
    new PerformanceObserver((report) => {
      for (const entry of report.getEntries())
        if (entry.interactionId) window.stage25.events.push(entry.duration);
    }).observe({ type: "event", durationThreshold: 16 });
  }
  await page.addInitScript(observePerformance);
  await page.goto(origin + "/login");
  await page.getByLabel("Username", { exact: true }).fill("admin");
  await page
    .getByLabel("Password", { exact: true })
    .fill(passwords.get("admin"));
  await button(page, "Sign in").click();
  await heading(page, "My Workspace").waitFor();

  step = "Overview navigation and responsive accessibility";
  await page.goto(origin + "/iam");
  await page.getByText("Visible accounts", { exact: true }).waitFor();
  await screenshot(page, "01-overview");
  await axe(page, "overview");
  await widths(page);
  for (const name of [
    "Overview",
    "Central Directory",
    "Bulk Management",
    "Access Profiles",
    "Access Assignments",
    "User Access",
    "Audit Logs",
  ])
    assert.equal(await nav(page, name).count(), 1);

  step = "account search, summaries and scoped permissions";
  await nav(page, "User Access").click();
  await page.getByRole("table", { name: "Accounts", exact: true }).waitFor();
  const searchStarted = performance.now();
  await page
    .getByLabel("Name, username or institutional ID", { exact: true })
    .fill("access-holder");
  const user = page.getByRole("link", { name: "Ananya Rao", exact: true });
  await page.getByText("1 account", { exact: true }).waitFor();
  const searchMs = [performance.now() - searchStarted];
  const accountSearch = page.getByLabel("Name, username or institutional ID", {
    exact: true,
  });
  for (let sample = 0; sample < 4; sample++) {
    await accountSearch.fill("");
    await page.getByText("10,011 accounts", { exact: true }).waitFor();
    const from = performance.now();
    await accountSearch.fill("access-holder");
    await page.getByText("1 account", { exact: true }).waitFor();
    searchMs.push(performance.now() - from);
  }
  await user.click();
  await heading(page, "Visible effective access").waitFor();
  await screenshot(page, "02-access-summary");
  await axe(page, "access summary");
  await page.getByRole("link", { name: "Permissions", exact: true }).click();
  const permissions = page.getByRole("table", {
    name: "Permissions by module and scope",
  });
  assert.match(await permissions.innerText(), /Fixture Attendance[\s\S]*bca/);
  assert.match(await permissions.innerText(), /Fixture Examination[\s\S]*mca/);
  assert.equal(
    await permissions
      .getByRole("row")
      .filter({ hasText: "Fixture Attendance" })
      .filter({ hasText: "mca" })
      .count(),
    0,
  );
  await permissions.getByText("2 sources", { exact: true }).click();
  await screenshot(page, "03-permissions");
  await axe(page, "effective permissions");
  const filterStarted = performance.now();
  await page
    .getByLabel("Module", { exact: true })
    .selectOption("fixture-attendance");
  await permissions
    .getByRole("row")
    .filter({ hasText: "mca" })
    .waitFor({ state: "hidden" });
  const filterMs = [performance.now() - filterStarted];
  for (let sample = 0; sample < 4; sample++) {
    await page.getByLabel("Module", { exact: true }).selectOption("");
    await permissions
      .getByText("Fixture Examination", { exact: true })
      .waitFor();
    const from = performance.now();
    await page
      .getByLabel("Module", { exact: true })
      .selectOption("fixture-attendance");
    await permissions
      .getByText("Fixture Examination", { exact: true })
      .waitFor({ state: "hidden" });
    filterMs.push(performance.now() - from);
  }

  step = "relationship expansion, keyboard and responsive modes";
  await page
    .getByRole("link", { name: "Access Relationships", exact: true })
    .click();
  const source = page
    .locator(".iam-tree summary")
    .filter({ hasText: "Attendance Operations" });
  await source.focus();
  const relationshipStarted = performance.now();
  await page.keyboard.press("Enter");
  const sourceDetails = source.locator("..");
  assert.equal(await sourceDetails.evaluate((node) => node.open), true);
  const expansionMs = [performance.now() - relationshipStarted];
  for (let sample = 0; sample < 4; sample++) {
    await source.press("Enter");
    assert.equal(await sourceDetails.evaluate((node) => node.open), false);
    const from = performance.now();
    await source.press("Enter");
    assert.equal(await sourceDetails.evaluate((node) => node.open), true);
    expansionMs.push(performance.now() - from);
  }
  await screenshot(page, "04-relationships");
  await axe(page, "relationship tree");
  await widths(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await screenshot(page, "05-mobile-relationships");
  await page.setViewportSize({ width: 768, height: 950 });
  await screenshot(page, "06-tablet-relationships");
  await page.setViewportSize({ width: 1440, height: 950 });
  await page
    .getByRole("link", { name: "User Access", exact: true })
    .last()
    .click();
  assert.equal(
    await page
      .getByLabel("Name, username or institutional ID", { exact: true })
      .inputValue(),
    "access-holder",
  );
  await button(page, "By profile or permission").click();
  await page
    .getByLabel("Registered permission")
    .selectOption(testPermissions.attendance);
  await page
    .getByRole("table", { name: "Accounts", exact: true })
    .getByText(/Attendance Operations/)
    .waitFor();
  await screenshot(page, "07-permission-recipients");

  step = "activity listing, details, dark appearance";
  await nav(page, "Audit Logs").click();
  const activity = page.getByRole("table", { name: "Audit logs" });
  await activity.waitFor();
  await screenshot(page, "08-activity");
  await axe(page, "activity listing");
  await widths(page);
  await activity
    .getByRole("link", { name: "Access assigned", exact: true })
    .first()
    .click();
  await heading(page, "Event details").waitFor();
  await screenshot(page, "09-activity-detail");
  await axe(page, "activity detail");
  await page.evaluate(() =>
    localStorage.setItem("great-erp.appearance", "dark"),
  );
  await page.reload();
  await heading(page, "Event details").waitFor();
  await screenshot(page, "10-dark-activity-detail");
  await axe(page, "dark activity detail");
  await page.evaluate(() =>
    localStorage.setItem("great-erp.appearance", "light"),
  );
  await page.goto(origin + "/iam/users");
  await page.getByRole("table", { name: "Institutional users" }).waitFor();
  await screenshot(page, "11-user-management");
  await page.goto(origin + "/iam/users/access-holder");
  await page.getByRole("link", { name: "Inspect Effective Access" }).waitFor();
  await screenshot(page, "12-user-details");
  await page.goto(origin + "/iam/profiles");
  await page
    .getByRole("link", { name: "Attendance Operations", exact: true })
    .waitFor();
  await screenshot(page, "13-profiles");
  await page.goto(origin + "/iam/assignments?user=access-holder");
  await page.getByText("Assigned Access Profiles", { exact: true }).waitFor();
  await screenshot(page, "14-assignments");

  step = "bulk shared-password warning and deletion evidence";
  const samePassword = randomUUID();
  async function reviewWorkbook(name, count) {
    await button(page, "Start New Operation").click();
    const dialog = page.getByRole("dialog", { name: "Start New Operation" });
    await dialog
      .getByLabel("Identity category", { exact: true })
      .selectOption("student");
    const book = new ExcelJS.Workbook();
    await book.xlsx.load(await template("create", "student"));
    for (let i = 0; i < count; i++)
      book
        .getWorksheet("Input")
        .addRow([
          "New learner " + i,
          name + "-" + i,
          "",
          samePassword,
          "REV-PROG",
          "2026",
        ]);
    await dialog.locator('input[type="file"]').setInputFiles({
      name: name + ".xlsx",
      mimeType:
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      buffer: Buffer.from(await book.xlsx.writeBuffer()),
    });
    await button(dialog, "Review Records").click();
    await heading(page, "Review Records").waitFor();
    return new URL(page.url()).pathname.split("/").at(-1);
  }
  await nav(page, "Bulk Management").click();
  await button(page, "Start New Operation").waitFor();
  await screenshot(page, "15-bulk-operations");
  const completed = await reviewWorkbook("shared-check", 2);
  await page
    .getByText(/The same temporary password is used for rows/)
    .waitFor();
  assert.equal(await page.getByText(samePassword, { exact: true }).count(), 0);
  await screenshot(page, "16-bulk-validation");
  await button(page, "Start Processing").click();
  const confirmation = page.getByRole("dialog");
  await confirmation.getByText(/share a temporary password/).waitFor();
  await screenshot(page, "17-shared-password-confirmation");
  const checkboxes = confirmation.getByRole("checkbox");
  for (const item of await checkboxes.all()) await item.check();
  await button(confirmation, "Start Processing").click();
  await heading(page, "Completed").waitFor();
  const completedEvidence = checked(
    await api("GET", "bulk/batches/" + completed, admin),
    200,
  );
  assert.equal(completedEvidence.succeeded, 2);

  await nav(page, "Bulk Management").click();
  const ready = await reviewWorkbook("ready-delete", 1);
  await nav(page, "Bulk Management").click();
  await page
    .getByRole("row")
    .filter({ has: page.locator('a[href="/iam/bulk/' + completed + '"]') })
    .waitFor();
  for (const id of [completed]) {
    const row = page
      .getByRole("row")
      .filter({ has: page.locator('a[href="/iam/bulk/' + id + '"]') });
    assert.equal(await row.getByRole("button", { name: /Delete/ }).count(), 0);
  }
  await page
    .getByRole("row")
    .filter({ has: page.locator('a[href="/iam/bulk/' + ready + '"]') })
    .getByRole("button", { name: "Delete Create Users batch" })
    .click();
  const deletion = page.getByRole("dialog", {
    name: "Delete incomplete batch?",
  });
  await screenshot(page, "18-deletion-confirmation");
  await button(deletion, "Delete batch").click();
  await deletion.waitFor({ state: "hidden" });
  checked(await api("GET", "bulk/batches/" + ready, admin), 404);
  const { items } = checked(
    await api("GET", "activity?operation=iam.bulk.deleted", admin),
    200,
  );
  assert.equal(
    checked(await api("GET", "activity/" + items[0].id, admin), 200).batchId,
    ready,
  );
  for (const [status, rowStatus] of [
    ["processing", "ready"],
    ["interrupted", "succeeded"],
    ["interrupted", "ready"],
  ]) {
    const {
      rows: [batch],
    } = await query(
      `insert into iam_batch(actor_id, operation, status, settings, source, expires_at, lease_until)
      values ($1,'reset',$2,'{"operation":"reset","category":"student"}','workbook',now() + interval '10 minutes',now() + interval '5 minutes') returning id`,
      [ids.get("admin"), status],
    );
    await query(
      "insert into iam_batch_row(batch_id, number, status) values ($1,2,$2)",
      [batch.id, rowStatus],
    );
    const allowed = status === "interrupted" && rowStatus === "ready";
    await page.reload();
    const row = page
      .getByRole("row")
      .filter({ has: page.locator('a[href="/iam/bulk/' + batch.id + '"]') });
    await row.waitFor();
    assert.equal(
      await row.getByRole("button", { name: /Delete/ }).count(),
      allowed ? 1 : 0,
    );
    if (allowed) {
      await row.getByRole("button", { name: /Delete/ }).click();
      await button(page.getByRole("dialog"), "Delete batch").click();
      await row.waitFor({ state: "hidden" });
    } else checked(await api("DELETE", "bulk/batches/" + batch.id, admin), 409);
  }

  step = "laboratory timings";
  await nav(page, "Overview").click();
  await page.getByText("Visible accounts", { exact: true }).waitFor();
  const cached = [];
  const coldLcp = [];
  for (let sample = 0; sample < 5; sample++) {
    const from = performance.now();
    await nav(page, "User Access").click();
    await page.getByRole("table", { name: "Accounts", exact: true }).waitFor();
    cached.push(performance.now() - from);
    await nav(page, "Overview").click();
    await page.getByText("Visible accounts", { exact: true }).waitFor();
  }
  const interactions = await page.evaluate(() => window.stage25.events);
  const storageState = await context.storageState();
  for (let sample = 0; sample < 5; sample++) {
    const cold = await browser.newContext({
      storageState,
      viewport: { width: 1440, height: 950 },
    });
    try {
      await cold.addInitScript(observePerformance);
      const initial = await cold.newPage();
      await initial.goto(origin + "/iam/overview");
      await initial.getByText("Visible accounts", { exact: true }).waitFor();
      await initial.waitForFunction(() => window.stage25.lcp > 0);
      coldLcp.push(await initial.evaluate(() => window.stage25.lcp));
    } finally {
      await cold.close();
    }
  }
  console.log(
    JSON.stringify({
      accessibility,
      searchMs,
      filterMs,
      expansionMs,
      cached,
      coldLcp,
      interactions,
    }),
  );
} catch (error) {
  console.error("Stage 02.5 browser failed during", step);
  throw error;
} finally {
  await browser?.close();
  await fixture.close();
}
