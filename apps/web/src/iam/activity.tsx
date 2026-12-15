import type {
  AuditSummary,
  IamActivity,
  IamActivityDetail,
  IamPage,
} from "@great/shared";
import {
  Activity,
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  ChevronRight,
  Download,
  Search,
  SlidersHorizontal,
  User,
  X,
  XCircle,
} from "lucide-react";
import { useState } from "react";
import { Link, useLocation } from "react-router";
import { Button } from "../components/ui";
import { dateLabel, scopeLabel } from "./access/api";
import { categoryLabels } from "./api";
import { bulkLabels } from "./bulk-api";
import {
  ChartCard,
  DonutSummary,
  HorizontalBarList,
  TrendBarChart,
} from "./charts";
import {
  IamHeading,
  QueryState,
  ScrollTable,
  SelectFilter,
  WorkspacePager,
  useIamWorkspace,
  useWorkspaceFilters,
} from "./workspace-components";

export const operations: Record<string, string> = {
  "iam.account.create": "User created",
  "iam.account.update": "User updated",
  "iam.account.reset-password": "Password reset",
  "iam.account.suspend": "User suspended",
  "iam.account.reactivate": "User reactivated",
  "iam.account.deactivate": "User deactivated",
  "iam.assignment.grant": "Access assigned",
  "iam.assignment.revoke": "Access revoked",
  "iam.profile.manage": "Access profile changed",
  "iam.default.configure": "Default Access changed",
  "iam.assistant.manage": "Responsibility or assistant changed",
  "iam.delegation.manage": "Temporary access changed",
  "iam.bulk.reviewed": "Batch reviewed",
  "iam.bulk.confirmed": "Batch started",
  "iam.bulk.completed": "Batch completed",
  "iam.bulk.interrupted": "Batch interrupted",
  "iam.bulk.canceled": "Batch canceled",
  "iam.bulk.retried": "Batch retried",
  "iam.bulk.deleted": "Incomplete batch deleted",
  "iam.export.run": "IAM report exported",
  "iam.bulk.credential-delivery": "Generated credentials collected",
  "iam.organization.manage": "Organizational structure changed",
  "iam.university-id.manage": "University ID convention changed",
  "iam.identity-attributes.manage": "Custom identity attribute changed",
  "iam.synthetic-id.migrate": "Synthetic University ID migrated",
};
const readable = (value: string) =>
  value.replaceAll("_", " ").replaceAll("-", " ");
const outcomeLabel = (value: string) =>
  readable(value).replace(/\b\w/g, (char) => char.toUpperCase());
const operationLabel = (value: string) =>
  operations[value] ?? readable(value.split(".").slice(1).join(" "));
const outcomeClass = (outcome: string) =>
  outcome === "succeeded" || outcome === "completed"
    ? "iam-status-active"
    : outcome === "interrupted" || outcome === "completed_with_errors"
      ? "iam-status-suspended"
      : outcome === "deleted"
        ? "iam-status-deactivated"
        : "";

function outcomeTone(outcome: string) {
  if (
    outcome === "succeeded" ||
    outcome === "completed" ||
    outcome === "confirmed" ||
    outcome === "reviewed"
  )
    return "success";
  if (outcome === "interrupted" || outcome === "completed_with_errors")
    return "warning";
  if (outcome === "failed" || outcome === "canceled") return "danger";
  return "neutral";
}

function timelineIcon(operation: string, outcome: string) {
  if (outcome === "failed" || outcome === "canceled")
    return <XCircle size={14} aria-hidden="true" />;
  if (outcome === "interrupted" || outcome === "completed_with_errors")
    return <AlertTriangle size={14} aria-hidden="true" />;
  if (operation === "iam.export.run")
    return <Download size={14} aria-hidden="true" />;
  if (
    outcome === "succeeded" ||
    outcome === "completed" ||
    outcome === "confirmed"
  )
    return <CheckCircle2 size={14} aria-hidden="true" />;
  return <Activity size={14} aria-hidden="true" />;
}

function dayHeading(iso: string) {
  const parsed = new Date(iso);
  if (!Number.isFinite(parsed.valueOf())) return "Unknown date";
  return parsed.toLocaleDateString("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
  });
}

function timeOnlyLabel(iso: string) {
  const parsed = new Date(iso);
  if (!Number.isFinite(parsed.valueOf())) return "";
  return parsed.toLocaleTimeString("en-GB", {
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
  });
}

