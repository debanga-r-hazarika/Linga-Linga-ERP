import { PassThrough } from "node:stream";
import { BadRequestException } from "@nestjs/common";
import {
  bulkInputColumns as inputColumns,
  type AttributeDefinition,
  type BulkOperation,
  type IdentityCategory,
} from "@great/shared";
import ExcelJS from "exceljs";
import { fromBuffer, type ZipFile } from "yauzl";

export const maxWorkbookBytes = 700_000;
export const maxBulkRows = 10_000;
const maxInflatedBytes = 12 * 1024 * 1024;
const maxCellLength = 512;
const maxWorkbookColumns = 26;
const maxArchiveEntries = 64;
const version = "great-erp/iam-bulk/1";
const resetColumn = "Security: Temporary Password";
const operationColumns = {
  affiliationCode: "Organization: Add Unit Code",
  grantProfile: "Access: Add Profile ID",
  grantScope: "Access: Scope",
  removeProfile: "Access: Remove Profile ID",
} as const;
type RowOperation = Record<keyof typeof operationColumns, string>;
const createVersion = "great-erp/iam-bulk/2";

export type WorkbookRow = {
  number: number;
  cells: string[];
  invalidCell?: boolean;
  attributes?: Record<string, string>;
  profile?: Record<string, string>;
  resetInput?: string;
  resetRequested?: boolean;
  operation?: RowOperation;
};

function badWorkbook(
  message = "Use a valid, unmodified .xlsx template without formulas or external content.",
) {
  return new BadRequestException(message);
}

function sheetLabel(entryName: string) {
  const match = /sheet(\d+)\.xml/iu.exec(entryName);
  return match ? `worksheet ${match[1]}` : entryName;
}

