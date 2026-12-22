import type {
  AccessComparison,
  AccessGraph,
  AccessGraphNodeKind,
  AccessInspection,
  AccessRecipient,
  AccessSimulationResult,
  AccessSource,
  AccessSourceType,
  AccessTimelineItem,
  DomainScopeType,
  EffectiveAccessMatrixRow,
  IamPage,
  IdentityCategory,
  InspectablePermission,
  ResourceScope,
} from "@great/shared";
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  Download,
  GitCompare,
  GitFork,
  Grid3x3,
  History,
  KeyRound,
  LayoutGrid,
  Play,
  RotateCcw,
  ScrollText,
  Search,
  Users,
  XCircle,
} from "lucide-react";
import { lazy, Suspense, useEffect, useMemo, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Link, useLocation, useSearchParams } from "react-router";
import { Button, Feedback, Loading } from "../components/ui";
import { useIdentity } from "../auth";
import {
  dateLabel,
  moduleLabel,
  scopeLabel,
  useAccessQuery,
  type Directory as ProfileDirectory,
} from "./access/api";
import {
  categoryLabels,
  iamRequest,
  statusLabels,
  useDirectory,
  userError,
  userHref,
} from "./api";
import { AccessStatusPill, StatusBadge } from "./components";
import { ChartCard, DiffMetricStrip, DonutSummary } from "./charts";
import {
  InteractiveGraphCanvas,
  type GraphCanvasEdge,
  type GraphCanvasNode,
} from "./graph-canvas";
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

const RelationshipTree = lazy(() => import("./access-relationships"));
const AccountHistory = lazy(() => import("./activity"));
const root = "/iam/user-access";

export const sourceLabels: Record<AccessSourceType, string> = {
  default: "Default Access",
  direct: "Direct assignment",
  assistant: "Assistant relationship",
  temporary: "Temporary access",
};

type FilterOptions = {
  profiles: { id: string; name: string }[];
  permissions: InspectablePermission[];
};

const filters = [
  "search",
  "category",
  "status",
  "profile",
  "permission",
  "pageSize",
];

const graphColumns: Record<AccessGraphNodeKind, number> = {
  identity: 0,
  source: 1,
  responsibility: 2,
  profile: 2,
  module: 3,
  entitlement: 4,
  scope: 5,
};

