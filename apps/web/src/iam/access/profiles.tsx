import { useQueryClient } from "@tanstack/react-query";
import {
  Download,
  Eye,
  GitCompare,
  KeyRound,
  Layers3,
  Plus,
  Search,
  ShieldCheck,
} from "lucide-react";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
} from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router";
import type { IdentityCategory, ProfileComparison } from "@great/shared";
import {
  Badge,
  Button,
  Dialog,
  Feedback,
  Field,
  Loading,
} from "../../components/ui";
import { useMediaQuery } from "../../lib/use-media-query";
import { categoryLabels, userError, userHref } from "../api";
import { ChartCard, DiffMetricStrip, HorizontalBarList } from "../charts";
import {
  accessRequest,
  dateLabel,
  type Baseline,
  type Directory,
  type Impact,
  moduleLabel,
  type Permission,
  type ProfileDetail,
  type ProfileDraft,
  type ProfileRow,
  profilesRoot,
  refreshAccess,
  useAccessQuery,
} from "./api";
import {
  AccessHeading,
  AccessLoad,
  ImpactDetails,
  PageControl,
  PermissionPicker,
} from "./components";

const categoryKeys = Object.keys(categoryLabels) as IdentityCategory[];
const categoryText = (items: readonly IdentityCategory[]) =>
  items.map((category) => categoryLabels[category]).join(", ");
const profileType = (profile: ProfileRow) =>
  profile.kind === "baseline"
    ? "Birthright / Default"
    : profile.policy === "protected"
      ? "Ultra-privileged"
      : profile.kind === "standard"
        ? "System-managed"
        : "Institution profile";

function ProfileTypeBadges({ profile }: { profile: ProfileRow }) {
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {profile.kind === "baseline" ? (
        <Badge variant="info">Birthright / Default</Badge>
      ) : profile.kind === "standard" ? (
        <Badge variant="neutral">System-managed</Badge>
      ) : (
        <Badge variant="status">Institution</Badge>
      )}
      {profile.policy === "protected" && (
        <Badge variant="warning">Ultra-privileged</Badge>
      )}
    </div>
  );
}

function editDestination(
  profile: ProfileRow,
  canManage: boolean,
  editableDefaults: readonly IdentityCategory[],
  canManageStandard = false,
) {
  const category = profile.categories[0];
  if (
    profile.kind === "baseline" &&
    category &&
    editableDefaults.includes(category)
  )
    return {
      to: profilesRoot + "/defaults?category=" + category,
      label: "Edit Default Access",
    };
  if (
    (profile.kind === "custom" &&
      profile.policy !== "protected" &&
      canManage) ||
    (profile.kind === "standard" && canManageStandard)
  )
    return { to: profilesRoot + "/" + profile.id + "/edit", label: "Edit" };
}

