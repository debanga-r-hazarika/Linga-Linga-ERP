import assert from "node:assert/strict";
import { mkdir, readFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { createRequire } from "node:module";
import { chromium } from "playwright";
import AxeBuilder from "@axe-core/playwright";
import { accessTest, serveWeb } from "./access-test-environment.mjs";
import { template } from "../apps/api/dist/iam/bulk-workbook.js";

const requireApi = createRequire(resolve("apps/api/package.json"));
const ExcelJS = requireApi("exceljs");
const fixture = await accessTest(4189);
const { app, server, origin, passwords, query } = fixture;
const artifacts = resolve(".tools/stage-02.4");
const screenshots = [];
const accessChecks = [];
const widths = [320, 390, 768, 1024, 1440];
const heading = (page, name) =>
  page.getByRole("heading", { name, exact: true });
const button = (page, name) => page.getByRole("button", { name, exact: true });
let browser;
let step = "initialization";
const metrics = {};

async function screen(page, name) {
  const path = resolve(artifacts, name + ".png");
  await page.screenshot({ path, animations: "disabled" });
  screenshots.push(path);
}

async function axe(page, name) {
  const report = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
    .analyze();
  assert.deepEqual(
    report.violations.map(({ id, nodes }) => ({
      id,
      nodes: nodes.map(({ target }) => target),
    })),
    [],
    name,
  );
  accessChecks.push(name);
}

async function reflow(page, name) {
  for (const width of widths) {
    await page.setViewportSize({ width, height: 950 });
    assert.equal(
      await page.evaluate(
        () => document.documentElement.scrollWidth > innerWidth + 1,
      ),
      false,
      name + " at " + width,
    );
  }
}

async function inputFile(rows, filename, templateBytes) {
  const book = new ExcelJS.Workbook();
  await book.xlsx.load(templateBytes ?? (await template("create", "student")));
  rows.forEach((row) =>
    book.getWorksheet("Input").addRow([...row, "BROWSER-PROG", "2026"]),
  );
  return {
    name: filename,
    mimeType:
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    buffer: Buffer.from(await book.xlsx.writeBuffer()),
  };
}

async function start(page, rows, filename, capture = false) {
  await button(page, "Start New Operation").click();
  const dialog = page.getByRole("dialog", { name: "Start New Operation" });
  await dialog
    .getByLabel("Identity category", { exact: true })
    .selectOption("student");
  if (capture) await screen(page, "02-operation-selection");
  const download = page.waitForEvent("download");
  await button(dialog, "Download Template").click();
  const workbook = await readFile(await (await download).path());
  const file = await inputFile(rows, filename, workbook);
  await dialog.locator('input[type="file"]').setInputFiles(file);
  if (capture) {
    await screen(page, "03-upload");
    await axe(page, "upload dialog");
  }
  await button(dialog, "Review Records").click();
  await heading(page, "Review Records").waitFor();
}

try {
  await mkdir(artifacts, { recursive: true });
  await query(
    `insert into iam_organizational_unit(name,code,short_name,unit_type,applicable_categories,created_by,updated_by)
    values ('Browser programme','BROWSER-PROG','Browser','programme',array['student']::identity_category[],$1,$1)`,
    [fixture.ids.get("admin")],
  );
  await serveWeb(server);
  await app.listen(4189, "127.0.0.1");
  browser = await chromium.launch({ channel: "msedge", headless: true });
  const context = await browser.newContext({
    viewport: { width: 1440, height: 950 },
    reducedMotion: "reduce",
  });
  const page = await context.newPage();
  await page.addInitScript(() => {
    window.bulkLab = { lcp: 0, events: [] };
    new PerformanceObserver((list) => {
      for (const item of list.getEntries()) window.bulkLab.lcp = item.startTime;
    }).observe({ type: "largest-contentful-paint", buffered: true });
    new PerformanceObserver((list) => {
      for (const item of list.getEntries()) {
        if (item.interactionId) window.bulkLab.events.push(item.duration);
      }
    }).observe({ type: "event", durationThreshold: 16 });
  });

  step = "sign in and workspace";
  await page.goto(origin + "/login");
  await page.getByLabel("Username", { exact: true }).fill("admin");
  await page
    .getByLabel("Password", { exact: true })
    .fill(passwords.get("admin"));
  await button(page, "Sign in").click();
  await heading(page, "My Workspace").waitFor();
  await page
    .getByRole("link", { name: "Bulk Management", exact: true })
    .click();
  await heading(page, "Bulk Management").waitFor();
  await page.getByText("New batches will appear here after review.").waitFor();
  await screen(page, "01-workspace");
  await axe(page, "workspace");
  await reflow(page, "workspace");
  await button(page, "Start New Operation").focus();
  await page.keyboard.press("Enter");
  await page.getByRole("dialog").waitFor();
  await page.keyboard.press("Escape");
  await page.getByRole("dialog").waitFor({ state: "hidden" });
  assert.equal(
    await button(page, "Start New Operation").evaluate(
      (node) => node === document.activeElement,
    ),
    true,
  );

  step = "workbook upload and partial success";
  await start(
    page,
    [
      ["Synthetic Bulk Learner", "000-browser-01", "", randomUUID()],
      ["Needs Correction", "000-browser-02", "", ""],
    ],
    "synthetic-partial.xlsx",
    true,
  );
  await page
    .getByText("Supply an individual temporary password with 8–256 characters.")
    .waitFor();
  await screen(page, "04-validation");
  await axe(page, "validation");
  await page.getByLabel("Record status").selectOption("invalid");
  await page.getByRole("cell", { name: "Fix errors" }).waitFor();
  await screen(page, "05-validation-errors");
  await button(page, "Start Processing").click();
  const confirm = page.getByRole("dialog", { name: "Confirm Create Users" });
  assert.equal(await button(confirm, "Start Processing").isDisabled(), true);
  await confirm.getByRole("radio", { name: /Process valid records/ }).check();
  await screen(page, "06-confirmation");
  await axe(page, "confirmation");
  await button(confirm, "Start Processing").click();
  await heading(page, "Completed with errors").waitFor();
  await screen(page, "08-completed-with-errors");
  await page.reload();
  await heading(page, "Completed with errors").waitFor();
  const errors = page.waitForEvent("download");
  await button(page, "Download Error Report").click();
  assert.equal((await errors).suggestedFilename(), "iam-record-errors.xlsx");

  step = "persisted progress and batch history";
  await page
    .getByRole("link", { name: "Bulk Management", exact: true })
    .last()
    .click();
  await start(
    page,
    Array.from({ length: 12 }, (_, i) => [
      "Browser Learner " + i,
      "000-browser-ok-" + i,
      "",
      randomUUID(),
    ]),
    "synthetic-complete.xlsx",
  );
  await query(`create function slow_bulk_browser() returns trigger language plpgsql as $$begin
    if new.operation = 'iam.account.create' then perform pg_sleep(0.15); end if; return new; end$$;
    create trigger slow_bulk_browser before insert on iam_history for each row execute function slow_bulk_browser()`);
  await button(page, "Start Processing").click();
  await button(page.getByRole("dialog"), "Start Processing").click();
  await page.getByRole("progressbar").waitFor();
  await screen(page, "07-processing");
  await heading(page, "Completed").waitFor();
  await screen(page, "09-completed");
  await page
    .getByRole("link", { name: "Bulk Management", exact: true })
    .last()
    .click();
  await page
    .getByRole("row")
    .filter({ hasText: "synthetic-complete.xlsx" })
    .waitFor();
  await screen(page, "10-history");

  step = "directory bulk actions and export";
  await query(`insert into auth_user(id,name,email,username)
    select 'browser-page-'||n,'Browser Page '||n,n||'@browser.invalid','browser-page-'||n from generate_series(1,32) n;
    insert into iam_person(id) select 'browser-page-'||n from generate_series(1,32) n;
    insert into institutional_identity(id,user_id,person_id,institutional_reference,display_name,category,revision,must_change_password)
    select 'browser-page-'||n,'browser-page-'||n,'browser-page-'||n,'BROWSER-PAGE-'||n,'Browser Page '||n,'student','fixture',false
    from generate_series(1,32) n`);
  await page
    .getByRole("link", { name: "Central Directory", exact: true })
    .click();
  await heading(page, "Central Directory").waitFor();
  await page.getByRole("searchbox").fill("Browser Page");
  await page.getByText("32 users", { exact: true }).waitFor();
  await page
    .getByRole("checkbox", { name: "Select all users on this page" })
    .check();
  await page.getByText("25 selected across pages · 25 on this page").waitFor();
  await button(page, "Next page").click();
  await page.getByText("25 selected across pages · 0 on this page").waitFor();
  await page
    .getByRole("checkbox", { name: "Select all users on this page" })
    .check();
  await page.getByText("32 selected across pages · 7 on this page").waitFor();
  await button(page, "Select all 32 matching users").click();
  await page.getByText("All matching users selected").waitFor();
  await page.getByRole("searchbox").fill("Synthetic Bulk Learner");
  await page
    .getByRole("checkbox", { name: "Select Synthetic Bulk Learner" })
    .check();
  await button(page, "Bulk Actions").click();
  const directory = page.getByRole("dialog", { name: "Start New Operation" });
  await directory
    .getByLabel("Operation", { exact: true })
    .selectOption("suspend");
  await screen(page, "11-directory-bulk-action");
  await button(directory, "Review Records").click();
  await heading(page, "Review Records").waitFor();
  await button(page, "Start Processing").click();
  await button(page.getByRole("dialog"), "Start Processing").click();
  await heading(page, "Completed").waitFor();
  await page
    .getByRole("link", { name: "Central Directory", exact: true })
    .click();
  await button(page, "Export Users").click();
  const exportDialog = page.getByRole("dialog", { name: "Export Users" });
  await screen(page, "12-export");
  await axe(page, "directory export");
  const exportFile = page.waitForEvent("download");
  await button(exportDialog, "Download Excel").click();
  assert.equal(
    (await exportFile).suggestedFilename(),
    "iam-user-directory.xlsx",
  );

  step = "dark theme and mobile";
  await page
    .getByRole("link", { name: "Bulk Management", exact: true })
    .click();
  await heading(page, "Recent batches").waitFor();
  await page.evaluate(() => {
    document.documentElement.classList.add("dark");
  });
  await screen(page, "13-dark");
  await axe(page, "dark workspace");
  await reflow(page, "history");
  await page.setViewportSize({ width: 390, height: 844 });
  await screen(page, "14-mobile");
  await axe(page, "mobile history");
  await page.setViewportSize({ width: 1440, height: 950 });
  const warm = [];
  for (let index = 0; index < 5; index++) {
    await page
      .getByRole("link", { name: "Central Directory", exact: true })
      .click();
    await heading(page, "Central Directory").waitFor();
    const begin = performance.now();
    await page
      .getByRole("link", { name: "Bulk Management", exact: true })
      .click();
    await page
      .getByRole("row")
      .filter({ hasText: "synthetic-complete.xlsx" })
      .waitFor();
    warm.push(performance.now() - begin);
  }
  metrics.warmNavigationMs = warm;
  metrics.interactionEventMs = await page.evaluate(() => window.bulkLab.events);
  const cold = [];
  for (let index = 0; index < 5; index++) {
    await page.reload();
    await page
      .getByRole("row")
      .filter({ hasText: "synthetic-complete.xlsx" })
      .waitFor();
    await page.waitForTimeout(120);
    cold.push(await page.evaluate(() => window.bulkLab.lcp));
  }
  metrics.coldRouteLcpMs = cold;
  console.log(
    JSON.stringify({ screenshots, accessChecks, widths, metrics }, null, 2),
  );
} catch (error) {
  console.error("Stage 02.4 browser step:", step);
  throw error;
} finally {
  await browser?.close();
  await fixture.close();
}
