import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { chromium } from "playwright";
import AxeBuilder from "@axe-core/playwright";
import {
  accessTest,
  requestHarness,
  serveWeb,
} from "./access-test-environment.mjs";

const fixture = await accessTest(4229);
const folder = resolve(".tools/stage-02.8");
let browser;
try {
  await mkdir(folder, { recursive: true });
  await serveWeb(fixture.server);
  await fixture.app.listen(4229, "127.0.0.1");
  const { login, request } = requestHarness(fixture);
  const cookie = await login("admin");
  const source = await request("POST", "/api/iam/bulk/preview", cookie, {
    operation: "suspend",
    grid: [["access-peer"], ["missing-reference"]],
  });
  assert.equal(source.statusCode, 201, source.body);
  browser = await chromium.launch({ channel: "msedge", headless: true });
  const context = await browser.newContext({
    viewport: { width: 1440, height: 950 },
  });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto(fixture.origin + "/login");
  await page.getByLabel("Username", { exact: true }).fill("admin");
  await page
    .getByLabel("Password", { exact: true })
    .fill(fixture.passwords.get("admin"));
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await page
    .getByRole("heading", { name: "My Workspace", exact: true })
    .waitFor();

  const violations = [];
  async function snapshot(name, scan = false) {
    await page.screenshot({
      path: resolve(folder, name + ".png"),
      fullPage: name !== "data-preparation",
    });
    if (scan) {
      const result = await new AxeBuilder({ page })
        .withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"])
        .analyze();
      violations.push({
        name,
        violations: result.violations.map(({ id, impact, nodes }) => ({
          id,
          impact,
          targets: nodes.map(({ target }) => target),
        })),
      });
    }
  }
  const operations = {
    create: "Create Users",
    update: "Update Users",
    grant: "Assign Access",
    revoke: "Remove Access",
    reset: "Reset Passwords",
    suspend: "Suspend Users",
    reactivate: "Reactivate Users",
    deactivate: "Deactivate Users",
    combined: "Advanced Combined Operations",
  };
  for (const [operation, heading] of Object.entries(operations)) {
    await page.goto(fixture.origin + "/iam/bulk/new/" + operation);
    await page.getByRole("heading", { name: heading, exact: true }).waitFor();
    await snapshot("operation-" + operation, true);
    for (const width of [320, 390, 768, 1024]) {
      await page.setViewportSize({ width, height: 844 });
      const overflow = await page.evaluate(() =>
        document.documentElement.scrollWidth > innerWidth
          ? [...document.querySelectorAll("body *")]
              .filter(
                (item) => item.getBoundingClientRect().right > innerWidth + 1,
              )
              .slice(0, 12)
              .map((item) => [
                item.tagName,
                item.className,
                Math.round(item.getBoundingClientRect().right),
              ])
          : [],
      );
      assert.deepEqual(overflow, [], operation + " reflow at " + width);
    }
    await page.setViewportSize({ width: 1440, height: 950 });
  }

  await page.goto(fixture.origin + "/iam/bulk/new/create");
  for (const category of [
    "student",
    "staff",
    "faculty",
    "executive",
    "parent",
  ]) {
    await page.getByLabel("Identity category").selectOption(category);
    await page.getByText("Form configuration", { exact: true }).waitFor();
    await snapshot("onboarding-" + category, category === "parent");
  }
  await page.getByLabel("Identity category").selectOption("staff");
  await page.getByText("Form configuration", { exact: true }).click();
  await snapshot("form-configuration", true);
  await page.getByText("Form configuration", { exact: true }).click();
  await page.getByLabel("Input source").selectOption("grid");
  await page.getByRole("button", { name: "Add row", exact: true }).click();
  await page
    .getByRole("textbox", { name: "Full Name, row 1" })
    .fill("Fixture Person");
  await page
    .getByRole("textbox", { name: "Row Reference, row 1" })
    .fill("ref-001");
  await page.getByRole("button", { name: "Expand data preparation" }).click();
  await snapshot("data-preparation", true);
  await page.keyboard.press("Escape");
  await page
    .getByLabel("Draft name", { exact: true })
    .fill("Studio Browser Draft");
  await page
    .getByRole("button", { name: "Save Draft", exact: true })
    .first()
    .click();
  await page.getByText(/Draft saved/).waitFor();
  await page.goto(fixture.origin + "/iam/bulk");
  await page.getByText("Studio Browser Draft", { exact: true }).waitFor();
  await snapshot("drafts");
  await page.getByRole("button", { name: "Resume", exact: true }).click();
  assert.equal(
    await page.getByRole("textbox", { name: "Full Name, row 1" }).inputValue(),
    "Fixture Person",
  );
  await page.getByLabel("Input source").selectOption("mapped");
  await page.locator("input[type=file]").setInputFiles({
    name: "fixture.csv",
    mimeType: "text/csv",
    buffer: Buffer.from(
      "Full Name,Row Reference,Username\nFixture Person,ref-001,fixture.staff",
    ),
  });
  await page.getByRole("button", { name: "Inspect source columns" }).click();
  await page.getByLabel("Source worksheet").waitFor();
  await snapshot("mapping", true);

  await page.goto(fixture.origin + "/iam/bulk/" + source.json().id);
  await page
    .getByRole("heading", { name: "Review Records", exact: true })
    .waitFor();
  await snapshot("validation-and-batch-monitor");
  await page.getByRole("button", { name: "Paginated impact review" }).click();
  await page
    .getByRole("region", { name: "Paginated batch impact records" })
    .waitFor();
  await snapshot("impact", true);
  const started = await request(
    "POST",
    "/api/iam/bulk/batches/" + source.json().id + "/confirm",
    cookie,
    {
      confirmed: true,
      excludeInvalid: true,
    },
  );
  assert.equal(started.statusCode, 202, started.body);
  await page.reload();
  await page
    .getByRole("region", { name: "Execution progress", exact: true })
    .waitFor();
  await snapshot("execution-monitoring", true);

  await page.evaluate(() =>
    localStorage.setItem("great-erp.appearance", "dark"),
  );
  await page.goto(fixture.origin + "/iam/bulk/new/create");
  await page
    .getByRole("heading", { name: "Create Users", exact: true })
    .waitFor();
  await snapshot("dark-create", true);
  await page.evaluate(() =>
    localStorage.setItem("great-erp.appearance", "light"),
  );
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(fixture.origin + "/iam/bulk/new/reset");
  await page
    .getByRole("heading", { name: "Reset Passwords", exact: true })
    .waitFor();
  await snapshot("mobile-reset", true);
  assert(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  );
  await writeFile(
    resolve(folder, "accessibility.json"),
    JSON.stringify(violations, null, 2) + "\n",
  );
  assert.deepEqual(errors, []);
  assert.deepEqual(
    violations.flatMap((item) =>
      item.violations.map((violation) => [item.name, violation.id]),
    ),
    [],
  );
  console.log(
    "Stage 02.8 routes, onboarding categories, mapping, saved draft, grid, impact, mobile reflow and audited WCAG checks passed.",
  );
} finally {
  await browser?.close();
  await fixture.close();
}
