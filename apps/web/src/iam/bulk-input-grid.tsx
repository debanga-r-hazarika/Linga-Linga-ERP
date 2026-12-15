import { useState } from "react";
import { bulkInputColumns, type BulkOperation } from "@great/shared";
import { Button, Feedback } from "../components/ui";

const pageSize = 20;
export function BulkInputGrid({
  operation,
  rows,
  change,
}: {
  operation: BulkOperation;
  rows: string[][];
  change: (rows: string[][]) => void;
}) {
  const headings = bulkInputColumns[operation];
  const [page, setPage] = useState(1);
  const [staged, setStaged] = useState<string[][]>();
  const [labels, setLabels] = useState<string[]>([]);
  const [mapping, setMapping] = useState<number[]>([]);
  const [header, setHeader] = useState(true);
  const [error, setError] = useState("");
  const totalPages = Math.max(1, Math.ceil(rows.length / pageSize));
  const offset = (Math.min(totalPages, page) - 1) * pageSize;

  function load(text: string) {
    setError("");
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
  function append() {
    change([...rows, headings.map(() => "")]);
    setPage(Math.ceil((rows.length + 1) / pageSize));
  }
  return (
    <section className="bulk-section" aria-label="Editable input grid">
      <div className="bulk-actions">
        <Button type="button" onClick={append} disabled={rows.length >= 10000}>
          Add row
        </Button>
        <label className="bulk-checkbox">
          <input
            type="checkbox"
            checked={header}
            onChange={(event) => setHeader(event.target.checked)}
          />{" "}
          Pasted data includes column headings
        </label>
      </div>
      <label className="field iam-profile-textarea">
        Paste spreadsheet rows
        <textarea
          rows={2}
          placeholder="Paste tab-separated cells"
          value=""
          onChange={(event) => load(event.currentTarget.value)}
          onPaste={(event) => {
            event.preventDefault();
            load(event.clipboardData.getData("text/plain"));
          }}
        />
      </label>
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
                change([...rows, ...mapped]);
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
          <div className="iam-workspace-scroll">
            <table className="iam-table bulk-input-grid">
              <thead>
                <tr>
                  <th scope="col">Row</th>
                  {headings.map((heading) => (
                    <th scope="col" key={heading}>
                      {heading}
                    </th>
                  ))}
                  <th scope="col">Action</th>
                </tr>
              </thead>
              <tbody>
                {rows.slice(offset, offset + pageSize).map((row, index) => {
                  const position = offset + index;
                  return (
                    <tr key={position}>
                      <th scope="row">{position + 1}</th>
                      {row.map((cell, column) => (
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
                            autoComplete="off"
                            maxLength={512}
                            value={cell}
                            onChange={(event) => {
                              const updated = rows.slice();
                              updated[position] = row.map((value, i) =>
                                i === column ? event.target.value : value,
                              );
                              change(updated);
                            }}
                          />
                        </td>
                      ))}
                      <td>
                        <Button
                          aria-label={"Remove row " + (position + 1)}
                          onClick={() =>
                            change(rows.filter((_, i) => i !== position))
                          }
                        >
                          Remove
                        </Button>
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
              disabled={offset + pageSize >= rows.length}
              onClick={() => setPage(Math.floor(offset / pageSize) + 2)}
            >
              Next rows
            </Button>
          </div>
        </>
      )}
    </section>
  );
}
