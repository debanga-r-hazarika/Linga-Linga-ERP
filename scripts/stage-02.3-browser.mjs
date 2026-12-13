import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import { chromium } from "playwright";
import AxeBuilder from "@axe-core/playwright";
import {
  accessTest,
  requestHarness,
  serveWeb,
  testPermissions,
} from "./access-test-environment.mjs";

const fixture = await accessTest(4187);
const { app, server, origin, passwords } = fixture;
const { login, api } = requestHarness(fixture);
const artifacts = resolve(".tools/stage-02.3");
const outputs = [];
const checks = [];
let browser;
let step = "initialization";
const profilePath = "/iam/profiles";
const assignmentPath = "/iam/assignments";
const widths = [320, 390, 768, 1024, 1440];
const data = {
  name: "Programme Reviewer",
  description: "Review scoped user information for the programme office.",
  categories: ["staff"],
  permissions: ["iam.directory.view"],
  analystAssignable: false,
  disabled: false,
};
const getHeading = (page, name) =>
  page.getByRole("heading", { name, exact: true });
const button = (page, name) => page.getByRole("button", { name, exact: true });
const nav = (page, name) =>
  page
    .getByRole("navigation", { name: "Main navigation" })
    .getByRole("link", { name, exact: true });
const select = (page, label) => page.getByRole("combobox", { name: label });
const capture = async (page, name) => {
  const path = resolve(artifacts, name + ".png");
  await page.screenshot({ path, animations: "disabled" });
  outputs.push(path);
};
async function axe(page, label) {
  const report = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
    .analyze();
  assert.deepEqual(
    report.violations.map((item) => ({
      id: item.id,
      targets: item.nodes.map((node) => node.target),
    })),
    [],
    label,
  );
  checks.push(label + " axe");
}
async function responsive(page, label) {
  for (const width of widths) {
    await page.setViewportSize({ width, height: 950 });
    assert.equal(
      await page.evaluate(
        () => document.documentElement.scrollWidth > innerWidth + 1,
      ),
      false,
      label + " overflow at " + width,
    );
  }
  checks.push(label + " reflow " + widths.join("/"));
}
async function signIn(page, username) {
  await page.goto(origin + "/login");
  await page.getByLabel("Username", { exact: true }).fill(username);
  await page
    .getByLabel("Password", { exact: true })
    .fill(passwords.get(username));
  await button(page, "Sign in").click();
  await getHeading(page, "My Workspace").waitFor();
}
const stats = (values) => {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const value = (p) =>
    Number(sorted[Math.ceil(sorted.length * p) - 1].toFixed(2));
  return {
    n: values.length,
    median: value(0.5),
    p95: value(0.95),
    max: value(1),
  };
};
const localDateTime = (date) =>
  new Date(date.getTime() - date.getTimezoneOffset() * 60000)
    .toISOString()
    .slice(0, 16);

async function pick(scope, name) {
  await scope.getByRole("searchbox", { name: "Find a user" }).fill(name);
  await scope.getByRole("button", { name: new RegExp(name) }).click();
}
async function chooseProfile(dialog, label) {
  await select(dialog, /Access profile/i).selectOption({ label });
}

