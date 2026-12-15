import { ChevronLeft, ChevronRight, Search } from "lucide-react";
import { useMemo, useState, type ReactNode } from "react";
import { IamHeading } from "../workspace-components";
import { DiffMetricStrip } from "../charts";
import { Button, Feedback, Loading } from "../../components/ui";
import { userError } from "../api";
import { type Impact, type Permission, moduleLabel } from "./api";
import "../users.css";
import "./access.css";

export function AccessHeading({
  title,
  description,
  back,
  actions,
}: {
  title: string;
  description?: string;
  back?: { to: string; label: string };
  actions?: ReactNode;
}) {
  return (
    <IamHeading
      title={title}
      description={description}
      back={back}
      actions={actions && <div className="access-actions">{actions}</div>}
    />
  );
}
export function AccessLoad({
  pending,
  error,
  children,
  retry,
}: {
  pending: boolean;
  error: unknown;
  children: ReactNode;
  retry?: () => void;
}) {
  if (pending) return <Loading />;
  if (error)
    return (
      <div className="access-stack">
        <Feedback>{userError(error)}</Feedback>
        {retry && (
          <div>
            <Button onClick={retry}>Try again</Button>
          </div>
        )}
      </div>
    );
  return children;
}
export function PageControl({
  page,
  pageSize,
  count,
  onChange,
}: {
  page: number;
  pageSize: number;
  count: number;
  onChange: (page: number) => void;
}) {
  return (
    <footer className="iam-pagination">
      <span>
        {count.toLocaleString()} {count === 1 ? "result" : "results"}
      </span>
      <div>
        <Button
          aria-label="Previous page"
          disabled={page <= 1}
          onClick={() => onChange(page - 1)}
        >
          <ChevronLeft size={15} strokeWidth={1.75} aria-hidden="true" />
        </Button>
        <span>Page {page}</span>
        <Button
          aria-label="Next page"
          disabled={page * pageSize >= count}
          onClick={() => onChange(page + 1)}
        >
          <ChevronRight size={15} strokeWidth={1.75} aria-hidden="true" />
        </Button>
      </div>
    </footer>
  );
}