function CompareIdentitiesPanel() {
  const [leftSearch, setLeftSearch] = useState("");
  const [rightSearch, setRightSearch] = useState("");
  const [leftTerm, setLeftTerm] = useState("");
  const [rightTerm, setRightTerm] = useState("");
  const [leftUser, setLeftUser] = useState<{
    accountId: string;
    fullName: string;
    institutionalReference: string;
  }>();
  const [rightUser, setRightUser] = useState<{
    accountId: string;
    fullName: string;
    institutionalReference: string;
  }>();

  useEffect(() => {
    const t = setTimeout(() => setLeftTerm(leftSearch.trim()), 150);
    return () => clearTimeout(t);
  }, [leftSearch]);
  useEffect(() => {
    const t = setTimeout(() => setRightTerm(rightSearch.trim()), 150);
    return () => clearTimeout(t);
  }, [rightSearch]);

  const leftList = useDirectory(
    "search=" + encodeURIComponent(leftTerm),
    leftTerm.length > 0,
  );
  const rightList = useDirectory(
    "search=" + encodeURIComponent(rightTerm),
    rightTerm.length > 0,
  );

  const comparison = useIamWorkspace<AccessComparison>(
    "user-access/compare?left=" +
      encodeURIComponent(leftUser?.accountId ?? "") +
      "&right=" +
      encodeURIComponent(rightUser?.accountId ?? ""),
    Boolean(
      leftUser && rightUser && leftUser.accountId !== rightUser.accountId,
    ),
  );

  return (
    <div className="access-stack">
      <p className="iam-muted">
        Compare effective permissions, resource scopes, and source coverage
        between two institutional accounts. Differences reflect assigned
        responsibilities and categories rather than presumed parity.
      </p>
      <div className="iam-details-grid">
        <div className="iam-subpanel">
          <label className="field">
            Left identity
            <input
              type="search"
              placeholder="Search name, username, ID, or email"
              value={leftSearch}
              onChange={(event) => setLeftSearch(event.target.value)}
            />
          </label>
          {leftUser && (
            <p>
              Selected: <strong>{leftUser.fullName}</strong> (
              <code>{leftUser.institutionalReference}</code>)
            </p>
          )}
          {leftTerm && leftList.data?.users.length ? (
            <ul className="access-user-results">
              {leftList.data.users.slice(0, 5).map((u) => (
                <li key={u.accountId}>
                  <button
                    type="button"
                    aria-pressed={leftUser?.accountId === u.accountId}
                    onClick={() => setLeftUser(u)}
                  >
                    <strong>{u.fullName}</strong>
                    <span>
                      {u.institutionalReference} · {categoryLabels[u.category]}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          ) : null}
        </div>
        <div className="iam-subpanel">
          <label className="field">
            Right identity
            <input
              type="search"
              placeholder="Search name, username, ID, or email"
              value={rightSearch}
              onChange={(event) => setRightSearch(event.target.value)}
            />
          </label>
          {rightUser && (
            <p>
              Selected: <strong>{rightUser.fullName}</strong> (
              <code>{rightUser.institutionalReference}</code>)
            </p>
          )}
          {rightTerm && rightList.data?.users.length ? (
            <ul className="access-user-results">
              {rightList.data.users.slice(0, 5).map((u) => (
                <li key={u.accountId}>
                  <button
                    type="button"
                    aria-pressed={rightUser?.accountId === u.accountId}
                    onClick={() => setRightUser(u)}
                  >
                    <strong>{u.fullName}</strong>
                    <span>
                      {u.institutionalReference} · {categoryLabels[u.category]}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      </div>

      {leftUser && rightUser && leftUser.accountId === rightUser.accountId && (
        <Feedback tone="info">
          Select two distinct accounts to compare.
        </Feedback>
      )}

      {leftUser && rightUser && leftUser.accountId !== rightUser.accountId && (
        <QueryState
          pending={comparison.isPending}
          error={comparison.error}
          retry={() => void comparison.refetch()}
        >
          {comparison.data && (
            <div className="access-stack">
              <DiffMetricStrip
                items={[
                  {
                    label: "Identical effective access",
                    value: comparison.data.summary.shared,
                    tone: "neutral",
                  },
                  {
                    label: comparison.data.left.fullName + " only",
                    value: comparison.data.summary.leftOnly,
                    tone: "gain",
                  },
                  {
                    label: comparison.data.right.fullName + " only",
                    value: comparison.data.summary.rightOnly,
                    tone: "warn",
                  },
                  {
                    label: "Scope differences",
                    value: comparison.data.summary.scopeDiff,
                    tone: comparison.data.summary.scopeDiff
                      ? "warn"
                      : "neutral",
                  },
                ]}
              />
              <ScrollTable label="Effective permission comparison">
                <thead>
                  <tr>
                    <th scope="col">Module &amp; permission</th>
                    <th scope="col">Comparison</th>
                    <th scope="col">{comparison.data.left.fullName}</th>
                    <th scope="col">{comparison.data.right.fullName}</th>
                  </tr>
                </thead>
                <tbody>
                  {comparison.data.entries.map((entry) => (
                    <tr key={entry.entitlementId}>
                      <th scope="row">
                        <div>{entry.label}</div>
                        <small className="iam-muted">
                          {moduleLabel(entry.module)}
                        </small>
                      </th>
                      <td>
                        <span
                          className={
                            entry.status === "shared"
                              ? "iam-chip iam-chip-ok"
                              : entry.status === "scope_diff"
                                ? "iam-chip iam-chip-warn"
                                : "iam-chip"
                          }
                        >
                          {entry.status === "shared"
                            ? "Shared"
                            : entry.status === "scope_diff"
                              ? "Different scopes"
                              : entry.status === "left_only"
                                ? "Left only"
                                : "Right only"}
                        </span>
                      </td>
                      <td>
                        {entry.leftScopes.length
                          ? entry.leftScopes.join(", ")
                          : "—"}
                        {entry.leftSources.length > 0 && (
                          <small className="iam-muted">
                            {entry.leftSources.join(", ")}
                          </small>
                        )}
                      </td>
                      <td>
                        {entry.rightScopes.length
                          ? entry.rightScopes.join(", ")
                          : "—"}
                        {entry.rightSources.length > 0 && (
                          <small className="iam-muted">
                            {entry.rightSources.join(", ")}
                          </small>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </ScrollTable>
            </div>
          )}
        </QueryState>
      )}
    </div>
  );
}

function AccessDirectory() {
  const { params, request, update } = useWorkspaceFilters(filters);
  const location = useLocation();
  const [profileSearch, setProfileSearch] = useState("");
  const mode =
    params.get("mode") === "receiving"
      ? "receiving"
      : params.get("mode") === "compare"
        ? "compare"
        : "account";
  const reverse = request.has("profile") || request.has("permission");
  const query = useIamWorkspace<IamPage<AccessRecipient>>(
    "user-access?" + request,
    mode === "account" || (mode === "receiving" && reverse),
  );
  const options = useIamWorkspace<FilterOptions>(
    "user-access/filters?search=" + encodeURIComponent(profileSearch),
    mode === "receiving",
  );
  const profile = params.get("profile") ?? "";
  const permission = params.get("permission") ?? "";
  const items = query.data?.items ?? [];
  const effectiveOnPage = items.filter(
    (item) => item.superuser || item.grants?.length,
  ).length;
  const configuredOnlyOnPage = Math.max(0, items.length - effectiveOnPage);

  return (
    <div className="iam-page">
      <IamHeading
        title="User Access"
        description="Access Intelligence: investigate effective permissions, relationship graphs, coverage matrices, reverse lookups, comparisons, and non-mutating impact simulations."
        actions={
          <Link className="button button-secondary" to="/iam/profiles">
            <GitCompare size={15} strokeWidth={1.65} aria-hidden="true" />
            <span>Compare profiles</span>
          </Link>
        }
      />
      <section className="iam-panel" aria-label="Account search">
        <nav className="iam-view-nav" aria-label="Inspection mode">
          {(
            [
              ["account", "By account"],
              ["receiving", "By profile or permission"],
              ["compare", "Compare identities"],
            ] as const
          ).map(([item, label]) => (
            <button
              key={item}
              type="button"
              aria-current={mode === item ? "page" : undefined}
              onClick={() =>
                update({
                  mode: item === "account" ? "" : item,
                  profile: "",
                  permission: "",
                })
              }
            >
              {label}
            </button>
          ))}
        </nav>

        {mode === "compare" ? (
          <CompareIdentitiesPanel />
        ) : (
          <>
            <div className="iam-toolbar iam-workspace-filters">
              <SearchBox
                label="Name, username, ID, or email"
                value={params.get("search") ?? ""}
                onChange={(search) => update({ search }, true)}
              />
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
                label="Account status"
                value={params.get("status") ?? ""}
                onChange={(status) => update({ status })}
              >
                <option value="">All statuses</option>
                {Object.entries(statusLabels).map(([id, label]) => (
                  <option key={id} value={id}>
                    {label}
                  </option>
                ))}
              </SelectFilter>
            </div>
            {mode === "receiving" && (
              <QueryState
                pending={options.isPending}
                error={options.error}
                retry={() => void options.refetch()}
              >
                <div className="iam-toolbar iam-workspace-filters iam-workspace-subfilters">
                  <SearchBox
                    label="Find profiles by name"
                    value={profileSearch}
                    onChange={setProfileSearch}
                  />
                  <SelectFilter
                    label="Access profile"
                    value={profile}
                    onChange={(profile) => update({ profile, permission: "" })}
                  >
                    <option value="">Choose a profile</option>
                    {profile &&
                      !options.data?.profiles.some(
                        (item) => item.id === profile,
                      ) && <option value={profile}>Selected profile</option>}
                    {options.data?.profiles.map((item) => (
                      <option key={item.id} value={item.id}>
                        {item.name}
                      </option>
                    ))}
                  </SelectFilter>
                  <SelectFilter
                    label="Registered permission"
                    value={permission}
                    onChange={(permission) =>
                      update({ permission, profile: "" })
                    }
                  >
                    <option value="">Choose a permission</option>
                    {options.data?.permissions.map((item) => (
                      <option key={item.id} value={item.id}>
                        {moduleLabel(item.module)} · {item.label}
                      </option>
                    ))}
                  </SelectFilter>
                </div>
              </QueryState>
            )}
            {mode === "receiving" && !reverse ? (
              <div className="iam-empty">
                <p>Choose a profile or permission to list matching accounts.</p>
              </div>
            ) : (
              <QueryState
                pending={query.isPending}
                error={query.error}
                retry={() => void query.refetch()}
              >
                {reverse && query.data && (
                  <div className="access-stack iam-section">
                    <div className="iam-split-grid">
                      <ChartCard
                        title="Configured vs effective recipients"
                        subtitle="Matches on this page vs active enforcement"
                      >
                        <DonutSummary
                          centerLabel="Matching"
                          centerValue={items.length}
                          segments={[
                            {
                              id: "effective",
                              label: "Effective now",
                              value: effectiveOnPage,
                              tone: "ok",
                            },
                            {
                              id: "inactive",
                              label: "Configured only (inactive/pending)",
                              value: configuredOnlyOnPage,
                              tone: "warn",
                            },
                          ]}
                        />
                      </ChartCard>
                      <ChartCard
                        title="Category mix on this page"
                        subtitle="Authorized recipients across categories"
                      >
                        <DonutSummary
                          centerLabel="Total"
                          centerValue={query.data.count}
                          segments={(
                            Object.keys(categoryLabels) as IdentityCategory[]
                          ).map((cat, idx) => ({
                            id: cat,
                            label: categoryLabels[cat],
                            value: items.filter((i) => i.category === cat)
                              .length,
                            tone: (["c1", "c2", "c3", "c4", "c5"] as const)[
                              idx % 5
                            ],
                          }))}
                        />
                      </ChartCard>
                    </div>
                    <p className="iam-result-note">
                      {effectiveOnPage} accounts on this page have verified
                      matching access. Matches include configured sources that
                      are currently inactive.
                    </p>
                  </div>
                )}
                {items.length ? (
                  <ScrollTable label="Accounts">
                    <thead>
                      <tr>
                        <th scope="col">Account</th>
                        <th scope="col">Institutional ID</th>
                        <th scope="col">Category</th>
                        <th scope="col">Status</th>
                        {reverse && (
                          <th scope="col">Current matching sources</th>
                        )}
                      </tr>
                    </thead>
                    <tbody>
                      {items.map((account) => (
                        <tr key={account.accountId}>
                          <th scope="row">
                            <Link
                              className="iam-quiet-link"
                              to={
                                root +
                                "/" +
                                encodeURIComponent(account.accountId)
                              }
                              state={{
                                returnTo: location.pathname + location.search,
                              }}
                            >
                              {account.fullName}
                            </Link>
                            <small>{account.username}</small>
                          </th>
                          <td>{account.institutionalReference}</td>
                          <td>{categoryLabels[account.category]}</td>
                          <td>
                            <StatusBadge status={account.status} />
                          </td>
                          {reverse && (
                            <td>
                              {account.superuser && (
                                <strong>Protected Superuser</strong>
                              )}
                              {account.grants?.length ? (
                                <ul className="iam-inline-list">
                                  {account.grants.map((grant, index) => (
                                    <li key={index}>
                                      {grant.profile}
                                      <small>
                                        {sourceLabels[grant.type]} ·{" "}
                                        {scopeLabel(grant.scope)}
                                      </small>
                                    </li>
                                  ))}
                                </ul>
                              ) : (
                                !account.superuser && (
                                  <AccessStatusPill status="Inactive" />
                                )
                              )}
                            </td>
                          )}
                        </tr>
                      ))}
                    </tbody>
                  </ScrollTable>
                ) : (
                  <div className="iam-empty">
                    <p>No accounts match these filters.</p>
                  </div>
                )}
                {query.data && (
                  <WorkspacePager
                    {...query.data}
                    noun={reverse ? "matching accounts" : "accounts"}
                    onPage={(page) => update({ page: String(page) })}
                    onPageSize={(pageSize) =>
                      update({ pageSize: String(pageSize) })
                    }
                  />
                )}
              </QueryState>
            )}
          </>
        )}
      </section>
    </div>
  );
}

function SourceRow({ source }: { source: AccessSource }) {
  return (
    <tr>
      <th scope="row">
        <strong>{source.profile}</strong>
        <small>{sourceLabels[source.type]}</small>
      </th>
      <td>
        {scopeLabel(source.scope)}
        {source.relationship && <small>{source.relationship}</small>}
      </td>
      <td>
        {source.startsAt ? dateLabel(source.startsAt) : "Automatic"}
        {source.expiresAt && <small>Until {dateLabel(source.expiresAt)}</small>}
      </td>
      <td>
        <AccessStatusPill status={source.status} />
        <small>{source.reason}</small>
      </td>
      <td>
        <details className="iam-source-disclosure">
          <summary>{source.permissions.length} permissions</summary>
          {source.grantedBy && <p>Granted by {source.grantedBy}</p>}
          {source.originalProfile && (
            <p>Delegated from {source.originalProfile}</p>
          )}
          {source.removal && (
            <p>
              If removed, this account loses {source.removal.lose} permission
              scopes and retains {source.removal.retain} through other visible
              sources.
            </p>
          )}
          <ul className="iam-inline-list">
            {source.permissions.map((permission) => (
              <li key={permission.id}>{permission.label}</li>
            ))}
          </ul>
        </details>
      </td>
    </tr>
  );
}

function AccessSummary({ data }: { data: AccessInspection }) {
  const effective = data.sources.filter(
    (source) => source.status === "Effective",
  );
  const inactive = data.sources.filter(
    (source) => source.status !== "Effective",
  );
  const unique = new Set(
    effective.flatMap((source) => source.effectivePermissionIds),
  );
  const scopes = [
    ...new Set(effective.map((source) => scopeLabel(source.scope))),
  ];
  return (
    <>
      <section className="iam-panel iam-section">
        <div className="iam-panel-heading">
          <div>
            <h2>Visible effective access</h2>
            <p className="iam-muted">
              Consolidated effective permissions and active assignment sources
              for this account.
            </p>
          </div>
        </div>
        <div
          className="iam-summary-kpi-grid"
          aria-label="Effective access summary"
        >
          <div className="iam-summary-kpi" data-tone="gain">
            <span>Unique permissions</span>
            <strong>{unique.size}</strong>
          </div>
          <div className="iam-summary-kpi">
            <span>Effective sources</span>
            <strong>{effective.length}</strong>
          </div>
          <div
            className="iam-summary-kpi"
            data-tone={inactive.length ? "warn" : undefined}
          >
            <span>Inactive sources</span>
            <strong>{inactive.length}</strong>
          </div>
          <div className="iam-summary-kpi">
            <span>Temporary grants</span>
            <strong>
              {effective.filter((item) => item.type === "temporary").length}
            </strong>
          </div>
          <div className="iam-summary-kpi">
            <span>Distinct scopes</span>
            <strong>{scopes.length}</strong>
          </div>
        </div>
        {scopes.length > 0 && (
          <div className="iam-scope-pill-strip" aria-label="Effective scopes">
            <span className="iam-scope-strip-label">Scopes:</span>
            {scopes.map((scope) => (
              <span key={scope} className="iam-audit-cat-chip">
                {scope}
              </span>
            ))}
          </div>
        )}
      </section>
      <section className="iam-panel" aria-labelledby="source-inventory">
        <div className="iam-section iam-panel-heading">
          <div>
            <h2 id="source-inventory">Access sources</h2>
            <p className="iam-muted">
              Default access, direct grants, responsibilities, and temporary
              delegations.
            </p>
          </div>
        </div>
        {data.sources.length ? (
          <ScrollTable label="Access sources">
            <thead>
              <tr>
                <th scope="col">Profile</th>
                <th scope="col">Scope</th>
                <th scope="col">Validity</th>
                <th scope="col">Status and reason</th>
                <th scope="col">Details</th>
              </tr>
            </thead>
            <tbody>
              {data.sources.map((source) => (
                <SourceRow key={source.id} source={source} />
              ))}
            </tbody>
          </ScrollTable>
        ) : (
          <div className="iam-empty">
            <p>No access sources are available in this view.</p>
          </div>
        )}
        {data.hasMoreSources && (
          <p className="iam-result-note">
            Showing current and recent access sources. Use Audit Logs for
            earlier changes.
          </p>
        )}
      </section>
    </>
  );
}

function InteractiveAccessGraphPanel({ id }: { id: string }) {
  const [moduleFilter, setModuleFilter] = useState("");
  const [includeInactive, setIncludeInactive] = useState(false);
  const [selectedNodeId, setSelectedNodeId] = useState<string>();
  const queryParams = new URLSearchParams({
    ...(moduleFilter ? { module: moduleFilter } : {}),
    ...(includeInactive ? { includeInactive: "true" } : {}),
  });
  const query = useIamWorkspace<AccessGraph>(
    `user-access/${encodeURIComponent(id)}/graph?${queryParams}`,
  );
  const graph = query.data;
  const canvasData = useMemo(() => {
    if (!graph)
      return { nodes: [] as GraphCanvasNode[], edges: [] as GraphCanvasEdge[] };
    const nodes: GraphCanvasNode[] = graph.nodes.map((n) => ({
      id: n.id,
      label: n.label,
      subtitle: n.subtitle,
      badge: n.status ?? n.kind,
      tone:
        n.status === "Effective" || n.status === "Active"
          ? "success"
          : n.status === "Inactive" ||
              n.status === "Expired" ||
              n.status === "Revoked"
            ? "danger"
            : n.kind === "identity"
              ? "primary"
              : "neutral",
      column: graphColumns[n.kind] ?? 2,
    }));
    const edges: GraphCanvasEdge[] = graph.edges.map((e) => ({
      id: e.id,
      from: e.from,
      to: e.to,
      label: e.label,
      active: e.active,
    }));
    return { nodes, edges };
  }, [graph]);

  const selectedNode = graph?.nodes.find((n) => n.id === selectedNodeId);

  return (
    <section
      className="iam-panel iam-section"
      aria-label="Interactive access relationship graph"
    >
      <div className="iam-panel-heading">
        <div>
          <h2>Interactive access relationship graph</h2>
          <p className="iam-muted">
            Trace Identity → Access Source → Responsibility/Profile → Module →
            Entitlement → Resource Scope.
          </p>
        </div>
        <div className="iam-toolbar-end">
          <SelectFilter
            label="Module"
            value={moduleFilter}
            onChange={setModuleFilter}
          >
            <option value="">All modules</option>
            {(graph?.modules ?? []).map((mod) => (
              <option key={mod} value={mod}>
                {moduleLabel(mod)}
              </option>
            ))}
          </SelectFilter>
          <label className="access-choice">
            <input
              type="checkbox"
              checked={includeInactive}
              onChange={(event) => setIncludeInactive(event.target.checked)}
            />
            <span>Include inactive</span>
          </label>
        </div>
      </div>

      {graph?.truncated && (
        <Feedback tone="info">
          Showing bounded node exploration for clarity. Filter by module to
          narrow specific entitlements.
        </Feedback>
      )}

      <QueryState
        pending={query.isPending}
        error={query.error}
        retry={() => void query.refetch()}
      >
        <div className="iam-master-detail org-master-detail">
          <div className="org-chart-column">
            <InteractiveGraphCanvas
              nodes={canvasData.nodes}
              edges={canvasData.edges}
              direction="lr"
              selectedId={selectedNodeId}
              onSelect={setSelectedNodeId}
              ariaLabel="Interactive effective access graph"
              emptyLabel="No effective relationships match the selected filters."
            />
          </div>
          <aside
            className="iam-subpanel org-inspector-panel"
            aria-label="Node inspection panel"
          >
            {selectedNode ? (
              <div className="access-stack">
                <div className="iam-panel-heading">
                  <div>
                    <small className="iam-muted">
                      {selectedNode.kind.toUpperCase()}
                    </small>
                    <h3>{selectedNode.label}</h3>
                  </div>
                  {selectedNode.status && (
                    <AccessStatusPill status={selectedNode.status} />
                  )}
                </div>
                {selectedNode.subtitle && (
                  <p className="iam-muted">{selectedNode.subtitle}</p>
                )}
                {selectedNode.meta && (
                  <dl className="iam-data-list">
                    {Object.entries(selectedNode.meta).map(([k, v]) => (
                      <div key={k}>
                        <dt>{k}</dt>
                        <dd>{String(v)}</dd>
                      </div>
                    ))}
                  </dl>
                )}
              </div>
            ) : (
              <div className="access-stack">
                <div>
                  <small className="iam-muted">GRAPH OVERVIEW</small>
                  <h3>Relationship Summary</h3>
                </div>
                <p className="iam-muted">
                  Click any node in the graph to inspect its source,
                  entitlement, or resource scope.
                </p>
                {graph && (
                  <dl className="org-impact-grid">
                    <div>
                      <dt>Total nodes</dt>
                      <dd>{graph.nodes.length}</dd>
                    </div>
                    <div>
                      <dt>Connections</dt>
                      <dd>{graph.edges.length}</dd>
                    </div>
                    <div>
                      <dt>Modules</dt>
                      <dd>{graph.modules.length}</dd>
                    </div>
                    <div>
                      <dt>Inactive shown</dt>
                      <dd>{includeInactive ? "Yes" : "No"}</dd>
                    </div>
                  </dl>
                )}
              </div>
            )}
          </aside>
        </div>
      </QueryState>
    </section>
  );
}

function EffectiveMatrixPanel({ id }: { id: string }) {
  const [moduleFilter, setModuleFilter] = useState("");
  const [search, setSearch] = useState("");
  const [exporting, setExporting] = useState(false);
  const query = useIamWorkspace<{
    account: AccessInspection["account"];
    superuser: boolean;
    rows: EffectiveAccessMatrixRow[];
  }>(`user-access/${encodeURIComponent(id)}/matrix`);

  async function exportMatrix() {
    setExporting(true);
    try {
      const response = await fetch(
        `/api/iam/user-access/${encodeURIComponent(id)}/export`,
        { method: "POST", credentials: "include" },
      );
      if (!response.ok) throw new Error("Unable to export access matrix.");
      const blob = await response.blob();
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = `iam-effective-access-${id}.xlsx`;
      link.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    } finally {
      setExporting(false);
    }
  }

  const rows = query.data?.rows ?? [];
  const modules = [...new Set(rows.map((r) => r.module))].sort();
  const filtered = rows.filter((row) => {
    if (moduleFilter && row.module !== moduleFilter) return false;
    if (
      search.trim() &&
      !`${row.label} ${row.entitlementId} ${row.module}`
        .toLowerCase()
        .includes(search.trim().toLowerCase())
    ) {
      return false;
    }
    return true;
  });

  return (
    <section
      className="iam-panel iam-section"
      aria-label="Effective access matrix"
    >
      <div className="iam-panel-heading">
        <div>
          <h2>Effective access matrix</h2>
          <p className="iam-muted">
            Authoritative permission-by-scope combinations computed directly by
            the authorization engine.
          </p>
        </div>
      </div>
      <div className="iam-toolbar iam-toolbar-directory org-toolbar">
        <label className="iam-search">
          <Search size={15} strokeWidth={1.75} aria-hidden="true" />
          <span className="sr-only">Search entitlements</span>
          <input
            type="search"
            placeholder="Search entitlements, IDs, or modules"
            maxLength={120}
            value={search}
            onChange={(event) => setSearch(event.currentTarget.value)}
          />
        </label>
        <div className="iam-toolbar-end">
          <select
            className="iam-inline-select"
            aria-label="Module"
            value={moduleFilter}
            onChange={(event) => setModuleFilter(event.currentTarget.value)}
          >
            <option value="">All modules</option>
            {modules.map((mod) => (
              <option key={mod} value={mod}>
                {moduleLabel(mod)}
              </option>
            ))}
          </select>
          {(search || moduleFilter) && (
            <Button
              type="button"
              onClick={() => {
                setSearch("");
                setModuleFilter("");
              }}
            >
              <RotateCcw size={13} aria-hidden="true" />
              <span>Clear</span>
            </Button>
          )}
          <Button disabled={exporting} onClick={() => void exportMatrix()}>
            <Download size={15} strokeWidth={1.65} aria-hidden="true" />
            <span>
              {exporting ? "Preparing Excel…" : "Export matrix Excel"}
            </span>
          </Button>
        </div>
      </div>
      <QueryState
        pending={query.isPending}
        error={query.error}
        retry={() => void query.refetch()}
      >
        {filtered.length ? (
          <ScrollTable label="Effective access matrix">
            <thead>
              <tr>
                <th scope="col">Entitlement</th>
                <th scope="col">Module</th>
                <th scope="col">Effective scopes &amp; sources</th>
              </tr>
            </thead>
            <tbody>
              {filtered.map((row) => (
                <tr key={row.entitlementId}>
                  <th scope="row">
                    <div>{row.label}</div>
                    <small className="iam-muted">
                      <code>{row.entitlementId}</code>
                    </small>
                  </th>
                  <td>{moduleLabel(row.module)}</td>
                  <td>
                    <div className="iam-matrix-scopes">
                      {row.scopes.map((sc) => (
                        <span
                          key={sc.scopeKey}
                          className="iam-matrix-scope-pill"
                        >
                          <strong>{sc.scopeLabel}</strong>
                          <small>
                            via {sc.sources.map((s) => s.profile).join(", ")}
                          </small>
                        </span>
                      ))}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </ScrollTable>
        ) : (
          <div className="iam-empty">
            <p className="iam-muted">
              No effective permissions match this filter.
            </p>
          </div>
        )}
      </QueryState>
    </section>
  );
}

function timelineOutcomeTone(outcome: string) {
  const lower = outcome.toLowerCase();
  if (
    lower === "effective" ||
    lower === "succeeded" ||
    lower === "completed" ||
    lower === "granted" ||
    lower === "active"
  )
    return "success";
  if (lower === "interrupted" || lower === "scheduled" || lower === "expired")
    return "warning";
  if (lower === "revoked" || lower === "failed" || lower === "canceled")
    return "danger";
  return "neutral";
}

function timelineItemIcon(outcome: string) {
  const tone = timelineOutcomeTone(outcome);
  if (tone === "danger") return <XCircle size={14} aria-hidden="true" />;
  if (tone === "warning") return <AlertTriangle size={14} aria-hidden="true" />;
  if (tone === "success") return <CheckCircle2 size={14} aria-hidden="true" />;
  return <Activity size={14} aria-hidden="true" />;
}

function timelineDayLabel(iso: string) {
  const parsed = new Date(iso);
  if (!Number.isFinite(parsed.valueOf())) return "Unknown date";
  return parsed.toLocaleDateString("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
  });
}

function timelineTimeOnly(iso: string) {
  const parsed = new Date(iso);
  if (!Number.isFinite(parsed.valueOf())) return "";
  return parsed.toLocaleTimeString("en-GB", {
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
  });
}

function AccessTimelinePanel({ id }: { id: string }) {
  const query = useIamWorkspace<{ items: AccessTimelineItem[] }>(
    `user-access/${encodeURIComponent(id)}/timeline`,
  );
  const items = query.data?.items ?? [];
  const groups: { day: string; items: AccessTimelineItem[] }[] = [];
  for (const item of items) {
    const day = timelineDayLabel(item.time);
    const last = groups[groups.length - 1];
    if (last && last.day === day) last.items.push(item);
    else groups.push({ day, items: [item] });
  }

  return (
    <section
      className="iam-panel iam-section"
      aria-label="Recorded access timeline"
    >
      <div className="iam-panel-heading">
        <div>
          <h2>Recorded access timeline</h2>
          <p className="iam-muted">
            Chronological assignment grants, expirations, revocations, profile
            modifications, and audit records.
          </p>
        </div>
      </div>
      <QueryState
        pending={query.isPending}
        error={query.error}
        retry={() => void query.refetch()}
      >
        {groups.length ? (
          <div className="iam-audit-stream">
            {groups.map((group) => (
              <section key={group.day} className="iam-stream-day">
                <header className="iam-stream-day-header">
                  <span className="iam-stream-day-label">{group.day}</span>
                  <span className="iam-stream-day-count">
                    {group.items.length}{" "}
                    {group.items.length === 1 ? "event" : "events"}
                  </span>
                </header>
                <ol className="iam-stream-list">
                  {group.items.map((item) => (
                    <li
                      key={item.id}
                      className="iam-stream-item"
                      data-tone={timelineOutcomeTone(item.outcome)}
                    >
                      <time className="iam-stream-time" dateTime={item.time}>
                        {timelineTimeOnly(item.time)}
                      </time>
                      <span className="iam-stream-node" aria-hidden="true">
                        {timelineItemIcon(item.outcome)}
                      </span>
                      <div className="iam-stream-card">
                        <div className="iam-stream-main">
                          <div className="iam-stream-headline">
                            <strong>{item.title}</strong>
                            <span className="iam-audit-op-tag">
                              {item.kind}
                            </span>
                            {item.profile && (
                              <span className="iam-audit-cat-chip">
                                {item.profile}
                              </span>
                            )}
                          </div>
                          {item.detail && (
                            <div className="iam-stream-subline">
                              <span>{item.detail}</span>
                            </div>
                          )}
                        </div>
                        <div className="iam-stream-aside">
                          <AccessStatusPill status={item.outcome} />
                        </div>
                      </div>
                    </li>
                  ))}
                </ol>
              </section>
            ))}
          </div>
        ) : (
          <div className="iam-empty">
            <p className="iam-muted">
              No recorded access events for this user.
            </p>
          </div>
        )}
      </QueryState>
    </section>
  );
}

function AccessSimulatorPanel({
  id,
  data,
}: {
  id: string;
  data: AccessInspection;
}) {
  const client = useQueryClient();
  const [mode, setMode] = useState<"grant" | "replace" | "revoke">("grant");
  const [profileId, setProfileId] = useState("");
  const [assignmentId, setAssignmentId] = useState("");
  const [scopeType, setScopeType] = useState<
    "self" | "institution" | "resource"
  >("self");
  const [resourceScopeType, setResourceScopeType] = useState("programme");
  const [resourceId, setResourceId] = useState("");
  const [targetCategories, setTargetCategories] = useState<IdentityCategory[]>(
    [],
  );
  const [result, setResult] = useState<AccessSimulationResult>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const profiles = useAccessQuery<ProfileDirectory>("/profiles");
  const directSources = data.sources.filter((s) => s.type === "direct");

  async function runSimulation() {
    setBusy(true);
    setError("");
    try {
      const scope: ResourceScope | undefined =
        mode === "revoke"
          ? undefined
          : scopeType === "self"
            ? { type: "self" }
            : scopeType === "resource"
              ? {
                  type: "resource",
                  scopeType: resourceScopeType as DomainScopeType,
                  resourceId: resourceId.trim(),
                }
              : {
                  type: "institution",
                  ...(targetCategories.length ? { targetCategories } : {}),
                };
      const sim = await iamRequest<AccessSimulationResult>(
        client,
        "/iam/user-access/simulate",
        {
          method: "POST",
          body: {
            userId: id,
            mode,
            ...(profileId ? { profileId } : {}),
            ...(assignmentId ? { assignmentId } : {}),
            ...(scope ? { scope } : {}),
          },
        },
      );
      setResult(sim);
    } catch (err) {
      setError(userError(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section
      className="iam-panel iam-section"
      aria-label="Non-mutating access simulator"
    >
      <div className="iam-panel-heading">
        <div>
          <h2>Access impact simulator</h2>
          <p className="iam-muted">
            Run a non-mutating what-if simulation against current effective
            authorization. Real assignments still require confirmation and live
            authority checks in Access Assignments.
          </p>
        </div>
        <Link
          className="button button-secondary"
          to={"/iam/assignments?user=" + encodeURIComponent(id)}
        >
          Open Access Assignments
        </Link>
      </div>
      <div className="iam-details-grid">
        <label className="field">
          Simulation action
          <select
            value={mode}
            onChange={(event) => {
              setMode(event.target.value as typeof mode);
              setResult(undefined);
            }}
          >
            <option value="grant">Simulate granting a profile</option>
            <option value="replace">Simulate replacing an assignment</option>
            <option value="revoke">Simulate revoking an assignment</option>
          </select>
        </label>
        {(mode === "revoke" || mode === "replace") && (
          <label className="field">
            Existing direct assignment
            <select
              value={assignmentId}
              onChange={(event) => setAssignmentId(event.target.value)}
            >
              <option value="">Select assignment</option>
              {directSources.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.profile} ({scopeLabel(s.scope)})
                </option>
              ))}
            </select>
          </label>
        )}
        {(mode === "grant" || mode === "replace") && (
          <>
            <label className="field">
              Proposed profile
              <select
                value={profileId}
                onChange={(event) => setProfileId(event.target.value)}
              >
                <option value="">Choose a profile</option>
                {(profiles.data?.profiles ?? [])
                  .filter((p) => !p.disabled && p.kind !== "baseline")
                  .map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
              </select>
            </label>
            <label className="field">
              Proposed scope
              <select
                value={scopeType}
                onChange={(event) =>
                  setScopeType(
                    event.target.value as "self" | "institution" | "resource",
                  )
                }
              >
                <option value="self">Own account</option>
                <option value="institution">Institution</option>
                <option value="resource">Organizational / resource</option>
              </select>
            </label>
          </>
        )}
      </div>
      {scopeType === "resource" && mode !== "revoke" && (
        <div className="iam-details-grid">
          <label className="field">
            Resource scope type
            <input
              value={resourceScopeType}
              onChange={(event) => setResourceScopeType(event.target.value)}
              placeholder="e.g. programme"
            />
          </label>
          <label className="field">
            Resource ID
            <input
              value={resourceId}
              onChange={(event) => setResourceId(event.target.value)}
              placeholder="e.g. bca"
            />
          </label>
        </div>
      )}
      {scopeType === "institution" && mode !== "revoke" && (
        <fieldset>
          <legend>Target categories (optional)</legend>
          <div className="iam-inline-chips">
            {(Object.keys(categoryLabels) as IdentityCategory[]).map((cat) => (
              <label key={cat} className="access-choice">
                <input
                  type="checkbox"
                  checked={targetCategories.includes(cat)}
                  onChange={(event) =>
                    setTargetCategories((cur) =>
                      event.target.checked
                        ? [...cur, cat]
                        : cur.filter((c) => c !== cat),
                    )
                  }
                />
                {categoryLabels[cat]}
              </label>
            ))}
          </div>
        </fieldset>
      )}
      {error && <Feedback>{error}</Feedback>}
      <div className="iam-form-actions">
        {(result || profileId || assignmentId || resourceId) && (
          <Button
            type="button"
            disabled={busy}
            onClick={() => {
              setProfileId("");
              setAssignmentId("");
              setResourceId("");
              setTargetCategories([]);
              setResult(undefined);
              setError("");
            }}
          >
            <RotateCcw size={13} aria-hidden="true" />
            <span>Reset</span>
          </Button>
        )}
        <Button
          variant="primary"
          disabled={
            busy ||
            (mode === "grant" && !profileId) ||
            (mode === "revoke" && !assignmentId) ||
            (mode === "replace" && (!assignmentId || !profileId))
          }
          onClick={() => void runSimulation()}
        >
          <Play size={14} aria-hidden="true" />
          <span>{busy ? "Simulating…" : "Run impact simulation"}</span>
        </Button>
      </div>
      {result && (
        <div className="access-stack iam-section">
          <DiffMetricStrip
            items={[
              {
                label: "Permissions gained",
                value: result.summary.gained,
                tone: "gain",
              },
              {
                label: "Permissions lost",
                value: result.summary.lost,
                tone: result.summary.lost ? "loss" : "neutral",
              },
              {
                label: "Retained via other sources",
                value: result.summary.retained,
                tone: "neutral",
              },
            ]}
          />
          <div className="iam-details-grid">
            <div className="iam-subpanel">
              <strong>Gained effective permissions</strong>
              <ul className="access-preview-users">
                {result.gained.length ? (
                  result.gained.map((g, idx) => (
                    <li key={idx}>
                      {g.label} · <small>{g.scope}</small>
                    </li>
                  ))
                ) : (
                  <li>None</li>
                )}
              </ul>
            </div>
            <div className="iam-subpanel">
              <strong>Lost effective permissions</strong>
              <ul className="access-preview-users">
                {result.lost.length ? (
                  result.lost.map((l, idx) => (
                    <li key={idx}>
                      {l.label} · <small>{l.scope}</small>
                    </li>
                  ))
                ) : (
                  <li>None</li>
                )}
              </ul>
            </div>
            <div className="iam-subpanel">
              <strong>Retained via alternative coverage</strong>
              <ul className="access-preview-users">
                {result.retained.length ? (
                  result.retained.map((r, idx) => (
                    <li key={idx}>
                      {r.label} ({r.scope}) ·{" "}
                      <small>via {r.via.join(", ")}</small>
                    </li>
                  ))
                ) : (
                  <li>None</li>
                )}
              </ul>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}

function Permissions({ sources }: { sources: AccessSource[] }) {
  const [search, setSearch] = useState("");
  const [module, setModule] = useState("");
  const [status, setStatus] = useState("effective");
  const [page, setPage] = useState(1);

  const { rows, modules } = useMemo(() => {
    const groups = new Map<
      string,
      {
        permission: InspectablePermission;
        scope: string;
        sources: AccessSource[];
        effective: boolean;
      }
    >();
    for (const source of sources) {
      for (const permission of source.permissions) {
        const scope = scopeLabel(source.scope);
        const normalized =
          source.scope?.type === "institution" && source.scope.targetCategories
            ? {
                ...source.scope,
                targetCategories: [...source.scope.targetCategories].sort(),
              }
            : source.scope;
        const key = JSON.stringify([permission.id, normalized ?? source.id]);
        const effective = source.effectivePermissionIds.includes(permission.id);
        const entry = groups.get(key);
        if (entry) {
          entry.sources.push(source);
          entry.effective ||= effective;
        } else
          groups.set(key, { permission, scope, sources: [source], effective });
      }
    }
    const allRows = [...groups.values()];
    const allModules = [
      ...new Set(allRows.map((item) => item.permission.module)),
    ].sort();
    return { rows: allRows, modules: allModules };
  }, [sources]);

  const filtered = useMemo(() => {
    const needle = search.toLocaleLowerCase().trim();
    return rows
      .filter(
        (entry) =>
          (!module || entry.permission.module === module) &&
          (status === "all" || entry.effective === (status === "effective")) &&
          (!needle ||
            [
              entry.permission.label,
              entry.scope,
              ...entry.sources.map((source) => source.profile),
            ].some((value) => value.toLocaleLowerCase().includes(needle))),
      )
      .sort(
        (a, b) =>
          a.permission.module.localeCompare(b.permission.module) ||
          a.permission.label.localeCompare(b.permission.label),
      );
  }, [rows, module, status, search]);

  const pageRows = filtered.slice((page - 1) * 25, page * 25);
  const groupedPageRows = useMemo(() => {
    const map = new Map<string, typeof pageRows>();
    for (const row of pageRows) {
      const list = map.get(row.permission.module);
      if (list) list.push(row);
      else map.set(row.permission.module, [row]);
    }
    return [...map];
  }, [pageRows]);

  return (
    <section
      className="iam-panel"
      aria-label="Permission and scope combinations"
    >
      <div className="iam-toolbar iam-toolbar-directory">
        <label className="iam-search">
          <Search size={15} strokeWidth={1.75} aria-hidden="true" />
          <span className="sr-only">
            Search permissions, profiles or scopes
          </span>
          <input
            type="search"
            placeholder="Search permissions, profiles, or scopes"
            maxLength={120}
            value={search}
            onChange={(event) => {
              setSearch(event.currentTarget.value);
              setPage(1);
            }}
          />
        </label>
        <div className="iam-toolbar-end">
          <SelectFilter
            label="Module"
            value={module}
            onChange={(value) => {
              setModule(value);
              setPage(1);
            }}
          >
            <option value="">All modules</option>
            {modules.map((item) => (
              <option key={item} value={item}>
                {moduleLabel(item)}
              </option>
            ))}
          </SelectFilter>
          <SelectFilter
            label="Permission status"
            value={status}
            onChange={(value) => {
              setStatus(value);
              setPage(1);
            }}
          >
            <option value="effective">Effective</option>
            <option value="inactive">Inactive</option>
            <option value="all">All statuses</option>
          </SelectFilter>
          {(search || module || status !== "effective") && (
            <Button
              type="button"
              onClick={() => {
                setSearch("");
                setModule("");
                setStatus("effective");
                setPage(1);
              }}
            >
              <RotateCcw size={13} aria-hidden="true" />
              <span>Reset</span>
            </Button>
          )}
        </div>
      </div>
      {pageRows.length ? (
        <ScrollTable label="Permissions by module and scope">
          <thead>
            <tr>
              <th scope="col">Permission</th>
              <th scope="col">Scope</th>
              <th scope="col">Status</th>
              <th scope="col">Access sources and validity</th>
            </tr>
          </thead>
          {groupedPageRows.map(([groupModule, moduleRows]) => (
            <tbody key={groupModule}>
              <tr className="iam-group-row">
                <th scope="rowgroup" colSpan={4}>
                  {moduleLabel(groupModule)}
                </th>
              </tr>
              {moduleRows.map((row, index) => (
                <tr key={row.permission.id + ":" + index}>
                  <th scope="row">{row.permission.label}</th>
                  <td>{row.scope}</td>
                  <td>
                    <AccessStatusPill
                      status={row.effective ? "Effective" : "Inactive"}
                    />
                  </td>
                  <td>
                    <details className="iam-source-disclosure">
                      <summary>
                        {row.sources.length}{" "}
                        {row.sources.length === 1 ? "source" : "sources"}
                      </summary>
                      <ul className="iam-inline-list">
                        {row.sources.map((source) => (
                          <li key={source.id}>
                            <strong>{source.profile}</strong>
                            <small>
                              {sourceLabels[source.type]} · {source.status}
                            </small>
                            {source.startsAt && (
                              <small>From {dateLabel(source.startsAt)}</small>
                            )}
                            {source.expiresAt && (
                              <small>Until {dateLabel(source.expiresAt)}</small>
                            )}
                          </li>
                        ))}
                      </ul>
                    </details>
                  </td>
                </tr>
              ))}
            </tbody>
          ))}
        </ScrollTable>
      ) : (
        <div className="iam-empty">
          <p>No permissions match these filters.</p>
        </div>
      )}
      <WorkspacePager
        count={filtered.length}
        page={page}
        pageSize={25}
        noun="permission and scope combinations"
        onPage={setPage}
      />
    </section>
  );
}

function AccountAccess({ id }: { id: string }) {
  const location = useLocation();
  const [params, setParams] = useSearchParams();
  const identity = useIdentity().data;
  const query = useIamWorkspace<AccessInspection>(
    "user-access/" + encodeURIComponent(id),
  );
  const data = query.data;
  const views = {
    summary: "Access Summary",
    graph: "Access Graph",
    matrix: "Effective Matrix",
    permissions: "Permissions",
    relationships: "Access Relationships",
    timeline: "Access Timeline",
    simulate: "Impact Simulator",
    ...(identity?.activityHistory ? { history: "Audit Logs" } : {}),
  };
  const active = params.get("view") ?? "summary";
  const view = Object.hasOwn(views, active) ? active : "summary";
  const returnTo =
    (location.state as { returnTo?: string } | null)?.returnTo ?? root;
  return (
    <div className="iam-page">
      <IamHeading
        title={data?.account.fullName ?? "User Access"}
        back={{ to: returnTo, label: "User Access" }}
        description={
          data
            ? [
                data.account.username,
                data.account.institutionalReference,
                categoryLabels[data.account.category],
              ].join(" · ")
            : undefined
        }
        actions={
          data && (
            <div className="bulk-actions">
              <Link className="button button-secondary" to={userHref(id)}>
                User Details
              </Link>
              <Link
                className="button button-secondary"
                to={"/iam/assignments?user=" + encodeURIComponent(id)}
              >
                Manage Access
              </Link>
            </div>
          )
        }
      />
      <QueryState
        pending={query.isPending}
        error={query.error}
        retry={() => void query.refetch()}
      >
        {data && (
          <>
            <div className="iam-account-state">
              <StatusBadge status={data.account.status} />
              {data.account.mustChangePassword && (
                <span>Initial password change required.</span>
              )}
              <span>Access is specific to this institutional account.</span>
              {data.superuser && <strong>Protected Superuser authority</strong>}
            </div>
            {data.account.status !== "active" && (
              <Feedback tone="warning">
                This account is currently {data.account.status}. Effective
                access is inactive until the account is reactivated.
              </Feedback>
            )}
            <nav
              className="iam-panel iam-view-nav"
              aria-label="User access views"
            >
              {Object.entries(views).map(([key, label]) => (
                <Link
                  key={key}
                  to={key === "summary" ? location.pathname : "?view=" + key}
                  aria-current={view === key ? "page" : undefined}
                  state={location.state}
                  onClick={
                    key === "summary"
                      ? (event) => {
                          if (
                            event.metaKey ||
                            event.ctrlKey ||
                            event.shiftKey ||
                            event.altKey
                          )
                            return;
                          event.preventDefault();
                          setParams({}, { state: location.state });
                        }
                      : undefined
                  }
                >
                  {key === "summary" && (
                    <LayoutGrid size={14} aria-hidden="true" />
                  )}
                  {key === "graph" && <GitFork size={14} aria-hidden="true" />}
                  {key === "matrix" && <Grid3x3 size={14} aria-hidden="true" />}
                  {key === "permissions" && (
                    <KeyRound size={14} aria-hidden="true" />
                  )}
                  {key === "relationships" && (
                    <Users size={14} aria-hidden="true" />
                  )}
                  {key === "timeline" && (
                    <History size={14} aria-hidden="true" />
                  )}
                  {key === "simulate" && <Play size={14} aria-hidden="true" />}
                  {key === "history" && (
                    <ScrollText size={14} aria-hidden="true" />
                  )}
                  <span>{label}</span>
                </Link>
              ))}
            </nav>
            {view === "summary" && <AccessSummary data={data} />}
            {view === "graph" && <InteractiveAccessGraphPanel id={id} />}
            {view === "matrix" && <EffectiveMatrixPanel id={id} />}
            {view === "permissions" && (
              <Permissions key={id} sources={data.sources} />
            )}
            {view === "timeline" && <AccessTimelinePanel id={id} />}
            {view === "simulate" && (
              <AccessSimulatorPanel id={id} data={data} />
            )}
            <Suspense fallback={<Loading />}>
              {view === "relationships" && (
                <RelationshipTree key={id} data={data} />
              )}
              {view === "history" && <AccountHistory target={id} />}
            </Suspense>
          </>
        )}
      </QueryState>
    </div>
  );
}

export default function UserAccess({ id }: { id?: string }) {
  return id ? <AccountAccess id={id} /> : <AccessDirectory />;
}
