import { BadRequestException } from "@nestjs/common";
import type { BulkOperation, IdentityCategory } from "@great/shared";
import ExcelJS from "exceljs";
import { fromBuffer, type ZipFile } from "yauzl";

export const maxWorkbookBytes = 700_000;
export const maxBulkRows = 10_000;
const maxInflatedBytes = 12 * 1024 * 1024;
const maxCellLength = 512;
const version = "great-erp/iam-bulk/1";

export const inputColumns = {
  create: ["Full Name", "Institutional ID", "Username", "Temporary Password"],
  update: ["Institutional ID", "Full Name"],
  grant: [
    "Institutional ID",
    "Profile ID",
    "Access Scope",
    "Starts At",
    "Ends At",
  ],
  revoke: ["Institutional ID", "Assignment ID"],
  reset: ["Institutional ID", "Temporary Password"],
  suspend: ["Institutional ID"],
  deactivate: ["Institutional ID"],
} as const satisfies Record<BulkOperation, readonly string[]>;

export type WorkbookRow = {
  number: number;
  cells: string[];
  invalidCell?: boolean;
};

function badWorkbook() {
  return new BadRequestException(
    "Use a valid, unmodified .xlsx template without formulas or external content.",
  );
}

const part =
  /^(?:\[Content_Types\]\.xml|_rels\/\.rels|docProps\/(?:app|core|custom)\.xml|xl\/(?:workbook\.xml|_rels\/workbook\.xml\.rels|styles\.xml|sharedStrings\.xml|theme\/theme\d+\.xml|worksheets\/sheet[1-3]\.xml))$/u;

