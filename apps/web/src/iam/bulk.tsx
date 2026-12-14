import { useEffect, useState, type FormEvent } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowLeft,
  ChevronLeft,
  ChevronRight,
  Download,
  FileSpreadsheet,
  Plus,
  Trash2,
  Upload,
} from "lucide-react";
import { Link, useLocation, useNavigate, useParams } from "react-router";
import type {
  BulkBatch,
  BulkOperation,
  BulkPage,
  BulkRow,
  BulkSelection,
  IdentityCategory,
} from "@great/shared";
import { Button, Dialog, Feedback, Loading } from "../components/ui";
import { categoryLabels, iamRequest, userError } from "./api";
import { useAccessQuery, type Directory } from "./access/api";
import {
  batchLabels,
  bulkDownload,
  bulkKey,
  bulkLabels,
  bulkRoot,
  consequences,
  encodeWorkbook,
  useBulkCapabilities,
} from "./bulk-api";
import "./bulk.css";
import "./users.css";

const rowLabels = {
  ready: "Ready",
  invalid: "Fix errors",
  skipped: "Skipped",
  succeeded: "Successful",
  failed: "Failed",
} as const;
const errorLabels = {
  cell_type: "Unsupported cell type",
  invalid_reference: "Invalid institutional ID",
  invalid_name: "Invalid name",
  invalid_username: "Invalid username",
  invalid_password: "Invalid temporary password",
  duplicate: "Duplicate record",
  collision: "Existing username or institutional ID",
  unavailable: "Record unavailable",
  invalid_scope: "Invalid scope or dates",
  assignment_conflict: "Assignment conflict",
  invalid_assignment: "Invalid direct assignment",
  stale: "Record changed after review",
  processing_error: "Processing error",
} as const;
const batchTone = (status: BulkBatch["status"]) =>
  status === "completed"
    ? "iam-status-active"
    : status === "interrupted" || status === "completed_with_errors"
      ? "iam-status-suspended"
      : "";
const rowTone = (status: BulkRow["status"]) =>
  status === "succeeded" || status === "ready"
    ? "iam-status-active"
    : status === "invalid" || status === "failed"
      ? "iam-status-deactivated"
      : "";
const credentialOperation = (operation: BulkOperation) =>
  operation === "create" || operation === "reset";

function FileInput({
  file,
  onChange,
}: {
  file?: File;
  onChange: (file?: File) => void;
}) {
  return (
    <label
      className="bulk-upload"
      onDragOver={(event) => event.preventDefault()}
      onDrop={(event) => {
        event.preventDefault();
        onChange(event.dataTransfer.files.item(0) ?? undefined);
      }}
    >
      <Upload size={20} strokeWidth={1.65} aria-hidden="true" />
      <span>Upload Excel</span>
      <input
        type="file"
        accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
        onChange={(event) => onChange(event.target.files?.item(0) ?? undefined)}
      />
      <small>{file ? file.name : ".xlsx up to 700 KB"}</small>
    </label>
  );
}

function Pager({
  page,
  total,
  size,
  setPage,
}: {
  page: number;
  total: number;
  size: number;
  setPage: (page: number) => void;
}) {
  const pages = Math.max(1, Math.ceil(total / size));
  if (pages <= 1) return null;
  return (
    <div className="bulk-pager" aria-label="Pagination">
      <Button
        disabled={page <= 1}
        aria-label="Previous page"
        onClick={() => setPage(page - 1)}
      >
        <ChevronLeft size={15} strokeWidth={1.75} aria-hidden="true" />
      </Button>
      <span>
        Page {page} of {pages}
      </span>
      <Button
        disabled={page >= pages}
        aria-label="Next page"
        onClick={() => setPage(page + 1)}
      >
        <ChevronRight size={15} strokeWidth={1.75} aria-hidden="true" />
      </Button>
    </div>
  );
}