export function IncludedPermissions({
  permissions,
}: {
  permissions: string[];
}) {
  if (!permissions.length) return null;
  return (
    <details className="access-included">
      <summary>Included permissions</summary>
      <ul className="access-preview-users">
        {permissions.map((label) => (
          <li key={label}>{label}</li>
        ))}
      </ul>
    </details>
  );
}
export function PermissionPicker({
  items,
  value,
  unavailable,
  onChange,
}: {
  items: Permission[];
  value: string[];
  unavailable: (entry: Permission) => string | undefined;
  onChange: (value: string[]) => void;
}) {
  const [search, setSearch] = useState("");
  const [onlySelected, setOnlySelected] = useState(false);
  const term = search.trim().toLowerCase();
  const selected = useMemo(() => new Set(value), [value]);
  const groups = useMemo(() => {
    const next = new Map<
      string,
      { item: Permission; reason: string | undefined }[]
    >();
    for (const item of items) {
      if (onlySelected && !selected.has(item.id)) continue;
      if (
        term &&
        ![item.label, item.description, moduleLabel(item.module), item.resource]
          .join(" ")
          .toLowerCase()
          .includes(term)
      )
        continue;
      const entries = next.get(item.module) ?? [];
      entries.push({ item, reason: unavailable(item) });
      next.set(item.module, entries);
    }
    return next;
  }, [items, onlySelected, selected, term, unavailable]);
  return (
    <div className="access-stack">
      <div className="access-picker-bar">
        <label className="iam-search">
          <Search size={15} strokeWidth={1.75} aria-hidden="true" />
          <span className="sr-only">Search permissions</span>
          <input
            type="search"
            placeholder="Search permissions"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
          />
        </label>
        <label className="access-choice">
          <input
            type="checkbox"
            checked={onlySelected}
            onChange={(event) => setOnlySelected(event.target.checked)}
          />
          Selected only
        </label>
        <span role="status" className="iam-muted">
          {value.length} selected
        </span>
      </div>
      {groups.size === 0 && (
        <p className="iam-muted">No matching permissions.</p>
      )}
      {[...groups].map(([module, entries]) => {
        const available = entries.filter((entry) => !entry.reason);
        const all =
          available.length > 0 &&
          available.every(({ item }) => selected.has(item.id));
        return (
          <details className="access-permission-group" key={module} open>
            <summary>
              <strong>{moduleLabel(module)}</strong>
              <span>
                {entries.filter(({ item }) => selected.has(item.id)).length}{" "}
                selected
              </span>
            </summary>
            {available.length > 0 && (
              <button
                type="button"
                className="iam-quiet-link access-group-action"
                onClick={() => {
                  const next = new Set(value);
                  for (const { item } of available)
                    if (all) next.delete(item.id);
                    else next.add(item.id);
                  onChange([...next]);
                }}
              >
                {all
                  ? "Clear available permissions"
                  : "Select available permissions"}
              </button>
            )}
            <div className="access-permission-items">
              {entries.map(({ item, reason }) => (
                <label className="access-permission" key={item.id}>
                  <input
                    type="checkbox"
                    checked={selected.has(item.id)}
                    disabled={Boolean(
                      reason &&
                      (!selected.has(item.id) ||
                        reason === "Required for everyday account access." ||
                        reason === "You can view these permissions."),
                    )}
                    onChange={(event) =>
                      onChange(
                        event.target.checked
                          ? [...value, item.id]
                          : value.filter((id) => id !== item.id),
                      )
                    }
                  />
                  <span>
                    <strong>{item.label}</strong>
                    <small>{item.description}</small>
                    {reason && (
                      <small className="access-permission-note">{reason}</small>
                    )}
                  </span>
                </label>
              ))}
            </div>
          </details>
        );
      })}
    </div>
  );
}
export function ImpactDetails({
  impact,
  labels,
}: {
  impact: Impact;
  labels: Map<string, string>;
}) {
  return (
    <div className="access-stack">
      <p>
        <strong>{impact.affectedAccounts.toLocaleString()}</strong>{" "}
        {impact.affectedAccounts === 1 ? "account" : "accounts"} in this review.
      </p>
      {impact.effective && (
        <DiffMetricStrip
          items={[
            {
              label: "Gain effective access",
              value: impact.effective.gained,
              tone: "gain",
            },
            {
              label: "Lose effective access",
              value: impact.effective.lost,
              tone: impact.effective.lost > 0 ? "loss" : "neutral",
            },
            {
              label: "Retain equivalent",
              value: impact.effective.retained,
              tone: "neutral",
            },
            {
              label: "Scope changed",
              value: impact.effective.scopeChanged,
              tone: impact.effective.scopeChanged > 0 ? "warn" : "neutral",
            },
            {
              label: "Invalidated grants",
              value:
                impact.effective.effectiveAssignmentsInvalid +
                impact.effective.effectiveDelegationsInvalid,
              tone:
                impact.effective.effectiveAssignmentsInvalid +
                  impact.effective.effectiveDelegationsInvalid >
                0
                  ? "loss"
                  : "neutral",
            },
          ]}
        />
      )}
      <dl className="iam-data-list">
        {impact.effective && (
          <>
            <div>
              <dt>Gain effective access</dt>
              <dd>{impact.effective.gained.toLocaleString()}</dd>
            </div>
            <div>
              <dt>Lose effective access</dt>
              <dd>{impact.effective.lost.toLocaleString()}</dd>
            </div>
            <div>
              <dt>Retain equivalent access</dt>
              <dd>{impact.effective.retained.toLocaleString()}</dd>
            </div>
            <div>
              <dt>Effective scope changes</dt>
              <dd>{impact.effective.scopeChanged.toLocaleString()}</dd>
            </div>
            <div>
              <dt>Effective grants becoming inactive</dt>
              <dd>
                {impact.effective.effectiveAssignmentsInvalid} assigned ·{" "}
                {impact.effective.effectiveDelegationsInvalid} temporary
              </dd>
            </div>
            {impact.effective.unresolved > 0 && (
              <div>
                <dt>Resource overlap unresolved</dt>
                <dd>{impact.effective.unresolved.toLocaleString()}</dd>
              </div>
            )}
          </>
        )}
        <div>
          <dt>Permissions added</dt>
          <dd>
            {impact.added.map((id) => labels.get(id) ?? id).join(", ") ||
              "None"}
          </dd>
        </div>
        <div>
          <dt>Permissions removed</dt>
          <dd>
            {impact.removed.map((id) => labels.get(id) ?? id).join(", ") ||
              "None"}
          </dd>
        </div>
        {Boolean(
          impact.addedCategories?.length || impact.removedCategories?.length,
        ) && (
          <div>
            <dt>Category changes</dt>
            <dd>
              {impact.addedCategories?.length
                ? "Add " + impact.addedCategories.join(", ")
                : ""}{" "}
              {impact.removedCategories?.length
                ? "Remove " + impact.removedCategories.join(", ")
                : ""}
            </dd>
          </div>
        )}
        {impact.assignments !== undefined && (
          <div>
            <dt>Assignments that will be inactive</dt>
            <dd>
              {impact.assignments} direct · {impact.delegations} temporary
            </dd>
          </div>
        )}
        {Boolean(impact.alreadyInDefaults) && (
          <div>
            <dt>Already included by Default Access</dt>
            <dd>
              {impact.alreadyInDefaults} affected accounts already have the
              added permissions through Default Access.
            </dd>
          </div>
        )}
      </dl>
      {impact.sample?.length ? (
        <div>
          <strong>Affected users shown in your scope</strong>
          <ul className="access-preview-users">
            {impact.sample.map((item) => (
              <li key={item.reference}>
                {item.name}{" "}
                <span className="iam-muted">· {item.reference}</span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      <small className="iam-muted">
        Effective counts use the current authorization state. One account can
        appear in multiple counts. Scheduled assignments are included in the
        assignment review.
      </small>
    </div>
  );
}