export function ActivityTable({
  items,
  base = "/iam/activity",
  returnTo,
}: {
  items: IamActivity[];
  base?: string;
  returnTo?: string;
}) {
  if (!items.length)
    return (
      <div className="iam-empty">
        <p>No audit logs match this view.</p>
      </div>
    );
  return (
    <ScrollTable label="Audit logs">
      <thead>
        <tr>
          <th scope="col">Operation</th>
          <th scope="col">Target</th>
          <th scope="col">Actor</th>
          <th scope="col">Result</th>
          <th scope="col">Time</th>
        </tr>
      </thead>
      <tbody>
        {items.map((event) => (
          <tr key={event.id}>
            <th scope="row">
              <Link
                className="iam-quiet-link"
                to={base + "/" + event.id}
                state={{ returnTo }}
              >
                {event.description ?? operationLabel(event.operation)}
              </Link>
            </th>
            <td>
              {event.target ?? event.profile ?? "—"}
              {event.category && (
                <small>{categoryLabels[event.category]}</small>
              )}
            </td>
            <td>{event.actor ?? "—"}</td>
            <td>
              <span
                className={`iam-status iam-capitalize ${outcomeClass(event.outcome)}`}
              >
                <span aria-hidden="true" />
                {readable(event.outcome)}
              </span>
            </td>
            <td className="iam-identifier">
              <time dateTime={event.time}>{dateLabel(event.time)}</time>
            </td>
          </tr>
        ))}
      </tbody>
    </ScrollTable>
  );
}