async function inspectArchive(bytes: Buffer) {
  const zip = await new Promise<ZipFile>((resolve, reject) =>
    fromBuffer(
      bytes,
      { lazyEntries: true, validateEntrySizes: true },
      (error, file) => (error || !file ? reject(badWorkbook()) : resolve(file)),
    ),
  );
  await new Promise<void>((resolve, reject) => {
    let total = 0;
    const names = new Set<string>();
    const fail = () => {
      clearTimeout(timer);
      zip.close();
      reject(badWorkbook());
    };
    const timer = setTimeout(fail, 4_000);
    zip.on("error", fail);
    zip.on("end", () => {
      clearTimeout(timer);
      if (!names.has("[Content_Types].xml") || !names.has("xl/workbook.xml"))
        fail();
      else resolve();
    });
    zip.on("entry", (entry) => {
      if (entry.fileName.endsWith("/") && entry.uncompressedSize === 0) {
        zip.readEntry();
        return;
      }
      if (
        !part.test(entry.fileName) ||
        names.has(entry.fileName) ||
        total + entry.uncompressedSize > maxInflatedBytes
      ) {
        fail();
        return;
      }
      names.add(entry.fileName);
      zip.openReadStream(entry, (error, stream) => {
        if (error || !stream) return fail();
        const chunks: Buffer[] = [];
        stream.on("error", fail);
        stream.on("data", (chunk: Buffer) => {
          total += chunk.length;
          if (total > maxInflatedBytes) {
            stream.destroy();
            fail();
          } else chunks.push(chunk);
        });
        stream.on("end", () => {
          const xml = Buffer.concat(chunks).toString("utf8");
          if (
            /<!(?:DOCTYPE|ENTITY)|TargetMode\s*=\s*["']External|<(?:\w+:)?(?:f|oleObject|externalLink|mergeCell)[\s/>]/iu.test(
              xml,
            )
          )
            return fail();
          if (entry.fileName.startsWith("xl/worksheets/")) {
            let cells = 0;
            for (const match of xml.matchAll(
              /<(?:\w+:)?(c|row)\b([^>]*)>/giu,
            )) {
              const address = /(?:^|\s)r\s*=\s*(["'])([A-Z]*)(\d+)\1/iu.exec(
                match[2]!,
              );
              if (
                !address ||
                address[2]!.length > 1 ||
                address[2]!.toUpperCase() > "H" ||
                Number(address[3]) < 1 ||
                Number(address[3]) > maxBulkRows + 1 ||
                (match[1]!.toLowerCase() === "c" &&
                  ++cells > 8 * (maxBulkRows + 1))
              )
                return fail();
            }
            for (const match of xml.matchAll(
              /<(?:\w+:)?col\b[^>]*\bmax\s*=\s*(["'])(\d+)\1/giu,
            ))
              if (Number(match[2]) > 8) return fail();
          }
          zip.readEntry();
        });
      });
    });
    if (zip.entryCount > 32) fail();
    else zip.readEntry();
  });
}

export async function readWorkbook(
  base64: string,
  operation: BulkOperation,
  category?: IdentityCategory,
) {
  if (
    !base64 ||
    base64.length > Math.ceil(maxWorkbookBytes / 3) * 4 ||
    !/^[a-z0-9+/]+={0,2}$/iu.test(base64)
  )
    throw new BadRequestException("Choose an Excel workbook up to 700 KB.");
  const bytes = Buffer.from(base64, "base64");
  if (bytes.length > maxWorkbookBytes)
    throw new BadRequestException("Choose an Excel workbook up to 700 KB.");
  const workbook = new ExcelJS.Workbook();
  try {
    await inspectArchive(bytes);
    await workbook.xlsx.load(bytes as unknown as ExcelJS.Buffer);
  } catch {
    throw badWorkbook();
  }
  const meta = workbook.getWorksheet("Template");
  const input = workbook.getWorksheet("Input");
  if (
    !input ||
    !meta ||
    workbook.worksheets.length > 3 ||
    workbook.worksheets.some(
      (sheet) => !["Input", "Instructions", "Template"].includes(sheet.name),
    ) ||
    meta.getCell("A1").value !== version ||
    meta.getCell("B1").value !== operation ||
    meta.getCell("C1").value !== (category ?? null)
  )
    throw new BadRequestException(
      "Download the current template for the selected operation and category.",
    );
  const columns = inputColumns[operation];
  if (
    input.rowCount > maxBulkRows + 1 ||
    input.columnCount !== columns.length ||
    !columns.every(
      (column, index) => input.getRow(1).getCell(index + 1).value === column,
    )
  )
    throw new BadRequestException(
      "Keep the template headings unchanged and use up to 10,000 records.",
    );
  const rows: WorkbookRow[] = [];
  input.eachRow((row, number) => {
    if (number === 1) return;
    let invalidCell = false;
    const cells = columns.map((column, index) => {
      const value = row.getCell(index + 1).value;
      if (value === null) return "";
      if (
        value instanceof Date &&
        ["Starts At", "Ends At"].includes(column) &&
        Number.isFinite(value.getTime())
      )
        return value.toISOString();
      if (typeof value === "string" && value.length <= maxCellLength)
        return value;
      invalidCell = true;
      return "";
    });
    if (invalidCell || cells.some(Boolean))
      rows.push({ number, cells, invalidCell });
  });
  if (!rows.length)
    throw new BadRequestException("Add records to the Input worksheet.");
  return rows;
}

export async function writeWorkbook(
  name: string,
  headings: readonly string[],
  rows: Iterable<readonly string[]>,
) {
  const workbook = new ExcelJS.Workbook();
  formatSheet(workbook.addWorksheet(name), headings, rows);
  return Buffer.from(await workbook.xlsx.writeBuffer());
}

function formatSheet(
  sheet: ExcelJS.Worksheet,
  headings: readonly string[],
  rows: Iterable<readonly string[]>,
) {
  sheet.views = [{ state: "frozen", ySplit: 1 }];
  sheet.columns = headings.map((header) => ({
    header,
    width: Math.max(24, header.length + 4),
    style: { numFmt: "@" },
  }));
  sheet.getRow(1).font = { bold: true };
  for (const row of rows) sheet.addRow([...row]);
}

export async function template(
  operation: BulkOperation,
  category?: IdentityCategory,
  rows: readonly (readonly string[])[] = [],
) {
  const workbook = new ExcelJS.Workbook();
  formatSheet(workbook.addWorksheet("Input"), inputColumns[operation], rows);
  formatSheet(
    workbook.addWorksheet("Instructions"),
    ["Instructions"],
    [
      ["Enter one record per row in Input and leave the headings unchanged."],
      [
        "Paste identifiers and usernames as text to preserve all characters and leading zeros.",
      ],
      ["Use an ISO 8601 timestamp with a time zone for validity dates."],
      [
        "Use institution or institution:staff,faculty for institutional scope, self for self scope, or resource:scope-type:resource-id for a registered scope.",
      ],
      ["Keep any workbook with temporary passwords private."],
      ["Example institutional ID (instructions only): 00001234567890123456"],
      [
        "Leave the username blank to request a proposed username for new users.",
      ],
    ],
  );
  const metadata = workbook.addWorksheet("Template", { state: "hidden" });
  metadata.addRow([version, operation, category]);
  return Buffer.from(await workbook.xlsx.writeBuffer());
}
