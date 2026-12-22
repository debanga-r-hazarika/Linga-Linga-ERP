import { useEffect, useRef, useState, type ReactNode } from "react";
import { ArrowLeft, ArrowRight } from "lucide-react";
import { bulkInputColumns, type BulkOperation } from "@great/shared";
import { Button, Dialog, Feedback } from "../components/ui";

const pageSize = 20;
export function BulkInputGrid({
  operation,
  rows,
  change,
  expand = true,
  excludedRows,
  setExcludedRows,
  extraHeadings = [],
  columnDataTypes = {},
  toolbarExtra,
  allowExport = true,
  allowBulkSelect = true,
}: {
  operation: BulkOperation;
  rows: string[][];
  change: (rows: string[][]) => void;
  expand?: boolean;
  excludedRows?: number[];
  setExcludedRows?: (numbers: number[]) => void;
  extraHeadings?: string[];
  columnDataTypes?: Record<
    string,
    {
      kind: "text" | "number" | "date" | "boolean" | "choice";
      options?: string[];
    }
  >;
  toolbarExtra?: ReactNode;
  allowExport?: boolean;
  allowBulkSelect?: boolean;
}) {
  const headings = [...bulkInputColumns[operation], ...extraHeadings];
  const omitted = new Set(excludedRows ?? []);
  const [page, setPage] = useState(1);
  const [expanded, setExpanded] = useState(false);
  const [pasteOpen, setPasteOpen] = useState(false);
  const [columnsOpen, setColumnsOpen] = useState(false);
  const [columnOrder, setColumnOrder] = useState(() =>
    headings.map((_, index) => index),
  );
  const [hiddenColumns, setHiddenColumns] = useState<Set<number>>(new Set());
  const [columnWidths, setColumnWidths] = useState<Record<number, number>>({});
  function startResize(
    column: number,
    event: React.PointerEvent<HTMLSpanElement>,
  ) {
    event.preventDefault();
    const th = event.currentTarget.parentElement;
    if (!th) return;
    const startX = event.clientX;
    const startWidth = th.getBoundingClientRect().width;
    function onMove(moveEvent: PointerEvent) {
      const nextWidth = Math.min(
        560,
        Math.max(100, Math.round(startWidth + (moveEvent.clientX - startX))),
      );
      setColumnWidths((prev) => ({ ...prev, [column]: nextWidth }));
    }
    function onUp() {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    }
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  }
  const visibleColumns = columnOrder.filter(
    (index) => !hiddenColumns.has(index),
  );
  function closeExpanded() {
    setExpanded(false);
    requestAnimationFrame(() =>
      document.querySelector<HTMLButtonElement>("[data-grid-expand]")?.focus(),
    );
  }

  function exportGrid() {
    const safeColumns = visibleColumns.filter(
      (index) => headings[index] !== "Temporary Password",
    );
    const csvCell = (value: string) => {
      const escaped = /^[=+@\-\t\r\n]/u.test(value.trimStart())
        ? "'" + value
        : value;
      return '"' + escaped.replaceAll('"', '""') + '"';
    };
    const data = [
      safeColumns.map((index) => headings[index]!),
      ...filtered.map((position) =>
        safeColumns.map((index) => rows[position]?.[index] ?? ""),
      ),
    ];
    const url = URL.createObjectURL(
      new Blob(
        [
          "\uFEFF",
          data.map((line) => line.map(csvCell).join(",")).join("\r\n"),
        ],
        { type: "text/csv;charset=utf-8" },
      ),
    );
    const link = document.createElement("a");
    link.href = url;
    link.download = "iam-prepared-records.csv";
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  const [search, setSearch] = useState("");
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [destination, setDestination] = useState(0);
  const [bulkValue, setBulkValue] = useState("");
  const [findValue, setFindValue] = useState("");
  const [staged, setStaged] = useState<string[][]>();
  const [labels, setLabels] = useState<string[]>([]);
  const [mapping, setMapping] = useState<number[]>([]);
  const [header, setHeader] = useState(true);
  const [error, setError] = useState("");
  const undoHistory = useRef<{ rows: string[][]; excluded: number[] }[]>([]);
  const redoHistory = useRef<{ rows: string[][]; excluded: number[] }[]>([]);
  const expectedRows = useRef(rows);
  const [, refreshHistory] = useState(0);
  useEffect(() => {
    if (rows !== expectedRows.current) {
      undoHistory.current = [];
      redoHistory.current = [];
      setSelected(new Set());
      expectedRows.current = rows;
      refreshHistory((value) => value + 1);
    }
  }, [rows]);
  function applyEdit(next: string[][]) {
    undoHistory.current = [
      ...undoHistory.current.slice(-19),
      { rows, excluded: excludedRows ?? [] },
    ];
    redoHistory.current = [];
    if (excludedRows?.length && next.length !== rows.length) {
      const removed = new Set(excludedRows.map((position) => rows[position]));
      setExcludedRows?.(
        next.flatMap((row, index) => (removed.has(row) ? [index] : [])),
      );
    }
    expectedRows.current = next;
    change(next);
    refreshHistory((value) => value + 1);
  }
  function undo() {
    const previous = undoHistory.current.pop();
    if (!previous) return;
    setSelected(new Set());
    redoHistory.current.push({ rows, excluded: excludedRows ?? [] });
    expectedRows.current = previous.rows;
    change(previous.rows);
    setExcludedRows?.(previous.excluded);
    refreshHistory((value) => value + 1);
  }
  function redo() {
    const next = redoHistory.current.pop();
    if (!next) return;
    setSelected(new Set());
    undoHistory.current.push({ rows, excluded: excludedRows ?? [] });
    expectedRows.current = next.rows;
    change(next.rows);
    setExcludedRows?.(next.excluded);
    refreshHistory((value) => value + 1);
  }
  const filtered = rows.flatMap((row, index) =>
    row.some(
      (value, column) =>
        headings[column] !== "Temporary Password" &&
        value.toLowerCase().includes(search.trim().toLowerCase()),
    )
      ? [index]
      : [],
  );
  const totalPages = Math.max(1, Math.ceil(filtered.length / pageSize));
  const selectionColumns = headings
    .map((heading, index) => ({ heading, index }))
    .filter(({ heading }) => heading !== "Temporary Password");

  function applyToSelection(replace: boolean) {
    if (!selected.size || headings[destination] === "Temporary Password")
      return;
    const updated = rows.map((row, index) => {
      if (!selected.has(index) || (replace && row[destination] !== findValue))
        return row;
      const next = row.slice();
      next[destination] = bulkValue;
      return next;
    });
    applyEdit(updated);
  }
  const offset = (Math.min(totalPages, page) - 1) * pageSize;

  function load(text: string) {
    setError("");
    setStaged(undefined);
    const lines = text
      .replace(/\r\n?/g, "\n")
      .split("\n")
      .filter((line) => line.trim());
    if (
      lines.length <= Number(header) ||
      lines.length > 10000 + Number(header)
    ) {
      setError("Paste up to 10,000 rows with tab-separated columns.");
      return;
    }
    const data = lines.map((line) => line.split("\t"));
    const width = Math.max(...data.map((row) => row.length));
    if (
      width > 30 ||
      data.some((row) => row.some((value) => value.length > 512))
    ) {
      setError("Use up to 30 columns and 512 characters per cell.");
      return;
    }
    const columns = Array.from({ length: width }, (_, index) =>
      header && data[0]?.[index] ? data[0][index]! : "Column " + (index + 1),
    );
    setLabels(columns);
    setMapping(
      headings.map((heading, index) =>
        header
          ? columns.findIndex(
              (item) => item.trim().toLowerCase() === heading.toLowerCase(),
            )
          : index < width
            ? index
            : -1,
      ),
    );
    setStaged(header ? data.slice(1) : data);
  }
  function toggleExclusion(positions: number[], excluded: boolean) {
    if (!setExcludedRows) return;
    undoHistory.current = [
      ...undoHistory.current.slice(-19),
      { rows, excluded: excludedRows ?? [] },
    ];
    redoHistory.current = [];
    const next = new Set(omitted);
    for (const position of positions) {
      if (excluded) next.add(position);
      else next.delete(position);
    }
    setExcludedRows([...next].sort((a, b) => a - b));
    refreshHistory((value) => value + 1);
  }

  function append() {
    applyEdit([...rows, headings.map(() => "")]);
    setPage(Math.ceil((rows.length + 1) / pageSize));
  }
  const content = (
    <section className="bulk-grid-panel" aria-label="Editable input grid">
      <div className="bulk-grid-toolbar">
        <div className="bulk-actions">
          <Button
            type="button"
            onClick={append}
            disabled={rows.length >= 10000}
          >
            Add row
          </Button>
          <Button
            type="button"
            onClick={undo}
            disabled={!undoHistory.current.length}
          >
            Undo
          </Button>
          <Button
            type="button"
            onClick={redo}
            disabled={!redoHistory.current.length}
          >
            Redo
          </Button>
          <Button
            type="button"
            aria-expanded={pasteOpen}
            onClick={() => setPasteOpen((open) => !open)}
          >
            {pasteOpen ? "Hide paste" : "Paste"}
          </Button>
          {rows.length > 0 && (
            <Button
              type="button"
              aria-expanded={columnsOpen}
              onClick={() => setColumnsOpen((open) => !open)}
            >
              {columnsOpen ? "Hide columns" : "Columns"}
            </Button>
          )}
        </div>
        <div className="bulk-actions">
          {allowExport && rows.length > 0 && (
            <Button
              type="button"
              onClick={exportGrid}
              disabled={!filtered.length}
            >
              Export CSV
            </Button>
          )}
          {expand && (
            <Button
              type="button"
              aria-expanded={expanded}
              data-grid-expand={!expanded || undefined}
              onClick={expanded ? closeExpanded : () => setExpanded(true)}
            >
              {expanded ? "Return to operation" : "Expand data preparation"}
            </Button>
          )}
        </div>
      </div>
      {pasteOpen && (
        <div className="bulk-grid-drawer">
          <div className="bulk-form">
            <label className="bulk-checkbox">
              <input
                type="checkbox"
                checked={header}
                onChange={(event) => setHeader(event.target.checked)}
              />{" "}
              <span>Pasted data includes column headings</span>
            </label>
            <label className="field iam-profile-textarea">
              Paste spreadsheet rows (or paste directly into any grid cell)
              <textarea
                rows={2}
                placeholder="Paste tab-separated cells from Excel"
                value=""
                onChange={(event) => load(event.currentTarget.value)}
                onPaste={(event) => {
                  event.preventDefault();
                  load(event.clipboardData.getData("text/plain"));
                }}
              />
            </label>
          </div>
        </div>
      )}
      {error && <Feedback>{error}</Feedback>}
      {staged && (
        <div className="bulk-form">
          <h3>Map pasted columns</h3>
          <div className="iam-details-grid">
            {headings.map((heading, index) => (
              <label key={heading} className="field">
                {heading}
                <select
                  value={mapping[index]}
                  onChange={(event) =>
                    setMapping(
                      mapping.map((value, position) =>
                        position === index ? Number(event.target.value) : value,
                      ),
                    )
                  }
                >
                  <option value={-1}>Leave blank</option>
                  {labels.map((label, position) => (
                    <option key={position} value={position}>
                      {label}
                    </option>
                  ))}
                </select>
              </label>
            ))}
          </div>
          <div className="bulk-actions">
            <Button onClick={() => setStaged(undefined)}>
              Discard pasted rows
            </Button>
            <Button
              variant="primary"
              onClick={() => {
                if (rows.length + staged.length > 10000) {
                  setError("The grid supports up to 10,000 rows.");
                  return;
                }
                const mapped = staged.map((row) =>
                  mapping.map((column) => row[column] ?? ""),
                );
                applyEdit([...rows, ...mapped]);
                setPage(Math.floor(rows.length / pageSize) + 1);
                setStaged(undefined);
                setError("");
              }}
            >
              Add {staged.length} mapped rows
            </Button>
          </div>
        </div>
      )}
      {rows.length > 0 && (
        <>
          {columnsOpen && (
            <div className="bulk-grid-drawer">
              <div className="bulk-form">
                {toolbarExtra && (
                  <div className="bulk-columns-add">{toolbarExtra}</div>
                )}
                <div className="bulk-columns-list">
                  {columnOrder.map((column, position) => (
                    <div className="bulk-columns-row" key={column}>
                      <label className="bulk-checkbox">
                        <input
                          type="checkbox"
                          checked={!hiddenColumns.has(column)}
                          disabled={column === 0}
                          onChange={(event) => {
                            const next = new Set(hiddenColumns);
                            if (event.target.checked) next.delete(column);
                            else next.add(column);
                            setHiddenColumns(next);
                          }}
                        />
                        <span>{headings[column]}</span>
                      </label>
                      <div className="bulk-actions">
                        <Button
                          type="button"
                          disabled={position <= 1}
                          aria-label={"Move " + headings[column] + " left"}
                          onClick={() => {
                            const order = columnOrder.slice();
                            [order[position - 1], order[position]] = [
                              order[position]!,
                              order[position - 1]!,
                            ];
                            setColumnOrder(order);
                          }}
                        >
                          <ArrowLeft size={14} aria-hidden="true" />
                        </Button>
                        <Button
                          type="button"
                          disabled={
                            position === 0 || position >= columnOrder.length - 1
                          }
                          aria-label={"Move " + headings[column] + " right"}
                          onClick={() => {
                            const order = columnOrder.slice();
                            [order[position], order[position + 1]] = [
                              order[position + 1]!,
                              order[position]!,
                            ];
                            setColumnOrder(order);
                          }}
                        >
                          <ArrowRight size={14} aria-hidden="true" />
                        </Button>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          )}
          <div className="bulk-grid-searchbar">
            <div className="bulk-grid-searchbar-left">
              <input
                type="search"
                aria-label="Find records"
                placeholder="Search rows…"
                value={search}
                onChange={(event) => {
                  setSearch(event.target.value);
                  setPage(1);
                }}
              />
            </div>
            {allowBulkSelect && (
              <div className="bulk-actions">
                <Button
                  type="button"
                  onClick={() =>
                    setSelected(new Set([...selected, ...filtered]))
                  }
                  disabled={!filtered.length}
                >
                  Select all ({filtered.length})
                </Button>
                {selected.size > 0 && (
                  <Button type="button" onClick={() => setSelected(new Set())}>
                    Clear ({selected.size})
                  </Button>
                )}
              </div>
            )}
          </div>
          {selected.size > 0 && (
            <div className="bulk-actions">
              {setExcludedRows && (
                <>
                  <Button
                    type="button"
                    onClick={() => toggleExclusion([...selected], true)}
                  >
                    Exclude selection
                  </Button>
                  <Button
                    type="button"
                    onClick={() => toggleExclusion([...selected], false)}
                  >
                    Restore selection
                  </Button>
                </>
              )}
              <label className="field">
                Column
                <select
                  value={destination}
                  onChange={(event) =>
                    setDestination(Number(event.target.value))
                  }
                >
                  {selectionColumns.map(({ heading, index }) => (
                    <option value={index} key={heading}>
                      {heading}
                    </option>
                  ))}
                </select>
              </label>
              <label className="field">
                New value
                <input
                  value={bulkValue}
                  maxLength={512}
                  onChange={(event) => setBulkValue(event.target.value)}
                />
              </label>
              <Button type="button" onClick={() => applyToSelection(false)}>
                Fill selected rows
              </Button>
              <label className="field">
                Exact value to match
                <input
                  value={findValue}
                  maxLength={512}
                  onChange={(event) => setFindValue(event.target.value)}
                />
              </label>
              <Button type="button" onClick={() => applyToSelection(true)}>
                Replace in selection
              </Button>
              <Button
                type="button"
                onClick={() => {
                  applyEdit(rows.filter((_, index) => !selected.has(index)));
                  setSelected(new Set());
                }}
              >
                Remove selected rows
              </Button>
            </div>
          )}
          {headings.map((heading, column) =>
            columnDataTypes[heading]?.options?.length ? (
              <datalist key={heading} id={"prepared-choices-" + column}>
                {columnDataTypes[heading]?.options?.map((option) => (
                  <option key={option} value={option} />
                ))}
              </datalist>
            ) : null,
          )}
          <div className="bulk-grid-scroll">
            <table className="iam-table bulk-input-grid">
              <thead>
                <tr>
                  <th scope="col">Row</th>
                  <th scope="col">Select</th>
                  {visibleColumns.map((column) => {
                    const width = columnWidths[column];
                    return (
                      <th
                        scope="col"
                        key={column}
                        style={
                          width
                            ? { width: `${width}px`, minWidth: `${width}px` }
                            : undefined
                        }
                      >
                        <span>{headings[column]}</span>
                        <span
                          className="bulk-col-resizer"
                          aria-hidden="true"
                          onPointerDown={(event) => startResize(column, event)}
                          onDoubleClick={() =>
                            setColumnWidths((prev) => {
                              const next = { ...prev };
                              delete next[column];
                              return next;
                            })
                          }
                        />
                      </th>
                    );
                  })}
                  <th scope="col">Action</th>
                </tr>
              </thead>
              <tbody>
                {filtered.slice(offset, offset + pageSize).map((position) => {
                  const row = rows[position]!;
                  return (
                    <tr key={position}>
                      <th scope="row">
                        {position + 1}
                        {omitted.has(position) ? (
                          <small> Excluded</small>
                        ) : null}
                      </th>
                      <td>
                        <input
                          type="checkbox"
                          aria-label={"Select row " + (position + 1)}
                          checked={selected.has(position)}
                          onChange={(event) => {
                            const next = new Set(selected);
                            if (event.target.checked) next.add(position);
                            else next.delete(position);
                            setSelected(next);
                          }}
                        />
                      </td>
                      {visibleColumns.map((column) => (
                        <td key={column}>
                          <input
                            aria-label={
                              headings[column] + ", row " + (position + 1)
                            }
                            type={
                              headings[column] === "Temporary Password"
                                ? "password"
                                : "text"
                            }
                            inputMode={
                              headings[column] === "Original Year" ||
                              columnDataTypes[headings[column]!]?.kind ===
                                "number"
                                ? "decimal"
                                : undefined
                            }
                            list={
                              columnDataTypes[headings[column]!]?.options
                                ?.length
                                ? "prepared-choices-" + column
                                : undefined
                            }
                            placeholder={
                              columnDataTypes[headings[column]!]?.kind ===
                              "date"
                                ? "YYYY-MM-DD"
                                : undefined
                            }
                            autoComplete="off"
                            maxLength={512}
                            value={row[column] ?? ""}
                            onKeyDown={(event) => {
                              if (event.key === "Enter") event.preventDefault();
                            }}
                            onPaste={(event) => {
                              const text =
                                event.clipboardData.getData("text/plain");
                              if (!/[\n\r\t]/u.test(text)) return;
                              event.preventDefault();
                              const range = text
                                .replace(/\r\n?/gu, "\n")
                                .replace(/\n$/u, "")
                                .split("\n")
                                .map((line) => line.split("\t"));
                              const columnOffset =
                                visibleColumns.indexOf(column);
                              if (
                                search ||
                                position + range.length > 10000 ||
                                range.some(
                                  (line) =>
                                    columnOffset + line.length >
                                      visibleColumns.length ||
                                    line.some(
                                      (value, index) =>
                                        value.length > 512 ||
                                        headings[
                                          visibleColumns[columnOffset + index]!
                                        ] === "Temporary Password",
                                    ),
                                )
                              ) {
                                setError(
                                  "Paste within the unfiltered grid and avoid credential columns and overlong values.",
                                );
                                return;
                              }
                              const next = rows.slice();
                              while (next.length < position + range.length) {
                                next.push(headings.map(() => ""));
                              }
                              range.forEach((line, index) => {
                                const record = next[position + index]!.slice();
                                line.forEach((value, offset) => {
                                  record[
                                    visibleColumns[columnOffset + offset]!
                                  ] = value;
                                });
                                next[position + index] = record;
                              });
                              applyEdit(next);
                              setError("");
                            }}
                            onChange={(event) => {
                              const updated = rows.slice();
                              updated[position] = row.map((value, i) =>
                                i === column ? event.target.value : value,
                              );
                              applyEdit(updated);
                            }}
                          />
                        </td>
                      ))}
                      <td>
                        <div className="bulk-grid-row-actions">
                          {setExcludedRows && (
                            <Button
                              type="button"
                              aria-label={
                                (omitted.has(position)
                                  ? "Restore"
                                  : "Exclude") +
                                " row " +
                                (position + 1)
                              }
                              onClick={() =>
                                toggleExclusion(
                                  [position],
                                  !omitted.has(position),
                                )
                              }
                            >
                              {omitted.has(position) ? "Restore" : "Exclude"}
                            </Button>
                          )}
                          <Button
                            type="button"
                            disabled={rows.length >= 10000}
                            aria-label={"Duplicate row " + (position + 1)}
                            onClick={() => {
                              const copy = row.map((value, column) =>
                                headings[column] === "Temporary Password"
                                  ? ""
                                  : value,
                              );
                              const updated = rows.slice();
                              updated.splice(position + 1, 0, copy);
                              setSelected(new Set());
                              applyEdit(updated);
                            }}
                          >
                            Duplicate
                          </Button>
                          <Button
                            type="button"
                            aria-label={"Remove row " + (position + 1)}
                            onClick={() => {
                              applyEdit(rows.filter((_, i) => i !== position));
                              setSelected(new Set());
                            }}
                          >
                            Remove
                          </Button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <div className="bulk-actions">
            <Button
              disabled={!offset}
              onClick={() => setPage(Math.ceil(offset / pageSize))}
            >
              Previous rows
            </Button>
            <span>
              {rows.length} rows · Page {Math.floor(offset / pageSize) + 1} of{" "}
              {totalPages}
            </span>
            <Button
              disabled={offset + pageSize >= filtered.length}
              onClick={() => setPage(Math.floor(offset / pageSize) + 2)}
            >
              Next rows
            </Button>
          </div>
        </>
      )}
    </section>
  );
  return expanded ? (
    <Dialog
      title="Data preparation"
      className="bulk-grid-dialog"
      onClose={closeExpanded}
    >
      {content}
    </Dialog>
  ) : (
    content
  );
}
