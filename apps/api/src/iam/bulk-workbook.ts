import { PassThrough } from "node:stream";
import { BadRequestException } from "@nestjs/common";
import {
  bulkInputColumns as inputColumns,
  bulkTextTransforms,
  applyBulkTextTransform,
  type BulkTextTransform,
  type AttributeDefinition,
  type BulkOperation,
  type BulkWard,
  type IdentityCategory,
} from "@great/shared";
import ExcelJS from "exceljs";
import { fromBuffer, type ZipFile } from "yauzl";
import { parseDelimitedFile } from "./bulk-csv.js";

export const maxWorkbookBytes = 1_500_000;
export const maxBulkRows = 10_000;
const maxSheetRows = maxBulkRows + 50;
const maxInflatedBytes = 24 * 1024 * 1024;
const maxCellLength = 512;
const maxWorkbookColumns = 26;
const maxArchiveEntries = 64;
const version = "great-erp/iam-bulk/1";
export const existingPersonColumn = "Same Person University ID";
export const parentWardColumns = [
  "Ward University IDs",
  "Ward Relationship",
  "Ward Expires At",
] as const;
const relatedRecordsSheet = "Related Records";

function relatedWardHeadings(operation: BulkOperation) {
  return [
    operation === "create" ? "Row Reference" : "Institutional ID",
    "Ward University ID",
    "Ward Relationship",
    "Ward Expires At",
  ];
}

const resetColumn = "Security: Temporary Password";
const operationColumns = {
  affiliationCode: "Organization: Add Unit Code",
  grantProfile: "Access: Add Profile ID",
  grantScope: "Access: Scope",
  removeProfile: "Access: Remove Profile ID",
  lifecycle: "Account: Lifecycle transition",
} as const;
type RowOperation = Record<keyof typeof operationColumns, string>;
const createVersion = "great-erp/iam-bulk/2";

