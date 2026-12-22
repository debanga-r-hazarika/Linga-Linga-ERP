import { useEffect, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import {
  ArrowDown,
  ArrowUp,
  ChevronLeft,
  ChevronRight,
  ChevronDown,
  Download,
  Ellipsis,
  Plus,
  Search,
  SlidersHorizontal,
  UsersRound,
} from "lucide-react";
import { Link, useLocation, useNavigate, useSearchParams } from "react-router";
import type {
  DirectorySummary,
  DirectoryUser,
  AccountStatus,
  BulkSelection,
  IdentityCategory,
  UserAction,
  UserSort,
  SavedDirectoryView,
} from "@great/shared";
import {
  Avatar,
  Badge,
  Button,
  Dialog,
  Feedback,
  Field,
  Loading,
} from "../components/ui";
import { useMediaQuery } from "../lib/use-media-query";
import { bulkDownload, bulkRoot, useBulkCapabilities } from "./bulk-api";
import {
  actionLabels,
  iamRequest,
  categoryLabels,
  categoryTabs,
  statusLabels,
  useDirectory,
  userError,
  userHref,
  userRoot,
  UserRequestError,
} from "./api";
import { useIamWorkspace } from "./workspace-components";
import { advancedKeys, DirectoryFilters, viewKeys } from "./directory-filters";
import { StatusBadge } from "./components";
import { ChartCard, DonutSummary, HorizontalBarList } from "./charts";
import "./bulk.css";

const columns: { title: string; sort?: UserSort }[] = [
  { title: "Full name", sort: "name" },
  { title: "Institutional ID", sort: "reference" },
  { title: "Username", sort: "username" },
  { title: "Category", sort: "category" },
  { title: "Affiliation" },
  { title: "Institutional details" },
  { title: "Status", sort: "status" },
  { title: "Default access" },
  { title: "Actions" },
];

function institutionalDetail(row: DirectoryUser) {
  const parts: string[] = [];
  if (row.category === "student") {
    if (row.originalYear) parts.push("Batch " + row.originalYear);
    if (row.semesterReference) parts.push(row.semesterReference);
  } else if (row.category === "staff") {
    if (row.designation) parts.push(row.designation);
    if (row.joiningDate) parts.push("Joined " + row.joiningDate);
  } else if (row.category === "faculty") {
    if (row.designation) parts.push(row.designation);
    if (row.specialization) parts.push(row.specialization);
  } else if (row.category === "executive") {
    if (row.designation) parts.push(row.designation);
    if (row.appointmentReference) parts.push(row.appointmentReference);
  } else if (row.category === "parent" && row.wardCount !== undefined) {
    parts.push(row.wardCount + (row.wardCount === 1 ? " ward" : " wards"));
  }
  if (row.institutionalEmail) parts.push(row.institutionalEmail);
  return parts.length ? parts.join(" · ") : "—";
}

export default function UserDirectoryPage() {
  const savedViews = useIamWorkspace<SavedDirectoryView[]>(
    "users/views",
    true,
    30_000,
  );
  const views = savedViews.data ?? [];
  const [viewName, setViewName] = useState("");
  const [viewBusy, setViewBusy] = useState(false);
  const [hidden, setHidden] = useState<string[]>([]);
  const [viewError, setViewError] = useState("");
  const shown = (column: string) => !hidden.includes(column);
  const isMobile = useMediaQuery("(max-width: 1023px)");
  const [params, setParams] = useSearchParams();
  const field = params.get("search") ?? "";
  const [term, setTerm] = useState(field);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [viewsOpen, setViewsOpen] = useState(false);
  const location = useLocation();
  const returnTo = location.pathname + location.search;
  const navigate = useNavigate();
  const query = useDirectory(params.toString());
  const summary = useIamWorkspace<DirectorySummary>(
    "users/summary",
    true,
    30_000,
  );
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
    ...advancedKeys.map((filter) => params.get(filter)),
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
    organizationId: params.get("organizationId") || undefined,
    originalYear: params.get("originalYear")
      ? Number(params.get("originalYear"))
      : undefined,
    attributeKey: params.get("attributeKey") || undefined,
    attributeValue: params.get("attributeValue") || undefined,
    criteria: params.get("criteria") || undefined,
    category: filterCategory ?? undefined,
    status: (filterStatus || undefined) as AccountStatus | undefined,
  };
  async function updateViews(remove = false) {
    if (viewBusy || !viewName.trim()) return;
    const name = viewName.trim();
    setViewBusy(true);
    setViewError("");
    try {
      if (remove) {
        const view = views.find((item) => item.name === name);
        if (view)
          await iamRequest(
            client,
            userRoot + "/views/" + encodeURIComponent(view.id),
            { method: "DELETE" },
          );
      } else {
        await iamRequest(client, userRoot + "/views", {
          method: "POST",
          body: {
            name,
            query: Array.from(params.entries()).filter(([key]) =>
              viewKeys.includes(key),
            ),
            columns: hidden,
          },
        });
      }
      await savedViews.refetch();
    } catch (error) {
      setViewError(userError(error));
    } finally {
      setViewBusy(false);
    }
  }
  const selectedUsers: BulkSelection = allMatching
    ? { mode: "filtered", filters, excluded: selected }
    : { mode: "selected", ids: selected };
  const [exportMode, setExportMode] = useState<
    "selected" | "filtered" | "all" | null
  >(null);
  const [exporting, setExporting] = useState(false);
  const [exportIdentity, setExportIdentity] = useState(false);
  const [exportSensitive, setExportSensitive] = useState(false);
  const [exportAffiliations, setExportAffiliations] = useState(false);
  const [exportColumns, setExportColumns] = useState([
    "name",
    "reference",
    "username",
    "category",
    "status",
  ]);
  const [exportError, setExportError] = useState("");
  const sort = params.get("sort") ?? "name";
  const direction = params.get("direction") ?? "asc";
  const showHidden = params.get("showHidden") === "true";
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
    }, 80);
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
        includeIdentityFields: exportIdentity,
        includeSensitiveFields: exportIdentity && exportSensitive,
        includeAffiliations: exportIdentity && exportAffiliations,
        columns: exportColumns,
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
          <h1>Central Directory</h1>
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
            {Boolean(data?.identityProfileCategories.length) && (
              <label className="bulk-checkbox">
                <input
                  type="checkbox"
                  checked={exportIdentity}
                  onChange={(event) => setExportIdentity(event.target.checked)}
                />
                Include identity and exportable custom fields
              </label>
            )}
            {exportIdentity &&
              Boolean(data?.sensitiveIdentityEditCategories.length) && (
                <label className="bulk-checkbox">
                  <input
                    type="checkbox"
                    checked={exportSensitive}
                    onChange={(event) =>
                      setExportSensitive(event.target.checked)
                    }
                  />
                  Include authorized sensitive fields
                </label>
              )}
            <fieldset className="field">
              <legend>Identity columns</legend>
              {columns
                .filter((column) => column.sort)
                .map((column) => (
                  <label key={column.sort} className="bulk-checkbox">
                    <input
                      type="checkbox"
                      checked={exportColumns.includes(column.sort!)}
                      onChange={(event) =>
                        setExportColumns(
                          event.target.checked
                            ? [...exportColumns, column.sort!]
                            : exportColumns.filter(
                                (key) => key !== column.sort,
                              ),
                        )
                      }
                    />
                    {column.title}
                  </label>
                ))}
            </fieldset>
            {exportIdentity && data?.canFilterOrganization && (
              <label className="bulk-checkbox">
                <input
                  type="checkbox"
                  checked={exportAffiliations}
                  onChange={(event) =>
                    setExportAffiliations(event.target.checked)
                  }
                />
                Include related organizational affiliations
              </label>
            )}
            {exportError && <Feedback>{exportError}</Feedback>}
            <div className="bulk-actions bulk-end">
              <Button onClick={() => setExportMode(null)} disabled={exporting}>
                Cancel
              </Button>
              <Button
                onClick={() => void exportUsers()}
                variant="primary"
                disabled={exporting || !exportColumns.length}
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
        {summary.data && (
          <div
            className="iam-command-grid iam-section"
            aria-label="Directory summary"
          >
            <ChartCard
              title="Identity categories"
              subtitle="Click any category to filter the directory"
            >
              <DonutSummary
                centerLabel="Accounts"
                centerValue={summary.data.totalAccounts}
                segments={summary.data.categories.map((item, idx) => ({
                  id: item.category,
                  label: categoryLabels[item.category],
                  value: item.count,
                  tone: (["c1", "c2", "c3", "c4", "c5"] as const)[idx % 5],
                  onSelect: () =>
                    change({
                      category:
                        filterCategory === item.category ? "" : item.category,
                    }),
                }))}
              />
            </ChartCard>
            <ChartCard
              title="Account lifecycle & attention"
              subtitle="Status breakdown and onboarding actions"
            >
              <DonutSummary
                centerLabel="Active"
                centerValue={summary.data.statuses.active}
                segments={[
                  {
                    id: "active",
                    label: "Active",
                    value: summary.data.statuses.active,
                    tone: "ok",
                    onSelect: () =>
                      change({
                        status: filterStatus === "active" ? "" : "active",
                      }),
                  },
                  {
                    id: "suspended",
                    label: "Suspended",
                    value: summary.data.statuses.suspended,
                    tone: "warn",
                    onSelect: () =>
                      change({
                        status: filterStatus === "suspended" ? "" : "suspended",
                      }),
                  },
                  {
                    id: "deactivated",
                    label: "Deactivated",
                    value: summary.data.statuses.deactivated,
                    tone: "danger",
                    onSelect: () =>
                      change({
                        status:
                          filterStatus === "deactivated" ? "" : "deactivated",
                      }),
                  },
                ]}
              />
              <p className="iam-muted">
                <strong>
                  {summary.data.attention.pendingPasswordChange.toLocaleString()}{" "}
                  pending password
                </strong>{" "}
                ·{" "}
                {summary.data.attention.withoutActiveAffiliation.toLocaleString()}{" "}
                without affiliation
              </p>
            </ChartCard>
            <ChartCard
              title="Top organizational units"
              subtitle="Click a unit to filter members"
              actions={
                <Link className="iam-quiet-link" to="/iam/configuration">
                  Hierarchy explorer
                </Link>
              }
            >
              <HorizontalBarList
                items={summary.data.organizations.slice(0, 5).map((org) => ({
                  id: org.unitId,
                  label: org.name,
                  sublabel: org.code,
                  value: org.count,
                  onSelect: () =>
                    change({
                      organizationId:
                        params.get("organizationId") === org.unitId
                          ? ""
                          : org.unitId,
                    }),
                }))}
                emptyLabel="No organizational affiliations recorded yet."
              />
            </ChartCard>
          </div>
        )}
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
        <div className="iam-toolbar iam-toolbar-directory">
          <label className="iam-search">
            <Search size={15} strokeWidth={1.75} aria-hidden="true" />
            <span className="sr-only">Search users</span>
            <input
              type="search"
              placeholder="Search name, username, ID, or email"
              maxLength={120}
              value={term}
              onChange={(event) => setTerm(event.target.value)}
            />
          </label>
          <div className="iam-toolbar-end">
            {data?.canShowHidden && (
              <label className="bulk-checkbox">
                <input
                  type="checkbox"
                  checked={showHidden}
                  onChange={(event) =>
                    change({
                      showHidden: event.target.checked ? "true" : "",
                    })
                  }
                />
                Show hidden users
              </label>
            )}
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
            {(() => {
              let criteriaCount = 0;
              try {
                const parsed = JSON.parse(params.get("criteria") ?? "[]");
                if (Array.isArray(parsed)) {
                  criteriaCount = parsed.reduce(
                    (sum, g) =>
                      sum +
                      (Array.isArray(g?.conditions) ? g.conditions.length : 0),
                    0,
                  );
                }
              } catch {
                criteriaCount = 0;
              }
              const activeCount =
                criteriaCount +
                (filterStatus ? 1 : 0) +
                (params.get("organizationId") ? 1 : 0) +
                (params.get("originalYear") ? 1 : 0) +
                (params.get("attributeKey") ? 1 : 0);
              return (
                <Button
                  type="button"
                  className={
                    filtersOpen || activeCount > 0
                      ? "iam-filter-toggle is-active"
                      : "iam-filter-toggle"
                  }
                  aria-expanded={filtersOpen}
                  onClick={() => setFiltersOpen((open) => !open)}
                >
                  <SlidersHorizontal size={14} aria-hidden="true" />
                  <span>Advanced filters</span>
                  {activeCount > 0 && (
                    <span className="iam-filter-badge">{activeCount}</span>
                  )}
                </Button>
              );
            })()}
          </div>
        </div>
        {data && (
          <DirectoryFilters
            key={JSON.stringify(advancedKeys.map((key) => params.get(key)))}
            open={filtersOpen}
            onClose={() => setFiltersOpen(false)}
            data={data}
            filters={filters}
            apply={change}
          />
        )}
        {(() => {
          const chips: { key: string; label: string; clear: () => void }[] = [];
          if (field)
            chips.push({
              key: "search",
              label: `Search: ${field}`,
              clear: () => {
                setTerm("");
                change({ search: "" });
              },
            });
          if (filterCategory)
            chips.push({
              key: "category",
              label: `Category: ${categoryLabels[filterCategory] ?? filterCategory}`,
              clear: () => change({ category: "" }),
            });
          if (filterStatus)
            chips.push({
              key: "status",
              label: `Status: ${statusLabels[filterStatus as AccountStatus] ?? filterStatus}`,
              clear: () => change({ status: "" }),
            });
          if (params.get("organizationId"))
            chips.push({
              key: "organizationId",
              label: "Organizational filter active",
              clear: () => change({ organizationId: "" }),
            });
          if (params.get("originalYear"))
            chips.push({
              key: "originalYear",
              label: `Batch year: ${params.get("originalYear")}`,
              clear: () => change({ originalYear: "" }),
            });
          if (params.get("attributeKey"))
            chips.push({
              key: "attribute",
              label: `Attribute: ${params.get("attributeKey")}=${params.get("attributeValue") ?? ""}`,
              clear: () => change({ attributeKey: "", attributeValue: "" }),
            });
          if (params.get("criteria"))
            chips.push({
              key: "criteria",
              label: "Condition builder filter active",
              clear: () => change({ criteria: "" }),
            });
          return chips.length ? (
            <div className="iam-filter-chips" aria-label="Active filters">
              {chips.map((chip) => (
                <span key={chip.key} className="iam-filter-chip">
                  <span>{chip.label}</span>
                  <button
                    type="button"
                    aria-label={`Remove ${chip.label}`}
                    onClick={chip.clear}
                  >
                    ×
                  </button>
                </span>
              ))}
            </div>
          ) : null;
        })()}

        <div className="iam-directory-meta-row">
          <button
            type="button"
            className="iam-views-trigger"
            aria-expanded={viewsOpen}
            onClick={() => setViewsOpen((open) => !open)}
          >
            {viewsOpen ? (
              <ChevronDown size={14} aria-hidden="true" />
            ) : (
              <ChevronRight size={14} aria-hidden="true" />
            )}
            <span>Views and columns</span>
          </button>
          {data && (
            <div className="iam-directory-meta-right" aria-live="polite">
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
              <span className="iam-result-count">
                {data.count.toLocaleString()}{" "}
                {data.count === 1 ? "user" : "users"}
                {query.isFetching ? " · Updating…" : ""}
              </span>
            </div>
          )}
        </div>
        {viewsOpen && (
          <div className="iam-sn-filter-panel">
            <div className="iam-sn-form">
              <div className="iam-details-grid">
                <div className="form-stack">
                  <label className="field">
                    Saved views
                    <select
                      value=""
                      onChange={(event) => {
                        const saved = views.find(
                          (view) => view.name === event.target.value,
                        );
                        if (!saved) return;
                        setViewName(saved.name);
                        setHidden(saved.columns);
                        setParams(
                          new URLSearchParams(
                            saved.query.filter(([key]) =>
                              viewKeys.includes(key),
                            ),
                          ),
                        );
                      }}
                    >
                      <option value="">Load a saved view</option>
                      {views.map((view) => (
                        <option key={view.name}>{view.name}</option>
                      ))}
                    </select>
                  </label>
                  <Field
                    label="View name"
                    maxLength={60}
                    value={viewName}
                    onChange={(event) => setViewName(event.target.value)}
                  />
                  <div className="bulk-actions">
                    <Button
                      onClick={() => void updateViews()}
                      disabled={!viewName.trim() || viewBusy}
                    >
                      Save current view
                    </Button>
                    <Button
                      onClick={() => void updateViews(true)}
                      disabled={
                        !views.some((view) => view.name === viewName.trim())
                      }
                    >
                      Delete saved view
                    </Button>
                  </div>
                  {viewError && <Feedback>{viewError}</Feedback>}
                </div>
                <fieldset className="field">
                  <legend>Visible columns</legend>
                  {columns.slice(1, -1).map(({ title }) => (
                    <label key={title} className="access-choice">
                      <input
                        type="checkbox"
                        checked={shown(title)}
                        onChange={(event) =>
                          setHidden(
                            event.target.checked
                              ? hidden.filter((item) => item !== title)
                              : [...hidden, title],
                          )
                        }
                      />
                      {title}
                    </label>
                  ))}
                </fieldset>
              </div>
            </div>
          </div>
        )}
        {query.isPending && <Loading label="Loading users…" />}
        {query.isError && (
          <div className="iam-empty">
            <Feedback>
              {denied
                ? "You don’t have access to Central Directory."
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
            {Boolean(
              field ||
              filterStatus ||
              filterCategory ||
              advancedKeys.some((key) => params.get(key)) ||
              page > 1,
            ) && (
              <Button
                onClick={() => {
                  setTerm("");
                  change({
                    search: "",
                    status: "",
                    category: "",
                    ...Object.fromEntries(advancedKeys.map((key) => [key, ""])),
                  });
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
                      {columns
                        .filter(({ title }) => shown(title))
                        .map((column) => (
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
                                      sort === column.sort &&
                                      direction === "asc"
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
                        {shown("Institutional ID") && (
                          <td className="iam-identifier">
                            {row.institutionalReference}
                          </td>
                        )}
                        {shown("Username") && (
                          <td className="iam-identifier">{row.username}</td>
                        )}
                        {shown("Category") && (
                          <td>{categoryLabels[row.category]}</td>
                        )}
                        {shown("Affiliation") && (
                          <td className="iam-muted">
                            {row.affiliation ?? "—"}
                          </td>
                        )}
                        {shown("Institutional details") && (
                          <td className="iam-muted">
                            {institutionalDetail(row)}
                          </td>
                        )}
                        {shown("Status") && (
                          <td>
                            <div className="flex flex-wrap items-center gap-1.5">
                              <StatusBadge status={row.status} />
                              {row.hiddenFromDirectory && (
                                <Badge variant="warning">Hidden</Badge>
                              )}
                            </div>
                          </td>
                        )}
                        {shown("Default access") && (
                          <td className="iam-muted">{row.defaultAccess}</td>
                        )}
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
                          {[
                            shown("Institutional ID")
                              ? row.institutionalReference
                              : null,
                            shown("Username") ? row.username : null,
                          ]
                            .filter(Boolean)
                            .join(" · ")}
                        </p>
                      </div>
                      {recordActions(row)}
                    </div>
                    <div className="iam-mobile-meta">
                      {shown("Category") && (
                        <span>{categoryLabels[row.category]}</span>
                      )}
                      {shown("Affiliation") && row.affiliation && (
                        <span>{row.affiliation}</span>
                      )}
                      {shown("Institutional details") &&
                        institutionalDetail(row) !== "—" && (
                          <span>{institutionalDetail(row)}</span>
                        )}
                      {shown("Status") && <StatusBadge status={row.status} />}
                      {row.hiddenFromDirectory && (
                        <Badge variant="warning">Hidden</Badge>
                      )}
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