export default function ProfilesDirectory() {
  const isMobile = useMediaQuery("(max-width: 1023px)");
  const [params, setParams] = useSearchParams();
  const query = useAccessQuery<Directory>("/profiles?" + params);
  const search = params.get("search") ?? "";
  const [term, setTerm] = useState(search);
  useEffect(() => {
    if (term === search) return;
    const timer = setTimeout(
      () =>
        setParams(
          (current) => {
            const next = new URLSearchParams(current);
            if (term.trim()) next.set("search", term.trim());
            else next.delete("search");
            next.delete("page");
            return next;
          },
          { replace: true },
        ),
      140,
    );
    return () => clearTimeout(timer);
  }, [search, term, setParams]);
  const data = query.data;
  const [compareOpen, setCompareOpen] = useState(false);
  const [compareLeft, setCompareLeft] = useState("");
  const [compareRight, setCompareRight] = useState("");
  const comparison = useAccessQuery<ProfileComparison>(
    "/profiles/compare?left=" +
      encodeURIComponent(compareLeft) +
      "&right=" +
      encodeURIComponent(compareRight),
    compareOpen &&
      Boolean(compareLeft && compareRight && compareLeft !== compareRight),
  );
  const categoryFilter = params.get("category") ?? "";
  const privilegeFilter = params.get("privilege") ?? "";
  const visibleProfiles = useMemo(() => {
    if (!data?.profiles) return [];
    return data.profiles.filter((profile) => {
      if (
        categoryFilter &&
        !profile.categories.includes(categoryFilter as IdentityCategory)
      ) {
        return false;
      }
      if (privilegeFilter === "protected" && profile.policy !== "protected") {
        return false;
      }
      if (privilegeFilter === "analyst" && profile.policy !== "analyst") {
        return false;
      }
      if (privilegeFilter === "manager" && profile.policy !== "manager") {
        return false;
      }
      return true;
    });
  }, [data?.profiles, categoryFilter, privilegeFilter]);
  function update(field: string, value: string) {
    setParams((current) => {
      const next = new URLSearchParams(current);
      if (value) next.set(field, value);
      else next.delete(field);
      if (field !== "page") next.delete("page");
      return next;
    });
  }

  return (
    <div className="iam-page">
      <AccessHeading
        title="Access Profiles"
        description="Set up reusable permissions and review the users who receive them."
        actions={
          <>
            <Link
              className="button button-secondary"
              to={profilesRoot + "/entitlements"}
            >
              <KeyRound size={15} strokeWidth={1.65} aria-hidden="true" />
              <span>View entitlements</span>
            </Link>
            <Button onClick={() => setCompareOpen((current) => !current)}>
              <GitCompare size={15} strokeWidth={1.65} aria-hidden="true" />
              <span>
                {compareOpen ? "Hide comparison" : "Compare profiles"}
              </span>
            </Button>
            {data?.canViewDefaults && (
              <Link
                className="button button-secondary"
                to={profilesRoot + "/defaults"}
              >
                <ShieldCheck size={15} strokeWidth={1.65} aria-hidden="true" />
                <span>Default Access</span>
              </Link>
            )}
            {data?.canManage && (
              <Link
                className="button button-primary"
                to={profilesRoot + "/new"}
              >
                <Plus size={15} strokeWidth={1.75} aria-hidden="true" />
                <span>Create Access Profile</span>
              </Link>
            )}
          </>
        }
      />
      {data && (
        <div className="iam-split-grid iam-section">
          <ChartCard
            title="Profile portfolio distribution"
            subtitle="Configured profiles in your scope"
          >
            <DiffMetricStrip
              items={[
                {
                  label: "Total profiles",
                  value: data.profiles.length,
                  tone: "neutral",
                },
                {
                  label: "Institution",
                  value: data.profiles.filter((p) => p.kind === "custom")
                    .length,
                  tone: "gain",
                },
                {
                  label: "System-managed",
                  value: data.profiles.filter((p) => p.kind === "standard")
                    .length,
                  tone: "neutral",
                },
                {
                  label: "Protected",
                  value: data.profiles.filter((p) => p.policy === "protected")
                    .length,
                  tone: "warn",
                },
              ]}
            />
          </ChartCard>
          <ChartCard
            title="Top assigned profiles"
            subtitle="Current assignment population by profile"
          >
            <HorizontalBarList
              items={[...data.profiles]
                .filter((p) => p.kind !== "baseline" && p.assignedCount > 0)
                .sort((a, b) => b.assignedCount - a.assignedCount)
                .slice(0, 5)
                .map((p) => ({
                  id: p.id,
                  label: p.name,
                  sublabel: `${p.permissionCount} permissions`,
                  value: p.assignedCount,
                }))}
              emptyLabel="No assigned custom or system profiles yet."
            />
          </ChartCard>
        </div>
      )}
      {compareOpen && data && (
        <section
          className="iam-panel iam-section"
          aria-label="Compare two access profiles"
        >
          <h2>Compare two access profiles</h2>
          <div className="iam-details-grid">
            <label className="field">
              Left profile
              <select
                value={compareLeft}
                onChange={(event) => setCompareLeft(event.target.value)}
              >
                <option value="">Select first profile</option>
                {data.profiles.map((profile) => (
                  <option key={profile.id} value={profile.id}>
                    {profile.name}
                  </option>
                ))}
              </select>
            </label>
            <label className="field">
              Right profile
              <select
                value={compareRight}
                onChange={(event) => setCompareRight(event.target.value)}
              >
                <option value="">Select second profile</option>
                {data.profiles
                  .filter((profile) => profile.id !== compareLeft)
                  .map((profile) => (
                    <option key={profile.id} value={profile.id}>
                      {profile.name}
                    </option>
                  ))}
              </select>
            </label>
          </div>
          {compareLeft && compareRight && (
            <AccessLoad
              pending={comparison.isPending}
              error={comparison.error}
              retry={() => void comparison.refetch()}
            >
              {comparison.data && (
                <div className="access-stack">
                  <DiffMetricStrip
                    items={[
                      {
                        label: "Shared permissions",
                        value: comparison.data.sharedPermissions.length,
                        tone: "neutral",
                      },
                      {
                        label: comparison.data.left.name + " only",
                        value: comparison.data.leftOnlyPermissions.length,
                        tone: "gain",
                      },
                      {
                        label: comparison.data.right.name + " only",
                        value: comparison.data.rightOnlyPermissions.length,
                        tone: "warn",
                      },
                    ]}
                  />
                  <div className="iam-details-grid">
                    <div className="iam-subpanel">
                      <strong>Only in {comparison.data.left.name}</strong>
                      <ul className="access-preview-users">
                        {comparison.data.leftOnlyPermissions.length ? (
                          comparison.data.leftOnlyPermissions.map((p) => (
                            <li key={p.id}>
                              {moduleLabel(p.module)} · {p.label}
                            </li>
                          ))
                        ) : (
                          <li>None</li>
                        )}
                      </ul>
                    </div>
                    <div className="iam-subpanel">
                      <strong>Only in {comparison.data.right.name}</strong>
                      <ul className="access-preview-users">
                        {comparison.data.rightOnlyPermissions.length ? (
                          comparison.data.rightOnlyPermissions.map((p) => (
                            <li key={p.id}>
                              {moduleLabel(p.module)} · {p.label}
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
            </AccessLoad>
          )}
        </section>
      )}
      <section className="iam-panel" aria-label="Access profile directory">
        <div className="iam-toolbar">
          <label className="iam-search">
            <Search size={15} strokeWidth={1.75} aria-hidden="true" />
            <span className="sr-only">Search access profiles</span>
            <input
              type="search"
              maxLength={120}
              placeholder="Search access profiles"
              value={term}
              onChange={(event) => setTerm(event.target.value)}
            />
          </label>
          <label className="iam-select">
            <span className="sr-only">Profile type</span>
            <select
              aria-label="Profile type"
              value={params.get("kind") ?? ""}
              onChange={(event) => update("kind", event.target.value)}
            >
              <option value="">All profile types</option>
              <option value="system">System-managed</option>
              <option value="custom">Institution profiles</option>
              <option value="baseline">Default Access</option>
            </select>
          </label>
          <label className="iam-select">
            <span className="sr-only">Profile status</span>
            <select
              aria-label="Profile status"
              value={params.get("status") ?? ""}
              onChange={(event) => update("status", event.target.value)}
            >
              <option value="">All statuses</option>
              <option value="active">Available</option>
              <option value="disabled">Disabled</option>
            </select>
          </label>
          <label className="iam-select">
            <span className="sr-only">Eligible category</span>
            <select
              aria-label="Eligible category"
              value={categoryFilter}
              onChange={(event) => update("category", event.target.value)}
            >
              <option value="">All categories</option>
              {categoryKeys.map((category) => (
                <option key={category} value={category}>
                  {categoryLabels[category]}
                </option>
              ))}
            </select>
          </label>
          <label className="iam-select">
            <span className="sr-only">Privilege classification</span>
            <select
              aria-label="Privilege classification"
              value={privilegeFilter}
              onChange={(event) => update("privilege", event.target.value)}
            >
              <option value="">All privilege levels</option>
              <option value="protected">
                Ultra-privileged (Superuser only)
              </option>
              <option value="manager">Manager &amp; Superuser</option>
              <option value="analyst">Manager &amp; Analyst assignable</option>
            </select>
          </label>
          {Boolean(
            search ||
            params.get("kind") ||
            params.get("status") ||
            categoryFilter ||
            privilegeFilter,
          ) && (
            <button
              type="button"
              className="iam-quiet-link"
              onClick={() => {
                setTerm("");
                setParams({});
              }}
            >
              Reset filters
            </button>
          )}
        </div>
        <AccessLoad
          pending={query.isPending}
          error={query.error}
          retry={() => void query.refetch()}
        >
          {data &&
            (visibleProfiles.length ? (
              <>
                {!isMobile ? (
                  <div
                    className="access-table-wrap"
                    role="region"
                    aria-label="Profile results"
                    tabIndex={0}
                  >
                    <table className="access-table">
                      <caption className="sr-only">Access profiles</caption>
                      <thead>
                        <tr>
                          <th scope="col">Profile</th>
                          <th scope="col">Type</th>
                          <th scope="col">Eligible categories</th>
                          <th scope="col">Permissions</th>
                          <th scope="col">Assigned users</th>
                          <th scope="col">Availability</th>
                          <th scope="col">Actions</th>
                        </tr>
                      </thead>
                      <tbody>
                        {visibleProfiles.map((profile) => (
                          <tr key={profile.id}>
                            <th scope="row">
                              <Link
                                to={profilesRoot + "/" + profile.id}
                                className="iam-record"
                              >
                                <Layers3
                                  size={15}
                                  strokeWidth={1.65}
                                  aria-hidden="true"
                                />
                                <span>{profile.name}</span>
                              </Link>
                              <small>
                                {profile.description || "No description"}
                              </small>
                            </th>
                            <td>
                              <ProfileTypeBadges profile={profile} />
                            </td>
                            <td>{categoryText(profile.categories)}</td>
                            <td>{profile.permissionCount}</td>
                            <td>
                              {profile.kind === "baseline"
                                ? "Automatic"
                                : profile.assignedCount}
                            </td>
                            <td>
                              <span
                                className={
                                  "iam-status " +
                                  (profile.disabled ? "" : "iam-status-active")
                                }
                              >
                                <span aria-hidden="true" />
                                {profile.disabled ? "Disabled" : "Available"}
                              </span>
                            </td>
                            <td>
                              <Link
                                to={profilesRoot + "/" + profile.id}
                                className="icon-button icon-button-quiet"
                                aria-label={"View details for " + profile.name}
                                title="View profile details"
                              >
                                <Eye
                                  size={16}
                                  strokeWidth={1.75}
                                  aria-hidden="true"
                                />
                              </Link>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ) : (
                  <ul className="iam-mobile-list" aria-label="Access profiles">
                    {visibleProfiles.map((profile) => (
                      <li key={profile.id} className="access-mobile-card">
                        <div className="access-mobile-card-head">
                          <div className="min-w-0">
                            <Link
                              to={profilesRoot + "/" + profile.id}
                              className="iam-record"
                            >
                              <Layers3
                                size={15}
                                strokeWidth={1.65}
                                aria-hidden="true"
                              />
                              <span>{profile.name}</span>
                            </Link>
                            <p className="mt-1">
                              {profile.description || "No description"}
                            </p>
                            <div className="mt-1.5">
                              <ProfileTypeBadges profile={profile} />
                            </div>
                          </div>
                          <span
                            className={
                              "iam-status shrink-0 " +
                              (profile.disabled ? "" : "iam-status-active")
                            }
                          >
                            <span aria-hidden="true" />
                            {profile.disabled ? "Disabled" : "Available"}
                          </span>
                        </div>
                        <div className="access-mobile-card-meta">
                          <span>{categoryText(profile.categories)}</span>
                          <span>{profile.permissionCount} permissions</span>
                          <span>
                            {profile.kind === "baseline"
                              ? "Automatic"
                              : `${profile.assignedCount} assigned`}
                          </span>
                          <Link
                            to={profilesRoot + "/" + profile.id}
                            className="icon-button icon-button-quiet ml-auto"
                            aria-label={"View details for " + profile.name}
                            title="View profile details"
                          >
                            <Eye
                              size={16}
                              strokeWidth={1.75}
                              aria-hidden="true"
                            />
                          </Link>
                        </div>
                      </li>
                    ))}
                  </ul>
                )}
                <PageControl
                  page={data.page}
                  pageSize={data.pageSize}
                  count={data.count}
                  onChange={(page) => update("page", String(page))}
                />
              </>
            ) : (
              <div className="iam-empty">
                <h2>No matching access profiles</h2>
                <p>Try another name or clear the filters.</p>
                <Button
                  onClick={() => {
                    setTerm("");
                    setParams({});
                  }}
                >
                  Clear filters
                </Button>
              </div>
            ))}
        </AccessLoad>
      </section>
    </div>
  );
}

export function ProfileDetails() {
  const id = useParams().id ?? "";
  if (id === "entitlements") return <EntitlementsPage />;
  return <ProfileDetailsView id={id} />;
}

function ProfileDetailsView({ id }: { id: string }) {
  const [page, setPage] = useState(1);
  const [affectedSearch, setAffectedSearch] = useState("");
  const [affectedCategory, setAffectedCategory] = useState("");
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState("");
  const query = useAccessQuery<ProfileDetail>(
    "/profiles/" + encodeURIComponent(id) + "?page=" + page,
  );
  const affectedParams = new URLSearchParams({
    page: String(page),
    ...(affectedSearch.trim() ? { search: affectedSearch.trim() } : {}),
    ...(affectedCategory ? { category: affectedCategory } : {}),
  });
  const affectedQuery = useAccessQuery<{
    items: {
      accountId: string;
      fullName: string;
      username: string;
      reference: string;
      category: IdentityCategory;
      scopeType: string;
      resourceId: string | null;
      startsAt: string;
      expiresAt: string | null;
    }[];
    count: number;
    page: number;
    pageSize: number;
  }>(
    "/profiles/" + encodeURIComponent(id) + "/affected?" + affectedParams,
    Boolean(query.data && query.data.kind !== "baseline"),
  );
  async function exportAffected() {
    setExporting(true);
    setExportError("");
    try {
      const response = await fetch(
        "/api/iam/access/profiles/" + encodeURIComponent(id) + "/export",
        { method: "POST", credentials: "include" },
      );
      if (!response.ok)
        throw new Error("Unable to export affected identities.");
      const blob = await response.blob();
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = `iam-profile-${id}.xlsx`;
      link.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (err) {
      setExportError(userError(err));
    } finally {
      setExporting(false);
    }
  }
  const item = query.data;
  const edit =
    item &&
    editDestination(
      item,
      item.canManage,
      item.editableDefaultCategories,
      item.kind === "standard" && item.canManage,
    );
  const modules = new Map<string, ProfileDetail["permissions"]>();
  for (const permission of item?.permissions ?? []) {
    const group = modules.get(permission.module) ?? [];
    group.push(permission);
    modules.set(permission.module, group);
  }
  return (
    <div className="iam-page">
      <AccessHeading
        title={item?.name ?? "Access Profile"}
        description={item?.description}
        back={{ to: profilesRoot, label: "Access Profiles" }}
        actions={
          <>
            {item && item.kind !== "baseline" && (
              <Button
                disabled={exporting}
                onClick={() => void exportAffected()}
              >
                <Download size={15} strokeWidth={1.65} aria-hidden="true" />
                <span>
                  {exporting ? "Preparing Excel…" : "Export assignees Excel"}
                </span>
              </Button>
            )}
            {edit && (
              <Link className="button button-primary" to={edit.to}>
                {edit.label === "Edit" ? "Edit Access Profile" : edit.label}
              </Link>
            )}
          </>
        }
      />
      {exportError && <Feedback>{exportError}</Feedback>}
      <AccessLoad pending={query.isPending} error={query.error}>
        {item && (
          <div className="iam-details-grid">
            <section className="iam-panel iam-section">
              <h2>Permissions</h2>
              {[...modules].map(([module, items]) => (
                <details open className="access-permission-group" key={module}>
                  <summary>
                    <strong>{moduleLabel(module)}</strong>
                    <span>{items.length} permissions</span>
                  </summary>
                  <ul className="access-preview-users">
                    {items.map((permission) => (
                      <li key={permission.id}>{permission.label}</li>
                    ))}
                  </ul>
                </details>
              ))}
            </section>
            <section className="iam-panel iam-section">
              <h2>Profile details</h2>
              <dl className="iam-data-list">
                <div>
                  <dt>Profile type</dt>
                  <dd>{profileType(item)}</dd>
                </div>
                <div>
                  <dt>Availability</dt>
                  <dd>
                    <span
                      className={
                        "iam-status " +
                        (item.disabled ? "" : "iam-status-active")
                      }
                    >
                      <span aria-hidden="true" />
                      {item.disabled ? "Disabled" : "Available"}
                    </span>
                  </dd>
                </div>
                <div>
                  <dt>Eligible categories</dt>
                  <dd>{categoryText(item.categories)}</dd>
                </div>
                <div>
                  <dt>Assignment access</dt>
                  <dd>
                    {item.policy === "protected"
                      ? "Superuser only"
                      : item.kind === "baseline"
                        ? "Automatic"
                        : item.policy === "analyst"
                          ? "Authorized Managers and Analysts"
                          : "Authorized Managers and Superusers"}
                  </dd>
                </div>
              </dl>
            </section>
            {item.kind !== "baseline" && (
              <section className="iam-panel iam-section iam-activity">
                <div className="iam-panel-heading">
                  <h2>Assigned users</h2>
                  <span className="iam-muted">
                    {(
                      affectedQuery.data?.count ?? item.assignedCount
                    ).toLocaleString()}{" "}
                    matching
                  </span>
                </div>
                <div className="iam-details-grid">
                  <label className="field">
                    Search assignees
                    <input
                      type="search"
                      placeholder="Name or institutional ID"
                      value={affectedSearch}
                      onChange={(event) => {
                        setAffectedSearch(event.target.value);
                        setPage(1);
                      }}
                    />
                  </label>
                  <label className="field">
                    Filter category
                    <select
                      value={affectedCategory}
                      onChange={(event) => {
                        setAffectedCategory(event.target.value);
                        setPage(1);
                      }}
                    >
                      <option value="">All authorized categories</option>
                      {categoryKeys.map((cat) => (
                        <option key={cat} value={cat}>
                          {categoryLabels[cat]}
                        </option>
                      ))}
                    </select>
                  </label>
                </div>
                {(affectedQuery.data?.items ?? item.users).length ? (
                  <ul className="access-rows">
                    {affectedQuery.data
                      ? affectedQuery.data.items.map((person) => (
                          <li key={person.accountId + person.startsAt}>
                            <Link
                              className="iam-quiet-link"
                              to={userHref(person.accountId)}
                            >
                              {person.fullName}
                            </Link>
                            <span>
                              {person.reference} ·{" "}
                              {categoryLabels[person.category]} ·{" "}
                              {person.scopeType}
                            </span>
                          </li>
                        ))
                      : item.users.map((person) => (
                          <li key={person.accountId}>
                            <Link
                              className="iam-quiet-link"
                              to={userHref(person.accountId)}
                            >
                              {person.name}
                            </Link>
                            <span>
                              {person.reference} ·{" "}
                              {categoryLabels[person.category]}
                            </span>
                          </li>
                        ))}
                  </ul>
                ) : (
                  <p>No assignments match your filters in your scope.</p>
                )}
                {((affectedQuery.data?.count ?? item.assignedCount) >
                  (affectedQuery.data?.pageSize ?? item.pageSize) ||
                  page > 1) && (
                  <PageControl
                    page={page}
                    pageSize={affectedQuery.data?.pageSize ?? item.pageSize}
                    count={affectedQuery.data?.count ?? item.assignedCount}
                    onChange={setPage}
                  />
                )}
              </section>
            )}
            <section className="iam-panel iam-section iam-activity">
              <h2>Recent activity</h2>
              {item.history.length ? (
                <ul className="access-rows">
                  {item.history.map((row, index) => (
                    <li key={row.time + index}>
                      <strong>{row.action}</strong>
                      <time dateTime={row.time}>{dateLabel(row.time)}</time>
                    </li>
                  ))}
                </ul>
              ) : (
                <p>No activity in your scope.</p>
              )}
            </section>
          </div>
        )}
      </AccessLoad>
    </div>
  );
}

const emptyProfileDraft = (): ProfileDraft => ({
  name: "",
  description: "",
  categories: [],
  permissions: [],
  analystAssignable: false,
  disabled: false,
});

function ProfileForm({
  item,
  permissions,
  managed,
  existingProfiles = [],
  totalProfiles = 0,
}: {
  item?: ProfileDetail;
  permissions: Permission[];
  managed: IdentityCategory[];
  existingProfiles?: ProfileRow[];
  totalProfiles?: number;
}) {
  const [mode, setMode] = useState<"scratch" | "existing">("scratch");
  const [sourceId, setSourceId] = useState("");
  const [sourceSearch, setSourceSearch] = useState("");
  const [templateNotice, setTemplateNotice] = useState("");
  const appliedSourceRef = useRef<string>("");
  const [draft, setDraft] = useState<ProfileDraft>(() =>
    item
      ? {
          name: item.name,
          description: item.description,
          categories: item.categories,
          permissions: item.permissions.map(({ id }) => id),
          analystAssignable: item.policy === "analyst",
          disabled: item.disabled,
        }
      : emptyProfileDraft(),
  );
  const needsSourceSearch =
    !item && mode === "existing" && totalProfiles > existingProfiles.length;
  const filteredProfiles = useAccessQuery<Directory>(
    "/profiles?kind=custom&search=" + encodeURIComponent(sourceSearch.trim()),
    needsSourceSearch && sourceSearch.trim().length > 0,
  );
  const sourceOptions = (
    needsSourceSearch && sourceSearch.trim().length > 0
      ? (filteredProfiles.data?.profiles ?? [])
      : existingProfiles
  ).filter(
    (profile) => profile.kind === "custom" && profile.policy !== "protected",
  );
  const sourceQuery = useAccessQuery<ProfileDetail>(
    "/profiles/" + encodeURIComponent(sourceId),
    !item && mode === "existing" && Boolean(sourceId),
  );
  useEffect(() => {
    if (item || mode !== "existing" || !sourceId || !sourceQuery.data) return;
    if (sourceQuery.data.id !== sourceId) return;
    if (appliedSourceRef.current === sourceId) return;
    appliedSourceRef.current = sourceId;
    const source = sourceQuery.data;
    const nextCategories = source.categories.filter((category) =>
      managed.includes(category),
    );
    const permissionById = new Map(
      permissions.map((permission) => [permission.id, permission]),
    );
    const nextAutoIds = new Set(
      permissions
        .filter(
          (permission) =>
            nextCategories.length > 0 &&
            nextCategories.every((category) =>
              permission.defaultCategories.includes(category),
            ),
        )
        .map((permission) => permission.id),
    );
    let scopeIntersection: Set<string> | null = null;
    const nextPermissions: string[] = [];
    for (const entry of source.permissions) {
      const permission = permissionById.get(entry.id);
      if (
        !permission ||
        !permission.configurable ||
        nextAutoIds.has(permission.id) ||
        !nextCategories.length ||
        !nextCategories.every((category) =>
          permission.eligibleCategories.includes(category),
        )
      ) {
        continue;
      }
      if (scopeIntersection === null) {
        scopeIntersection = new Set(permission.scopeTypes);
        nextPermissions.push(permission.id);
      } else if (
        permission.scopeTypes.some((type) => scopeIntersection!.has(type))
      ) {
        for (const type of scopeIntersection) {
          if (!permission.scopeTypes.includes(type)) {
            scopeIntersection.delete(type);
          }
        }
        nextPermissions.push(permission.id);
      }
    }
    const omittedCount = source.permissions.length - nextPermissions.length;
    const omittedCategories = source.categories.length - nextCategories.length;
    setDraft({
      name: (source.name + " (Copy)").slice(0, 100),
      description: source.description ?? "",
      categories: nextCategories,
      permissions: nextPermissions,
      analystAssignable: source.policy === "analyst",
      disabled: false,
    });
    setMessage("");
    setTemplateNotice(
      omittedCount > 0 || omittedCategories > 0
        ? `Pre-filled from "${source.name}". ${omittedCount > 0 ? `${omittedCount} system-reserved, Default Access, or ineligible permission(s)` : ""}${omittedCount > 0 && omittedCategories > 0 ? " and " : ""}${omittedCategories > 0 ? `${omittedCategories} unmanaged category(ies)` : ""} were omitted.`
        : `Pre-filled from "${source.name}". Review and customize the details below before creating.`,
    );
  }, [item, mode, sourceId, sourceQuery.data, managed, permissions]);
  const [impact, setImpact] = useState<Impact>();
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [showDefaults, setShowDefaults] = useState(true);
  const client = useQueryClient();
  const navigate = useNavigate();
  const labels = useMemo(
    () => new Map(permissions.map((entry) => [entry.id, entry.label])),
    [permissions],
  );
  const { automatic, automaticIds } = useMemo(() => {
    const auto = permissions.filter(
      (permission) =>
        draft.categories.length > 0 &&
        draft.categories.every((category) =>
          permission.defaultCategories.includes(category),
        ),
    );
    return {
      automatic: auto,
      automaticIds: new Set(auto.map((permission) => permission.id)),
    };
  }, [permissions, draft.categories]);

  const allowedScopeTypes = useMemo(() => {
    if (!draft.permissions.length) return null;
    const selectedSet = new Set(draft.permissions);
    let intersection: Set<string> | null = null;
    for (const permission of permissions) {
      if (!selectedSet.has(permission.id)) continue;
      if (intersection === null) {
        intersection = new Set(permission.scopeTypes);
      } else {
        for (const type of intersection) {
          if (!permission.scopeTypes.includes(type)) intersection.delete(type);
        }
      }
    }
    return intersection;
  }, [permissions, draft.permissions]);

  const unavailable = useCallback(
    (permission: Permission) =>
      !permission.configurable &&
      !(item?.kind === "standard" && permission.assignment === "system")
        ? permission.assignment === "system"
          ? "Reserved for system profiles."
          : "Outside your permission authority."
        : !draft.categories.length
          ? "Select eligible categories first."
          : !draft.categories.every((category) =>
                permission.eligibleCategories.includes(category),
              )
            ? "Unavailable for the selected categories."
            : allowedScopeTypes !== null &&
                !permission.scopeTypes.some((type) =>
                  allowedScopeTypes.has(type),
                )
              ? "Choose permissions that share an access scope."
              : undefined,
    [item?.kind, draft.categories, allowedScopeTypes],
  );

  const pickerItems = useMemo(
    () => permissions.filter((entry) => !automaticIds.has(entry.id)),
    [permissions, automaticIds],
  );
  const update = (patch: Partial<ProfileDraft>) => {
    setDraft((current) => ({ ...current, ...patch }));
    setImpact(undefined);
  };
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    setMessage("");
    if (
      !draft.name.trim() ||
      !draft.categories.length ||
      !draft.permissions.length ||
      permissions.some(
        (entry) => draft.permissions.includes(entry.id) && unavailable(entry),
      )
    ) {
      setMessage(
        "Enter a name and select eligible categories and permissions.",
      );
      return;
    }
    setBusy(true);
    try {
      if (item) {
        setImpact(
          await accessRequest<Impact>(
            client,
            "/profiles/" + item.id + "/preview",
            { method: "POST", body: { ...draft, revision: item.revision } },
          ),
        );
      } else {
        const created = await accessRequest<{ id: string }>(
          client,
          "/profiles",
          { method: "POST", body: draft },
        );
        await refreshAccess(client);
        navigate(profilesRoot + "/" + created.id);
      }
    } catch (error) {
      setMessage(userError(error));
    } finally {
      setBusy(false);
    }
  }
  async function apply() {
    if (!item || !impact || busy) return;
    setBusy(true);
    try {
      await accessRequest(client, "/profiles/" + item.id, {
        method: "PATCH",
        body: { ...draft, revision: item.revision, token: impact.token },
      });
      await refreshAccess(client);
      navigate(profilesRoot + "/" + item.id);
    } catch (error) {
      setImpact(undefined);
      setMessage(userError(error));
      void client.invalidateQueries({
        queryKey: ["iam", "access-operations", "/profiles/" + item.id],
      });
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <form
        className="access-profile-form"
        onSubmit={(event) => void save(event)}
        noValidate
      >
        <div className="access-stack">
          {message && <Feedback>{message}</Feedback>}
          {!item && (
            <section className="iam-panel iam-section">
              <fieldset className="access-fieldset">
                <legend>Creation method</legend>
                <div className="access-mode-options">
                  <label
                    className="access-mode-card"
                    data-selected={mode === "scratch"}
                  >
                    <input
                      type="radio"
                      name="profileCreationMode"
                      value="scratch"
                      checked={mode === "scratch"}
                      onChange={() => {
                        setMode("scratch");
                        setSourceId("");
                        setSourceSearch("");
                        setTemplateNotice("");
                        setMessage("");
                        appliedSourceRef.current = "";
                        setDraft(emptyProfileDraft());
                      }}
                    />
                    <span>
                      <strong>Create from scratch</strong>
                      <small>
                        Start with a blank profile and select categories and
                        permissions manually.
                      </small>
                    </span>
                  </label>
                  <label
                    className="access-mode-card"
                    data-selected={mode === "existing"}
                  >
                    <input
                      type="radio"
                      name="profileCreationMode"
                      value="existing"
                      checked={mode === "existing"}
                      onChange={() => {
                        setMode("existing");
                        setTemplateNotice("");
                        setMessage("");
                      }}
                    />
                    <span>
                      <strong>Create from an existing access profile</strong>
                      <small>
                        Copy eligible categories, permissions, and details from
                        an existing profile.
                      </small>
                    </span>
                  </label>
                </div>
              </fieldset>
              {mode === "existing" && (
                <div className="access-stack">
                  {existingProfiles.filter(
                    (profile) =>
                      profile.kind === "custom" &&
                      profile.policy !== "protected",
                  ).length === 0 ? (
                    <Feedback tone="info">
                      No existing institution profiles are available to copy
                      yet.
                    </Feedback>
                  ) : (
                    <>
                      {needsSourceSearch && (
                        <Field
                          label="Filter existing profiles"
                          type="search"
                          value={sourceSearch}
                          placeholder="Search by profile name…"
                          onChange={(event) =>
                            setSourceSearch(event.target.value)
                          }
                        />
                      )}
                      <label className="field">
                        <span>Existing access profile</span>
                        <select
                          value={sourceId}
                          onChange={(event) => {
                            const nextId = event.target.value;
                            appliedSourceRef.current = "";
                            setTemplateNotice("");
                            setSourceId(nextId);
                            if (!nextId) {
                              setDraft(emptyProfileDraft());
                            }
                          }}
                        >
                          <option value="">Choose an access profile…</option>
                          {sourceOptions.map((profile) => (
                            <option key={profile.id} value={profile.id}>
                              {profile.name}
                            </option>
                          ))}
                        </select>
                      </label>
                    </>
                  )}
                  {sourceId && sourceQuery.isPending && (
                    <Loading label="Loading selected profile…" />
                  )}
                  {sourceId && sourceQuery.error && (
                    <Feedback>{userError(sourceQuery.error)}</Feedback>
                  )}
                  {templateNotice && (
                    <Feedback tone="info">{templateNotice}</Feedback>
                  )}
                </div>
              )}
            </section>
          )}
          <section className="iam-panel iam-section">
            <h2>Profile details</h2>
            <Field
              label="Profile name"
              value={draft.name}
              maxLength={100}
              required
              onChange={(event) => update({ name: event.target.value })}
            />
            <label className="field">
              <span>Description</span>
              <textarea
                value={draft.description}
                maxLength={500}
                rows={3}
                onChange={(event) =>
                  update({ description: event.target.value })
                }
              />
            </label>
            <fieldset className="access-fieldset">
              <legend>Eligible identity categories</legend>
              <div className="access-checks">
                {categoryKeys.map((category) => (
                  <label className="access-choice" key={category}>
                    <input
                      type="checkbox"
                      disabled={!managed.includes(category)}
                      checked={draft.categories.includes(category)}
                      onChange={(event) => {
                        const next = event.target.checked
                          ? [...draft.categories, category]
                          : draft.categories.filter(
                              (value) => value !== category,
                            );
                        update({ categories: next });
                      }}
                    />
                    {categoryLabels[category]}
                  </label>
                ))}
              </div>
            </fieldset>
            {item?.policy !== "protected" && (
              <label className="access-choice">
                <input
                  type="checkbox"
                  checked={draft.analystAssignable}
                  onChange={(event) =>
                    update({ analystAssignable: event.target.checked })
                  }
                />
                Allow authorized IAM Analysts to assign this profile
              </label>
            )}
            {item && (
              <label className="access-choice">
                <input
                  type="checkbox"
                  checked={draft.disabled}
                  onChange={(event) =>
                    update({ disabled: event.target.checked })
                  }
                />
                Disable this profile
              </label>
            )}
          </section>
          <section className="iam-panel iam-section">
            <h2>Permissions</h2>
            {automatic.length > 0 && (
              <>
                <div className="access-section-header">
                  <div>
                    <strong>Default Access</strong>
                    <p>Automatically included for every selected category.</p>
                  </div>
                  <Button
                    type="button"
                    aria-expanded={showDefaults}
                    onClick={() => setShowDefaults(!showDefaults)}
                  >
                    {showDefaults
                      ? "Hide Default Access"
                      : "Show Default Access"}
                  </Button>
                </div>
                {showDefaults && (
                  <div className="access-stack">
                    {automatic.map((permission) => (
                      <div key={permission.id} className="access-permission">
                        <input
                          type="checkbox"
                          checked
                          disabled
                          aria-label={
                            permission.label + " included in Default Access"
                          }
                        />
                        <span>
                          <strong>{permission.label}</strong>
                          <small>Included in Default Access.</small>
                          {draft.permissions.includes(permission.id) && (
                            <button
                              type="button"
                              className="iam-quiet-link"
                              onClick={() =>
                                update({
                                  permissions: draft.permissions.filter(
                                    (id) => id !== permission.id,
                                  ),
                                })
                              }
                            >
                              Remove duplicate from profile
                            </button>
                          )}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </>
            )}
            <PermissionPicker
              items={pickerItems}
              value={draft.permissions}
              unavailable={unavailable}
              onChange={(value) => update({ permissions: value })}
            />
          </section>
          <div className="iam-form-actions">
            <Link
              className="button button-secondary"
              to={item ? profilesRoot + "/" + item.id : profilesRoot}
            >
              Cancel
            </Link>
            <Button type="submit" variant="primary" disabled={busy}>
              {busy
                ? "Working…"
                : item
                  ? "Review Changes"
                  : "Create Access Profile"}
            </Button>
          </div>
        </div>
        <aside className="iam-panel iam-section access-selected">
          <h2>Selected permissions</h2>
          {draft.permissions.length ? (
            <ul className="access-preview-users">
              {draft.permissions
                .filter((id) => !automaticIds.has(id))
                .map((id) => (
                  <li key={id}>{labels.get(id) ?? id}</li>
                ))}
            </ul>
          ) : (
            <p>Choose permissions to include in this profile.</p>
          )}
        </aside>
      </form>
      {impact && (
        <Dialog
          title="Review Affected Users"
          onClose={() => {
            if (!busy) setImpact(undefined);
          }}
          className="iam-dialog"
        >
          {draft.disabled && (
            <p>
              Disabling the profile stops its assignments from granting access.
            </p>
          )}
          {item?.disabled && !draft.disabled && (
            <p>
              Restoring the profile can restore retained assignments. Revoked
              and expired access stays inactive.
            </p>
          )}
          <ImpactDetails impact={impact} labels={labels} />
          <div className="iam-form-actions">
            <Button disabled={busy} onClick={() => setImpact(undefined)}>
              Back to edit
            </Button>
            <Button
              variant="primary"
              disabled={busy}
              onClick={() => void apply()}
            >
              {busy ? "Applying…" : "Apply Changes"}
            </Button>
          </div>
        </Dialog>
      )}
    </>
  );
}

export function ProfileEditor() {
  const id = useParams().id;
  const detail = useAccessQuery<ProfileDetail>("/profiles/" + id, Boolean(id));
  const directory = useAccessQuery<Directory>("/profiles?kind=custom", !id);
  const permissions = useAccessQuery<Permission[]>("/permissions");
  const managed =
    detail.data?.managedCategories ?? directory.data?.managedCategories ?? [];
  const allowed = id ? detail.data?.canManage : directory.data?.canManage;
  return (
    <div className="iam-page">
      <AccessHeading
        title={id ? "Edit Access Profile" : "Create Access Profile"}
        back={{
          to: id ? profilesRoot + "/" + id : profilesRoot,
          label: id ? "Profile details" : "Access Profiles",
        }}
      />
      <AccessLoad
        pending={
          permissions.isPending || (id ? detail.isPending : directory.isPending)
        }
        error={permissions.error ?? detail.error ?? directory.error}
      >
        {allowed && permissions.data ? (
          <ProfileForm
            item={detail.data}
            permissions={permissions.data}
            managed={managed}
            existingProfiles={directory.data?.profiles}
            totalProfiles={directory.data?.count}
          />
        ) : (
          <Feedback>You don’t have permission to edit this profile.</Feedback>
        )}
      </AccessLoad>
    </div>
  );
}

function BaselineForm({ item }: { item: Baseline }) {
  const [selection, setSelection] = useState(item.permissions);
  const [impact, setImpact] = useState<Impact>();
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const client = useQueryClient();
  const labels = new Map(item.options.map((entry) => [entry.id, entry.label]));
  async function submit(apply: boolean) {
    if (busy) return;
    setBusy(true);
    setMessage("");
    const path = "/defaults/" + item.category;
    try {
      const payload = { permissions: selection, revision: item.revision };
      if (apply && impact) {
        await accessRequest(client, path, {
          method: "PATCH",
          body: { ...payload, token: impact.token },
        });
        setImpact(undefined);
        setMessage("Default Access updated.");
        await refreshAccess(client);
      } else
        setImpact(
          await accessRequest<Impact>(client, path + "/preview", {
            method: "POST",
            body: payload,
          }),
        );
    } catch (error) {
      setImpact(undefined);
      setMessage(userError(error));
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="iam-panel iam-section">
      <h2>{item.name}</h2>
      <p>
        These permissions apply automatically to existing and new{" "}
        {categoryLabels[item.category]} accounts.
      </p>
      {message && (
        <Feedback
          tone={message === "Default Access updated." ? "success" : "error"}
        >
          {message}
        </Feedback>
      )}
      <PermissionPicker
        items={item.options}
        value={selection}
        unavailable={(permission) =>
          permission.required
            ? "Required for everyday account access."
            : !item.canEdit
              ? "You can view these permissions."
              : undefined
        }
        onChange={setSelection}
      />
      {item.canEdit && (
        <div className="iam-form-actions">
          <Button
            variant="primary"
            disabled={busy}
            onClick={() => void submit(false)}
          >
            Review Changes
          </Button>
        </div>
      )}
      {impact && (
        <Dialog
          title="Review Default Access"
          onClose={() => {
            if (!busy) setImpact(undefined);
          }}
          className="iam-dialog"
        >
          <p>
            {item.name} applies to the whole category, including accounts
            created later.
          </p>
          <ImpactDetails impact={impact} labels={labels} />
          <div className="iam-form-actions">
            <Button disabled={busy} onClick={() => setImpact(undefined)}>
              Cancel
            </Button>
            <Button
              variant="primary"
              disabled={
                busy || (!impact.added.length && !impact.removed.length)
              }
              onClick={() => void submit(true)}
            >
              Apply Changes
            </Button>
          </div>
        </Dialog>
      )}
    </section>
  );
}

export function DefaultAccessPage() {
  const query = useAccessQuery<Baseline[]>("/defaults");
  const [params, setParams] = useSearchParams();
  const category = params.get("category");
  const item =
    query.data?.find((entry) => entry.category === category) ?? query.data?.[0];
  return (
    <div className="iam-page">
      <AccessHeading
        title="Default Access"
        description="Review automatic permissions by identity category."
        back={{ to: profilesRoot, label: "Access Profiles" }}
      />
      <AccessLoad pending={query.isPending} error={query.error}>
        {item && (
          <>
            <nav
              className="iam-panel iam-category-tabs"
              aria-label="Default Access categories"
            >
              {query.data?.map((entry) => (
                <button
                  key={entry.category}
                  aria-current={
                    item.category === entry.category ? "page" : undefined
                  }
                  onClick={() => setParams({ category: entry.category })}
                >
                  {categoryLabels[entry.category]}
                </button>
              ))}
            </nav>
            <BaselineForm key={item.category} item={item} />
          </>
        )}
      </AccessLoad>
    </div>
  );
}

function BoundProfilesList({
  profiles,
}: {
  profiles: NonNullable<Permission["boundProfiles"]>;
}) {
  const [expanded, setExpanded] = useState(false);
  if (!profiles.length) {
    return <span className="iam-muted">Not bound to any profile</span>;
  }
  const visible = expanded ? profiles : profiles.slice(0, 3);
  return (
    <div className="access-stack">
      <div className="flex flex-wrap items-center gap-1.5">
        <Badge variant="numeric">
          {profiles.length} {profiles.length === 1 ? "profile" : "profiles"}
        </Badge>
        {visible.map((profile) => (
          <Link
            key={profile.id}
            to={profilesRoot + "/" + profile.id}
            className="iam-quiet-link text-xs"
          >
            {profile.name}
            {profile.disabled ? " (Disabled)" : ""}
          </Link>
        ))}
      </div>
      {profiles.length > 3 && (
        <button
          type="button"
          className="iam-quiet-link w-fit text-xs"
          onClick={() => setExpanded((current) => !current)}
        >
          {expanded ? "Show fewer" : `+${profiles.length - 3} more`}
        </button>
      )}
    </div>
  );
}

export function EntitlementsPage() {
  const isMobile = useMediaQuery("(max-width: 1023px)");
  const query = useAccessQuery<Permission[]>("/permissions");
  const [search, setSearch] = useState("");
  const [moduleFilter, setModuleFilter] = useState("");
  const [typeFilter, setTypeFilter] = useState("");
  const [bindingFilter, setBindingFilter] = useState("");
  const items = useMemo(() => query.data ?? [], [query.data]);
  const modules = useMemo(
    () =>
      [...new Set(items.map((entry) => entry.module))].sort((a, b) =>
        moduleLabel(a).localeCompare(moduleLabel(b)),
      ),
    [items],
  );
  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return items.filter((entry) => {
      const bound = entry.boundProfiles ?? [];
      if (moduleFilter && entry.module !== moduleFilter) return false;
      if (
        typeFilter === "configurable" &&
        entry.assignment !== "configurable"
      ) {
        return false;
      }
      if (typeFilter === "system" && entry.assignment !== "system") {
        return false;
      }
      if (typeFilter === "baseline" && !entry.baseline) return false;
      if (bindingFilter === "bound" && bound.length === 0) return false;
      if (bindingFilter === "unbound" && bound.length > 0) return false;
      if (!q) return true;
      return (
        entry.label.toLowerCase().includes(q) ||
        entry.id.toLowerCase().includes(q) ||
        entry.description.toLowerCase().includes(q) ||
        moduleLabel(entry.module).toLowerCase().includes(q) ||
        bound.some((profile) => profile.name.toLowerCase().includes(q))
      );
    });
  }, [items, search, moduleFilter, typeFilter, bindingFilter]);
  const configurableCount = items.filter(
    (entry) => entry.assignment === "configurable",
  ).length;
  const boundCount = items.filter(
    (entry) => (entry.boundProfiles?.length ?? 0) > 0,
  ).length;

  return (
    <div className="iam-page">
      <AccessHeading
        title="Entitlements"
        description="Inspect available entitlements, code-level keys, use cases, and the access profiles bound to each."
        back={{ to: profilesRoot, label: "Access Profiles" }}
      />
      <AccessLoad
        pending={query.isPending}
        error={query.error}
        retry={() => void query.refetch()}
      >
        <div className="iam-details-grid">
          <section className="iam-panel iam-section">
            <span className="iam-muted text-xs uppercase tracking-wider">
              Available entitlements
            </span>
            <strong className="text-2xl tabular-nums">{items.length}</strong>
            <small className="iam-muted">
              {configurableCount} configurable ·{" "}
              {items.length - configurableCount} system-reserved
            </small>
          </section>
          <section className="iam-panel iam-section">
            <span className="iam-muted text-xs uppercase tracking-wider">
              Bound to access profiles
            </span>
            <strong className="text-2xl tabular-nums">{boundCount}</strong>
            <small className="iam-muted">
              {items.length - boundCount} not currently assigned to any visible
              profile
            </small>
          </section>
        </div>
        <section className="iam-panel iam-section">
          <div className="iam-filter-row">
            <label className="iam-search">
              <Search size={15} strokeWidth={1.65} aria-hidden="true" />
              <input
                type="search"
                value={search}
                aria-label="Search entitlements or bound access profiles"
                placeholder="Search entitlement, code key, use case, or access profile…"
                onChange={(event) => setSearch(event.target.value)}
              />
            </label>
            <select
              aria-label="Filter by module"
              value={moduleFilter}
              onChange={(event) => setModuleFilter(event.target.value)}
            >
              <option value="">All modules</option>
              {modules.map((mod) => (
                <option key={mod} value={mod}>
                  {moduleLabel(mod)}
                </option>
              ))}
            </select>
            <select
              aria-label="Filter by assignment type"
              value={typeFilter}
              onChange={(event) => setTypeFilter(event.target.value)}
            >
              <option value="">All types</option>
              <option value="configurable">Configurable</option>
              <option value="system">System-reserved</option>
              <option value="baseline">Default Access eligible</option>
            </select>
            <select
              aria-label="Filter by profile binding"
              value={bindingFilter}
              onChange={(event) => setBindingFilter(event.target.value)}
            >
              <option value="">All bindings</option>
              <option value="bound">Bound to profiles</option>
              <option value="unbound">Unbound</option>
            </select>
          </div>
          {filtered.length ? (
            !isMobile ? (
              <div
                className="access-table-wrap"
                role="region"
                aria-label="Entitlements catalogue"
                tabIndex={0}
              >
                <table className="access-table">
                  <caption className="sr-only">
                    Available entitlements and bound access profiles
                  </caption>
                  <thead>
                    <tr>
                      <th scope="col">Entitlement</th>
                      <th scope="col">Code name</th>
                      <th scope="col">Use case</th>
                      <th scope="col">Bound access profiles</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filtered.map((entry) => (
                      <tr key={entry.id}>
                        <th scope="row">
                          <div>{entry.label}</div>
                          <div className="mt-1 flex flex-wrap items-center gap-1.5">
                            <Badge variant="neutral">
                              {moduleLabel(entry.module)}
                            </Badge>
                            {entry.assignment === "system" ? (
                              <Badge variant="warning">System-reserved</Badge>
                            ) : (
                              <Badge variant="status">Configurable</Badge>
                            )}
                            {entry.baseline && (
                              <Badge variant="info">Default eligible</Badge>
                            )}
                          </div>
                        </th>
                        <td>
                          <code className="font-mono text-xs">{entry.id}</code>
                        </td>
                        <td>
                          <div>{entry.description}</div>
                          <small>
                            Categories: {categoryText(entry.eligibleCategories)}{" "}
                            · Scopes: {entry.scopeTypes.join(", ")}
                          </small>
                        </td>
                        <td>
                          <BoundProfilesList
                            profiles={entry.boundProfiles ?? []}
                          />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <ul className="iam-mobile-list" aria-label="Entitlements">
                {filtered.map((entry) => (
                  <li key={entry.id} className="access-mobile-card">
                    <div className="access-mobile-card-head">
                      <div className="min-w-0">
                        <strong>{entry.label}</strong>
                        <div>
                          <code className="font-mono text-xs">{entry.id}</code>
                        </div>
                      </div>
                      {entry.assignment === "system" ? (
                        <Badge variant="warning">System-reserved</Badge>
                      ) : (
                        <Badge variant="status">Configurable</Badge>
                      )}
                    </div>
                    <p>{entry.description}</p>
                    <div className="access-mobile-card-meta">
                      <span>{moduleLabel(entry.module)}</span>
                      <span>{categoryText(entry.eligibleCategories)}</span>
                      <span>Scopes: {entry.scopeTypes.join(", ")}</span>
                    </div>
                    <BoundProfilesList profiles={entry.boundProfiles ?? []} />
                  </li>
                ))}
              </ul>
            )
          ) : (
            <div className="iam-empty-panel">
              <h3>No matching entitlements</h3>
              <p>
                Adjust your search term or clear the filters to view all
                available entitlements.
              </p>
            </div>
          )}
        </section>
      </AccessLoad>
    </div>
  );
}