export default function ActivityHistory({ target }: { target?: string }) {
  const { params, request, update } = useWorkspaceFilters([
    "start",
    "end",
    "actor",
    "target",
    "search",
    "operation",
    "category",
    "outcome",
    "pageSize",
  ]);
  const [viewMode, setViewMode] = useState<"table" | "timeline">("table");
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [exporting, setExporting] = useState(false);
  const location = useLocation();
  if (target) request.set("target", target);
  const query = useIamWorkspace<IamPage<IamActivity>>("activity?" + request);
  const summary = useIamWorkspace<AuditSummary>(
    "activity/summary?" + request,
    !target,
  );
  const entries = query.data;

  async function exportLogs() {
    setExporting(true);
    try {
      const response = await fetch("/api/iam/activity/export?" + request, {
        method: "POST",
        credentials: "include",
      });
      if (!response.ok) throw new Error("Unable to export audit logs.");
      const blob = await response.blob();
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = "iam-audit-logs.xlsx";
      link.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    } finally {
      setExporting(false);
    }
  }

  const body = (
    <section className="iam-panel" aria-label="Audit log results">
      {target && (
        <div className="iam-section iam-panel-heading">
          <div>
            <h2>Audit logs for this account</h2>
            <p className="iam-muted">
              Immutable security, lifecycle, and access events recorded for this
              identity.
            </p>
          </div>
          <div className="bulk-actions">
            <Button
              variant={viewMode === "table" ? "primary" : undefined}
              onClick={() => setViewMode("table")}
            >
              Table view
            </Button>
            <Button
              variant={viewMode === "timeline" ? "primary" : undefined}
              onClick={() => setViewMode("timeline")}
            >
              Timeline view
            </Button>
          </div>
        </div>
      )}
      {!target &&
        (() => {
          const activeFilterCount = [
            "operation",
            "category",
            "actor",
            "outcome",
            "start",
            "end",
          ].filter((key) => Boolean(params.get(key))).length;
          return (
            <>
              <div className="iam-toolbar iam-toolbar-directory">
                <label className="iam-search">
                  <Search size={15} strokeWidth={1.75} aria-hidden="true" />
                  <span className="sr-only">
                    Search audit events or targets
                  </span>
                  <input
                    type="search"
                    placeholder="Search audit events or targets"
                    maxLength={120}
                    value={params.get("search") ?? ""}
                    onChange={(event) =>
                      update({ search: event.currentTarget.value }, true)
                    }
                  />
                </label>
                <div className="iam-toolbar-end">
                  <Button
                    type="button"
                    className={
                      filtersOpen || activeFilterCount > 0
                        ? "iam-filter-toggle is-active"
                        : "iam-filter-toggle"
                    }
                    aria-expanded={filtersOpen}
                    onClick={() => setFiltersOpen((open) => !open)}
                  >
                    <SlidersHorizontal size={14} aria-hidden="true" />
                    <span>Filters</span>
                    {activeFilterCount > 0 && (
                      <span className="iam-filter-badge">
                        {activeFilterCount}
                      </span>
                    )}
                  </Button>
                  <div className="bulk-actions">
                    <Button
                      variant={viewMode === "table" ? "primary" : undefined}
                      onClick={() => setViewMode("table")}
                    >
                      Table view
                    </Button>
                    <Button
                      variant={viewMode === "timeline" ? "primary" : undefined}
                      onClick={() => setViewMode("timeline")}
                    >
                      Timeline view
                    </Button>
                  </div>
                </div>
              </div>
              {filtersOpen && (
                <section
                  className="iam-sn-filter-panel"
                  aria-label="Filter audit logs"
                >
                  <header className="iam-sn-filter-header">
                    <div>
                      <strong>Filter audit events</strong>
                      <span className="iam-sn-filter-subtitle">
                        Narrow by operation, identity category, actor, result,
                        or date range
                      </span>
                    </div>
                    <button
                      type="button"
                      className="iam-close-btn"
                      aria-label="Close audit filters"
                      onClick={() => setFiltersOpen(false)}
                    >
                      <X size={16} aria-hidden="true" />
                    </button>
                  </header>
                  <div className="iam-sn-form iam-audit-filter-body">
                    <div className="iam-audit-filter-grid">
                      <SelectFilter
                        label="Operation"
                        value={params.get("operation") ?? ""}
                        onChange={(operation) => update({ operation })}
                      >
                        <option value="">All operations</option>
                        {Object.entries(operations).map(([id, label]) => (
                          <option key={id} value={id}>
                            {label}
                          </option>
                        ))}
                      </SelectFilter>
                      <SelectFilter
                        label="Identity category"
                        value={params.get("category") ?? ""}
                        onChange={(category) => update({ category })}
                      >
                        <option value="">All categories</option>
                        {Object.entries(categoryLabels).map(([id, label]) => (
                          <option key={id} value={id}>
                            {label}
                          </option>
                        ))}
                      </SelectFilter>
                      <SelectFilter
                        label="Result"
                        value={params.get("outcome") ?? ""}
                        onChange={(outcome) => update({ outcome })}
                      >
                        <option value="">All results</option>
                        {[
                          "Succeeded",
                          "Reviewed",
                          "Confirmed",
                          "Completed",
                          "Interrupted",
                          "Canceled",
                          "Retried",
                          "Deleted",
                        ].map((item) => (
                          <option key={item} value={item}>
                            {readable(item)}
                          </option>
                        ))}
                      </SelectFilter>
                      <label className="field">
                        <span>Actor name</span>
                        <div className="iam-search iam-search-full">
                          <Search
                            size={15}
                            strokeWidth={1.75}
                            aria-hidden="true"
                          />
                          <input
                            type="search"
                            placeholder="Filter by actor name"
                            maxLength={120}
                            value={params.get("actor") ?? ""}
                            onChange={(event) =>
                              update({ actor: event.currentTarget.value }, true)
                            }
                          />
                        </div>
                      </label>
                      <label className="field">
                        <span>From date</span>
                        <input
                          type="date"
                          value={params.get("start") ?? ""}
                          onChange={(event) =>
                            update({ start: event.currentTarget.value })
                          }
                        />
                      </label>
                      <label className="field">
                        <span>Through date</span>
                        <input
                          type="date"
                          value={params.get("end") ?? ""}
                          onChange={(event) =>
                            update({ end: event.currentTarget.value })
                          }
                        />
                      </label>
                    </div>
                    {(activeFilterCount > 0 || request.size > 0) && (
                      <div className="iam-sn-footer">
                        <span className="iam-sn-limit-note">
                          {activeFilterCount > 0
                            ? `${activeFilterCount} active ${activeFilterCount === 1 ? "filter" : "filters"}`
                            : "Search filter active"}
                        </span>
                        <Link className="iam-quiet-link" to="/iam/activity">
                          Clear all filters
                        </Link>
                      </div>
                    )}
                  </div>
                </section>
              )}
            </>
          );
        })()}
      <QueryState
        pending={query.isPending}
        error={query.error}
        retry={() => void query.refetch()}
      >
        {entries && (
          <>
            {viewMode === "timeline" && entries.items.length ? (
              <div className="iam-audit-stream">
                {(() => {
                  const groups: { day: string; items: IamActivity[] }[] = [];
                  for (const item of entries.items) {
                    const day = dayHeading(item.time);
                    const last = groups[groups.length - 1];
                    if (last && last.day === day) last.items.push(item);
                    else groups.push({ day, items: [item] });
                  }
                  return groups.map((group) => (
                    <section key={group.day} className="iam-stream-day">
                      <header className="iam-stream-day-header">
                        <span className="iam-stream-day-label">
                          {group.day}
                        </span>
                        <span className="iam-stream-day-count">
                          {group.items.length}{" "}
                          {group.items.length === 1 ? "event" : "events"}
                        </span>
                      </header>
                      <ol className="iam-stream-list">
                        {group.items.map((event) => {
                          const title =
                            event.description ??
                            operationLabel(event.operation);
                          const opName = operationLabel(event.operation);
                          const detailState = {
                            returnTo: location.pathname + location.search,
                          };
                          return (
                            <li
                              key={event.id}
                              className="iam-stream-item"
                              data-tone={outcomeTone(event.outcome)}
                            >
                              <time
                                className="iam-stream-time"
                                dateTime={event.time}
                              >
                                {timeOnlyLabel(event.time)}
                              </time>
                              <span
                                className="iam-stream-node"
                                aria-hidden="true"
                              >
                                {timelineIcon(event.operation, event.outcome)}
                              </span>
                              <Link
                                className="iam-stream-card"
                                to={"/iam/activity/" + event.id}
                                state={detailState}
                              >
                                <div className="iam-stream-main">
                                  <div className="iam-stream-headline">
                                    <strong>{title}</strong>
                                    {title !== opName && (
                                      <span className="iam-audit-op-tag">
                                        {opName}
                                      </span>
                                    )}
                                    {event.category && (
                                      <span className="iam-audit-cat-chip">
                                        {categoryLabels[event.category]}
                                      </span>
                                    )}
                                  </div>
                                  <div className="iam-stream-subline">
                                    <span className="iam-stream-actor">
                                      <User size={12} aria-hidden="true" />
                                      <span>{event.actor ?? "System"}</span>
                                    </span>
                                    {(event.target || event.profile) && (
                                      <span className="iam-stream-target">
                                        <ArrowRight
                                          size={12}
                                          aria-hidden="true"
                                        />
                                        <span>
                                          {event.target ?? event.profile}
                                        </span>
                                      </span>
                                    )}
                                  </div>
                                </div>
                                <div className="iam-stream-aside">
                                  <span
                                    className={`iam-status iam-capitalize ${outcomeClass(event.outcome)}`}
                                  >
                                    <span aria-hidden="true" />
                                    {readable(event.outcome)}
                                  </span>
                                  <ChevronRight
                                    size={15}
                                    className="iam-stream-chevron"
                                    aria-hidden="true"
                                  />
                                </div>
                              </Link>
                            </li>
                          );
                        })}
                      </ol>
                    </section>
                  ));
                })()}
              </div>
            ) : (
              <ActivityTable
                items={entries.items}
                returnTo={location.pathname + location.search}
              />
            )}
            <WorkspacePager
              {...entries}
              noun="events"
              onPage={(page) => update({ page: String(page) })}
              onPageSize={(pageSize) => update({ pageSize: String(pageSize) })}
            />
          </>
        )}
      </QueryState>
    </section>
  );
  return target ? (
    body
  ) : (
    <div className="iam-page">
      <IamHeading
        title="Audit Logs"
        description="Investigate immutable IAM security, lifecycle, assignment, and bulk-operation audit trails within your authorized scope."
        actions={
          <Button disabled={exporting} onClick={() => void exportLogs()}>
            <Download size={15} strokeWidth={1.65} aria-hidden="true" />
            <span>{exporting ? "Preparing Excel…" : "Export Audit Logs"}</span>
          </Button>
        }
      />
      {summary.data && (
        <div
          className="iam-command-grid iam-section"
          aria-label="Audit analytics"
        >
          <ChartCard
            title="Outcomes in scope"
            subtitle="Click an outcome to filter events"
          >
            <DonutSummary
              centerLabel="Events"
              centerValue={summary.data.total}
              segments={summary.data.outcomes.slice(0, 5).map((o) => {
                const lower = o.outcome.toLowerCase();
                return {
                  id: o.outcome,
                  label: outcomeLabel(o.outcome),
                  value: o.count,
                  tone:
                    lower === "succeeded" ||
                    lower === "completed" ||
                    lower === "confirmed" ||
                    lower === "reviewed"
                      ? "ok"
                      : lower === "interrupted" ||
                          lower === "completed_with_errors"
                        ? "warn"
                        : lower === "deleted" ||
                            lower === "failed" ||
                            lower === "canceled"
                          ? "danger"
                          : "c2",
                  onSelect: () =>
                    update({
                      outcome:
                        params.get("outcome") === o.outcome ? "" : o.outcome,
                    }),
                };
              })}
            />
          </ChartCard>
          <ChartCard
            title="Top audit operations"
            subtitle="Click an operation to filter"
          >
            <HorizontalBarList
              items={summary.data.operations.slice(0, 5).map((op) => ({
                id: op.operation,
                label: operationLabel(op.operation),
                value: op.count,
                onSelect: () =>
                  update({
                    operation:
                      params.get("operation") === op.operation
                        ? ""
                        : op.operation,
                  }),
              }))}
              emptyLabel="No operations recorded yet."
            />
          </ChartCard>
          <ChartCard
            title="14-day audit volume"
            subtitle="Daily succeeded vs failed/interrupted events"
          >
            <TrendBarChart points={summary.data.daily} />
          </ChartCard>
        </div>
      )}
      {params.get("target") && (
        <p>Showing audit logs for the selected account.</p>
      )}
      {body}
    </div>
  );
}

