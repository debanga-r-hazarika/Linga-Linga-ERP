import { useEffect, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import {
  ArrowDown,
  ArrowUp,
  ChevronLeft,
  ChevronRight,
  Download,
  Ellipsis,
  Plus,
  Search,
  UsersRound,
} from "lucide-react";
import { Link, useLocation, useNavigate, useSearchParams } from "react-router";
import type {
  DirectoryUser,
  AccountStatus,
  BulkSelection,
  IdentityCategory,
  UserAction,
  UserSort,
} from "@great/shared";
import { Avatar, Button, Dialog, Feedback, Loading } from "../components/ui";
import { useMediaQuery } from "../lib/use-media-query";
import { bulkDownload, bulkRoot, useBulkCapabilities } from "./bulk-api";
import {
  actionLabels,
  categoryLabels,
  categoryTabs,
  statusLabels,
  useDirectory,
  userError,
  userHref,
  userRoot,
  UserRequestError,
} from "./api";
import { StatusBadge } from "./components";
import "./bulk.css";

const columns: { title: string; sort?: UserSort }[] = [
  { title: "Full name", sort: "name" },
  { title: "Institutional ID", sort: "reference" },
  { title: "Username", sort: "username" },
  { title: "Category", sort: "category" },
  { title: "Status", sort: "status" },
  { title: "Default access" },
  { title: "Actions" },
];

export default function UserDirectoryPage() {
  const isMobile = useMediaQuery("(max-width: 1023px)");
  const [params, setParams] = useSearchParams();
  const field = params.get("search") ?? "";
  const [term, setTerm] = useState(field);
  const location = useLocation();
  const returnTo = location.pathname + location.search;
  const navigate = useNavigate();
  const query = useDirectory(params.toString());
  const client = useQueryClient();
  const bulk = useBulkCapabilities();
  const [selection, setSelection] = useState<{
    filter: string;
    ids: string[];
    all?: boolean;
  }>({ filter: "", ids: [] });
  const key = JSON.stringify([
    field,
    params.get("category"),
    params.get("status"),
  ]);
  useEffect(() => {
    setSelection((current) =>
      current.filter === key ? current : { filter: key, ids: [] },
    );
  }, [key]);
  const selected = selection.filter === key ? selection.ids : [];
  const allMatching = selection.filter === key && selection.all === true;
  const filterCategory = params.get("category") as IdentityCategory | null;
  const filterStatus = params.get("status") ?? "";
  const filters = {
    search: field || undefined,
    category: filterCategory ?? undefined,
    status: (filterStatus || undefined) as AccountStatus | undefined,
  };
  const selectedUsers: BulkSelection = allMatching
    ? { mode: "filtered", filters, excluded: selected }
    : { mode: "selected", ids: selected };
  const [exportMode, setExportMode] = useState<
    "selected" | "filtered" | "all" | null
  >(null);
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState("");
  const sort = params.get("sort") ?? "name";
  const direction = params.get("direction") ?? "asc";
  const [success, setSuccess] = useState(
    (location.state as { notice?: string } | null)?.notice ?? "",
  );
  useEffect(() => setTerm(field), [field]);
  useEffect(() => {
    if (term === field) return;
    const timer = window.setTimeout(() => {
      setParams(
        (current) => {
          const next = new URLSearchParams(current);
          if (term.trim()) next.set("search", term.trim());
          else next.delete("search");
          next.delete("page");
          return next;
        },
        { replace: true },
      );
    }, 150);
    return () => window.clearTimeout(timer);
  }, [field, term, setParams]);

  function change(updates: Record<string, string>, pagination = false) {
    setSuccess("");
    setParams((current) => {
      const next = new URLSearchParams(current);
      for (const [field, value] of Object.entries(updates)) {
        if (value) next.set(field, value);
        else next.delete(field);
      }
      if (!pagination) next.delete("page");
      return next;
    });
  }

  const data = query.data;
  const denied =
    query.error instanceof UserRequestError && query.error.status === 403;
  const page = data?.page ?? 1;
  const pageSize = data?.pageSize ?? 25;
  const totalPages = Math.max(1, Math.ceil((data?.count ?? 0) / pageSize));
  const pageIds = data?.users.map(({ accountId }) => accountId) ?? [];
  const selectedIds = pageIds.filter((id) =>
    allMatching ? !selected.includes(id) : selected.includes(id),
  );
  const selectedCount = allMatching
    ? Math.max(0, (data?.count ?? 0) - selected.length)
    : selected.length;
  const canBulk = Boolean(
    bulk.data?.operations.some(
      (item) => item !== "create" && item !== "update",
    ),
  );

  function selectMany(ids: string[], value: boolean) {
    const keep = allMatching ? !value : value;
    setSelection({
      filter: key,
      all: allMatching,
      ids: keep
        ? [...new Set([...selected, ...ids])]
        : selected.filter((item) => !ids.includes(item)),
    });
  }
  function select(id: string, value: boolean) {
    selectMany([id], value);
  }

  async function exportUsers() {
    if (exportMode === null) return;
    const scope: BulkSelection =
      exportMode === "selected"
        ? selectedUsers
        : exportMode === "filtered"
          ? { mode: "filtered", filters }
          : { mode: "all" };
    setExporting(true);
    setExportError("");
    try {
      await bulkDownload(client, "/export", "iam-user-directory.xlsx", {
        selection: scope,
      });
      setExportMode(null);
    } catch (error) {
      setExportError(userError(error));
    } finally {
      setExporting(false);
    }
  }

  function inspect(id: string, action: UserAction) {
    navigate(userHref(id), { state: { returnTo, action } });
  }

  function recordActions(row: DirectoryUser) {
    if (!row.actions.length)
      return (
        <Link
          className="iam-quiet-link"
          to={userHref(row.accountId)}
          state={{ returnTo }}
        >
          View
        </Link>
      );
    return (
      <details className="iam-row-menu">
        <summary
          className="icon-button"
          aria-label={"Actions for " + row.fullName}
          title="User actions"
        >
          <Ellipsis size={17} strokeWidth={1.75} aria-hidden="true" />
        </summary>
        <div className="iam-row-popover">
          <Link to={userHref(row.accountId)} state={{ returnTo }}>
            View details
          </Link>
          {row.actions.map((action) => (
            <button key={action} onClick={() => inspect(row.accountId, action)}>
              {actionLabels[action]}
            </button>
          ))}
        </div>
      </details>
    );
  }

  return (
    <div className="iam-page">
      <header className="iam-header">
        <div>
          <p className="iam-module">Fusion IAM</p>
          <h1>User Management</h1>
          <p>Find institutional accounts and manage their access.</p>
        </div>
        <div className="bulk-actions">
          {bulk.data?.exportDirectory && (
            <Button
              onClick={() => {
                setExportError("");
                setExportMode(selectedCount ? "selected" : "filtered");
              }}
            >
              <Download size={15} strokeWidth={1.65} aria-hidden="true" />{" "}
              <span>Export Users</span>
            </Button>
          )}
          {Boolean(data?.createCategories.length) && (
            <Link
              className="button button-primary"
              to={userRoot + "/new"}
              state={{ returnTo }}
            >
              <Plus size={15} strokeWidth={1.75} aria-hidden="true" />
              <span>Create User</span>
            </Link>
          )}
        </div>
      </header>
      {exportMode && (
        <Dialog
          title="Export Users"
          className="bulk-dialog"
          onClose={() => {
            if (!exporting) setExportMode(null);
          }}
        >
          <div className="bulk-form">
            <label>
              Users to export
              <select
                aria-label="Users to export"
                value={exportMode}
                onChange={(event) =>
                  setExportMode(event.target.value as typeof exportMode)
                }
              >
                {selectedCount > 0 && (
                  <option value="selected">
                    Current selection ({selectedCount.toLocaleString()})
                  </option>
                )}
                <option value="filtered">Users matching current filters</option>
                <option value="all">All authorized users</option>
              </select>
            </label>
            <p>
              The Excel file includes full name, institutional ID, username,
              identity category and account status.
            </p>
            {exportError && <Feedback>{exportError}</Feedback>}
            <div className="bulk-actions bulk-end">
              <Button onClick={() => setExportMode(null)} disabled={exporting}>
                Cancel
              </Button>
              <Button
                onClick={() => void exportUsers()}
                variant="primary"
                disabled={exporting}
              >
                {exporting ? "Preparing Excel…" : "Download Excel"}
              </Button>
            </div>
          </div>
        </Dialog>
      )}

      {success && <Feedback tone="success">{success}</Feedback>}
      <section
        className="iam-panel"
        aria-label="User directory"
        aria-busy={query.isFetching}
      >
        <nav className="iam-category-tabs" aria-label="User categories">
          <button
            type="button"
            aria-current={!filterCategory ? "page" : undefined}
            onClick={() => change({ category: "" })}
          >
            All Users
          </button>
          {data?.categories.map((category) => (
            <button
              key={category}
              type="button"
              aria-current={filterCategory === category ? "page" : undefined}
              onClick={() => change({ category })}
            >
              {categoryTabs[category]}
            </button>
          ))}
        </nav>
        <div className="iam-toolbar">
          <label className="iam-search">
            <Search size={15} strokeWidth={1.75} aria-hidden="true" />
            <span className="sr-only">Search users</span>
            <input
              type="search"
              placeholder="Search name, username or institutional ID"
              maxLength={120}
              value={term}
              onChange={(event) => setTerm(event.target.value)}
            />
          </label>
          <label className="iam-select">
            <span className="sr-only">Account status</span>
            <select
              aria-label="Account status"
              value={filterStatus}
              onChange={(event) => change({ status: event.target.value })}
            >
              <option value="">All statuses</option>
              {Object.entries(statusLabels).map(([status, label]) => (
                <option key={status} value={status}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          <label className="iam-select iam-mobile-sort">
            <span className="sr-only">Sort users</span>
            <select
              aria-label="Sort users"
              value={sort + ":" + direction}
              onChange={(event) => {
                const [sort, direction] = event.target.value.split(":");
                change({ sort: sort!, direction: direction! });
              }}
            >
              {columns
                .filter((column) => column.sort)
                .flatMap((column) => [
                  <option
                    key={column.sort + ":asc"}
                    value={column.sort + ":asc"}
                  >
                    {column.title} ↑
                  </option>,
                  <option
                    key={column.sort + ":desc"}
                    value={column.sort + ":desc"}
                  >
                    {column.title} ↓
                  </option>,
                ])}
            </select>
          </label>
          {Boolean(field || filterStatus || filterCategory) && (
            <button
              type="button"
              className="iam-quiet-link"
              onClick={() => {
                setTerm("");
                change({ search: "", status: "", category: "" });
              }}
            >
              Reset filters
            </button>
          )}
        </div>

        {data && (
          <div className="iam-result-line" aria-live="polite">
            <span>
              {data.count.toLocaleString()}{" "}
              {data.count === 1 ? "user" : "users"}
              {query.isFetching ? " · Updating…" : ""}
            </span>
            {selectedCount > 0 && (
              <span className="bulk-actions iam-selection-bar">
                {allMatching
                  ? `All matching users selected${selected.length ? ` (${selected.length} excluded)` : ""}`
                  : `${selectedCount} selected across pages · ${selectedIds.length} on this page`}
                {canBulk && (
                  <Button
                    onClick={() =>
                      navigate(bulkRoot, {
                        state: { selection: selectedUsers, returnTo },
                      })
                    }
                  >
                    Bulk Actions
                  </Button>
                )}
                {data.count > pageSize &&
                  !allMatching &&
                  (canBulk || bulk.data?.exportDirectory) && (
                    <button
                      className="iam-quiet-link"
                      onClick={() =>
                        setSelection({ filter: key, ids: [], all: true })
                      }
                    >
                      Select all {data.count.toLocaleString()} matching users
                    </button>
                  )}
                <button
                  className="iam-quiet-link"
                  onClick={() => setSelection({ filter: key, ids: [] })}
                >
                  Clear
                </button>
              </span>
            )}
          </div>
        )}
        {query.isPending && <Loading label="Loading users…" />}
        {query.isError && (
          <div className="iam-empty">
            <Feedback>
              {denied
                ? "You don’t have access to User Management."
                : userError(query.error)}
            </Feedback>
            {!denied && (
              <Button onClick={() => void query.refetch()}>Try again</Button>
            )}
          </div>
        )}
        {data && !data.users.length && (
          <div className="iam-empty">
            <UsersRound size={24} strokeWidth={1.65} aria-hidden="true" />
            <h2>
              {field || filterStatus ? "No matching users" : "No users to show"}
            </h2>
            <p>
              {field || filterStatus
                ? "Try a different search or clear the filters."
                : "Accounts will appear here once they’re available to you."}
            </p>
            {Boolean(field || filterStatus || filterCategory || page > 1) && (
              <Button
                onClick={() => {
                  setTerm("");
                  change({ search: "", status: "", category: "" });
                }}
              >
                Clear filters
              </Button>
            )}
          </div>
        )}
        {data && data.users.length > 0 && (
          <>
            {!isMobile ? (
              <div className="iam-table-wrap">
                <table className="iam-table">
                  <caption className="sr-only">Institutional users</caption>
                  <thead>
                    <tr>
                      <th className="iam-check" scope="col">
                        <input
                          type="checkbox"
                          ref={(input) => {
                            if (input)
                              input.indeterminate =
                                selectedIds.length > 0 &&
                                selectedIds.length < pageIds.length;
                          }}
                          aria-label="Select all users on this page"
                          aria-checked={
                            selectedIds.length > 0 &&
                            selectedIds.length < pageIds.length
                              ? "mixed"
                              : undefined
                          }
                          checked={selectedIds.length === pageIds.length}
                          onChange={(event) =>
                            selectMany(pageIds, event.target.checked)
                          }
                        />
                      </th>
                      {columns.map((column) => (
                        <th
                          key={column.title}
                          scope="col"
                          aria-sort={
                            column.sort === sort
                              ? direction === "asc"
                                ? "ascending"
                                : "descending"
                              : undefined
                          }
                        >
                          {column.sort ? (
                            <button
                              onClick={() =>
                                change({
                                  sort: column.sort!,
                                  direction:
                                    sort === column.sort && direction === "asc"
                                      ? "desc"
                                      : "asc",
                                })
                              }
                            >
                              {column.title}
                              {column.sort === sort &&
                                (direction === "asc" ? (
                                  <ArrowUp
                                    size={13}
                                    strokeWidth={1.75}
                                    aria-hidden="true"
                                  />
                                ) : (
                                  <ArrowDown
                                    size={13}
                                    strokeWidth={1.75}
                                    aria-hidden="true"
                                  />
                                ))}
                            </button>
                          ) : (
                            column.title
                          )}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {data.users.map((row) => (
                      <tr
                        key={row.accountId}
                        data-selected={selectedIds.includes(row.accountId)}
                      >
                        <td className="iam-check">
                          <input
                            aria-label={"Select " + row.fullName}
                            type="checkbox"
                            checked={selectedIds.includes(row.accountId)}
                            onChange={(event) =>
                              select(row.accountId, event.target.checked)
                            }
                          />
                        </td>
                        <th scope="row">
                          <Link
                            className="iam-record"
                            to={userHref(row.accountId)}
                            state={{ returnTo }}
                          >
                            <Avatar name={row.fullName} />
                            <span>{row.fullName}</span>
                          </Link>
                        </th>
                        <td className="iam-identifier">
                          {row.institutionalReference}
                        </td>
                        <td className="iam-identifier">{row.username}</td>
                        <td>{categoryLabels[row.category]}</td>
                        <td>
                          <StatusBadge status={row.status} />
                        </td>
                        <td className="iam-muted">{row.defaultAccess}</td>
                        <td>{recordActions(row)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <ul className="iam-mobile-list">
                {data.users.map((row) => (
                  <li key={row.accountId}>
                    <div className="iam-mobile-record">
                      <input
                        aria-label={"Select " + row.fullName}
                        type="checkbox"
                        checked={selectedIds.includes(row.accountId)}
                        onChange={(event) =>
                          select(row.accountId, event.target.checked)
                        }
                      />
                      <div>
                        <Link
                          className="iam-record"
                          to={userHref(row.accountId)}
                          state={{ returnTo }}
                        >
                          {row.fullName}
                        </Link>
                        <p>
                          {row.institutionalReference} · {row.username}
                        </p>
                      </div>
                      {recordActions(row)}
                    </div>
                    <div className="iam-mobile-meta">
                      <span>{categoryLabels[row.category]}</span>
                      <StatusBadge status={row.status} />
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </>
        )}
        {data && (
          <footer className="iam-pagination">
            <label className="iam-select">
              Rows per page{" "}
              <select
                value={pageSize}
                onChange={(event) => change({ pageSize: event.target.value })}
              >
                <option>25</option>
                <option>50</option>
                <option>100</option>
              </select>
            </label>
            <div>
              <span>
                {data.count && page <= totalPages
                  ? (page - 1) * pageSize + 1
                  : 0}
                –
                {page <= totalPages ? Math.min(page * pageSize, data.count) : 0}{" "}
                of {data.count.toLocaleString()}
              </span>
              <Button
                aria-label="Previous page"
                disabled={page <= 1}
                onClick={() =>
                  change(
                    {
                      page:
                        page > totalPages
                          ? String(totalPages)
                          : String(page - 1),
                    },
                    true,
                  )
                }
              >
                <ChevronLeft size={15} strokeWidth={1.75} aria-hidden="true" />
              </Button>
              <Button
                aria-label="Next page"
                disabled={page >= totalPages}
                onClick={() => change({ page: String(page + 1) }, true)}
              >
                <ChevronRight size={15} strokeWidth={1.75} aria-hidden="true" />
              </Button>
            </div>
          </footer>
        )}
      </section>
    </div>
  );
}