function StartOperation({
  operations,
  selection,
  onClose,
}: {
  operations: BulkOperation[];
  selection?: BulkSelection;
  onClose: () => void;
}) {
  const client = useQueryClient();
  const navigate = useNavigate();
  const choices = selection
    ? operations.filter((item) => item !== "create" && item !== "update")
    : operations;
  const [operation, setOperation] = useState<BulkOperation>(
    choices[0] ?? "create",
  );
  const [category, setCategory] = useState<IdentityCategory | "">("");
  const [file, setFile] = useState<File>();
  const [profileId, setProfileId] = useState("");
  const [scope, setScope] = useState("institution");
  const [scopeCategories, setScopeCategories] = useState<IdentityCategory[]>(
    [],
  );
  const [startsAt, setStartsAt] = useState("");
  const [expiresAt, setExpiresAt] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [workbookMode, setWorkbookMode] = useState(false);
  const needsFile =
    !selection || credentialOperation(operation) || workbookMode;
  const profileOperation = operation === "grant" || operation === "revoke";
  const [profileSearch, setProfileSearch] = useState("");
  useEffect(() => {
    const timer = window.setTimeout(
      () => setProfileSearch(profileId.trim()),
      180,
    );
    return () => window.clearTimeout(timer);
  }, [profileId]);
  const profiles = useAccessQuery<Directory>(
    "/profiles?search=" + encodeURIComponent(profileSearch),
    profileOperation,
  );

  function choose(value: BulkOperation) {
    setOperation(value);
    setFile(undefined);
    setError("");
    setCategory("");
    setProfileId("");
    setScope("institution");
    setScopeCategories([]);
    setStartsAt("");
    setExpiresAt("");
    setWorkbookMode(false);
  }

  async function download() {
    setError("");
    try {
      const params = new URLSearchParams({
        operation,
        ...(category ? { category } : {}),
      });
      if (selection && operation === "reset")
        await bulkDownload(
          client,
          "/selection-template",
          "iam-reset-template.xlsx",
          { selection },
        );
      else
        await bulkDownload(
          client,
          "/template?" + params,
          "iam-" + operation + "-template.xlsx",
        );
    } catch (error) {
      setError(userError(error));
    }
  }

  async function review(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      const body = {
        operation,
        category: category || undefined,
        selection,
        profileId: profileId || undefined,
        scope:
          scope === "institution" && scopeCategories.length
            ? scope + ":" + scopeCategories.join(",")
            : scope,
        startsAt: startsAt ? new Date(startsAt).toISOString() : undefined,
        expiresAt: expiresAt ? new Date(expiresAt).toISOString() : undefined,
        filename: file?.name,
        workbook: file ? await encodeWorkbook(file) : undefined,
      };
      const batch = await iamRequest<BulkBatch>(client, bulkRoot + "/preview", {
        method: "POST",
        body,
      });
      setFile(undefined);
      void client.invalidateQueries({ queryKey: [...bulkKey, "batches"] });
      onClose();
      navigate(bulkRoot + "/" + batch.id);
    } catch (error) {
      setError(error instanceof Error ? error.message : userError(error));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog
      title="Start New Operation"
      onClose={() => {
        if (!busy) onClose();
      }}
      className="bulk-dialog"
    >
      <form className="bulk-form" onSubmit={review}>
        {selection && (
          <p>
            {selection.mode === "selected"
              ? selection.ids.length + " individually selected users"
              : "Users matching the current directory filters"}{" "}
            will be resolved and reviewed on the server.
          </p>
        )}
        <label>
          Operation
          <select
            aria-label="Operation"
            value={operation}
            onChange={(event) => choose(event.target.value as BulkOperation)}
            disabled={busy}
          >
            {choices.map((item) => (
              <option key={item} value={item}>
                {bulkLabels[item]}
              </option>
            ))}
          </select>
        </label>
        <p>{consequences[operation]}</p>
        {operation === "create" && (
          <label>
            Identity category
            <select
              aria-label="Identity category"
              required
              value={category}
              onChange={(event) => {
                setCategory(event.target.value as IdentityCategory);
                setFile(undefined);
              }}
            >
              <option value="">Choose a category</option>
              {Object.entries(categoryLabels).map(([value, label]) => (
                <option value={value} key={value}>
                  {label}
                </option>
              ))}
            </select>
          </label>
        )}
        {selection && profileOperation && (
          <label className="bulk-checkbox">
            <input
              type="checkbox"
              checked={workbookMode}
              onChange={(event) => {
                setWorkbookMode(event.target.checked);
                setFile(undefined);
              }}
            />
            Use a workbook for per-user assignment details
          </label>
        )}
        {profileOperation && (
          <label>
            Shared access profile {needsFile ? "(optional)" : ""}
            <input
              list="bulk-access-profiles"
              value={profileId}
              onChange={(event) => setProfileId(event.target.value)}
              required={!needsFile}
              maxLength={128}
              placeholder="Enter a profile name or ID"
            />
            <datalist id="bulk-access-profiles">
              {profiles.data?.profiles
                .filter(
                  (profile) =>
                    profile.kind !== "baseline" &&
                    (operation === "revoke" || !profile.disabled),
                )
                .map((profile) => (
                  <option key={profile.id} value={profile.name}>
                    {profile.id}
                  </option>
                ))}
            </datalist>
            {operation === "revoke" && !needsFile && (
              <small>
                Only a single matching direct assignment per user can be removed
                this way.
              </small>
            )}
          </label>
        )}
        {operation === "grant" && (
          <>
            <label>
              Shared access scope
              <select
                value={scope}
                onChange={(event) => setScope(event.target.value)}
              >
                <option value="institution">Institution</option>
                <option value="self">Self</option>
              </select>
            </label>
            {scope === "institution" && (
              <fieldset>
                <legend>Target categories for IAM permissions</legend>
                <div className="bulk-actions">
                  {Object.entries(categoryLabels).map(([value, label]) => (
                    <label key={value} className="bulk-checkbox">
                      <input
                        type="checkbox"
                        checked={scopeCategories.includes(
                          value as IdentityCategory,
                        )}
                        onChange={(event) =>
                          setScopeCategories((prior) =>
                            event.target.checked
                              ? [...prior, value as IdentityCategory]
                              : prior.filter((item) => item !== value),
                          )
                        }
                      />
                      {label}
                    </label>
                  ))}
                </div>
              </fieldset>
            )}
            <div className="bulk-actions bulk-dates">
              <label>
                Starts at (optional)
                <input
                  type="datetime-local"
                  value={startsAt}
                  onChange={(event) => setStartsAt(event.target.value)}
                />
              </label>
              <label>
                Ends at (optional)
                <input
                  type="datetime-local"
                  value={expiresAt}
                  onChange={(event) => setExpiresAt(event.target.value)}
                />
              </label>
            </div>
          </>
        )}
        {needsFile && (
          <>
            <Button
              type="button"
              disabled={busy || (operation === "create" && !category)}
              onClick={() => void download()}
            >
              <Download size={15} strokeWidth={1.65} aria-hidden="true" />{" "}
              <span>Download Template</span>
            </Button>
            {credentialOperation(operation) && (
              <Feedback tone="info">
                Use a unique temporary password for each user when possible.
                Keep this workbook private. Users must change the password at
                first sign-in.
              </Feedback>
            )}
            <FileInput
              key={operation + category}
              file={file}
              onChange={setFile}
            />
          </>
        )}
        {error && <Feedback>{error}</Feedback>}
        <div className="bulk-actions bulk-end">
          <Button type="button" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button
            type="submit"
            variant="primary"
            disabled={busy || (needsFile && !file)}
          >
            {busy ? "Validating…" : "Review Records"}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

function BatchHistory({ operations }: { operations: BulkOperation[] }) {
  const client = useQueryClient();
  const [deleteBatch, setDeleteBatch] = useState<BulkBatch>();
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [deleteError, setDeleteError] = useState("");
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState("");
  const [term, setTerm] = useState("");
  const [status, setStatus] = useState("");
  const [operation, setOperation] = useState("");
  useEffect(() => {
    const timer = window.setTimeout(() => setTerm(search.trim()), 200);
    return () => window.clearTimeout(timer);
  }, [search]);
  const params = new URLSearchParams({
    page: String(page),
    search: term,
    status,
    operation,
  });
  const list = useQuery({
    queryKey: [...bulkKey, "batches", params.toString()],
    queryFn: ({ signal }) =>
      iamRequest<BulkPage<BulkBatch>>(client, bulkRoot + "/batches?" + params, {
        signal,
      }),
    refetchInterval: (query) =>
      query.state.data?.items.some((batch) => batch.status === "processing")
        ? 2_000
        : false,
    retry: false,
  });
  return (
    <section
      className="iam-panel bulk-section"
      aria-labelledby="batch-history-title"
    >
      <h2 id="batch-history-title">Recent batches</h2>
      <div className="bulk-actions bulk-filters">
        <label>
          Search batches
          <input
            type="search"
            value={search}
            maxLength={96}
            onChange={(event) => {
              setSearch(event.target.value);
              setPage(1);
            }}
          />
        </label>
        <label>
          Operation
          <select
            value={operation}
            onChange={(event) => {
              setOperation(event.target.value);
              setPage(1);
            }}
          >
            <option value="">All operations</option>
            {operations.map((value) => (
              <option key={value} value={value}>
                {bulkLabels[value]}
              </option>
            ))}
          </select>
        </label>
        <label>
          Batch status
          <select
            value={status}
            onChange={(event) => {
              setStatus(event.target.value);
              setPage(1);
            }}
          >
            <option value="">All statuses</option>
            {Object.entries(batchLabels).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </label>
      </div>
      {list.isPending && <Loading label="Loading batches…" />}
      {list.isError && <Feedback>{userError(list.error)}</Feedback>}
      {list.data && !list.data.items.length && (
        <div className="iam-empty">
          <FileSpreadsheet size={24} strokeWidth={1.65} aria-hidden="true" />
          <p>
            {term || status || operation
              ? "No matching batches."
              : "New batches will appear here after review."}
          </p>
        </div>
      )}
      {!!list.data?.items.length && (
        <>
          <div
            className="iam-table-wrap"
            tabIndex={0}
            role="region"
            aria-label="Batch history table"
          >
            <table className="iam-table bulk-table">
              <caption className="sr-only">Batch history</caption>
              <thead>
                <tr>
                  <th scope="col">Operation</th>
                  <th scope="col">Status</th>
                  <th scope="col">Initiator</th>
                  <th scope="col">Started</th>
                  <th scope="col">Finished</th>
                  <th scope="col">Records</th>
                  <th scope="col">Successful</th>
                  <th scope="col">Failed</th>
                  <th scope="col">Skipped</th>
                  <th scope="col">Actions</th>
                </tr>
              </thead>
              <tbody>
                {list.data.items.map((batch) => (
                  <tr key={batch.id}>
                    <th scope="row">
                      <Link to={bulkRoot + "/" + batch.id}>
                        {bulkLabels[batch.operation]}
                      </Link>
                      <small>{batch.source}</small>
                    </th>
                    <td>
                      <span className={`iam-status ${batchTone(batch.status)}`}>
                        <span aria-hidden="true" />
                        {batchLabels[batch.status]}
                      </span>
                    </td>
                    <td>{batch.initiator}</td>
                    <td className="iam-identifier">
                      {new Date(batch.createdAt).toLocaleString()}
                    </td>
                    <td className="iam-identifier">
                      {batch.completedAt
                        ? new Date(batch.completedAt).toLocaleString()
                        : "—"}
                    </td>
                    <td className="iam-number">{batch.total}</td>
                    <td className="iam-number">{batch.succeeded}</td>
                    <td className="iam-number">{batch.failed}</td>
                    <td className="iam-number">
                      {batch.skipped +
                        (batch.status === "ready" ? 0 : batch.invalid)}
                    </td>
                    <td>
                      {batch.canDelete && (
                        <Button
                          onClick={() => {
                            setDeleteError("");
                            setDeleteBatch(batch);
                          }}
                          aria-label={`Delete ${bulkLabels[batch.operation]} batch`}
                        >
                          <Trash2
                            size={14}
                            strokeWidth={1.65}
                            aria-hidden="true"
                          />{" "}
                          <span>Delete</span>
                        </Button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <Pager
            page={page}
            total={list.data.total}
            size={20}
            setPage={setPage}
          />
        </>
      )}
      {deleteBatch && (
        <Dialog
          title="Delete incomplete batch?"
          onClose={() => {
            if (!deleteBusy) setDeleteBatch(undefined);
          }}
          className="bulk-dialog"
        >
          <div className="bulk-form">
            <p>
              This will permanently remove the{" "}
              {bulkLabels[deleteBatch.operation].toLowerCase()} batch and its{" "}
              {deleteBatch.total}{" "}
              {deleteBatch.total === 1 ? "row result" : "row results"} from
              batch history. Activity History keeps a deletion event. Batches
              with successful records or linked retries are retained.
            </p>
            {deleteError && <Feedback>{deleteError}</Feedback>}
            <div className="bulk-actions bulk-end">
              <Button
                disabled={deleteBusy}
                onClick={() => setDeleteBatch(undefined)}
              >
                Cancel
              </Button>
              <Button
                variant="danger"
                disabled={deleteBusy}
                onClick={async () => {
                  setDeleteBusy(true);
                  setDeleteError("");
                  try {
                    await iamRequest<{ id: string; deleted: true }>(
                      client,
                      bulkRoot +
                        "/batches/" +
                        encodeURIComponent(deleteBatch.id),
                      { method: "DELETE" },
                    );
                    setDeleteBatch(undefined);
                    await client.invalidateQueries({
                      queryKey: [...bulkKey, "batches"],
                    });
                  } catch (error) {
                    setDeleteError(
                      error instanceof Error ? error.message : userError(error),
                    );
                  } finally {
                    setDeleteBusy(false);
                  }
                }}
              >
                {deleteBusy ? "Deleting…" : "Delete batch"}
              </Button>
            </div>
          </div>
        </Dialog>
      )}
    </section>
  );
}

function BatchDetails({ id }: { id: string }) {
  const client = useQueryClient();
  const navigate = useNavigate();
  const [page, setPage] = useState(1);
  const [status, setStatus] = useState("");
  const [code, setCode] = useState("");
  const [file, setFile] = useState<File>();
  const [confirm, setConfirm] = useState(false);
  const [exclude, setExclude] = useState(false);
  const [protectedConfirm, setProtectedConfirm] = useState(false);
  const [retry, setRetry] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const path = bulkRoot + "/batches/" + encodeURIComponent(id);
  const query = useQuery({
    queryKey: [...bulkKey, id],
    queryFn: ({ signal }) => iamRequest<BulkBatch>(client, path, { signal }),
    refetchInterval: (query) =>
      query.state.data?.status === "processing" ? 1_500 : false,
    retry: false,
  });
  const batch = query.data;
  const params = new URLSearchParams({ page: String(page), status, code });
  const rows = useQuery({
    queryKey: [
      ...bulkKey,
      id,
      "rows",
      params.toString(),
      batch?.status,
      batch?.ready,
    ],
    queryFn: ({ signal }) =>
      iamRequest<BulkPage<BulkRow>>(client, path + "/rows?" + params, {
        signal,
      }),
    enabled: !!batch,
    retry: false,
  });

  useEffect(() => {
    if (
      batch?.status === "completed" ||
      batch?.status === "completed_with_errors" ||
      batch?.status === "interrupted"
    ) {
      void client.invalidateQueries({ queryKey: ["iam", "users"] });
      void client.invalidateQueries({ queryKey: ["iam", "access-operations"] });
    }
  }, [batch?.status, client]);

  async function act(action: "confirm" | "retry") {
    setBusy(true);
    setError("");
    try {
      const body =
        action === "confirm"
          ? {
              confirmed: true,
              excludeInvalid: exclude,
              protectedConfirmed: protectedConfirm,
            }
          : { workbook: file ? await encodeWorkbook(file) : undefined };
      const result = await iamRequest<BulkBatch>(client, path + "/" + action, {
        method: "POST",
        body,
      });
      setConfirm(false);
      setRetry(false);
      setFile(undefined);
      if (action === "retry") navigate(bulkRoot + "/" + result.id);
      else client.setQueryData([...bulkKey, id], result);
      void client.invalidateQueries({ queryKey: [...bulkKey, "batches"] });
    } catch (error) {
      setError(error instanceof Error ? error.message : userError(error));
      void query.refetch();
    } finally {
      setBusy(false);
    }
  }
  const credentialMissing = !!batch?.credentialInputRequired && !!batch.ready;
  const expired = !!batch && new Date(batch.expiresAt).getTime() <= Date.now();
  const canStart =
    batch?.status === "ready" &&
    batch.ready > 0 &&
    !credentialMissing &&
    !expired;
  const canRetry =
    batch &&
    ((batch.status === "interrupted" && batch.ready + batch.failed > 0) ||
      (batch.status === "completed_with_errors" && batch.failed > 0) ||
      (batch.status === "ready" &&
        batch.ready > 0 &&
        (expired || credentialMissing)));

  return (
    <div className="iam-page bulk-page">
      <Link className="iam-back" to={bulkRoot}>
        <ArrowLeft size={15} strokeWidth={1.75} aria-hidden="true" />
        <span>Bulk Operations</span>
      </Link>
      {query.isPending && <Loading label="Loading batch…" />}
      {query.isError && <Feedback>{userError(query.error)}</Feedback>}
      {batch && (
        <>
          <header className="iam-header">
            <div>
              <h1>
                {batch.status === "ready"
                  ? "Review Records"
                  : bulkLabels[batch.operation]}
              </h1>
              <p>
                {batch.status === "ready"
                  ? bulkLabels[batch.operation] + " · "
                  : ""}
                {batch.source}
                {batch.category ? " · " + categoryLabels[batch.category] : ""}
              </p>
            </div>
            <div className="bulk-actions">
              {batch.invalid + batch.failed > 0 && (
                <Button
                  onClick={() => {
                    void bulkDownload(
                      client,
                      "/batches/" + id + "/errors",
                      "iam-record-errors.xlsx",
                    ).catch((error: unknown) => setError(userError(error)));
                  }}
                >
                  <Download size={15} strokeWidth={1.65} aria-hidden="true" />
                  <span>Download Error Report</span>
                </Button>
              )}
              {canStart && (
                <Button
                  variant="primary"
                  onClick={() => {
                    setError("");
                    setConfirm(true);
                  }}
                >
                  Start Processing
                </Button>
              )}
              {canRetry && (
                <Button
                  variant="primary"
                  onClick={() => {
                    setError("");
                    setRetry(true);
                  }}
                >
                  {batch.status === "ready"
                    ? "Review Again"
                    : "Retry Failed Records"}
                </Button>
              )}
            </div>
          </header>
          {error && !confirm && !retry && <Feedback>{error}</Feedback>}
          {credentialMissing && batch.status === "ready" && (
            <Feedback tone="info">
              Upload the credential workbook again to review the remaining
              records.
            </Feedback>
          )}
          <section
            className="iam-panel bulk-section"
            aria-label="Batch summary"
          >
            <h2>{batchLabels[batch.status]}</h2>
            <p>{consequences[batch.operation]}</p>
            {batch.warnings.map((warning) => (
              <Feedback key={warning.code + warning.rows.join(",")} tone="info">
                The same temporary password is used for rows{" "}
                {warning.rows.join(", ")}. This is allowed; each user must
                change it at first sign-in.
              </Feedback>
            ))}
            <dl className="bulk-counts" aria-live="polite">
              {[
                ["Records", batch.total],
                [batch.status === "ready" ? "Ready" : "Remaining", batch.ready],
                ["Fix errors", batch.invalid],
                ["Skipped", batch.skipped],
                ["Successful", batch.succeeded],
                ["Failed", batch.failed],
              ].map(([label, value]) => (
                <div key={label}>
                  <dt>{label}</dt>
                  <dd>{value}</dd>
                </div>
              ))}
            </dl>
            {batch.status === "processing" && (
              <label className="bulk-progress">
                {batch.total - batch.ready} of {batch.total} reviewed records
                resolved
                <progress value={batch.total - batch.ready} max={batch.total} />
              </label>
            )}
            {batch.retryOf && (
              <Link to={bulkRoot + "/" + batch.retryOf}>Original batch</Link>
            )}
          </section>
          <section
            className="iam-panel bulk-section"
            aria-labelledby="batch-record-title"
          >
            <h2 id="batch-record-title">
              {batch.status === "ready"
                ? "Validation results"
                : "Record results"}
            </h2>
            <div className="bulk-actions bulk-filters">
              <label>
                Record status
                <select
                  aria-label="Record status"
                  value={status}
                  onChange={(event) => {
                    setStatus(event.target.value);
                    setPage(1);
                  }}
                >
                  <option value="">All records</option>
                  {Object.entries(rowLabels).map(([value, label]) => (
                    <option key={value} value={value}>
                      {label}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Error reason
                <select
                  value={code}
                  onChange={(event) => {
                    setCode(event.target.value);
                    setPage(1);
                  }}
                >
                  <option value="">All reasons</option>
                  {Object.entries(errorLabels).map(([value, label]) => (
                    <option key={value} value={value}>
                      {label}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            {rows.isPending && <Loading label="Loading records…" />}
            {rows.isError && <Feedback>{userError(rows.error)}</Feedback>}
            {rows.data && !rows.data.total && (
              <div className="iam-empty">
                <p>No records match these filters.</p>
              </div>
            )}
            {!!rows.data?.items.length && (
              <>
                <div
                  className="iam-table-wrap"
                  tabIndex={0}
                  role="region"
                  aria-label="Validation and result records table"
                >
                  <table className="iam-table bulk-table">
                    <caption className="sr-only">Bulk record results</caption>
                    <thead>
                      <tr>
                        <th scope="col">Row</th>
                        <th scope="col">Institutional ID</th>
                        <th scope="col">Record details</th>
                        <th scope="col">Status</th>
                        <th scope="col">Result</th>
                      </tr>
                    </thead>
                    <tbody>
                      {rows.data.items.map((row) => (
                        <tr key={row.number}>
                          <th scope="row" className="iam-identifier">
                            {row.number}
                          </th>
                          <td className="iam-identifier">
                            {row.reference ?? "—"}
                          </td>
                          <td>{row.detail ?? "—"}</td>
                          <td>
                            <span
                              className={`iam-status ${rowTone(row.status)}`}
                            >
                              <span aria-hidden="true" />
                              {rowLabels[row.status]}
                            </span>
                          </td>
                          <td>{row.message ?? "—"}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <Pager
                  page={page}
                  total={rows.data.total}
                  size={50}
                  setPage={setPage}
                />
              </>
            )}
          </section>
          {confirm && (
            <Dialog
              title={"Confirm " + bulkLabels[batch.operation]}
              onClose={() => {
                if (!busy) setConfirm(false);
              }}
              className="bulk-dialog"
            >
              <div className="bulk-form">
                <p>
                  {batch.ready} ready records will be processed.{" "}
                  {consequences[batch.operation]}
                </p>
                {batch.warnings.map((warning) => (
                  <Feedback
                    key={warning.code + warning.rows.join(",")}
                    tone="info"
                  >
                    Rows {warning.rows.join(", ")} share a temporary password.
                    Processing can continue; users must change it at first
                    sign-in.
                  </Feedback>
                ))}
                {batch.invalid > 0 && (
                  <label className="bulk-checkbox">
                    <input
                      type="checkbox"
                      checked={exclude}
                      onChange={(event) => setExclude(event.target.checked)}
                    />
                    Exclude {batch.invalid} invalid records and process the
                    ready records.
                  </label>
                )}
                {batch.protectedChange && (
                  <label className="bulk-checkbox">
                    <input
                      type="checkbox"
                      checked={protectedConfirm}
                      onChange={(event) =>
                        setProtectedConfirm(event.target.checked)
                      }
                    />
                    Confirm the reviewed changes to IAM Manager or IAM Analyst
                    access.
                  </label>
                )}
                {error && <Feedback>{error}</Feedback>}
                <div className="bulk-actions bulk-end">
                  <Button disabled={busy} onClick={() => setConfirm(false)}>
                    Cancel
                  </Button>
                  <Button
                    variant="primary"
                    disabled={
                      busy ||
                      (batch.invalid > 0 && !exclude) ||
                      (batch.protectedChange && !protectedConfirm)
                    }
                    onClick={() => void act("confirm")}
                  >
                    {busy ? "Starting…" : "Start Processing"}
                  </Button>
                </div>
              </div>
            </Dialog>
          )}
          {retry && (
            <Dialog
              title="Review Remaining Records"
              onClose={() => {
                if (!busy) setRetry(false);
              }}
              className="bulk-dialog"
            >
              <div className="bulk-form">
                <p>
                  Review records eligible for another attempt. Successful
                  records stay in the original batch.
                </p>
                {credentialOperation(batch.operation) && (
                  <FileInput file={file} onChange={setFile} />
                )}
                {error && <Feedback>{error}</Feedback>}
                <div className="bulk-actions bulk-end">
                  <Button disabled={busy} onClick={() => setRetry(false)}>
                    Cancel
                  </Button>
                  <Button
                    variant="primary"
                    disabled={
                      busy || (credentialOperation(batch.operation) && !file)
                    }
                    onClick={() => void act("retry")}
                  >
                    {busy ? "Validating…" : "Review Records"}
                  </Button>
                </div>
              </div>
            </Dialog>
          )}
        </>
      )}
    </div>
  );
}

export default function BulkOperations() {
  const { id } = useParams();
  const { state, search } = useLocation();
  const navigate = useNavigate();
  const directory = state as {
    selection?: BulkSelection;
    returnTo?: string;
  } | null;
  const [open, setOpen] = useState(
    Boolean(directory?.selection) ||
      new URLSearchParams(search).get("start") === "1",
  );
  const capabilities = useBulkCapabilities(!id);
  if (id) return <BatchDetails key={id} id={id} />;
  const operations = capabilities.data?.operations ?? [];
  return (
    <div className="iam-page bulk-page">
      <header className="iam-header">
        <div>
          <p className="iam-module">Fusion IAM</p>
          <h1>Bulk Operations</h1>
          <p>Prepare account changes in Excel and track each batch here.</p>
        </div>
        {!!operations.length && (
          <Button variant="primary" onClick={() => setOpen(true)}>
            <Plus size={15} strokeWidth={1.75} aria-hidden="true" />
            <span>Start New Operation</span>
          </Button>
        )}
      </header>
      {capabilities.isPending && <Loading label="Checking bulk operations…" />}
      {capabilities.isError && (
        <Feedback>{userError(capabilities.error)}</Feedback>
      )}
      {capabilities.data && !operations.length && (
        <Feedback>You don’t have access to Bulk Operations.</Feedback>
      )}
      {!!operations.length && (
        <>
          <BatchHistory operations={operations} />
          <section
            className="iam-panel bulk-section"
            aria-labelledby="bulk-available"
          >
            <h2 id="bulk-available">Available operations</h2>
            <ul className="bulk-operation-grid">
              {operations.map((operation) => (
                <li key={operation}>
                  <FileSpreadsheet
                    size={16}
                    strokeWidth={1.65}
                    aria-hidden="true"
                  />
                  <div>
                    <strong>{bulkLabels[operation]}</strong>
                    <p>{consequences[operation]}</p>
                  </div>
                </li>
              ))}
            </ul>
          </section>
          {open && (
            <StartOperation
              operations={operations}
              selection={directory?.selection}
              onClose={() => {
                setOpen(false);
                if (directory?.returnTo) navigate(directory.returnTo);
              }}
            />
          )}
        </>
      )}
    </div>
  );
}