export type WorkbookRow = {
  number: number;
  originNumber?: number;
  sourceCells?: string[];
  wardFields?: string[];
  relatedWards?: BulkWard[];
  existingPersonReference?: string;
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
  if (/<(?:\w+:)?mergeCell[\s/>]/iu.test(xml)) {
    const mergeMatch =
      /<(?:\w+:)?mergeCell\b[^>]*\bref\s*=\s*(["'])([^"']+)\1/iu.exec(xml);
    throw badWorkbook(
      `Merged cells are not allowed (found in ${sheetLabel(entryName)}${
        mergeMatch ? ` at range ${mergeMatch[2]}` : ""
      }). Unmerge all cells and try again.`,
    );
  }
  const cellFormulaMatch =
    /<(?:\w+:)?c\b([^>]*)>(?:(?!<\/(?:\w+:)?c>).)*?<(?:\w+:)?f(?:[\s/>]|$)/isu.exec(
      xml,
    );
  if (cellFormulaMatch) {
    const coordMatch = /(?:^|\s)r\s*=\s*(["'])([A-Z]+\d+)\1/iu.exec(
      cellFormulaMatch[1] ?? "",
    );
    throw badWorkbook(
      `Formulas are not allowed in uploaded workbooks (found in ${sheetLabel(entryName)}${
        coordMatch ? ` at cell ${coordMatch[2]}` : ""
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
      if (tag === "row" && ++rows > maxSheetRows)
        throw badWorkbook(
          `${label} exceeds the ${maxBulkRows.toLocaleString()}-record limit.`,
        );
      if (tag === "c" && ++cells > maxWorkbookColumns * maxSheetRows)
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
      if (rowNum < 1 || rowNum > maxSheetRows)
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
            "Workbook uncompressed content exceeds the 24 MiB safety limit.",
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
                "Workbook uncompressed content exceeds the 24 MiB safety limit.",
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

export function preparedGridFields(raw: unknown): string[] {
  if (raw === undefined) return [];
  if (
    !Array.isArray(raw) ||
    raw.length > 20 ||
    raw.some(
      (field) =>
        typeof field !== "string" ||
        !/^(?:Identity: [A-Za-z][A-Za-z0-9]{1,47}|Attribute: [a-z][a-z0-9_]{2,47})$/u.test(
          field,
        ),
    ) ||
    new Set(raw).size !== raw.length
  )
    throw new BadRequestException(
      "Use up to 20 authorized identity or custom field columns.",
    );
  return raw;
}

export function readGrid(
  raw: unknown,
  operation: BulkOperation,
  fields: string[] = [],
): WorkbookRow[] {
  if (fields.length && operation !== "create" && operation !== "update")
    throw new BadRequestException(
      "Identity and custom fields require an onboarding or update operation.",
    );
  const baseWidth = inputColumns[operation].length;
  const width = baseWidth + fields.length;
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
    if (row.some(Boolean)) {
      const cells = row as string[];
      rows.push({
        number: index + 1,
        cells: cells.slice(0, baseWidth),
        profile: fields.length
          ? Object.fromEntries(
              fields.flatMap((field, column) =>
                field.startsWith("Identity: ")
                  ? [[field.slice(10), cells[baseWidth + column]!]]
                  : [],
              ),
            )
          : undefined,
        attributes: fields.length
          ? Object.fromEntries(
              fields.flatMap((field, column) =>
                field.startsWith("Attribute: ")
                  ? [[field.slice(11), cells[baseWidth + column]!]]
                  : [],
              ),
            )
          : undefined,
      });
    }
  });
  if (!rows.length) throw new BadRequestException("Enter at least one row.");
  return rows;
}

export function gridRecordCells(record: WorkbookRow, fields: string[]) {
  return [
    ...record.cells,
    ...fields.map((field) =>
      field.startsWith("Identity: ")
        ? (record.profile?.[field.slice(10)] ?? "")
        : (record.attributes?.[field.slice(11)] ?? ""),
    ),
  ];
}

function decodeImport(base64: string) {
  if (
    !base64 ||
    base64.length > Math.ceil(maxWorkbookBytes / 3) * 4 ||
    !/^[a-z0-9+/]+={0,2}$/iu.test(base64)
  )
    throw new BadRequestException("Choose an Excel or CSV file up to 1.5 MB.");
  const bytes = Buffer.from(base64, "base64");
  if (bytes.length > maxWorkbookBytes)
    throw new BadRequestException("Choose an Excel or CSV file up to 1.5 MB.");
  return bytes;
}

async function loadSafeWorkbook(base64: string) {
  const bytes = decodeImport(base64);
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

const documentationSheets = new Set([
  "Examples",
  "Instructions",
  "Field Dictionary",
  "Reference Data",
  relatedRecordsSheet,
]);

type ImportFormat = { csv?: boolean; delimiter?: unknown; headerRow?: unknown };

function headerIndex(raw: unknown, fallback: number) {
  const value = raw ?? fallback;
  if (
    typeof value !== "number" ||
    !Number.isInteger(value) ||
    value < 0 ||
    value > 50
  )
    throw new BadRequestException(
      "Choose a header row from 1�50, or 0 for no header.",
    );
  return value;
}

async function loadImport(base64: string, format: ImportFormat) {
  if (!format.csv) return loadSafeWorkbook(base64);
  const rows = parseDelimitedFile(
    decodeImport(base64),
    format.delimiter,
    maxSheetRows,
    maxWorkbookColumns,
    maxCellLength,
  );
  const workbook = new ExcelJS.Workbook();
  workbook.addWorksheet("CSV").addRows(rows);
  return workbook;
}

function validateHeaders(sheet: ExcelJS.Worksheet, headerRow: number) {
  if (!headerRow) return;
  if (headerRow > sheet.rowCount)
    throw new BadRequestException(
      `The header row ${headerRow} is outside worksheet "${sheet.name}".`,
    );
  const headers = new Set<string>();
  sheet.getRow(headerRow).eachCell((cell) => {
    const name = extractPlainText(cell.value)?.trim().toLowerCase();
    if (!name) return;
    if (headers.has(name))
      throw new BadRequestException(
        `Duplicate heading in worksheet "${sheet.name}" at ${cell.address}. Use unique headings.`,
      );
    headers.add(name);
  });
}

export async function inspectWorkbookColumns(
  base64: string,
  format: ImportFormat = {},
) {
  const workbook = await loadImport(base64, format);
  const headerRow = headerIndex(format.headerRow, 1);
  const sheets = workbook.worksheets.filter(
    (sheet) =>
      sheet.state === "visible" &&
      sheet.rowCount &&
      sheet.columnCount &&
      !documentationSheets.has(sheet.name),
  );
  if (!sheets.length)
    throw new BadRequestException("The workbook has no usable worksheets.");
  return sheets.map((sheet) => ({
    id: sheet.id,
    name: sheet.name,
    rows: sheet.rowCount,
    columns: Array.from({ length: sheet.columnCount }, (_, index) => {
      const text =
        headerRow && headerRow <= sheet.rowCount
          ? extractPlainText(sheet.getRow(headerRow).getCell(index + 1).value)
          : undefined;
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
  format: ImportFormat = {},
): Promise<WorkbookRow[]> {
  const workbook = await loadImport(base64, format);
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
    headerRow: requestedHeader,
    transforms,
    columns,
    attributeColumns,
    profileColumns,
    resetColumn: mappedResetColumn,
    operationColumns: mappedOperationColumns,
    wardColumns: mappedWardColumns,
    existingPersonColumn: mappedExistingPersonColumn,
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
  if (documentationSheets.has(sheet.name))
    throw new BadRequestException(
      "Select a data worksheet. Documentation and demonstration worksheets cannot be imported.",
    );
  if (
    transforms !== undefined &&
    (!Array.isArray(transforms) ||
      transforms.length !== headings.length ||
      transforms.some(
        (transform, index) =>
          !bulkTextTransforms.includes(transform) ||
          (headings[index] === "Temporary Password" &&
            transform !== "preserve"),
      ))
  )
    throw new BadRequestException(
      "Choose a supported text transformation for each mapped field. Credentials must be preserved.",
    );
  const headerRow = headerIndex(requestedHeader, header ? 1 : 0);
  validateHeaders(sheet, headerRow);
  const mandatory = operation === "create" ? [0, 1] : [0];
  if (mandatory.some((index) => !columns[index]))
    throw new BadRequestException(
      "Map the required source fields: " +
        mandatory.map((index) => headings[index]).join(", ") +
        ".",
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
    /^(?:affiliationCode|grantProfile|grantScope|removeProfile|lifecycle)$/u,
  ).filter(([, col]) => col > 0);
  if (opEntries.length && operation !== "update")
    throw new BadRequestException(
      "Row override mapping is only supported for update operations.",
    );
  const wardMapping =
    Array.isArray(mappedWardColumns) &&
    (operation === "create" || operation === "update") &&
    mappedWardColumns.length === parentWardColumns.length &&
    mappedWardColumns.every(validCol)
      ? (mappedWardColumns as number[])
      : [];
  if (mappedWardColumns !== undefined && !wardMapping.length)
    throw new BadRequestException(
      "Choose valid columns for student relationships.",
    );
  if (
    mappedExistingPersonColumn !== undefined &&
    (operation !== "create" || !validCol(mappedExistingPersonColumn))
  )
    throw new BadRequestException(
      "Choose a valid same-person reference column for onboarding.",
    );
  const personColumn =
    typeof mappedExistingPersonColumn === "number"
      ? mappedExistingPersonColumn
      : 0;
  const allMapped = [
    ...wardMapping.filter(Boolean),
    ...(personColumn ? [personColumn] : []),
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
    if (number <= headerRow) return;
    let invalidCell = false;
    const sourceCells: string[] = [];
    const cells = columns.map((source, index) => {
      const heading: string = headings[index]!;
      const cell = readCellText(
        row,
        source,
        ["Starts At", "Ends At"].includes(heading) ? "iso" : "none",
        heading === "Original Year",
      );
      if (cell.invalid) invalidCell = true;
      sourceCells.push(heading === "Temporary Password" ? "" : cell.text);
      const transform =
        (transforms as BulkTextTransform[] | undefined)?.[index] ?? "preserve";
      return applyBulkTextTransform(cell.text, transform);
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
    const personReference = readCellText(row, personColumn, "none", false);
    if (personReference.invalid) invalidCell = true;
    const wardFields = wardMapping.map((source, index) => {
      const cell = readCellText(
        row,
        source,
        index === 2 ? "iso" : "none",
        false,
      );
      if (cell.invalid) invalidCell = true;
      return cell.text;
    });
    if (
      invalidCell ||
      cells.some(Boolean) ||
      Object.values(attributes ?? {}).some(Boolean) ||
      Object.values(profile ?? {}).some(Boolean) ||
      Boolean(resetCell?.text) ||
      Object.values(rowOp ?? {}).some(Boolean) ||
      wardFields.some(Boolean) ||
      personReference.text.trim()
    )
      output.push({
        number,
        cells,
        existingPersonReference: personReference.text.trim() || undefined,
        sourceCells: number <= headerRow + 5 ? sourceCells : undefined,
        invalidCell,
        ...(attributes ? { attributes } : {}),
        ...(profile ? { profile } : {}),
        ...(resetCell !== undefined ? { resetInput: resetCell.text } : {}),
        ...(rowOp ? { operation: rowOp } : {}),
        ...(wardFields.some(Boolean) ? { wardFields } : {}),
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
  const input =
    workbook.getWorksheet("Input") ?? workbook.getWorksheet("Data Entry");
  if (!input || !meta)
    throw new BadRequestException(
      'This workbook does not match the versioned template (missing Input or Template worksheet). Use "Excel workbook with mapped columns" for custom sheets.',
    );
  const unexpectedSheet = workbook.worksheets.find(
    (sheet) =>
      sheet !== input &&
      sheet.name !== "Template" &&
      !documentationSheets.has(sheet.name),
  );
  if (unexpectedSheet)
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
  const sheetColumnCount = input.columnCount;
  let headerColumnCount = sheetColumnCount;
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
            !(
              (operation === "create" || operation === "update") &&
              category === "parent" &&
              (parentWardColumns.some((heading) => heading === name) ||
                (operation === "create" && name === existingPersonColumn))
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
    for (let col = columns.length + 1; col <= sheetColumnCount; col++) {
      const stray = row.getCell(col).value;
      if (stray !== null && stray !== undefined && stray !== "")
        throw new BadRequestException(
          `Row ${number} contains data in column ${col} without a template heading. Keep only the template columns.`,
        );
    }
    let invalidCell = false;
    const cells = columns.map((column, index) => {
      const cell = extractCellText(row.getCell(index + 1).value, {
        dateMode: ["Starts At", "Ends At", "Ward Expires At"].includes(column)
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
        existingPersonReference:
          operation === "create" && category === "parent"
            ? cells[columns.indexOf(existingPersonColumn)]?.trim() || undefined
            : undefined,
        wardFields:
          (operation === "create" || operation === "update") &&
          category === "parent"
            ? parentWardColumns.map(
                (heading) => cells[columns.indexOf(heading)] ?? "",
              )
            : undefined,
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
    throw new BadRequestException("Add records to the data entry worksheet.");
  const related = workbook.getWorksheet(relatedRecordsSheet);
  if (
    (operation === "create" || operation === "update") &&
    category === "parent" &&
    related
  ) {
    const headings = relatedWardHeadings(operation);
    if (
      !headings.every(
        (heading, index) =>
          related.getRow(1).getCell(index + 1).value === heading,
      )
    )
      throw new BadRequestException(
        "Keep the Related Records headings unchanged.",
      );
    const byReference = new Map(
      rows.map((record) => [
        record.cells[operation === "create" ? 1 : 0]?.trim(),
        record,
      ]),
    );
    related.eachRow((line, number) => {
      if (number === 1) return;
      const entries = headings.map((_, index) =>
        extractCellText(line.getCell(index + 1).value, {
          dateMode: index === 3 ? "iso" : "none",
          yearAllowed: false,
        }),
      );
      if (entries.some(({ invalid }) => invalid))
        throw new BadRequestException(
          "Use plain text and an ISO timestamp in Related Records row " +
            number +
            ".",
        );
      const [owner, reference, kind, expiresAt] = entries.map(({ text }) =>
        text.trim(),
      );
      if (!entries.some(({ text }) => text.trim())) return;
      const record = byReference.get(owner);
      if (!record || !reference || (kind !== "parent" && kind !== "guardian"))
        throw new BadRequestException(
          "Check the identity reference, University ID and relationship type in Related Records row " +
            number +
            ".",
        );
      if (record.wardFields?.some(Boolean))
        throw new BadRequestException(
          "Use either data entry ward cells or Related Records for source row " +
            record.number +
            ".",
        );
      const wards = (record.relatedWards ??= []);
      if (wards.length === 20)
        throw new BadRequestException(
          "Use at most 20 wards per identity in Related Records.",
        );
      wards.push({ reference, kind, expiresAt: expiresAt || undefined });
    });
  }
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
    let rowIndex = 2;
    for (const row of rows) {
      const added = sheet.addRow([...row]);
      added.height = 22;
      const zebra = rowIndex % 2 === 0;
      added.eachCell({ includeEmpty: true }, (cell, colNumber) => {
        if (colNumber > headings.length) return;
        cell.font = { name: "Calibri", size: 11, color: { argb: "FF24181A" } };
        cell.alignment = { vertical: "middle", horizontal: "left", indent: 1 };
        if (zebra) {
          cell.fill = {
            type: "pattern",
            pattern: "solid",
            fgColor: { argb: "FFFFF8F7" },
          };
        }
        cell.border = {
          bottom: { style: "thin", color: { argb: "FFF3DDDF" } },
          right: { style: "thin", color: { argb: "FFF3DDDF" } },
        };
      });
      added.commit();
      rowIndex++;
    }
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
  sheet.properties.defaultRowHeight = 22;
  sheet.columns = headings.map((header) => ({
    header,
    width: Math.max(28, header.length + 10),
    style: {
      numFmt: "@",
      font: { name: "Calibri", size: 11, color: { argb: "FF24181A" } },
      alignment: { vertical: "middle", horizontal: "left" },
    },
  }));
  sheet.autoFilter = {
    from: { row: 1, column: 1 },
    to: { row: 1, column: headings.length },
  };
  const headerRow = sheet.getRow(1);
  headerRow.height = 32;
  headerRow.eachCell((cell) => {
    cell.font = {
      bold: true,
      size: 11,
      color: { argb: "FFFFFFFF" },
      name: "Calibri",
    };
    cell.fill = {
      type: "pattern",
      pattern: "solid",
      fgColor: { argb: "FF640023" },
    };
    cell.alignment = { vertical: "middle", horizontal: "left", indent: 1 };
    cell.border = {
      top: { style: "thin", color: { argb: "FF640023" } },
      bottom: { style: "medium", color: { argb: "FF4A001A" } },
      left: { style: "thin", color: { argb: "FF881337" } },
      right: { style: "thin", color: { argb: "FF881337" } },
    };
  });
  let rowIndex = 2;
  for (const row of rows) {
    const added = sheet.addRow([...row]);
    added.height = 22;
    const zebra = rowIndex % 2 === 0;
    added.eachCell({ includeEmpty: true }, (cell, colNumber) => {
      if (colNumber > headings.length) return;
      cell.font = { name: "Calibri", size: 11, color: { argb: "FF24181A" } };
      cell.alignment = { vertical: "middle", horizontal: "left", indent: 1 };
      if (zebra) {
        cell.fill = {
          type: "pattern",
          pattern: "solid",
          fgColor: { argb: "FFFFF8F7" },
        };
      }
      cell.border = {
        bottom: { style: "thin", color: { argb: "FFF3DDDF" } },
        right: { style: "thin", color: { argb: "FFF3DDDF" } },
      };
    });
    rowIndex++;
  }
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
  csv = false,
  studio = false,
) {
  const workbook = new ExcelJS.Workbook();
  const input = workbook.addWorksheet(studio ? "Data Entry" : "Input");
  const columns = [
    ...inputColumns[operation],
    ...(includeReset ? [resetColumn] : []),
    ...(includeOverrides ? Object.values(operationColumns) : []),
    ...fields.map(({ key }) => "Identity: " + key),
    ...attributes.map((definition) => "Attribute: " + definition.key),
    ...(studio && operation === "create" && category === "parent"
      ? [existingPersonColumn]
      : []),
    ...((operation === "create" || operation === "update") &&
    category === "parent"
      ? parentWardColumns
      : []),
  ];
  if (columns.length > maxWorkbookColumns)
    throw new BadRequestException("Select up to 26 template columns.");
  if (csv)
    return Buffer.from(
      "\uFEFF" +
        columns
          .map((heading) => '"' + heading.replaceAll('"', '""') + '"')
          .join(",") +
        "\r\n",
    );
  formatSheet(input, columns, rows);
  const affiliationCol = columns.indexOf("Affiliation Code") + 1;
  if (affiliationCol > 0 && affiliations.length > 0) {
    for (let row = 2; row <= 500; row++) {
      input.getCell(row, affiliationCol).dataValidation = {
        type: "list",
        allowBlank: true,
        formulae: [`'Reference Data'!$A$2:$A$${affiliations.length + 1}`],
        showErrorMessage: true,
        errorTitle: "Invalid affiliation code",
        error:
          "Choose an active affiliation code from the Reference Data list.",
      };
    }
  }
  const employmentTypeCol = columns.indexOf("Identity: employmentType") + 1;
  if (employmentTypeCol > 0) {
    for (let row = 2; row <= 500; row++) {
      input.getCell(row, employmentTypeCol).dataValidation = {
        type: "list",
        allowBlank: true,
        formulae: ['"Full-time,Part-time,Contract,Visiting,Probationary"'],
        showErrorMessage: true,
        errorStyle: "warning",
        errorTitle: "Employment type",
        error:
          "Recommended values: Full-time, Part-time, Contract, Visiting, or Probationary.",
      };
    }
  }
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
    for (let row = 2; row <= 500; row++) {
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
      [
        "Enter one record per row in " +
          input.name +
          " and leave the headings unchanged.",
      ],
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
      ...((operation === "create" || operation === "update") &&
      category === "parent"
        ? [
            [
              "Separate authorized existing student University IDs with |. Use parent or guardian and an optional ISO 8601 expiration. Enter the exact University ID of an existing Staff account when creating a separate Parent account for the same person. Blank ward columns use operation-level wards. Use Related Records when individual wards have different types or expiration dates.",
            ],
          ]
        : []),
      ...(includeOverrides
        ? [
            [
              "Per-row operation details override shared settings. Leave blank to use the shared setting, or enter #KEEP to skip the corresponding action on this row. Enter profile IDs and supported scopes. Set a life-cycle transition to suspend, reactivate or deactivate. Leave it blank to use the shared setting or use #KEEP to skip it.",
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
        "Attribute columns use stable keys. Use blank or #KEEP to preserve a value, #CLEAR to clear an optional field, or #REPLACE:value to substitute it. Use #APPEND:value or #REMOVE:value for multiselect updates. Separate multiple choices with |.",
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
  const exampleRows = [1, 2, 3].map((index) => {
    const id = `DEMO-${String(index).padStart(4, "0")}`;
    const example: Record<string, string> = {
      "Institutional ID": id,
      "Full Name": `Example ${category ?? "Identity"} ${index}`,
      "Row Reference": id,
      Username: `example.user${index}`,
      "Temporary Password": "GENERATE",
      "Affiliation Code": "EXAMPLE",
      "Original Year": "2026",
      "Profile ID": "example.profile",
      "Access Scope": "institution:staff",
      "Assignment ID": "00000000-0000-0000-0000-000000000000",
    };
    return columns.map((column) => example[column] ?? "");
  });
  formatSheet(
    workbook.addWorksheet("Examples"),
    ["Demonstration", ...columns.slice(0, maxWorkbookColumns - 1)],
    exampleRows.map((row) => [
      "EXAMPLE · DO NOT IMPORT",
      ...row.slice(0, maxWorkbookColumns - 1),
    ]),
  );
  formatSheet(
    workbook.addWorksheet("Reference Data"),
    ["Affiliation Code", "Name"],
    affiliations.map(({ code, name }) => [code, name]),
  );
  formatSheet(
    workbook.addWorksheet("Field Dictionary"),
    ["Heading", "Input", "Notes"],
    [
      ...inputColumns[operation].map((heading) => [
        heading,
        heading === "Original Year" ? "YYYY" : "Text",
        "See Instructions for requirements.",
      ]),
      ...fields.map(({ key, label, input }) => [
        "Identity: " + key,
        input,
        label,
      ]),
      ...attributes.map(({ key, type, required, options }) => [
        "Attribute: " + key,
        type,
        [required ? "Required" : "Optional", ...options].join(" · "),
      ]),
    ],
  );
  if (
    studio &&
    (operation === "create" || operation === "update") &&
    category === "parent"
  )
    formatSheet(
      workbook.addWorksheet(relatedRecordsSheet),
      relatedWardHeadings(operation),
      [],
    );
  const metadata = workbook.addWorksheet("Template", { state: "hidden" });
  metadata.addRow([
    operation === "create" ? createVersion : version,
    operation,
    category,
  ]);
  return Buffer.from(await workbook.xlsx.writeBuffer());
}
