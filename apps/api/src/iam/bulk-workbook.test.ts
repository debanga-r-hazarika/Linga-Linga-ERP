import ExcelJS from "exceljs";
import { describe, expect, it } from "vitest";
import {
  inspectWorkbookColumns,
  maxWorkbookBytes,
  readWorkbook,
  readMappedWorkbook,
  template,
} from "./bulk-workbook.js";

function crc32(bytes: Buffer) {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let i = 0; i < 8; i++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function buildStoreZip(entries: Record<string, string>) {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const [name, content] of Object.entries(entries)) {
    const nameBuf = Buffer.from(name, "utf8");
    const dataBuf = Buffer.from(content, "utf8");
    const sum = crc32(dataBuf);
    const local = Buffer.alloc(30 + nameBuf.length);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt32LE(sum, 14);
    local.writeUInt32LE(dataBuf.length, 18);
    local.writeUInt32LE(dataBuf.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    nameBuf.copy(local, 30);
    locals.push(local, dataBuf);

    const central = Buffer.alloc(46 + nameBuf.length);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt32LE(sum, 16);
    central.writeUInt32LE(dataBuf.length, 20);
    central.writeUInt32LE(dataBuf.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt32LE(offset, 42);
    nameBuf.copy(central, 46);
    centrals.push(central);
    offset += local.length + dataBuf.length;
  }
  const centralSize = centrals.reduce((acc, buf) => acc + buf.length, 0);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(Object.keys(entries).length, 8);
  eocd.writeUInt16LE(Object.keys(entries).length, 10);
  eocd.writeUInt32LE(centralSize, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, ...centrals, eocd]);
}

async function createStudentWorkbook(
  mutate?: (workbook: ExcelJS.Workbook) => void,
) {
  const bytes = await template(
    "create",
    "student",
    [],
    [],
    [{ key: "personalEmail", label: "Personal Email", input: "email" }],
  );
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(bytes as unknown as ExcelJS.Buffer);
  if (mutate) mutate(workbook);
  return Buffer.from(await workbook.xlsx.writeBuffer()).toString("base64");
}

describe("bulk-workbook validation & compatibility", () => {
  it("accepts Excel-like mailto hyperlinks, integer Original Year, richText, and trailing blank cells", async () => {
    const base64 = await createStudentWorkbook((workbook) => {
      const input = workbook.getWorksheet("Input")!;
      const row = input.addRow([
        { richText: [{ text: "Alice " }, { text: "Bora" }] },
        "row-1",
        "alice.bora",
        "GENERATE",
        "BCA",
        2026,
        { text: "alice@debuni.edu", hyperlink: "mailto:alice@debuni.edu" },
      ]);
      // Simulate clicking into an empty cell past the template headings
      row.getCell(8).value = null;
    });

    const rows = await readWorkbook(base64, "create", "student");
    expect(rows).toHaveLength(1);
    expect(rows[0]!.invalidCell).toBe(false);
    expect(rows[0]!.cells).toEqual([
      "Alice Bora",
      "row-1",
      "alice.bora",
      "GENERATE",
      "BCA",
      "2026",
    ]);
    expect(rows[0]!.profile).toEqual({ personalEmail: "alice@debuni.edu" });
  });

  it("allows benign calcChain.xml and trailing <col max='16384'> column formatting in mapped inspection", async () => {
    const zip = buildStoreZip({
      "[Content_Types].xml":
        '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>',
      "_rels/.rels":
        '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>',
      "xl/workbook.xml":
        '<?xml version="1.0" encoding="UTF-8"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Students" sheetId="1" r:id="rId1"/></sheets></workbook>',
      "xl/_rels/workbook.xml.rels":
        '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>',
      "xl/calcChain.xml":
        '<?xml version="1.0" encoding="UTF-8"?><calcChain xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"/>',
      "xl/worksheets/sheet1.xml":
        '<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><cols><col min="3" max="16384" width="12"/></cols><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>Name</t></is></c><c r="B1" t="inlineStr"><is><t>Email</t></is></c></row><row r="2"><c r="A2" t="inlineStr"><is><t>Ananya</t></is></c><c r="B2" t="inlineStr"><is><t>ananya@debuni.edu</t></is></c></row></sheetData></worksheet>',
    });

    const sheets = await inspectWorkbookColumns(zip.toString("base64"));
    expect(sheets).toHaveLength(1);
    expect(sheets[0]!.columns).toEqual(["Name", "Email"]);
  });

  it("identifies formulas with worksheet and cell coordinates", async () => {
    const base64 = await createStudentWorkbook((workbook) => {
      const input = workbook.getWorksheet("Input")!;
      input.getCell("C2").value = { formula: "1+1" };
    });

    await expect(readWorkbook(base64, "create", "student")).rejects.toThrow(
      /Formulas are not allowed.*worksheet 1.*cell C2/i,
    );
  });

  it("allows Excel extended dataValidation <xm:f> dropdown references", async () => {
    const zip = buildStoreZip({
      "[Content_Types].xml":
        '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>',
      "_rels/.rels":
        '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>',
      "xl/workbook.xml":
        '<?xml version="1.0" encoding="UTF-8"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Data Entry" sheetId="1" r:id="rId1"/></sheets></workbook>',
      "xl/_rels/workbook.xml.rels":
        '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>',
      "xl/worksheets/sheet1.xml":
        '<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:x14="http://schemas.microsoft.com/office/spreadsheetml/2009/9/main" xmlns:xm="http://schemas.microsoft.com/office/excel/2006/main"><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>Name</t></is></c></row><row r="2"><c r="A2" t="inlineStr"><is><t>Ananya</t></is></c></row></sheetData><extLst><ext uri="{CCE6A557-97BC-4b89-ADB6-D9C93CAAB3DF}"><x14:dataValidations count="1"><x14:dataValidation type="list" allowBlank="1"><x14:formula1><xm:f>\'Reference Data\'!$A$2:$A$5</xm:f></x14:formula1><xm:sqref>E2:E500</xm:sqref></x14:dataValidation></x14:dataValidations></ext></extLst></worksheet>',
    });

    const sheets = await inspectWorkbookColumns(zip.toString("base64"));
    expect(sheets).toHaveLength(1);
    expect(sheets[0]!.columns).toEqual(["Name"]);
  });

  it("identifies merged cells clearly", async () => {
    const base64 = await createStudentWorkbook((workbook) => {
      const input = workbook.getWorksheet("Input")!;
      input.mergeCells("A2:B2");
    });

    await expect(readWorkbook(base64, "create", "student")).rejects.toThrow(
      /Merged cells are not allowed.*worksheet 1.*range A2:B2/i,
    );
  });

  it("blocks external HTTP hyperlinks and reports the target cleanly", async () => {
    const base64 = await createStudentWorkbook((workbook) => {
      const input = workbook.getWorksheet("Input")!;
      input.addRow([
        "Alice",
        "row-1",
        "alice",
        "GENERATE",
        "BCA",
        "2026",
        { text: "Click", hyperlink: "https://evil.example/payload" },
      ]);
    });

    await expect(readWorkbook(base64, "create", "student")).rejects.toThrow(
      /Remove external hyperlinks.*sheet1\.xml\.rels.*https:\/\/evil\.example/i,
    );
  });

  it("blocks DOCTYPE / ENTITY XML declarations and VBA macros with exact reasons", async () => {
    const xxeZip = buildStoreZip({
      "[Content_Types].xml":
        '<?xml version="1.0"?><!DOCTYPE foo [<!ENTITY xxe SYSTEM "file:///etc/passwd">]><Types/>',
      "xl/workbook.xml": "<workbook/>",
    });
    await expect(
      inspectWorkbookColumns(xxeZip.toString("base64")),
    ).rejects.toThrow(/DOCTYPE or ENTITY.*\[Content_Types\]\.xml/i);

    const macroZip = buildStoreZip({
      "[Content_Types].xml": "<Types/>",
      "xl/workbook.xml": "<workbook/>",
      "xl/vbaProject.bin": "dummy",
    });
    await expect(
      inspectWorkbookColumns(macroZip.toString("base64")),
    ).rejects.toThrow(/Macros and ActiveX controls.*xl\/vbaProject\.bin/i);
  });

  it("explains operation/category template mismatch and extra worksheets clearly", async () => {
    const base64 = await createStudentWorkbook();
    await expect(readWorkbook(base64, "update", "student")).rejects.toThrow(
      /This template is for "create \/ student", not "update \/ student"/i,
    );

    const extraSheet = await createStudentWorkbook((workbook) => {
      workbook.addWorksheet("Notes");
    });
    await expect(readWorkbook(extraSheet, "create", "student")).rejects.toThrow(
      /Remove unexpected worksheet "Notes"/i,
    );
  });
});

describe("Stage 02.8 import mapping", () => {
  it("preserves leading zeros and escaped delimiters with BOM-marked UTF-16", async () => {
    const bytes = Buffer.from(
      '\uFEFFInstructions\r\nID;Name\r\n000412;"Bora; ""AJ"""\r\n',
      "utf16le",
    ).toString("base64");
    expect(
      await inspectWorkbookColumns(bytes, {
        csv: true,
        delimiter: ";",
        headerRow: 2,
      }),
    ).toMatchObject([{ name: "CSV", columns: ["ID", "Name"] }]);
    expect(
      await readMappedWorkbook(
        bytes,
        "update",
        { sheetId: 1, header: true, headerRow: 2, columns: [1, 2] },
        { csv: true, delimiter: ";" },
      ),
    ).toMatchObject([{ number: 3, cells: ["000412", 'Bora; "AJ"'] }]);
  });

  it("reports row and column for a malformed quote and rejects duplicate headings", async () => {
    const malformed = Buffer.from('ID,Name\n1,"open').toString("base64");
    await expect(
      inspectWorkbookColumns(malformed, { csv: true }),
    ).rejects.toThrow(/CSV row 2, column 2/);
    const duplicate = Buffer.from("ID,id\n1,2").toString("base64");
    await expect(
      readMappedWorkbook(
        duplicate,
        "update",
        { sheetId: 1, header: true, columns: [1, 2] },
        { csv: true },
      ),
    ).rejects.toThrow(/Duplicate heading.*B1/);
  });

  it("keeps examples out of data worksheets and accepts parent ward columns", async () => {
    const book = new ExcelJS.Workbook();
    const generated = await template("create", "parent");
    await book.xlsx.load(generated as unknown as ExcelJS.Buffer);
    const examples = book.getWorksheet("Examples")!;
    expect(examples.rowCount).toBe(4);
    book
      .getWorksheet("Input")!
      .addRow([
        "Parent Fixture",
        "prepared-1",
        "parent.fixture",
        "GENERATE",
        "",
        "",
        "STUDENT-0001|STUDENT-0002",
        "guardian",
        "2040-01-01T00:00:00Z",
      ]);
    const encoded = Buffer.from(await book.xlsx.writeBuffer()).toString(
      "base64",
    );
    await expect(
      readMappedWorkbook(encoded, "create", {
        sheetId: examples.id,
        header: true,
        columns: [1, 2, 3, 4, 5, 6],
      }),
    ).rejects.toThrow(/demonstration worksheets cannot be imported/);
    expect(await readWorkbook(encoded, "create", "parent")).toMatchObject([
      {
        wardFields: [
          "STUDENT-0001|STUDENT-0002",
          "guardian",
          "2040-01-01T00:00:00Z",
        ],
      },
    ]);
  });
  it("links related XLSX ward rows to a versioned data record with independent types and validity", async () => {
    const book = new ExcelJS.Workbook();
    const generated = await template(
      "create",
      "parent",
      [],
      [],
      [],
      [],
      false,
      false,
      false,
      true,
    );
    await book.xlsx.load(generated as unknown as ExcelJS.Buffer);
    book
      .getWorksheet("Data Entry")!
      .addRow(["Parent Example", "PARENT-1", "parent.fixture", "", "", ""]);
    const related = book.getWorksheet("Related Records")!;
    related.addRow(["PARENT-1", "STUDENT-A", "parent"]);
    related.addRow([
      "PARENT-1",
      "STUDENT-B",
      "guardian",
      "2040-01-01T00:00:00Z",
    ]);
    const bytes = Buffer.from(await book.xlsx.writeBuffer()).toString("base64");
    expect(await readWorkbook(bytes, "create", "parent")).toMatchObject([
      {
        relatedWards: [
          { reference: "STUDENT-A", kind: "parent" },
          {
            reference: "STUDENT-B",
            kind: "guardian",
            expiresAt: "2040-01-01T00:00:00Z",
          },
        ],
      },
    ]);
  });
  it("checks the decoded upload size without silently truncating records", async () => {
    const header = Buffer.from("ID,Name,Notes\n");
    const base = Array.from(
      { length: 10000 },
      (_, index) =>
        `STUDENT-${index},Student ${index},${"fixture ".repeat(14)}\n`,
    ).join("");
    const file = Buffer.concat([header, Buffer.from(base)]);
    expect(file.length).toBeGreaterThan(1_000_000);
    expect(file.length).toBeLessThanOrEqual(maxWorkbookBytes);
    const rows = await readMappedWorkbook(
      file.toString("base64"),
      "update",
      {
        sheetId: 1,
        header: true,
        columns: [1, 2],
      },
      { csv: true },
    );
    expect(rows).toHaveLength(10000);
    expect(rows.at(-1)?.cells[0]).toBe("STUDENT-9999");
    await expect(
      inspectWorkbookColumns(
        Buffer.alloc(maxWorkbookBytes + 1).toString("base64"),
        { csv: true },
      ),
    ).rejects.toThrow(/up to 1.5 MB/);
  });
});
