import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { accessTest, requestHarness } from "./access-test-environment.mjs";
import { template, readWorkbook } from "../apps/api/dist/iam/bulk-workbook.js";

const Excel = createRequire(resolve("apps/api/package.json"))("exceljs");
const { Client } = createRequire(resolve("packages/database/package.json"))(
  "pg",
);
const originalQuery = Client.prototype.query;
let queries = 0;
Client.prototype.query = function (...args) {
  queries++;
  return originalQuery.apply(this, args);
};
const fixture = await accessTest(4230);
const baseline = process.memoryUsage().rss;
const memory = [];
try {
  await fixture.app.init();
  const { request, login } = requestHarness(fixture);
  const admin = await login("admin");
  await fixture.query(`
    insert into auth_user(id, name, email, username)
      select 'studio-perf-' || n, 'Studio Fixture ' || n, 'studio-perf-' || n || '@identity.invalid', 'studio-perf-' || n
      from generate_series(1, 10000) n;
    insert into iam_person(id) select id from auth_user where id like 'studio-perf-%';
    insert into institutional_identity(id, user_id, person_id, institutional_reference, display_name, category, revision)
      select id, id, id, 'STUDIO-' || substring(id from 13), name, 'staff', id
      from auth_user where id like 'studio-perf-%';
  `);
  const root = "/api/iam/bulk";
  const call = (method, path, data) =>
    request(method, root + path, admin, data);
  const timed = async (fn) => {
    const start = performance.now();
    return [await fn(), Math.round((performance.now() - start) * 100) / 100];
  };
  const metrics = [];
  const ExcelTemplate = await template("update");
  for (const count of [100, 500, 1000, 10000]) {
    const grid = Array.from({ length: count }, (_, index) => [
      "STUDIO-" + (index + 1),
      "Changed " + (index + 1),
    ]);
    const csv = Buffer.from(
      "Institutional ID,Full Name\r\n" +
        grid.map((row) => row.join(",")).join("\r\n"),
    );
    const source = {
      operation: "update",
      workbook: csv.toString("base64"),
      fileFormat: "csv",
    };
    const book = new Excel.Workbook();
    await book.xlsx.load(ExcelTemplate);
    book.getWorksheet("Input").addRows(grid);
    const bytes = Buffer.from(await book.xlsx.writeBuffer()).toString("base64");
    const [parsed, xlsxMs] = await timed(() => readWorkbook(bytes, "update"));
    assert.equal(parsed.length, count);
    const [sheets, inspectMs] = await timed(() =>
      call("POST", "/inspect-workbook", source),
    );
    assert.equal(sheets.statusCode, 200, sheets.body);
    const draftPath = "/drafts/" + randomUUID();
    const [draft, saveMs] = await timed(() =>
      call("POST", draftPath, {
        name: "Load fixture " + count,
        operation: "update",
        data: { gridMode: true, grid },
      }),
    );
    assert.equal(draft.statusCode, 201, draft.body);
    const [resumed, resumeMs] = await timed(() => call("GET", draftPath));
    assert.equal(resumed.json()[0].data.grid.length, count);
    const beforeReviewQueries = queries;
    const [[preview, directory], previewAndSearchMs] = await timed(() =>
      Promise.all([
        call("POST", "/preview", {
          ...source,
          columnMapping: { sheetId: 1, header: true, columns: [1, 2] },
        }),
        request("GET", "/api/iam/users?search=Studio%20Fixture", admin),
      ]),
    );
    assert.equal(directory.statusCode, 200, directory.body);
    assert.equal(preview.statusCode, 201, preview.body);
    assert.equal(preview.json().ready, count);
    const reviewAndSearchQueries = queries - beforeReviewQueries;
    const path = "/batches/" + preview.json().id;
    const [impact, impactMs] = await timed(() =>
      call("GET", path + "/impact?page=1"),
    );
    assert.equal(impact.statusCode, 200, impact.body);
    assert.equal(impact.json().total, count);
    const exportStarted = performance.now();
    const report = await call("POST", path + "/report", {});
    assert.equal(report.statusCode, 200, report.body);
    const exportMs =
      Math.round((performance.now() - exportStarted) * 100) / 100;
    memory.push(process.memoryUsage().rss);
    metrics.push({
      count,
      csvBytes: csv.length,
      xlsxMs,
      inspectMs,
      saveMs,
      resumeMs,
      previewAndSearchMs,
      impactMs,
      reviewAndSearchQueries,
      exportMs,
    });
  }
  console.log(
    JSON.stringify(
      {
        metrics,
        memoryBaselineMiB: Math.round(baseline / 2 ** 20),
        memoryPeakSampleMiB: Math.round(Math.max(...memory) / 2 ** 20),
      },
      null,
      2,
    ),
  );
} finally {
  await fixture.close();
  Client.prototype.query = originalQuery;
  globalThis.gc?.();
  console.log(
    "RSS after fixture close (MiB):",
    Math.round(process.memoryUsage().rss / 2 ** 20),
  );
}