function inspectXmlEntry(entryName: string, xml: string) {
  if (/<!(?:DOCTYPE|ENTITY)/iu.test(xml))
    throw badWorkbook(
      `Disallowed XML declaration (DOCTYPE or ENTITY) found in ${entryName}.`,
    );
  if (/<(?:\w+:)?(?:oleObject|externalLink)[\s/>]/iu.test(xml))
    throw badWorkbook(
      `Embedded objects or external workbook links are not allowed (found in ${entryName}).`,
    );
  if (/<(?:\w+:)?mergeCell[\s/>]/iu.test(xml))
    throw badWorkbook(
      `Merged cells are not allowed (found in ${sheetLabel(entryName)}). Unmerge all cells and try again.`,
    );
  if (/<(?:\w+:)?f[\s/>]/iu.test(xml)) {
    const formulaMatch =
      /<(?:\w+:)?c\b[^>]*\br\s*=\s*(["'])([A-Z]+\d+)\1[^>]*>(?:(?!<\/(?:\w+:)?c>).)*?<(?:\w+:)?f[\s/>]/isu.exec(
        xml,
      );
    throw badWorkbook(
      `Formulas are not allowed in uploaded workbooks (found in ${sheetLabel(entryName)}${
        formulaMatch ? ` at cell ${formulaMatch[2]}` : ""
      }). Paste plain values instead.`,
    );
  }
  if (/TargetMode\s*=\s*["']External/iu.test(xml)) {
    const isWorksheetRels =
      /^xl\/worksheets\/_rels\/sheet\d+\.xml\.rels$/iu.test(entryName);
    const rels = [...xml.matchAll(/<(?:\w+:)?Relationship\b([^>]*)>/giu)];
    if (!rels.length)
      throw badWorkbook(
        `Remove external hyperlinks or remote references from ${entryName}.`,
      );
    for (const rel of rels) {
      const attrs = rel[1] ?? "";
      if (!/TargetMode\s*=\s*(["'])External\1/iu.test(attrs)) continue;
      const type =
        /(?:^|\s)Type\s*=\s*(["'])([^"']*)\1/iu.exec(attrs)?.[2] ?? "";
      const target =
        /(?:^|\s)Target\s*=\s*(["'])([^"']*)\1/iu.exec(attrs)?.[2] ?? "";
      const benignMailto =
        isWorksheetRels &&
        /\/hyperlink$/iu.test(type) &&
        /^mailto:[^\s<>"]+$/iu.test(target.trim());
      if (!benignMailto)
        throw badWorkbook(
          `Remove external hyperlinks or remote references from ${entryName}${
            target ? ` (${target.slice(0, 80)})` : ""
          }.`,
        );
    }
  }
  if (/^xl\/worksheets\/sheet\d+\.xml$/iu.test(entryName)) {
    let cells = 0;
    let rows = 0;
    const label = sheetLabel(entryName);
    for (const match of xml.matchAll(/<(?:\w+:)?(c|row)\b([^>]*)>/giu)) {
      const tag = match[1]!.toLowerCase();
      if (tag === "row" && ++rows > maxBulkRows + 1)
        throw badWorkbook(
          `${label} exceeds the ${maxBulkRows.toLocaleString()}-record limit.`,
        );
      if (tag === "c" && ++cells > maxWorkbookColumns * (maxBulkRows + 1))
        throw badWorkbook(
          `${label} exceeds the maximum allowed number of cells.`,
        );
      const attrs = match[2]!;
      const rawRef = /(?:^|\s)r\s*=\s*(["'])([^"']*)\1/iu.exec(attrs);
      if (!rawRef) {
        if (tag === "c")
          throw badWorkbook(`Invalid cell coordinate in ${label}.`);
        continue;
      }
      const address = /^([A-Z]*)(\d+)$/iu.exec(rawRef[2]!);
      if (!address)
        throw badWorkbook(`Invalid cell reference "${rawRef[2]}" in ${label}.`);
      const col = address[1]!.toUpperCase();
      const rowNum = Number(address[2]);
      if (tag === "c" && (!col || col.length > 1 || col > "Z"))
        throw badWorkbook(
          `Cell ${rawRef[2]} in ${label} is outside supported columns A–Z. Keep up to 26 columns.`,
        );
      if (rowNum < 1 || rowNum > maxBulkRows + 1)
        throw badWorkbook(
          `Row ${rowNum} in ${label} exceeds the ${maxBulkRows.toLocaleString()}-record limit.`,
        );
    }
  }
}

const part =
  /^(?:\[Content_Types\]\.xml|_rels\/\.rels|docProps\/(?:app|core|custom)\.xml|xl\/(?:workbook\.xml|_rels\/workbook\.xml\.rels|styles\.xml|sharedStrings\.xml|calcChain\.xml|metadata\.xml|theme\/theme\d+\.xml|richData\/[a-z0-9_-]+\.xml|worksheets\/(?:_rels\/sheet\d+\.xml\.rels|sheet\d+\.xml)))$/iu;

function unsupportedPartError(fileName: string) {
  if (/vbaProject|activeX/iu.test(fileName))
    return badWorkbook(
      `Macros and ActiveX controls (${fileName}) are not allowed in uploaded workbooks.`,
    );
  if (/embeddings/iu.test(fileName))
    return badWorkbook(
      `Embedded files or objects (${fileName}) are not allowed in uploaded workbooks.`,
    );
  if (/externalLinks/iu.test(fileName))
    return badWorkbook(
      `External workbook links (${fileName}) are not allowed. Replace external references with plain values.`,
    );
  return badWorkbook(
    `Unsupported workbook component "${fileName}". Remove drawings, attachments, comments, or printer settings and save as a standard .xlsx workbook.`,
  );
}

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
    let settled = false;
    const names = new Set<string>();
    const fail = (error: BadRequestException = badWorkbook()) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        zip.close();
      } catch {
        // Ignore close errors after aborting archive inspection.
      }
      reject(error);
    };
    const timer = setTimeout(
      () => fail(badWorkbook("Timed out inspecting the .xlsx archive.")),
      4_000,
    );
    zip.on("error", () => fail());
    zip.on("end", () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (!names.has("[Content_Types].xml") || !names.has("xl/workbook.xml"))
        reject(
          badWorkbook(
            "Invalid .xlsx file: required workbook manifest entries are missing.",
          ),
        );
      else resolve();
    });
    zip.on("entry", (entry) => {
      if (settled) return;
      if (entry.fileName.endsWith("/") && entry.uncompressedSize === 0) {
        zip.readEntry();
        return;
      }
      if (names.has(entry.fileName)) {
        fail(badWorkbook(`Duplicate archive entry "${entry.fileName}" found.`));
        return;
      }
      if (!part.test(entry.fileName)) {
        fail(unsupportedPartError(entry.fileName));
        return;
      }
      if (total + entry.uncompressedSize > maxInflatedBytes) {
        fail(
          badWorkbook(
            "Workbook uncompressed content exceeds the 12 MB safety limit.",
          ),
        );
        return;
      }
      names.add(entry.fileName);
      zip.openReadStream(entry, (error, stream) => {
        if (error || !stream) return fail();
        const chunks: Buffer[] = [];
        stream.on("error", () => fail());
        stream.on("data", (chunk: Buffer) => {
          total += chunk.length;
          if (total > maxInflatedBytes) {
            stream.destroy();
            fail(
              badWorkbook(
                "Workbook uncompressed content exceeds the 12 MB safety limit.",
              ),
            );
          } else chunks.push(chunk);
        });
        stream.on("end", () => {
          if (settled) return;
          try {
            inspectXmlEntry(
              entry.fileName,
              Buffer.concat(chunks).toString("utf8"),
            );
            zip.readEntry();
          } catch (xmlError) {
            fail(
              xmlError instanceof BadRequestException
                ? xmlError
                : badWorkbook(),
            );
          }
        });
      });
    });
    if (zip.entryCount > maxArchiveEntries)
      fail(
        badWorkbook(
          `Workbook contains too many archive entries (${zip.entryCount}; max ${maxArchiveEntries}).`,
        ),
      );
    else zip.readEntry();
  });
}

export function readGrid(
  raw: unknown,
  operation: BulkOperation,
): WorkbookRow[] {
  const width = inputColumns[operation].length;
  if (!Array.isArray(raw) || !raw.length || raw.length > maxBulkRows)
    throw new BadRequestException("Enter between 1 and 10,000 grid rows.");
  const rows: WorkbookRow[] = [];
  raw.forEach((row: unknown, index) => {
    if (
      !Array.isArray(row) ||
      row.length !== width ||
      row.some(
        (cell: unknown) =>
          typeof cell !== "string" || cell.length > maxCellLength,
      )
    )
      throw new BadRequestException(
        "Check the columns and text length in row " + (index + 1) + ".",
      );
    if (row.some(Boolean))
      rows.push({ number: index + 1, cells: row as string[] });
  });
  if (!rows.length) throw new BadRequestException("Enter at least one row.");
  return rows;
}

async function loadSafeWorkbook(base64: string) {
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
  } catch (error) {
    if (error instanceof BadRequestException) throw error;
    throw badWorkbook(
      "Could not parse the .xlsx workbook. Re-save it as a standard Excel (.xlsx) file and try again.",
    );
  }
  return workbook;
}

function extractPlainText(value: unknown): string | undefined {
  if (typeof value === "string") return value;
  if (value && typeof value === "object") {
    if ("richText" in value && Array.isArray(value.richText)) {
      const parts: string[] = [];
      for (const item of value.richText) {
        if (!item || typeof item !== "object" || typeof item.text !== "string")
          return undefined;
        parts.push(item.text);
      }
      return parts.join("");
    }
    if ("hyperlink" in value && "text" in value) {
      const link = value.hyperlink;
      if (typeof link === "string" && link && !/^mailto:/iu.test(link.trim()))
        return undefined;
      return extractPlainText(value.text);
    }
  }
  return undefined;
}

function extractCellText(
  value: ExcelJS.CellValue,
  options: { dateMode: "none" | "iso" | "dateOnly"; yearAllowed: boolean },
) {
  if (value === null || value === undefined)
    return { text: "", invalid: false };
  const plain = extractPlainText(value);
  if (plain !== undefined && plain.length <= maxCellLength)
    return { text: plain, invalid: false };
  if (
    options.dateMode !== "none" &&
    value instanceof Date &&
    Number.isFinite(value.valueOf())
  ) {
    const iso = value.toISOString();
    return {
      text: options.dateMode === "dateOnly" ? iso.slice(0, 10) : iso,
      invalid: false,
    };
  }
  if (
    options.yearAllowed &&
    typeof value === "number" &&
    Number.isInteger(value)
  )
    return { text: String(value), invalid: false };
  return { text: "", invalid: true };
}

export async function inspectWorkbookColumns(base64: string) {
  const workbook = await loadSafeWorkbook(base64);
  const sheets = workbook.worksheets.filter(
    (sheet) => sheet.state === "visible" && sheet.rowCount && sheet.columnCount,
  );
  if (!sheets.length)
    throw new BadRequestException("The workbook has no usable worksheets.");
  return sheets.map((sheet) => ({
    id: sheet.id,
    name: sheet.name,
    rows: sheet.rowCount,
    columns: Array.from({ length: sheet.columnCount }, (_, index) => {
      const text = extractPlainText(sheet.getRow(1).getCell(index + 1).value);
      return text && text.trim() && text.length <= 120
        ? text.trim()
        : "Column " + (index + 1);
    }),
  }));
}

export async function readMappedWorkbook(
  base64: string,
  operation: BulkOperation,
  configuration: unknown,
): Promise<WorkbookRow[]> {
  const workbook = await loadSafeWorkbook(base64);
  if (
    typeof configuration !== "object" ||
    !configuration ||
    Array.isArray(configuration)
  )
    throw new BadRequestException(
      "Choose the source worksheet and column mappings.",
    );
  const {
    sheetId,
    header,
    columns,
    attributeColumns,
    profileColumns,
    resetColumn: mappedResetColumn,
    operationColumns: mappedOperationColumns,
  } = configuration as Record<string, unknown>;
  const sheet =
    typeof sheetId === "number" &&
    Number.isInteger(sheetId) &&
    workbook.getWorksheet(sheetId);
  const headings = inputColumns[operation];
  const validCol = (value: unknown): value is number =>
    typeof value === "number" &&
    Number.isInteger(value) &&
    value >= 0 &&
    value <= (sheet ? sheet.columnCount : 0);
  const parseOptionalMap = (
    raw: unknown,
    keyPattern: RegExp,
  ): [string, number][] => {
    if (raw === undefined) return [];
    if (typeof raw !== "object" || !raw || Array.isArray(raw))
      throw new BadRequestException(
        "Choose valid source columns for the selected operation.",
      );
    const entries = Object.entries(raw as Record<string, unknown>);
    if (entries.length > 20)
      throw new BadRequestException(
        "Choose valid source columns for the selected operation.",
      );
    return entries.map(([key, value]) => {
      if (!keyPattern.test(key) || !validCol(value))
        throw new BadRequestException(
          "Choose valid source columns for the selected operation.",
        );
      return [key, value];
    });
  };
  if (
    !sheet ||
    sheet.state !== "visible" ||
    typeof header !== "boolean" ||
    !Array.isArray(columns) ||
    columns.length !== headings.length ||
    columns.some((value: unknown) => !validCol(value))
  )
    throw new BadRequestException(
      "Choose valid source columns for the selected operation.",
    );
  const attrMap = parseOptionalMap(
    attributeColumns,
    /^[a-z][a-z0-9_]{2,47}$/u,
  ).filter(([, col]) => col > 0);
  const profMap = parseOptionalMap(
    profileColumns,
    /^[A-Za-z][A-Za-z0-9]{1,47}$/u,
  ).filter(([, col]) => col > 0);
  if (
    (attrMap.length || profMap.length) &&
    operation !== "create" &&
    operation !== "update"
  )
    throw new BadRequestException(
      "Attribute and identity field mapping is only supported for create and update operations.",
    );
  if (
    mappedResetColumn !== undefined &&
    (!validCol(mappedResetColumn) ||
      (mappedResetColumn > 0 && operation !== "update"))
  )
    throw new BadRequestException(
      "Choose valid source columns for the selected operation.",
    );
  const opEntries = parseOptionalMap(
    mappedOperationColumns,
    /^(?:affiliationCode|grantProfile|grantScope|removeProfile)$/u,
  ).filter(([, col]) => col > 0);
  if (opEntries.length && operation !== "update")
    throw new BadRequestException(
      "Row override mapping is only supported for update operations.",
    );
  const allMapped = [
    ...columns.filter((column) => column > 0),
    ...attrMap.map(([, col]) => col),
    ...profMap.map(([, col]) => col),
    ...(typeof mappedResetColumn === "number" && mappedResetColumn > 0
      ? [mappedResetColumn]
      : []),
    ...opEntries.map(([, col]) => col),
  ];
  if (allMapped.length !== new Set(allMapped).size)
    throw new BadRequestException("Map each source column to one field.");
  const readCellText = (
    row: ExcelJS.Row,
    source: number,
    dateMode: "none" | "iso" | "dateOnly",
    yearAllowed: boolean,
  ) =>
    source
      ? extractCellText(row.getCell(source).value, { dateMode, yearAllowed })
      : { text: "", invalid: false };
  const output: WorkbookRow[] = [];
  sheet.eachRow((row, number) => {
    if (number === 1 && header) return;
    let invalidCell = false;
    const cells = columns.map((source, index) => {
      const heading: string = headings[index]!;
      const cell = readCellText(
        row,
        source,
        ["Starts At", "Ends At"].includes(heading) ? "iso" : "none",
        heading === "Original Year",
      );
      if (cell.invalid) invalidCell = true;
      return cell.text;
    });
    const attributes = attrMap.length
      ? Object.fromEntries(
          attrMap.map(([key, col]) => {
            const cell = readCellText(row, col, "dateOnly", false);
            if (cell.invalid) invalidCell = true;
            return [key, cell.text];
          }),
        )
      : undefined;
    const profile = profMap.length
      ? Object.fromEntries(
          profMap.map(([key, col]) => {
            const cell = readCellText(row, col, "dateOnly", false);
            if (cell.invalid) invalidCell = true;
            return [key, cell.text];
          }),
        )
      : undefined;
    const resetCell =
      operation === "update" &&
      typeof mappedResetColumn === "number" &&
      mappedResetColumn > 0
        ? readCellText(row, mappedResetColumn, "none", false)
        : undefined;
    if (resetCell?.invalid) invalidCell = true;
    const rowOp = opEntries.length
      ? (Object.fromEntries(
          (
            Object.keys(operationColumns) as (keyof typeof operationColumns)[]
          ).map((key) => {
            const mapped = opEntries.find(([entry]) => entry === key);
            if (!mapped) return [key, ""];
            const cell = readCellText(row, mapped[1], "none", false);
            if (cell.invalid) invalidCell = true;
            return [key, cell.text];
          }),
        ) as RowOperation)
      : undefined;
    if (
      invalidCell ||
      cells.some(Boolean) ||
      Object.values(attributes ?? {}).some(Boolean) ||
      Object.values(profile ?? {}).some(Boolean) ||
      Boolean(resetCell?.text) ||
      Object.values(rowOp ?? {}).some(Boolean)
    )
      output.push({
        number,
        cells,
        invalidCell,
        ...(attributes ? { attributes } : {}),
        ...(profile ? { profile } : {}),
        ...(resetCell !== undefined ? { resetInput: resetCell.text } : {}),
        ...(rowOp ? { operation: rowOp } : {}),
      });
  });
  if (!output.length || output.length > maxBulkRows)
    throw new BadRequestException(
      "Map at least one record and use up to 10,000 rows.",
    );
  return output;
}

export async function readWorkbook(
  base64: string,
  operation: BulkOperation,
  category?: IdentityCategory,
) {
  const workbook = await loadSafeWorkbook(base64);
  const meta = workbook.getWorksheet("Template");
  const input = workbook.getWorksheet("Input");
  if (!input || !meta)
    throw new BadRequestException(
      'This workbook does not match the versioned template (missing Input or Template worksheet). Use "Excel workbook with mapped columns" for custom sheets.',
    );
  const unexpectedSheet = workbook.worksheets.find(
    (sheet) => !["Input", "Instructions", "Template"].includes(sheet.name),
  );
  if (workbook.worksheets.length > 3 || unexpectedSheet)
    throw new BadRequestException(
      unexpectedSheet
        ? `Remove unexpected worksheet "${unexpectedSheet.name}" or switch to "Excel workbook with mapped columns".`
        : "Download the current template for the selected operation and category.",
    );
  const tplVersion = meta.getCell("A1").value;
  const tplOp = meta.getCell("B1").value;
  const tplCat = meta.getCell("C1").value ?? null;
  if (
    tplVersion !== (operation === "create" ? createVersion : version) ||
    tplOp !== operation ||
    tplCat !== (category ?? null)
  )
    throw new BadRequestException(
      typeof tplOp === "string"
        ? `This template is for "${tplOp}${typeof tplCat === "string" ? ` / ${tplCat}` : ""}", not "${operation}${category ? ` / ${category}` : ""}". Download a fresh template or switch to "Excel workbook with mapped columns".`
        : "Download the current template for the selected operation and category.",
    );
  const baseColumns = inputColumns[operation];
  const headerRow = input.getRow(1);
  let headerColumnCount = input.columnCount;
  while (headerColumnCount > baseColumns.length) {
    const trailing = headerRow.getCell(headerColumnCount).value;
    if (trailing !== null && trailing !== undefined && trailing !== "") break;
    headerColumnCount--;
  }
  const extra = Array.from(
    { length: Math.max(0, headerColumnCount - baseColumns.length) },
    (_, index) => headerRow.getCell(baseColumns.length + index + 1).value,
  );
  if (
    extra.length &&
    ((operation !== "create" && operation !== "update") ||
      new Set(extra).size !== extra.length ||
      extra.some(
        (name) =>
          typeof name !== "string" ||
          (!(
            operation === "update" &&
            [resetColumn, ...Object.values(operationColumns)].includes(name)
          ) &&
            !/^(?:Attribute: [a-z][a-z0-9_]{2,47}|Identity: [A-Za-z][A-Za-z0-9]{1,47})$/u.test(
              name,
            )),
      ))
  )
    throw new BadRequestException(
      "Use configured attribute keys from the current template.",
    );
  const columns = [...baseColumns, ...(extra as string[])];
  if (
    input.rowCount > maxBulkRows + 1 ||
    headerColumnCount !== columns.length ||
    !columns.every(
      (column, index) => headerRow.getCell(index + 1).value === column,
    )
  )
    throw new BadRequestException(
      "Keep the template headings unchanged and use up to 10,000 records.",
    );
  const rows: WorkbookRow[] = [];
  input.eachRow((row, number) => {
    if (number === 1) return;
    for (let col = columns.length + 1; col <= input.columnCount; col++) {
      const stray = row.getCell(col).value;
      if (stray !== null && stray !== undefined && stray !== "")
        throw new BadRequestException(
          `Row ${number} contains data in column ${col} without a template heading. Keep only the template columns.`,
        );
    }
    let invalidCell = false;
    const cells = columns.map((column, index) => {
      const cell = extractCellText(row.getCell(index + 1).value, {
        dateMode: ["Starts At", "Ends At"].includes(column)
          ? "iso"
          : column.startsWith("Identity: ") || column.startsWith("Attribute: ")
            ? "dateOnly"
            : "none",
        yearAllowed: column === "Original Year",
      });
      if (cell.invalid) invalidCell = true;
      return cell.text;
    });
    if (invalidCell || cells.some(Boolean))
      rows.push({
        number,
        cells: cells.slice(0, baseColumns.length),
        invalidCell,
        operation:
          operation === "update" &&
          Object.values(operationColumns).some((column) =>
            columns.includes(column),
          )
            ? (Object.fromEntries(
                Object.entries(operationColumns).map(([key, column]) => [
                  key,
                  cells[columns.indexOf(column)] ?? "",
                ]),
              ) as RowOperation)
            : undefined,
        resetInput:
          operation === "update" && columns.includes(resetColumn)
            ? cells[columns.indexOf(resetColumn)]
            : undefined,
        ...(extra.length
          ? {
              attributes: Object.fromEntries(
                (extra as string[]).flatMap((name, index) =>
                  name.startsWith("Attribute: ")
                    ? [
                        [
                          name.slice("Attribute: ".length),
                          cells[baseColumns.length + index]!,
                        ],
                      ]
                    : [],
                ),
              ),
              profile: Object.fromEntries(
                (extra as string[]).flatMap((name, index) =>
                  name.startsWith("Identity: ")
                    ? [
                        [
                          name.slice("Identity: ".length),
                          cells[baseColumns.length + index]!,
                        ],
                      ]
                    : [],
                ),
              ),
            }
          : {}),
      });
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
  return writeWorkbookReport([{ name, headings, rows }]);
}

export async function writeWorkbookReport(
  sheets: {
    name: string;
    headings: readonly string[];
    rows: Iterable<readonly string[]>;
  }[],
) {
  const output = new PassThrough();
  const chunks: Buffer[] = [];
  output.on("data", (chunk: Buffer) => chunks.push(chunk));
  const workbook = new ExcelJS.stream.xlsx.WorkbookWriter({
    stream: output,
    useStyles: true,
    useSharedStrings: false,
  });
  workbook.creator = "Fusion IAM";
  for (const { name, headings, rows } of sheets) {
    const sheet = workbook.addWorksheet(name, {
      views: [{ state: "frozen", ySplit: 1 }],
    });
    formatSheet(sheet, headings, []);
    sheet.getRow(1).commit();
    for (const row of rows) sheet.addRow([...row]).commit();
    sheet.commit();
  }
  await workbook.commit();
  return Buffer.concat(chunks);
}

function formatSheet(
  sheet: ExcelJS.Worksheet,
  headings: readonly string[],
  rows: Iterable<readonly string[]>,
) {
  if (!sheet.views.length) sheet.views = [{ state: "frozen", ySplit: 1 }];
  sheet.columns = headings.map((header) => ({
    header,
    width: Math.max(24, header.length + 4),
    style: { numFmt: "@" },
  }));
  sheet.autoFilter = {
    from: { row: 1, column: 1 },
    to: { row: 1, column: headings.length },
  };
  sheet.getRow(1).height = 28;
  sheet.getRow(1).eachCell((cell) => {
    cell.font = { bold: true, color: { argb: "FFFFFFFF" }, name: "Aptos" };
    cell.fill = {
      type: "pattern",
      pattern: "solid",
      fgColor: { argb: "FF751C34" },
    };
    cell.alignment = { vertical: "middle" };
  });
  for (const row of rows) sheet.addRow([...row]);
}

export async function template(
  operation: BulkOperation,
  category?: IdentityCategory,
  rows: readonly (readonly string[])[] = [],
  attributes: AttributeDefinition[] = [],
  fields: { key: string; label: string; input: string }[] = [],
  affiliations: { code: string; name: string }[] = [],
  includeReset = false,
  includeOverrides = false,
) {
  const workbook = new ExcelJS.Workbook();
  const input = workbook.addWorksheet("Input");
  const columns = [
    ...inputColumns[operation],
    ...(includeReset ? [resetColumn] : []),
    ...(includeOverrides ? Object.values(operationColumns) : []),
    ...fields.map(({ key }) => "Identity: " + key),
    ...attributes.map((definition) => "Attribute: " + definition.key),
  ];
  if (columns.length > maxWorkbookColumns)
    throw new BadRequestException("Select up to 26 template columns.");
  formatSheet(input, columns, rows);
  attributes.forEach((field, index) => {
    const options =
      field.type === "boolean"
        ? ["true", "false"]
        : field.type === "select"
          ? field.options
          : [];
    const inline = options.join(",");
    if (
      !inline ||
      inline.length > 240 ||
      options.some((option) => /[",\r\n]/u.test(option))
    )
      return;
    for (let row = 2; row <= 128; row++) {
      input.getCell(
        row,
        inputColumns[operation].length +
          Number(includeReset) +
          (includeOverrides ? Object.keys(operationColumns).length : 0) +
          fields.length +
          index +
          1,
      ).dataValidation = {
        type: "list",
        allowBlank: true,
        formulae: ['"' + inline + '"'],
        showErrorMessage: true,
        errorTitle: "Select an allowed value",
        error: "Use a value from the configured list.",
      };
    }
  });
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
      [
        "For creation, use a unique row reference, an authorized affiliation code and the original enrollment or joining year when required.",
      ],
      ["University IDs are allocated during processing."],
      ...(includeOverrides
        ? [
            [
              "Per-row operation details override shared settings. Leave blank to use the shared setting, or enter #KEEP to skip the corresponding action on this row. Enter profile IDs and supported scopes.",
            ],
          ]
        : []),
      ...(includeReset
        ? [
            [
              "Temporary Password applies only to selected rows. Leave blank to preserve credentials, use GENERATE for a unique temporary password, or enter an approved temporary password.",
            ],
          ]
        : []),
      ...(operation === "create"
        ? [
            [
              "Example (do not paste this instruction into Input): Display Name | input-01 | example.user | unique temporary password | approved affiliation code | 2026",
            ],
          ]
        : []),
      ...(affiliations.length
        ? [
            [
              "Example authorized affiliations. Search Configuration for additional active units.",
            ],
            ...affiliations.map(({ code, name }) => [code + " · " + name]),
          ]
        : []),
      ...fields.map(({ label, key, input }) => [
        label +
          " (" +
          key +
          ") · " +
          input +
          (input === "date" ? " · YYYY-MM-DD" : "") +
          " · Optional",
      ]),
      [
        "Identity columns use #CLEAR to remove an optional value. Blank cells leave existing values unchanged.",
      ],
      [
        "Attribute columns use their stable keys. Leave empty cells unchanged on update. Use #CLEAR to remove an optional value. Enter true or false for a Boolean or separate multiple selections with |.",
      ],
      ...attributes.map((definition) => [
        definition.label +
          " (" +
          definition.key +
          ") · " +
          definition.type +
          (definition.required ? " · Required" : "") +
          (definition.options.length
            ? " · " + definition.options.join(" | ")
            : ""),
      ]),
      [
        "Leave the username blank to request a proposed username for new users.",
      ],
    ],
  );
  const metadata = workbook.addWorksheet("Template", { state: "hidden" });
  metadata.addRow([
    operation === "create" ? createVersion : version,
    operation,
    category,
  ]);
  return Buffer.from(await workbook.xlsx.writeBuffer());
}
