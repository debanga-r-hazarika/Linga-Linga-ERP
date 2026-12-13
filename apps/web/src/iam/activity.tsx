import type { IamActivity, IamActivityDetail, IamPage } from "@great/shared";
import { Link, useLocation } from "react-router";
import { dateLabel, scopeLabel } from "./access/api";
import { categoryLabels } from "./api";
import { bulkLabels } from "./bulk-api";
import {
  IamHeading,
  QueryState,
  ScrollTable,
  SearchBox,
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
  "iam.bulk.retried": "Batch retried",
  "iam.bulk.deleted": "Incomplete batch deleted",
  "iam.export.run": "User directory exported",
};
const readable = (value: string) =>
  value.replaceAll("_", " ").replaceAll("-", " ");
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
        <p>No activity matches this view.</p>
      </div>
    );
  return (
    <ScrollTable label="IAM activity">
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
  const location = useLocation();
  if (target) request.set("target", target);
  const query = useIamWorkspace<IamPage<IamActivity>>("activity?" + request);
  const entries = query.data;
  const body = (
    <section className="iam-panel" aria-label="Activity results">
      {!target && (
        <div className="iam-toolbar iam-workspace-filters">
          <SearchBox
            label="Search activity or target"
            value={params.get("search") ?? ""}
            onChange={(search) => update({ search }, true)}
          />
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
          <details className="iam-filter-details">
            <summary>More filters</summary>
            <div className="iam-workspace-filters">
              <SearchBox
                label="Actor name"
                value={params.get("actor") ?? ""}
                onChange={(actor) => update({ actor }, true)}
              />
              <SelectFilter
                label="Result"
                value={params.get("outcome") ?? ""}
                onChange={(outcome) => update({ outcome })}
              >
                <option value="">All results</option>
                {[
                  "succeeded",
                  "reviewed",
                  "confirmed",
                  "completed",
                  "interrupted",
                  "retried",
                  "deleted",
                ].map((item) => (
                  <option key={item} value={item}>
                    {readable(item)}
                  </option>
                ))}
              </SelectFilter>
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
          </details>
          {request.size > 0 && (
            <Link className="iam-quiet-link" to="/iam/activity">
              Clear filters
            </Link>
          )}
        </div>
      )}
      <QueryState
        pending={query.isPending}
        error={query.error}
        retry={() => void query.refetch()}
      >
        {entries && (
          <>
            <ActivityTable
              items={entries.items}
              returnTo={location.pathname + location.search}
            />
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
        title="Activity History"
        description="Review IAM changes and batch activity within your authorized scope."
      />
      {params.get("target") && (
        <p>Showing activity for the selected account.</p>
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
            : "Activity Details"
        }
        back={{
          to: returnTo,
          label: returnTo.startsWith("/iam/user-access")
            ? "User Access"
            : "Activity History",
        }}
      />
      <QueryState
        pending={query.isPending}
        error={query.error}
        retry={() => void query.refetch()}
      >
        {event && (
          <section className="iam-panel iam-section">
            <h2>Event details</h2>
            <dl className="iam-facts">
              <dt>Time</dt>
              <dd>{dateLabel(event.time)}</dd>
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
              {event.previous && (
                <>
                  <dt>Previous status</dt>
                  <dd className="iam-capitalize">{event.previous}</dd>
                </>
              )}
              {event.updated && (
                <>
                  <dt>Updated status</dt>
                  <dd className="iam-capitalize">{event.updated}</dd>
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
                  <dd className="iam-identifier">{event.batchId}</dd>
                </>
              )}
              {!!event.added.length && (
                <>
                  <dt>Permissions added</dt>
                  <dd>{event.added.join(", ")}</dd>
                </>
              )}
              {!!event.removed.length && (
                <>
                  <dt>Permissions removed</dt>
                  <dd>{event.removed.join(", ")}</dd>
                </>
              )}
            </dl>
          </section>
        )}
      </QueryState>
    </div>
  );
}
