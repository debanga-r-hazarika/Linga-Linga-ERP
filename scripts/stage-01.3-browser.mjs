import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdir, readdir, readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { chromium } from "playwright";
import AxeBuilder from "@axe-core/playwright";

const apiRequire = createRequire(resolve("apps/api/package.json"));
const { config } = apiRequire("dotenv");
const { NestFactory } = apiRequire("@nestjs/core");
const { FastifyAdapter } = apiRequire("@nestjs/platform-fastify");
const { AppModule } = await import(
  pathToFileURL(resolve("apps/api/dist/module.js")).href
);
const { registerAuthentication } = await import(
  pathToFileURL(resolve("apps/api/dist/auth/routes.js")).href
);
const { authConfig } = await import(
  pathToFileURL(resolve("apps/api/dist/auth/config.js")).href
);
const { provisionDevelopment, changeAccountLifecycle } = await import(
  pathToFileURL(resolve("apps/api/dist/auth/provision.js")).href
);
const { createDatabase } = await import(
  pathToFileURL(apiRequire.resolve("@great/database")).href
);

const databaseUrl = new URL(
  config({ path: ".env", quiet: true }).parsed?.DATABASE_URL ?? "",
);
assert.ok(["localhost", "127.0.0.1", "[::1]"].includes(databaseUrl.hostname));
assert.equal(databaseUrl.pathname, "/linga_great_erp_dev");
databaseUrl.search = "";
const schema = "browser_test_" + randomBytes(12).toString("hex");
const control = createDatabase(databaseUrl.href);
const isolatedUrl = new URL(databaseUrl);
isolatedUrl.searchParams.set("options", "-c search_path=" + schema);
const db = createDatabase(isolatedUrl.href);
const origin = "http://127.0.0.1:4183";
const port = 4183;
const outputs = resolve(".tools/stage-01.3");
const migrations = "packages/database/migrations";
const dist = resolve("apps/web/dist");
const password = () => randomBytes(24).toString("base64url");
const assetTypes = {
  js: "text/javascript",
  css: "text/css",
  woff2: "font/woff2",
  svg: "image/svg+xml",
};
const secrets = new Set();
const viewportWidths = [320, 390, 768, 1024, 1440, 1728];
const checks = [];
let currentStep = "test environment";
let app;
let browser;
let elapsed = 0;
const samples = {
  loginLcp: [],
  workspaceLcp: [],
  warmProfile: [],
  warmWorkspace: [],
  workspaceRequests: [],
  warmNavigationRequests: [],
};
function step(value) {
  currentStep = value;
}
async function checkAxe(page, label) {
  const result = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
    .analyze();
  assert.deepEqual(
    result.violations.map((v) => [v.id, v.nodes.map((n) => n.target)]),
    [],
    "axe " + label,
  );
  checks.push("axe " + label + ": zero violations");
}
async function waitHeading(page, name) {
  await page.getByRole("heading", { name, exact: true }).waitFor();
}
async function responsive(page, label) {
  for (const width of viewportWidths) {
    await page.setViewportSize({ width, height: 920 });
    const hasOverflow = await page.evaluate(
      () => document.documentElement.scrollWidth > innerWidth,
    );
    assert.equal(hasOverflow, false, label + " overflow " + width);
  }
  checks.push(label + " reflow: " + viewportWidths.join(", "));
}
async function enter(page, username, value, remember = false) {
  await page.getByLabel("Username", { exact: true }).fill(username);
  await page.getByLabel("Password", { exact: true }).fill(value);
  await page
    .getByRole("checkbox", { name: "Remember me" })
    .setChecked(remember);
  await page.getByLabel("Password", { exact: true }).press("Enter");
}
async function updatePassword(page, current, next, initial = false) {
  await page
    .getByLabel(initial ? "Temporary password" : "Current password", {
      exact: true,
    })
    .fill(current);
  await page.getByLabel("New password", { exact: true }).fill(next);
  await page.getByLabel("Confirm new password", { exact: true }).fill(next);
  await page.getByRole("button", { name: "Update password" }).click();
  await page.waitForURL("**/login");
  await waitHeading(page, "Sign in");
  await page
    .getByText("Password updated. Sign in with your new password.", {
      exact: true,
    })
    .waitFor();
}
async function setupAccount(page, username, temp, remember = false) {
  const next = password();
  secrets.add(next);
  await page.goto(origin + "/workspace");
  await page.waitForURL("**/login");
  await enter(page, username, temp, remember);
  await page.waitForURL("**/change-initial-password");
  await updatePassword(page, temp, next, true);
  await enter(page, username, next, remember);
  await waitHeading(page, "My Workspace");
  return next;
}
async function snapshot(page, name) {
  assert.equal(
    await page
      .locator('input[type="password"]')
      .evaluateAll((inputs) => inputs.every((input) => !input.value)),
    true,
  );
  await page.screenshot({
    path: resolve(outputs, name + ".png"),
    fullPage: true,
  });
}
try {
  await mkdir(outputs, { recursive: true });
  await control.pool.query(`CREATE SCHEMA "${schema}"`);
  for (const file of (await readdir(migrations))
    .filter((file) => file.endsWith(".sql"))
    .sort()) {
    const ddl = await readFile(resolve(migrations, file), "utf8");
    await db.pool.query(ddl.replaceAll('"public".', '"' + schema + '".'));
  }
  const fixtures = await provisionDevelopment(db, {
    NODE_ENV: "test",
    DATABASE_URL: isolatedUrl.href,
  });
  const accounts = new Map(
    fixtures.map((item) => [item.username, item.password]),
  );
  for (const value of accounts.values()) secrets.add(value);
  process.env.DATABASE_URL = isolatedUrl.href;
  app = await NestFactory.create(
    AppModule,
    new FastifyAdapter({ trustProxy: false }),
    { logger: false },
  );
  app.setGlobalPrefix("api");
  const server = app.getHttpAdapter().getInstance();
  registerAuthentication(
    server,
    db,
    authConfig(
      {
        NODE_ENV: "test",
        BETTER_AUTH_URL: origin,
        BETTER_AUTH_SECRET: password() + password(),
      },
      origin,
    ),
    () => Date.now() + elapsed,
  );
  const assets = await readdir(resolve(dist, "assets"));
  for (const asset of assets) {
    server.get("/assets/" + asset, async (_request, reply) =>
      reply
        .type(assetTypes[asset.split(".").pop()] ?? "application/octet-stream")
        .send(await readFile(resolve(dist, "assets", asset))),
    );
  }
  server.get("/favicon.svg", async (_request, reply) =>
    reply
      .type("image/svg+xml")
      .send(await readFile(resolve(dist, "favicon.svg"))),
  );
  const index = await readFile(resolve(dist, "index.html"));
  server.get("/*", (request, reply) =>
    request.method === "GET" && !request.url.startsWith("/api/")
      ? reply.type("text/html").send(index)
      : reply.code(404).send({ statusCode: 404 }),
  );
  await app.listen(port, "127.0.0.1");
  browser = await chromium.launch({ channel: "msedge", headless: true });
  console.log("Browser engine:", browser.version());
  const context = await browser.newContext({
    viewport: { width: 1440, height: 920 },
    reducedMotion: "reduce",
  });
  const page = await context.newPage();
  await page.addInitScript(() => {
    window.stageLcp = 0;
    window.stageEvents = [];
    new PerformanceObserver((entries) => {
      for (const entry of entries.getEntries()) {
        if (entry.interactionId) window.stageEvents.push(entry.duration);
      }
    }).observe({ type: "event", durationThreshold: 16, buffered: true });
    new PerformanceObserver((entries) => {
      for (const entry of entries.getEntries())
        window.stageLcp = entry.startTime;
    }).observe({ type: "largest-contentful-paint", buffered: true });
  });
  const countRequests = [];
  page.on("request", (req) => {
    if (req.url().includes("/api/auth/"))
      countRequests.push(new URL(req.url()).pathname.split("/").pop());
  });
  const consoleErrors = [];
  page.on("pageerror", (error) => consoleErrors.push(error.name));

  step("login reflow, axe and keyboard");
  await page.goto(origin + "/profile");
  await page.waitForURL("**/login");
  await waitHeading(page, "Sign in");
  await responsive(page, "Login");
  await page.setViewportSize({ width: 1440, height: 920 });
  await snapshot(page, "login-desktop");
  await checkAxe(page, "login light");
  await page.keyboard.press("Tab");
  assert.equal(
    await page.evaluate(() => document.activeElement.name),
    "username",
  );
  assert.equal(
    await page.evaluate(
      () => getComputedStyle(document.activeElement).outlineStyle,
    ),
    "solid",
  );
  await page.getByRole("button", { name: "Show password" }).press("Enter");
  assert.equal(
    await page.getByLabel("Password", { exact: true }).getAttribute("type"),
    "text",
  );
  await page.getByRole("button", { name: "Hide password" }).click();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.reload();
  await waitHeading(page, "Sign in");
  await snapshot(page, "login-mobile");
  await page.setViewportSize({ width: 1440, height: 920 });

  step("initial password, direct routing, fresh login and cookie");
  let loginRequests = 0;
  const loginPattern = "**/api/auth/sign-in/username";
  const releaseLogin = Promise.withResolvers();
  const interceptedLogin = Promise.withResolvers();
  await page.route(loginPattern, async (route) => {
    loginRequests++;
    interceptedLogin.resolve();
    await releaseLogin.promise;
    await route.continue();
  });
  await enter(page, "admin", accounts.get("admin"), true);
  try {
    const busy = page.getByRole("button", { name: "Signing in…" });
    await busy.waitFor();
    await interceptedLogin.promise;
    assert.equal(await busy.isDisabled(), true);
    await page.getByLabel("Password", { exact: true }).press("Enter");
    assert.equal(loginRequests, 1);
  } finally {
    releaseLogin.resolve();
  }
  await page.waitForURL("**/change-initial-password");
  await page.unroute(loginPattern);
  await page.goto(origin + "/profile");
  await page.waitForURL("**/change-initial-password");
  await waitHeading(page, "Change your temporary password");
  await responsive(page, "Initial password");
  await page.setViewportSize({ width: 1440, height: 920 });
  await snapshot(page, "initial-password");
  await checkAxe(page, "initial password");
  const adminPassword = password();
  secrets.add(adminPassword);
  await updatePassword(page, accounts.get("admin"), adminPassword, true);
  await enter(page, "admin", adminPassword, true);
  await waitHeading(page, "My Workspace");
  const cookie = (await context.cookies()).find((cookie) =>
    cookie.name.endsWith(".session_token"),
  );
  assert.ok(cookie.httpOnly && cookie.expires > Date.now() / 1000 + 29 * 86400);
  await page.goto(origin + "/login");
  await waitHeading(page, "My Workspace");
  await responsive(page, "Workspace");
  await page.setViewportSize({ width: 1440, height: 920 });
  await snapshot(page, "workspace-desktop");
  await checkAxe(page, "workspace light");
  await page.getByRole("button", { name: "Collapse sidebar" }).click();
  assert.equal(
    await page
      .locator(".sidebar")
      .evaluate((el) => el.getBoundingClientRect().width),
    56,
  );
  await page.getByRole("button", { name: "Expand sidebar" }).click();

  step("mobile drawer and profile");
  await page.setViewportSize({ width: 390, height: 844 });
  const open = page.getByRole("button", { name: "Open navigation" });
  await open.press("Enter");
  await page.getByRole("dialog", { name: "Navigation" }).waitFor();
  await page.keyboard.press("Escape");
  assert.equal(
    await open.evaluate((el) => document.activeElement === el),
    true,
  );
  await open.click();
  await page
    .getByRole("dialog")
    .getByRole("link", { name: "My Profile" })
    .click();
  await waitHeading(page, "My Profile");
  await page.getByText("Current session", { exact: true }).waitFor();
  await responsive(page, "Profile");
  await page.setViewportSize({ width: 390, height: 844 });
  await checkAxe(page, "profile mobile light");
  await snapshot(page, "profile-mobile");
  await page.setViewportSize({ width: 1440, height: 920 });
  await page.getByRole("radio", { name: "dark" }).check();
  await page.reload();
  await waitHeading(page, "My Profile");
  assert.equal(
    await page.locator("html").evaluate((el) => el.classList.contains("dark")),
    true,
  );
  await page.getByText("Current session", { exact: true }).waitFor();
  await snapshot(page, "profile-dark");
  await checkAxe(page, "profile dark");
  await page.getByRole("radio", { name: "system" }).check();
  await page.emulateMedia({ colorScheme: "dark" });
  await page.waitForFunction(() =>
    document.documentElement.classList.contains("dark"),
  );
  await page.getByRole("radio", { name: "light" }).check();
  await page.waitForFunction(
    () => !document.documentElement.classList.contains("dark"),
  );

  step("production loading and cached navigation");
  const perfContext = await browser.newContext({
    viewport: { width: 1440, height: 920 },
  });
  const perfPage = await perfContext.newPage();
  await perfPage.addInitScript(() => {
    window.stageLcp = 0;
    new PerformanceObserver((entries) => {
      for (const entry of entries.getEntries())
        window.stageLcp = entry.startTime;
    }).observe({ type: "largest-contentful-paint", buffered: true });
  });
  for (let i = 0; i < 5; i++) {
    await perfPage.goto(origin + "/login");
    await waitHeading(perfPage, "Sign in");
    await perfPage.waitForFunction(() => window.stageLcp > 0);
    samples.loginLcp.push(await perfPage.evaluate(() => window.stageLcp));
  }
  await perfContext.close();
  for (let i = 0; i < 5; i++) {
    countRequests.length = 0;
    await page.goto(origin + "/workspace");
    await waitHeading(page, "My Workspace");
    await page.waitForFunction(() => window.stageLcp > 0);
    samples.workspaceLcp.push(await page.evaluate(() => window.stageLcp));
    samples.workspaceRequests.push([...countRequests]);
    await page.getByRole("link", { name: "Open My Profile" }).click();
    await page.getByText("Current session", { exact: true }).waitFor();
    countRequests.length = 0;
    let start = performance.now();
    await page
      .getByRole("navigation", { name: "Main navigation" })
      .getByRole("link", { name: "My Workspace" })
      .click();
    await waitHeading(page, "My Workspace");
    samples.warmWorkspace.push(performance.now() - start);
    start = performance.now();
    await page.getByRole("link", { name: "Open My Profile" }).click();
    await page.getByText("Current session", { exact: true }).waitFor();
    samples.warmProfile.push(performance.now() - start);
    samples.warmNavigationRequests.push([...countRequests]);
  }

  step("owned session revocation and all-device sign-out");
  const otherContext = await browser.newContext();
  const other = await otherContext.newPage();
  await other.goto(origin + "/login");
  await enter(other, "admin", adminPassword);
  await waitHeading(other, "My Workspace");
  await page.reload();
  const revoke = page.getByRole("button", { name: /^Revoke session started/ });
  await revoke.press("Enter");
  await page.getByRole("dialog", { name: "Revoke this session?" }).waitFor();
  await page.keyboard.press("Escape");
  assert.equal(
    await revoke.evaluate((el) => document.activeElement === el),
    true,
  );
  await revoke.click();
  const dialog = page.getByRole("dialog", { name: "Revoke this session?" });
  await dialog.getByRole("button", { name: "Revoke session" }).click();
  await page.getByText("Session revoked.", { exact: true }).waitFor();
  await other.reload();
  await other.waitForURL("**/login");
  await enter(other, "admin", adminPassword);
  await waitHeading(other, "My Workspace");
  await page.getByRole("button", { name: "Sign out from all devices" }).click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Sign out", exact: true })
    .click();
  await page.waitForURL("**/login");
  await other.reload();
  await other.waitForURL("**/login");
  await otherContext.close();

  step("five category workspaces and account switch");
  const active = new Map();
  for (const [name, category] of [
    ["staff.demo", "Staff"],
    ["faculty.demo", "Faculty"],
    ["executive.demo", "Executive"],
    ["student.demo", "Student"],
    ["parent.demo", "Parent"],
  ]) {
    const next = await setupAccount(page, name, accounts.get(name));
    active.set(name, next);
    await page.getByText(category + " workspace", { exact: true }).waitFor();
    await waitHeading(page, "Welcome, Demo " + category + ".");
    if (name === "faculty.demo") {
      await page.getByRole("link", { name: "Open My Profile" }).click();
      await page
        .getByRole("button", { name: "Change password", exact: true })
        .click();
      const changed = password();
      secrets.add(changed);
      await updatePassword(page, next, changed);
      await enter(page, name, changed);
      await waitHeading(page, "My Workspace");
      active.set(name, changed);
    }
    await page.getByRole("button", { name: "Account options" }).press("Enter");
    await page.getByRole("button", { name: "Sign out", exact: true }).click();
    await page.waitForURL("**/login");
  }
  await page.goto(origin + "/login");
  await enter(page, "staff.demo", active.get("staff.demo"));
  await waitHeading(page, "My Workspace");
  await page.goto(origin + "/unknown");
  await waitHeading(page, "Page not found");
  await page.getByRole("link", { name: "Back to My Workspace" }).click();
  await waitHeading(page, "My Workspace");

  step("expiry, suspension and deactivation");
  elapsed = 13 * 3600 * 1000;
  await page.reload();
  await page.waitForURL("**/login");
  elapsed = 0;
  for (const [name, state] of [
    ["staff.demo", "suspended"],
    ["student.demo", "deactivated"],
  ]) {
    await enter(page, name, active.get(name));
    await waitHeading(page, "My Workspace");
    const {
      rows: [row],
    } = await db.pool.query("select id from auth_user where username=$1", [
      name,
    ]);
    await changeAccountLifecycle(db, row.id, state);
    await page.reload();
    await page.waitForURL("**/login");
  }
  step("invalid login, throttling and storage");
  for (let attempt = 0; attempt < 5; attempt++) {
    await enter(page, "admin", "invalid-password");
    await page
      .getByRole("alert")
      .getByText("The username or password is incorrect.")
      .waitFor();
  }
  await enter(page, "admin", "invalid-password");
  await page
    .getByRole("alert")
    .getByText(/Too many sign-in attempts/)
    .waitFor();
  const storage = await page.evaluate(() => ({
    local: Object.keys(localStorage),
    session: Object.keys(sessionStorage),
  }));
  assert.ok(
    storage.local.every((key) =>
      ["great-erp.appearance", "great-erp.sidebar"].includes(key),
    ),
  );
  assert.deepEqual(storage.session, []);
  assert.deepEqual(consoleErrors, []);
  console.log(
    "Laboratory Event Timing durations (ms, threshold 16):",
    JSON.stringify(await page.evaluate(() => window.stageEvents)),
  );
  assert.ok(
    samples.warmNavigationRequests.every((requests) => requests.length === 0),
  );
  console.log("Browser flows passed:", checks.join(" | "));
  console.log("Benchmarks:", JSON.stringify(samples));
} catch (error) {
  let message = error instanceof Error ? error.message : String(error);
  for (const value of secrets)
    message = message.replaceAll(value, "[redacted]");
  console.error(currentStep + ": " + message.slice(0, 1400));
  process.exitCode = 1;
} finally {
  await browser?.close();
  await app?.close();
  await db.close();
  await control.pool.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
  await control.close();
}