export function ActivityDetails({ id }: { id: string }) {
  const location = useLocation();
  const returnTo =
    (location.state as { returnTo?: string } | null)?.returnTo ??
    "/iam/activity";
  const query = useIamWorkspace<IamActivityDetail>(
    "activity/" + encodeURIComponent(id),
  );
  const event = query.data;
  return (
    <div className="iam-page">
      <IamHeading
        title={
          event
            ? (event.description ?? operationLabel(event.operation))
            : "Audit Log Details"
        }
        back={{
          to: returnTo,
          label: returnTo.startsWith("/iam/user-access")
            ? "User Access"
            : "Audit Logs",
        }}
        actions={
          event?.batchId && (
            <Link
              className="button button-secondary"
              to={"/iam/bulk/" + encodeURIComponent(event.batchId)}
            >
              Inspect Correlated Batch
            </Link>
          )
        }
      />
      <QueryState
        pending={query.isPending}
        error={query.error}
        retry={() => void query.refetch()}
      >
        {event && (
          <div className="access-stack">
            <section className="iam-panel iam-section">
              <h2>Event details</h2>
              <dl className="iam-facts">
                <dt>Time</dt>
                <dd>{dateLabel(event.time)}</dd>
                <dt>Operation</dt>
                <dd>{operationLabel(event.operation)}</dd>
                <dt>Actor</dt>
                <dd>{event.actor ?? "Unavailable"}</dd>
                {event.target && (
                  <>
                    <dt>Account</dt>
                    <dd>{event.target}</dd>
                  </>
                )}
                {event.profile && (
                  <>
                    <dt>Access profile</dt>
                    <dd>{event.profile}</dd>
                  </>
                )}
                <dt>Result</dt>
                <dd>
                  <span
                    className={`iam-status iam-capitalize ${outcomeClass(event.outcome)}`}
                  >
                    <span aria-hidden="true" />
                    {readable(event.outcome)}
                  </span>
                </dd>
                {event.reason && (
                  <>
                    <dt>Reason</dt>
                    <dd className="iam-capitalize">{readable(event.reason)}</dd>
                  </>
                )}
                {event.scope && (
                  <>
                    <dt>Scope</dt>
                    <dd>{scopeLabel(event.scope)}</dd>
                  </>
                )}
                {event.batchOperation && (
                  <>
                    <dt>Batch operation</dt>
                    <dd>
                      {
                        bulkLabels[
                          event.batchOperation as keyof typeof bulkLabels
                        ]
                      }
                    </dd>
                  </>
                )}
                {event.batchId && (
                  <>
                    <dt>Batch reference</dt>
                    <dd className="iam-identifier">
                      <Link
                        className="iam-quiet-link"
                        to={"/iam/bulk/" + encodeURIComponent(event.batchId)}
                      >
                        {event.batchId}
                      </Link>
                    </dd>
                  </>
                )}
              </dl>
            </section>
            {(event.previous ||
              event.updated ||
              event.added.length > 0 ||
              event.removed.length > 0) && (
              <section className="iam-panel iam-section">
                <h2>Recorded before &amp; after changes</h2>
                <div className="iam-workspace-scroll">
                  <table className="iam-table">
                    <thead>
                      <tr>
                        <th>Attribute</th>
                        <th>Before</th>
                        <th>After</th>
                      </tr>
                    </thead>
                    <tbody>
                      {(event.previous || event.updated) && (
                        <tr>
                          <th scope="row">Status / value</th>
                          <td className="iam-capitalize">
                            {event.previous ?? "—"}
                          </td>
                          <td className="iam-capitalize">
                            {event.updated ?? "—"}
                          </td>
                        </tr>
                      )}
                      {(event.added.length > 0 || event.removed.length > 0) && (
                        <tr>
                          <th scope="row">Permissions</th>
                          <td>
                            {event.removed.length
                              ? "Removed: " + event.removed.join(", ")
                              : "—"}
                          </td>
                          <td>
                            {event.added.length
                              ? "Added: " + event.added.join(", ")
                              : "—"}
                          </td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>
              </section>
            )}
          </div>
        )}
      </QueryState>
    </div>
  );
}
