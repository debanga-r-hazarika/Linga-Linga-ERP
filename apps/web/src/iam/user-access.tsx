import type {
  AccessInspection,
  AccessRecipient,
  AccessSource,
  AccessSourceType,
  IamPage,
  InspectablePermission,
} from "@great/shared";
import { lazy, Suspense, useState } from "react";
import { Link, useLocation, useSearchParams } from "react-router";
import { Loading } from "../components/ui";
import { useIdentity } from "../auth";
import { dateLabel, moduleLabel, scopeLabel } from "./access/api";
import { categoryLabels, statusLabels, userHref } from "./api";
import { StatusBadge } from "./components";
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

function AccessDirectory() {
  const { params, request, update } = useWorkspaceFilters(filters);
  const location = useLocation();
  const [profileSearch, setProfileSearch] = useState("");
  const mode = params.get("mode") === "receiving" ? "receiving" : "account";
  const reverse = request.has("profile") || request.has("permission");
  const query = useIamWorkspace<IamPage<AccessRecipient>>(
    "user-access?" + request,
    mode === "account" || reverse,
  );
  const options = useIamWorkspace<FilterOptions>(
    "user-access/filters?search=" + encodeURIComponent(profileSearch),
    mode === "receiving",
  );
  const profile = params.get("profile") ?? "";
  const permission = params.get("permission") ?? "";
  const effectiveOnPage =
    query.data?.items.filter((item) => item.superuser || item.grants?.length)
      .length ?? 0;

  return (
    <div className="iam-page">
      <IamHeading
        title="User Access"
        description="Trace an account’s access or find recipients of a profile or permission."
      />
      <section className="iam-panel" aria-label="Account search">
        <nav className="iam-view-nav" aria-label="Inspection mode">
          {(["account", "receiving"] as const).map((item) => (
            <button
              key={item}
              aria-current={mode === item ? "page" : undefined}
              onClick={() =>
                update({
                  mode: item === "account" ? "" : item,
                  profile: "",
                  permission: "",
                })
              }
            >
              {item === "account" ? "By account" : "By profile or permission"}
            </button>
          ))}
        </nav>
        <div className="iam-toolbar iam-workspace-filters">
          <SearchBox
            label="Name, username or institutional ID"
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
                onChange={(permission) => update({ permission, profile: "" })}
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
              <p className="iam-result-note">
                {effectiveOnPage} accounts on this page have verified matching
                access. Matches include configured sources that are currently
                inactive.
              </p>
            )}
            {query.data?.items.length ? (
              <ScrollTable label="Accounts">
                <thead>
                  <tr>
                    <th scope="col">Account</th>
                    <th scope="col">Institutional ID</th>
                    <th scope="col">Category</th>
                    <th scope="col">Status</th>
                    {reverse && <th scope="col">Current matching sources</th>}
                  </tr>
                </thead>
                <tbody>
                  {query.data.items.map((account) => (
                    <tr key={account.accountId}>
                      <th scope="row">
                        <Link
                          className="iam-quiet-link"
                          to={
                            root + "/" + encodeURIComponent(account.accountId)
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
                            !account.superuser && <span>Inactive</span>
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
        <span
          className={
            "iam-status " +
            (source.status === "Effective"
              ? "iam-status-active"
              : source.status === "Scheduled"
                ? "iam-status-suspended"
                : source.status === "Revoked" || source.status === "Expired"
                  ? "iam-status-deactivated"
                  : "")
          }
        >
          <span aria-hidden="true" />
          {source.status}
        </span>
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
  const unique = new Set(
    effective.flatMap((source) => source.effectivePermissionIds),
  );
  const scopes = new Set(effective.map((source) => scopeLabel(source.scope)));
  return (
    <>
      <section className="iam-panel iam-section">
        <h2>Visible effective access</h2>
        <dl className="iam-metrics">
          <div>
            <dt>Unique permissions</dt>
            <dd>{unique.size}</dd>
          </div>
          <div>
            <dt>Effective sources</dt>
            <dd>{effective.length}</dd>
          </div>
          <div>
            <dt>Temporary sources</dt>
            <dd>
              {effective.filter((item) => item.type === "temporary").length}
            </dd>
          </div>
          <div>
            <dt>Distinct scopes</dt>
            <dd>{scopes.size}</dd>
          </div>
        </dl>
        {!!scopes.size && <p>Scopes · {[...scopes].join(" / ")}</p>}
      </section>
      <section className="iam-panel" aria-labelledby="source-inventory">
        <div className="iam-section iam-panel-heading">
          <h2 id="source-inventory">Access sources</h2>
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
            Showing current and recent access sources. Use Activity History for
            earlier changes.
          </p>
        )}
      </section>
    </>
  );
}

function Permissions({ sources }: { sources: AccessSource[] }) {
  const [search, setSearch] = useState("");
  const [module, setModule] = useState("");
  const [status, setStatus] = useState("effective");
  const [page, setPage] = useState(1);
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
  const rows = [...groups.values()];
  const modules = [
    ...new Set(rows.map((item) => item.permission.module)),
  ].sort();
  const filtered = rows
    .filter(
      (entry) =>
        (!module || entry.permission.module === module) &&
        (status === "all" || entry.effective === (status === "effective")) &&
        [
          entry.permission.label,
          entry.scope,
          ...entry.sources.map((source) => source.profile),
        ].some((value) =>
          value.toLocaleLowerCase().includes(search.toLocaleLowerCase().trim()),
        ),
    )
    .sort(
      (a, b) =>
        a.permission.module.localeCompare(b.permission.module) ||
        a.permission.label.localeCompare(b.permission.label),
    );
  const pageRows = filtered.slice((page - 1) * 25, page * 25);
  return (
    <section
      className="iam-panel"
      aria-label="Permission and scope combinations"
    >
      <div className="iam-toolbar iam-workspace-filters">
        <SearchBox
          label="Search permissions, profiles or scopes"
          value={search}
          onChange={(value) => {
            setSearch(value);
            setPage(1);
          }}
        />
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
          {[...new Set(pageRows.map((row) => row.permission.module))].map(
            (module) => (
              <tbody key={module}>
                <tr className="iam-group-row">
                  <th scope="rowgroup" colSpan={4}>
                    {moduleLabel(module)}
                  </th>
                </tr>
                {pageRows
                  .filter((row) => row.permission.module === module)
                  .map((row, index) => (
                    <tr key={index}>
                      <th scope="row">{row.permission.label}</th>
                      <td>{row.scope}</td>
                      <td>
                        <span
                          className={
                            "iam-status " +
                            (row.effective ? "iam-status-active" : "")
                          }
                        >
                          <span aria-hidden="true" />
                          {row.effective ? "Effective" : "Inactive"}
                        </span>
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
                                  <small>
                                    From {dateLabel(source.startsAt)}
                                  </small>
                                )}
                                {source.expiresAt && (
                                  <small>
                                    Until {dateLabel(source.expiresAt)}
                                  </small>
                                )}
                              </li>
                            ))}
                          </ul>
                        </details>
                      </td>
                    </tr>
                  ))}
              </tbody>
            ),
          )}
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
    permissions: "Permissions",
    relationships: "Access Relationships",
    ...(identity?.activityHistory ? { history: "Account History" } : {}),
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
            <Link className="button button-secondary" to={userHref(id)}>
              User Details
            </Link>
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
                  {label}
                </Link>
              ))}
            </nav>
            {view === "summary" && <AccessSummary data={data} />}
            {view === "permissions" && (
              <Permissions key={id} sources={data.sources} />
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
