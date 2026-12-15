import assert from "node:assert/strict";
import { mkdir, readdir, readFile } from "node:fs/promises";
import { extname, resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { chromium } from "playwright";
import AxeBuilder from "@axe-core/playwright";
import { userManagementTest } from "./iam-test-environment.mjs";

const fixture = await userManagementTest(4185);
const { app, server, query, origin, passwords } = fixture;
const artifacts = resolve(".tools/stage-02.2");
const paths = [];
const checks = [];
const types = {
  ".js": "text/javascript",
  ".css": "text/css",
  ".woff2": "font/woff2",
  ".svg": "image/svg+xml",
};
const temporary = randomUUID();
const temporaryReset = randomUUID();
let browser;
let step = "environment";
const directory = "/iam/users";
const widths = [320, 390, 768, 1024, 1440];

async function heading(page, name) {
  await page.getByRole("heading", { name, exact: true }).waitFor();
}
async function signIn(page, username, password) {
  await page.goto(origin + "/login");
  await page.getByLabel("Username", { exact: true }).fill(username);
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
}
async function screenshot(page, name) {
  const path = resolve(artifacts, name + ".png");
  await page.screenshot({ path, animations: "disabled" });
  paths.push(path);
}
async function checkAxe(page, label) {
  const outcome = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
    .analyze();
  assert.deepEqual(
    outcome.violations.map(({ id, nodes }) => ({
      id,
      targets: nodes.map(({ target }) => target),
    })),
    [],
    label,
  );
  checks.push(label + " axe");
}
async function responsive(page, label) {
  for (const width of widths) {
    await page.setViewportSize({ width, height: 930 });
    const hasOverflow = await page.evaluate(
      () => document.documentElement.scrollWidth > innerWidth + 1,
    );
    assert.equal(hasOverflow, false, label + " overflow at " + width);
  }
  checks.push(label + " reflow " + widths.join("/"));
}
const stats = (samples) => {
  const sorted = [...samples].sort((a, b) => a - b);
  const p = (percentile) =>
    Number(sorted[Math.ceil(percentile * sorted.length) - 1].toFixed(2));
  return sorted.length
    ? { n: sorted.length, median: p(0.5), p95: p(0.95), max: p(1) }
    : null;
};

try {
  await mkdir(artifacts, { recursive: true });
  const dist = resolve("apps/web/dist");
  for (const name of await readdir(resolve(dist, "assets"))) {
    const data = await readFile(resolve(dist, "assets", name));
    server.get("/assets/" + name, async (_request, reply) =>
      reply.type(types[extname(name)] ?? "application/octet-stream").send(data),
    );
  }
  const root = await readFile(resolve(dist, "index.html"));
  const favicon = await readFile(resolve(dist, "favicon.svg"));
  server.get("/favicon.svg", async (_request, reply) =>
    reply.type(types[".svg"]).send(favicon),
  );
  server.get("/*", async (request, reply) =>
    request.url.startsWith("/api/")
      ? reply.code(404).send({ statusCode: 404 })
      : reply.type("text/html").send(root),
  );

  const names = [
    "Aanya Rao",
    "Abhinav Kumar",
    "Aditi Menon",
    "Akash Verma",
    "Amara Patel",
    "Ananya Das",
    "Anil Sharma",
    "Anika Sen",
    "Anita Nair",
    "Arjun Singh",
    "Asha Thomas",
    "Chitra Iyer",
    "Deepa Krishnan",
    "Dev Shah",
    "Divya Mehta",
    "Farhan Malik",
    "Gauri Joshi",
    "Ishaan Roy",
    "Kavya Pillai",
    "Kiran Gupta",
    "Leela Kapoor",
    "Maya Prasad",
    "Meera Bhat",
    "Neha Reddy",
    "Nikhil Anand",
    "Priya Bose",
    "Ravi Sinha",
    "Sara Khan",
    "Shreya Nanda",
    "Tara Kulkarni",
    "Zoya Hussain",
  ];
  await query(
    `insert into auth_user (id,name,email,username)
    select 'ui-' || n, name, 'ui-' || n || '@identity.invalid', replace(lower(name),' ','.') from unnest($1::text[]) with ordinality as rows(name,n)`,
    [names],
  );
  await query(`insert into iam_person (id) select id from auth_user where id like 'ui-%';
    insert into institutional_identity(id,user_id,person_id,institutional_reference,display_name,category,state,revision,must_change_password)
    select id,id,id,'UNI-'||lpad(substring(id from 4),5,'0'),name,
      (array['student','faculty','student','staff','student','parent','executive']::identity_category[])[1 + substring(id from 4)::int % 7],
      (case when substring(id from 4)::int % 11=0 then 'deactivated' when substring(id from 4)::int%7=0 then 'suspended' else 'active' end)::account_lifecycle,
      'fixture',false from auth_user where id like 'ui-%';`);

  const {
    rows: [office],
  } = await query(
    `
    insert into iam_organizational_unit(name,code,short_name,unit_type,applicable_categories,created_by,updated_by)
    values ('Browser office','BROWSER-OFFICE','Browser','administrative_department',array['staff']::identity_category[],$1,$1)
    returning id`,
    [fixture.ids.get("admin")],
  );

  step = "browser sign-in and directory";
  await app.listen(4185, "127.0.0.1");
  browser = await chromium.launch({ channel: "msedge", headless: true });
  const context = await browser.newContext({
    viewport: { width: 1440, height: 930 },
    reducedMotion: "reduce",
  });
  context.setDefaultTimeout(8000);
  await context.addInitScript(() => {
    window.iamLcp = 0;
    window.iamInteractionDurations = [];
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) window.iamLcp = entry.startTime;
    }).observe({ type: "largest-contentful-paint", buffered: true });
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries())
        if (entry.interactionId)
          window.iamInteractionDurations.push(entry.duration);
    }).observe({ type: "event", durationThreshold: 16, buffered: true });
  });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.name));
  await signIn(page, "admin", passwords.get("admin"));
  await heading(page, "My Workspace");
  await page
    .getByRole("navigation", { name: "Main navigation" })
    .getByRole("link", { name: "Central Directory" })
    .click();
  await heading(page, "Central Directory");
  await page.getByText("37 users", { exact: true }).waitFor();
  await screenshot(page, "directory-desktop");
  await checkAxe(page, "Desktop directory");
  await responsive(page, "Directory");
  await page
    .getByRole("checkbox", { name: "Select Aanya Rao", exact: true })
    .click();
  await page.getByText("1 selected", { exact: false }).waitFor();
  await page.getByRole("button", { name: "Clear", exact: true }).click();
  await page.getByRole("button", { name: "Next page" }).click();
  await page.getByText("26–37 of 37", { exact: true }).waitFor();
  await page.getByRole("button", { name: "Previous page" }).click();
  await page.getByRole("button", { name: "Students", exact: true }).click();
  await page
    .getByLabel("Account status", { exact: true })
    .selectOption("active");
  await page.getByRole("searchbox", { name: "Search users" }).fill("Amara");
  await page.getByText("No matching users", { exact: true }).waitFor();
  await page.getByRole("button", { name: "Clear filters" }).click();
  await page.getByText("37 users", { exact: true }).waitFor();
  await page.getByRole("searchbox", { name: "Search users" }).fill("asHa");
  await page.getByText("1 user", { exact: true }).waitFor();
  await page.getByRole("link", { name: "Asha Thomas" }).waitFor();
  await page.getByRole("searchbox", { name: "Search users" }).fill("");
  await page.getByText("37 users", { exact: true }).waitFor();

  step = "dark mode";
  await page
    .getByRole("navigation", { name: "Main navigation" })
    .getByRole("link", { name: "My Profile" })
    .click();
  await heading(page, "My Profile");
  await page.getByRole("radio", { name: /^dark$/i }).check();
  await page
    .getByRole("navigation", { name: "Main navigation" })
    .getByRole("link", { name: "Central Directory" })
    .click();
  await page.getByText("37 users", { exact: true }).waitFor();
  await screenshot(page, "directory-dark");
  await checkAxe(page, "Dark directory");
  await page
    .getByRole("navigation", { name: "Main navigation" })
    .getByRole("link", { name: "My Profile" })
    .click();
  await page.getByRole("radio", { name: /^light$/i }).check();
  await page
    .getByRole("navigation", { name: "Main navigation" })
    .getByRole("link", { name: "Central Directory" })
    .click();

  step = "create and password confirmation";
  await page.getByRole("link", { name: "Create User", exact: true }).click();
  await heading(page, "Create User");
  await page.getByLabel("Full name", { exact: true }).fill("Mira Caldwell");
  await page.getByLabel("Full name", { exact: true }).press("Tab");
  await page
    .getByRole("combobox", { name: /Organizational affiliation/ })
    .selectOption(office.id);
  await page.getByLabel("Username", { exact: true }).waitFor();
  await page.waitForFunction(
    () =>
      document.querySelector('input[name="username"]')?.value ===
      "mira.caldwell",
  );
  await page
    .getByLabel("Username", { exact: true })
    .fill("mira.caldwell.staff");
  await page.getByRole("button", { name: "Check username" }).click();
  await page.getByText("Username is available.", { exact: true }).waitFor();
  await responsive(page, "Create User");
  await screenshot(page, "create-user");
  await checkAxe(page, "Create User");
  await page
    .getByRole("button", { name: "Review onboarding", exact: true })
    .click();
  await page
    .getByText("Enter the same password again.", { exact: true })
    .waitFor();
  assert.equal(
    await page
      .getByLabel("Temporary password", { exact: true })
      .evaluate((element) => element === document.activeElement),
    true,
  );
  await page.getByLabel("Temporary password", { exact: true }).fill(temporary);
  await page.getByRole("button", { name: "Show temporary password" }).click();
  assert.equal(
    await page
      .getByLabel("Temporary password", { exact: true })
      .getAttribute("type"),
    "text",
  );
  await page.getByRole("button", { name: "Hide temporary password" }).click();
  await page
    .getByLabel("Confirm temporary password", { exact: true })
    .fill(temporary);
  await page
    .getByRole("button", { name: "Review onboarding", exact: true })
    .click();
  await page.getByRole("button", { name: "Create User", exact: true }).click();
  await heading(page, "Mira Caldwell");
  await page
    .getByText(
      "User created. They can sign in with their temporary password.",
      { exact: true },
    )
    .waitFor();
  const detailUrl = page.url();
  await screenshot(page, "user-details");
  await checkAxe(page, "User Details");
  await responsive(page, "User Details");
  await page.getByRole("button", { name: "Edit User" }).click();
  await page.getByLabel("Full name", { exact: true }).fill("Mira Caldwell Rao");
  await page.getByRole("button", { name: "Save changes" }).click();
  await heading(page, "Mira Caldwell Rao");

  step = "reset and lifecycle dialogs";
  const actions = page.locator("summary").filter({ hasText: /^Actions$/ });
  await actions.click();
  await page
    .getByRole("button", { name: "Reset Password", exact: true })
    .click();
  const reset = page.getByRole("dialog", { name: "Reset Password" });
  await reset.waitFor();
  await screenshot(page, "reset-password");
  await checkAxe(page, "Reset Password");
  await page.keyboard.press("Escape");
  await reset.waitFor({ state: "hidden" });
  assert.equal(
    await actions.evaluate((element) => element === document.activeElement),
    true,
  );
  await actions.click();
  await page
    .getByRole("button", { name: "Reset Password", exact: true })
    .click();
  await reset
    .getByLabel("Temporary password", { exact: true })
    .fill(temporaryReset);
  await reset
    .getByLabel("Confirm temporary password", { exact: true })
    .fill(temporaryReset);
  await reset
    .getByRole("button", { name: "Reset Password", exact: true })
    .click();
  await page
    .getByText("Password reset. The user’s previous sessions have ended.", {
      exact: true,
    })
    .waitFor();
  await actions.click();
  await page.getByRole("button", { name: "Suspend User", exact: true }).click();
  const suspend = page.getByRole("dialog", { name: "Suspend User" });
  await suspend.getByLabel("Reason").selectOption("institutional_change");
  await screenshot(page, "lifecycle-confirmation");
  await checkAxe(page, "Suspend User");
  await suspend
    .getByRole("button", { name: "Suspend User", exact: true })
    .click();
  await page.getByText("User suspended.", { exact: true }).waitFor();
  await page.getByText("Suspended", { exact: true }).waitFor();
  await actions.click();
  await page
    .getByRole("button", { name: "Reactivate User", exact: true })
    .click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Reactivate User", exact: true })
    .click();
  await page.getByText("User reactivated.", { exact: true }).waitFor();

  step = "mobile directory and detail";
  await page.setViewportSize({ width: 390, height: 844 });
  await page
    .getByRole("link", { name: "Central Directory", exact: true })
    .click();
  await heading(page, "Central Directory");
  await page.getByText("38 users", { exact: true }).waitFor();
  await screenshot(page, "directory-mobile");
  await checkAxe(page, "Mobile directory");
  await page.getByRole("button", { name: "Open navigation" }).click();
  const navigation = page.getByRole("dialog", { name: "Navigation" });
  await navigation.getByRole("link", { name: "Central Directory" }).waitFor();
  await page.keyboard.press("Escape");
  await page
    .getByRole("searchbox", { name: "Search users" })
    .fill("Mira Caldwell");
  await page
    .getByRole("link", { name: "Mira Caldwell Rao", exact: true })
    .click();
  await heading(page, "Mira Caldwell Rao");
  await screenshot(page, "user-details-mobile");
  await checkAxe(page, "Mobile User Details");
  assert.deepEqual(errors, []);

  step = "cached navigation and browser timing";
  await page.setViewportSize({ width: 1440, height: 920 });
  const lcp = [],
    toDetails = [],
    toDirectory = [],
    events = [],
    searches = [];
  const apiReads = [];
  page.on("request", (request) => {
    if (request.url().includes("/api/iam/users")) apiReads.push(request.url());
  });
  for (let index = 0; index < 5; index++) {
    await page.goto(origin + directory);
    await page.getByText("38 users", { exact: true }).waitFor();
    await page.waitForFunction(() => window.iamLcp > 0);
    await page.waitForTimeout(180);
    lcp.push(await page.evaluate(() => window.iamLcp));
    await page
      .getByRole("searchbox", { name: "Search users" })
      .fill("Mira Caldwell");
    await page
      .getByRole("link", { name: "Mira Caldwell Rao", exact: true })
      .click();
    await heading(page, "Mira Caldwell Rao");
    await page
      .getByRole("link", { name: "Central Directory", exact: true })
      .last()
      .click();
    await page
      .getByRole("link", { name: "Mira Caldwell Rao", exact: true })
      .waitFor();
    const initialRequests = apiReads.length;
    let start = performance.now();
    await page
      .getByRole("link", { name: "Mira Caldwell Rao", exact: true })
      .click();
    await heading(page, "Mira Caldwell Rao");
    toDetails.push(performance.now() - start);
    start = performance.now();
    await page
      .getByRole("link", { name: "Central Directory", exact: true })
      .last()
      .click();
    await page
      .getByRole("link", { name: "Mira Caldwell Rao", exact: true })
      .waitFor();
    toDirectory.push(performance.now() - start);
    assert.equal(apiReads.length - initialRequests, 0);
    const startSearch = performance.now();
    await page
      .getByRole("searchbox", { name: "Search users" })
      .fill("Zoya Hussain");
    await page
      .getByRole("link", { name: "Zoya Hussain", exact: true })
      .waitFor();
    searches.push(performance.now() - startSearch);
    events.push(...(await page.evaluate(() => window.iamInteractionDurations)));
  }

  step = "ordinary user access after a reset";
  const ordinary = await browser.newContext();
  const ordinaryPage = await ordinary.newPage();
  await signIn(ordinaryPage, "mira.caldwell.staff", temporaryReset);
  await heading(ordinaryPage, "Change your temporary password");
  const permanent = randomUUID();
  await ordinaryPage
    .getByLabel("Temporary password", { exact: true })
    .fill(temporaryReset);
  await ordinaryPage
    .getByLabel("New password", { exact: true })
    .fill(permanent);
  await ordinaryPage
    .getByLabel("Confirm new password", { exact: true })
    .fill(permanent);
  await ordinaryPage.getByRole("button", { name: "Update password" }).click();
  await heading(ordinaryPage, "Sign in");
  await signIn(ordinaryPage, "mira.caldwell.staff", permanent);
  await heading(ordinaryPage, "My Workspace");
  assert.equal(
    await ordinaryPage
      .getByRole("navigation", { name: "Main navigation" })
      .getByRole("link", { name: "Central Directory" })
      .count(),
    0,
  );
  await ordinaryPage.goto(detailUrl);
  await ordinaryPage.getByRole("alert").waitFor();
  assert.ok(
    !(await ordinaryPage.locator("body").textContent()).includes(
      "Mira Caldwell Rao · STF/",
    ),
  );
  await ordinary.close();
  console.log("Edge", browser.version(), "verified:", checks.join(" | "));
  console.log(
    "Browser performance in ms",
    JSON.stringify({
      directoryLcp: stats(lcp),
      cachedDetails: stats(toDetails),
      cachedDirectory: stats(toDirectory),
      endToEndSearch: stats(searches),
      laboratoryInteraction: stats(events),
    }),
  );
  for (const path of paths) console.log(path);
} catch (error) {
  console.error("Browser verification failed at " + step);
  throw error;
} finally {
  if (browser) await browser.close();
  await fixture.close();
}
