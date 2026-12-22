import { BadRequestException } from "@nestjs/common";

const delimiters = [",", ";", "\t"];

function detectDelimiter(text: string) {
  const counts = [0, 0, 0];
  let quoted = false;
  for (const character of text) {
    if (character === '"') quoted = !quoted;
    if (quoted) continue;
    if (character === "\r" || character === "\n") break;
    const index = delimiters.indexOf(character);
    if (index >= 0) counts[index]!++;
  }
  const largest = Math.max(...counts);
  if (!largest) return ",";
  const matches = delimiters.filter((_, index) => counts[index] === largest);
  if (matches.length !== 1)
    throw new BadRequestException(
      "The CSV delimiter is ambiguous. Choose comma, semicolon or tab.",
    );
  return matches[0]!;
}

export function parseDelimitedFile(
  bytes: Buffer,
  delimiter: unknown,
  maxRecords: number,
  maxColumns: number,
  maxCellLength: number,
) {
  let text: string;
  try {
    const encoding =
      bytes[0] === 0xff && bytes[1] === 0xfe
        ? "utf-16le"
        : bytes[0] === 0xfe && bytes[1] === 0xff
          ? "utf-16be"
          : "utf-8";
    text = new TextDecoder(encoding, { fatal: true }).decode(bytes);
  } catch {
    throw new BadRequestException(
      "Save the CSV as UTF-8 or BOM-marked UTF-16.",
    );
  }
  if (delimiter !== undefined && !delimiters.includes(delimiter as string))
    throw new BadRequestException(
      "Choose comma, semicolon or tab as the CSV delimiter.",
    );
  const separator = delimiter ?? detectDelimiter(text);
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let state: "plain" | "quoted" | "closed" = "plain";
  const invalid = (message: string) =>
    new BadRequestException(
      `CSV row ${rows.length + 1}, column ${row.length + 1}. ${message}`,
    );
  const finishCell = () => {
    if (row.length === maxColumns)
      throw invalid(`Use at most ${maxColumns} columns.`);
    row.push(cell);
    cell = "";
    state = "plain";
  };
  const finishRow = () => {
    finishCell();
    if (rows.length === maxRecords)
      throw invalid(`Use at most ${maxRecords} rows.`);
    rows.push(row);
    row = [];
  };
  for (let index = 0; index < text.length; index++) {
    const character = text[index]!;
    if (state === "quoted") {
      if (character === '"') {
        if (text[index + 1] === '"') {
          cell += '"';
          index++;
        } else state = "closed";
      } else cell += character;
    } else if (character === separator) finishCell();
    else if (character === "\r" || character === "\n") {
      finishRow();
      if (character === "\r" && text[index + 1] === "\n") index++;
    } else if (state === "closed")
      throw invalid(
        "A closing quote must be followed by a delimiter or line break.",
      );
    else if (character === '"') {
      if (cell)
        throw invalid(
          "Quote the entire field and escape internal quotes by doubling them.",
        );
      state = "quoted";
    } else cell += character;
    if (character === "\0" || cell.length > maxCellLength)
      throw invalid(
        `Use text up to ${maxCellLength} characters without null bytes.`,
      );
  }
  if ((state as string) === "quoted") throw invalid("Close the quoted field.");
  if (row.length || cell || (state as string) === "closed") finishRow();
  return rows;
}