try {
  await mkdir(artifacts, { recursive: true });
  await serveWeb(server);
  await app.listen(4187, "127.0.0.1");
  const admin = await login("admin");
  const seed = await api("POST", "/profiles", admin, {
    ...data,
    name: "Fixture Attendance Reviewer",
    permissions: [testPermissions.attendance],
  });
  assert.equal(seed.statusCode, 201);
  const source = await api("POST", "/assignments", admin, {
    userId: "access-holder",
    profileId: seed.json().id,
    scope: { type: "resource", scopeType: "programme", resourceId: "bca" },
  });
  assert.equal(source.statusCode, 201);
  browser = await chromium.launch({ channel: "msedge", headless: true });
  const context = await browser.newContext({
    viewport: { width: 1440, height: 950 },
    reducedMotion: "reduce",
  });
  context.setDefaultTimeout(8500);
  await context.addInitScript(() => {
    window.accessLcp = 0;
    window.accessEvents = [];
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) window.accessLcp = entry.startTime;
    }).observe({ type: "largest-contentful-paint", buffered: true });
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries())
        if (entry.interactionId) window.accessEvents.push(entry.duration);
    }).observe({ type: "event", buffered: true, durationThreshold: 16 });
  });
  const page = await context.newPage();
  const pageErrors = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));

  step = "directory and profile creation";
  await signIn(page, "admin");
  await nav(page, "Access Profiles").click();
  await page.getByRole("link", { name: "IAM Manager", exact: true }).waitFor();
  await capture(page, "profiles-directory");
  await axe(page, "Access Profiles");
  await responsive(page, "Access Profiles");
  await page
    .getByRole("link", { name: "Create Access Profile", exact: true })
    .click();
  await getHeading(page, "Create Access Profile").waitFor();
  await capture(page, "create-profile");
  await page.getByLabel("Profile name", { exact: true }).fill(data.name);
  await page.getByLabel("Description", { exact: true }).fill(data.description);
  await page.getByRole("checkbox", { name: "Staff", exact: true }).check();
  const automatic = page.getByRole("checkbox", {
    name: "My Workspace included in Default Access",
  });
  assert.equal(await automatic.isChecked(), true);
  assert.equal(await automatic.isDisabled(), true);
  await button(page, "Hide Default Access").click();
  assert.equal(await automatic.count(), 0);
  await button(page, "Show Default Access").click();
  assert.equal(await automatic.isChecked(), true);
  await page
    .getByRole("checkbox", {
      name: "Allow authorized IAM Analysts to assign this profile",
    })
    .check();
  const permission = page.getByRole("checkbox", { name: /^View Users/ });
  await permission.check();
  await getHeading(page, "Permissions").scrollIntoViewIfNeeded();
  await capture(page, "permission-selection");
  await axe(page, "Permission selection");
  await responsive(page, "Create Access Profile");
  await button(page, "Create Access Profile").click();
  await getHeading(page, data.name).waitFor();
  const profileURL = page.url();
  await capture(page, "profile-details");
  await axe(page, "Access Profile details");

  step = "scoped assignment and ultra confirmation";
  await nav(page, "Access Assignments").click();
  await pick(page, "Ishaan Kumar");
  await button(page, "Assign Access").click();
  let dialog = page.getByRole("dialog", { name: "Assign Access" });
  await chooseProfile(dialog, data.name);
  await dialog.getByRole("checkbox", { name: "Student", exact: true }).check();
  await capture(page, "assign-access");
  await axe(page, "Assign Access");
  await button(dialog, "Review Changes").click();
  dialog = page.getByRole("dialog", { name: "Review Access Assignment" });
  await button(dialog, "Assign Access").click();
  await page.getByText("Access assigned.", { exact: true }).waitFor();
  await capture(page, "access-assignments");
  await axe(page, "Access Assignments");
  await responsive(page, "Access Assignments");
  await button(page, "Assign Access").click();
  dialog = page.getByRole("dialog", { name: "Assign Access" });
  await chooseProfile(dialog, "IAM Analyst · Ultra-privileged");
  await dialog.getByRole("checkbox", { name: "Student", exact: true }).check();
  await button(dialog, "Review Changes").click();
  dialog = page.getByRole("dialog", { name: "Review Access Assignment" });
  assert.equal(await button(dialog, "Assign Access").isDisabled(), true);
  await capture(page, "ultra-privileged-confirmation");
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "hidden" });
  assert.equal(
    await button(page, "Assign Access").evaluate(
      (element) => element === document.activeElement,
    ),
    true,
  );

  step = "profile impact and application";
  await page.goto(profileURL);
  await page
    .getByRole("link", { name: "Edit Access Profile", exact: true })
    .click();
  await page
    .getByRole("searchbox", { name: "Search permissions" })
    .fill("view access profiles");
  await page.getByRole("checkbox", { name: /^View Access Profiles/ }).check();
  await button(page, "Review Changes").click();
  dialog = page.getByRole("dialog", { name: "Review Affected Users" });
  await dialog.getByText("Ishaan Kumar", { exact: false }).waitFor();
  await capture(page, "profile-impact-review");
  await axe(page, "Profile impact review");
  await button(dialog, "Apply Changes").click();
  await getHeading(page, data.name).waitFor();
  await page.getByText("View Access Profiles", { exact: true }).waitFor();

  step = "responsibility and assistant";
  await page.goto(origin + assignmentPath + "?user=access-holder");
  await button(page, "Add Responsibility").click();
  dialog = page.getByRole("dialog", { name: "Add Responsibility" });
  await dialog
    .getByLabel("Responsibility name", { exact: true })
    .fill("Programme Coordination");
  await button(dialog, "Save Responsibility").click();
  await page.getByText("Responsibility saved.", { exact: true }).waitFor();
  await button(page, "Add Assistant").click();
  dialog = page.getByRole("dialog", { name: "Add Assistant" });
  await pick(dialog, "Sara Patel");
  await chooseProfile(dialog, data.name);
  await dialog.getByRole("checkbox", { name: "Parent", exact: true }).check();
  await button(dialog, "Review Changes").click();
  await button(
    page.getByRole("dialog", { name: "Review Assistant Access" }),
    "Add Assistant",
  ).click();
  await page
    .getByText("Sara Patel supports Ananya Rao", { exact: true })
    .waitFor();
  await getHeading(
    page,
    "Responsibilities & Assistants",
  ).scrollIntoViewIfNeeded();
  await capture(page, "assistant-management");
  await button(page, "End Relationship").click();
  await button(
    page.getByRole("dialog", { name: "End Assistant Relationship" }),
    "End Assistant Relationship",
  ).click();
  await page.getByText("Access records updated.", { exact: true }).waitFor();

  step = "default access and optional fixture permission";
  await page.goto(origin + profilePath);
  const protectedRow = page.getByRole("row").filter({
    has: page.getByRole("link", { name: "IAM Manager", exact: true }),
  });
  await protectedRow.getByText("Read only", { exact: true }).waitFor();
  await page
    .getByRole("link", {
      name: "Edit Default Access for Student Base Access",
      exact: true,
    })
    .click();
  await getHeading(page, "Student Base Access").waitFor();
  await page.getByRole("checkbox", { name: /^Fixture Student Access/ }).check();
  await capture(page, "default-access");
  await button(page, "Review Changes").click();
  dialog = page.getByRole("dialog", { name: "Review Default Access" });
  await dialog.getByText("Fixture Student Access", { exact: true }).waitFor();
  await button(dialog, "Apply Changes").click();
  await page.getByText("Default Access updated.", { exact: true }).waitFor();
  await axe(page, "Default Access");

  step = "dark and mobile";
  await nav(page, "My Profile").click();
  await page.getByRole("radio", { name: /^dark$/i }).check();
  await nav(page, "Access Profiles").click();
  await page.getByRole("link", { name: data.name, exact: true }).waitFor();
  await capture(page, "profiles-dark");
  await axe(page, "Dark Access Profiles");
  await nav(page, "My Profile").click();
  await page.getByRole("radio", { name: /^light$/i }).check();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(origin + assignmentPath + "?user=access-aide");
  await page.getByText(data.name, { exact: true }).waitFor();
  await capture(page, "assignments-mobile");
  await axe(page, "Mobile Access Assignments");

  step = "ordinary temporary access";
  const ordinaryContext = await browser.newContext({
    viewport: { width: 1440, height: 950 },
    reducedMotion: "reduce",
  });
  ordinaryContext.setDefaultTimeout(8500);
  const ordinary = await ordinaryContext.newPage();
  await signIn(ordinary, "access-holder");
  assert.equal(await nav(ordinary, "Access Profiles").count(), 0);
  await nav(ordinary, "My Profile").click();
  await ordinary
    .getByRole("link", { name: "Temporary Access", exact: true })
    .click();
  await button(ordinary, "Grant Temporary Access").click();
  dialog = ordinary.getByRole("dialog", { name: "Grant Temporary Access" });
  await dialog
    .getByLabel("Recipient username", { exact: true })
    .fill("access-peer");
  await select(dialog, /^Source assignment/).selectOption({
    label: "Fixture Attendance Reviewer · programme · bca",
  });
  await chooseProfile(dialog, "Fixture Attendance Reviewer");
  await dialog
    .getByLabel("Ends at", { exact: true })
    .fill(localDateTime(new Date(Date.now() + 7200000)));
  await button(dialog, "Review Changes").click();
  dialog = ordinary.getByRole("dialog", { name: "Review Temporary Access" });
  await capture(ordinary, "temporary-access");
  await axe(ordinary, "Temporary Access");
  await button(dialog, "Grant Temporary Access").click();
  await ordinary
    .getByText("Temporary access granted.", { exact: true })
    .waitFor();
  await button(ordinary, "Remove Temporary Access").click();
  await button(
    ordinary.getByRole("dialog", { name: "Remove Temporary Access" }),
    "Remove Temporary Access",
  ).click();
  await ordinary
    .getByText("Temporary access removed.", { exact: true })
    .waitFor();
  await ordinaryContext.close();

  step = "browser measurements";
  await page.setViewportSize({ width: 1440, height: 950 });
  const timings = {
    lcp: [],
    search: [],
    navigation: [],
    permissionSelection: [],
    impact: [],
    interactions: [],
  };
  for (let index = 0; index < 5; index++) {
    await page.goto(origin + profilePath);
    const query = page.getByRole("searchbox", {
      name: "Search access profiles",
    });
    await page.getByRole("link", { name: data.name, exact: true }).waitFor();
    await page.waitForFunction(() => window.accessLcp > 0);
    await page.waitForTimeout(150);
    timings.lcp.push(await page.evaluate(() => window.accessLcp));
    let start = performance.now();
    await query.fill("Programme Reviewer");
    await page.getByText("1 result", { exact: true }).waitFor();
    timings.search.push(performance.now() - start);
    await page.getByRole("link", { name: data.name, exact: true }).click();
    await getHeading(page, data.name).waitFor();
    await page
      .getByRole("link", { name: "Access Profiles", exact: true })
      .last()
      .click();
    await page.getByRole("link", { name: data.name, exact: true }).waitFor();
    start = performance.now();
    await page.getByRole("link", { name: data.name, exact: true }).click();
    await getHeading(page, data.name).waitFor();
    timings.navigation.push(performance.now() - start);
    await page
      .getByRole("link", { name: "Edit Access Profile", exact: true })
      .click();
    await getHeading(page, "Edit Access Profile").waitFor();
    await page
      .getByRole("searchbox", { name: "Search permissions" })
      .fill("View Activity History");
    await page
      .getByRole("checkbox", { name: /^View Activity History/ })
      .waitFor();
    start = performance.now();
    await page
      .getByRole("checkbox", { name: /^View Activity History/ })
      .check();
    await page.getByText("3 selected", { exact: true }).first().waitFor();
    timings.permissionSelection.push(performance.now() - start);
    start = performance.now();
    await button(page, "Review Changes").click();
    await page.getByRole("dialog", { name: "Review Affected Users" }).waitFor();
    timings.impact.push(performance.now() - start);
    timings.interactions.push(
      ...(await page.evaluate(() => window.accessEvents)),
    );
  }
  assert.deepEqual(pageErrors, []);
  console.log("Edge", browser.version(), checks.join(" | "));
  console.log(
    "Stage 02.3 browser ms",
    JSON.stringify(
      Object.fromEntries(
        Object.entries(timings).map(([key, values]) => [key, stats(values)]),
      ),
    ),
  );
  for (const output of outputs) console.log(output);
} catch (error) {
  console.error("Stage 02.3 browser failed at " + step);
  throw error;
} finally {
  if (browser) await browser.close();
  await fixture.close();
}
