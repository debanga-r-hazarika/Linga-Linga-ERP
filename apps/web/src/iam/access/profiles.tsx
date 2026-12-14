import { useQueryClient } from "@tanstack/react-query";
import { Layers3, Plus, Search, ShieldCheck } from "lucide-react";
import {
  useCallback,
  useEffect,
  useMemo,
  useState,
  type FormEvent,
} from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router";
import type { IdentityCategory } from "@great/shared";
import { Button, Dialog, Feedback, Field } from "../../components/ui";
import { useMediaQuery } from "../../lib/use-media-query";
import { categoryLabels, userError, userHref } from "../api";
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
    ? "Default Access"
    : profile.policy === "protected"
      ? "Ultra-privileged"
      : profile.kind === "standard"
        ? "System-managed"
        : "Institution profile";

function editDestination(
  profile: ProfileRow,
  canManage: boolean,
  editableDefaults: readonly IdentityCategory[],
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
  if (profile.kind === "custom" && profile.policy !== "protected" && canManage)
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
  const showActions =
    data && (data.canManage || data.editableDefaultCategories.length > 0);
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
          {Boolean(search || params.get("kind") || params.get("status")) && (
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
            (data.profiles.length ? (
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
                          <th scope="col">Eligible categories</th>
                          <th scope="col">Permissions</th>
                          <th scope="col">Assigned users</th>
                          <th scope="col">Availability</th>
                          {showActions && <th scope="col">Actions</th>}
                        </tr>
                      </thead>
                      <tbody>
                        {data.profiles.map((profile) => {
                          const edit = editDestination(
                            profile,
                            data.canManage &&
                              profile.categories.every((category) =>
                                data.managedCategories.includes(category),
                              ),
                            data.editableDefaultCategories,
                          );
                          return (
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
                                  {profileType(profile)} ·{" "}
                                  {profile.description || "No description"}
                                </small>
                              </th>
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
                                    (profile.disabled
                                      ? ""
                                      : "iam-status-active")
                                  }
                                >
                                  <span aria-hidden="true" />
                                  {profile.disabled ? "Disabled" : "Available"}
                                </span>
                              </td>
                              {showActions && (
                                <td>
                                  {edit ? (
                                    <Link
                                      className="iam-quiet-link"
                                      to={edit.to}
                                      aria-label={
                                        edit.label === "Edit"
                                          ? "Edit " + profile.name
                                          : edit.label + " for " + profile.name
                                      }
                                    >
                                      {edit.label}
                                    </Link>
                                  ) : (
                                    <span className="iam-muted">Read only</span>
                                  )}
                                </td>
                              )}
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                ) : (
                  <ul className="iam-mobile-list" aria-label="Access profiles">
                    {data.profiles.map((profile) => {
                      const edit = editDestination(
                        profile,
                        data.canManage &&
                          profile.categories.every((category) =>
                            data.managedCategories.includes(category),
                          ),
                        data.editableDefaultCategories,
                      );
                      return (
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
                                {profileType(profile)} ·{" "}
                                {profile.description || "No description"}
                              </p>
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
                            {showActions &&
                              (edit ? (
                                <Link
                                  className="iam-quiet-link ml-auto"
                                  to={edit.to}
                                  aria-label={
                                    edit.label === "Edit"
                                      ? "Edit " + profile.name
                                      : edit.label + " for " + profile.name
                                  }
                                >
                                  {edit.label}
                                </Link>
                              ) : (
                                <span className="iam-muted ml-auto">
                                  Read only
                                </span>
                              ))}
                          </div>
                        </li>
                      );
                    })}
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
  const [page, setPage] = useState(1);
  const query = useAccessQuery<ProfileDetail>(
    "/profiles/" + encodeURIComponent(id) + "?page=" + page,
  );
  const item = query.data;
  const edit =
    item &&
    editDestination(item, item.canManage, item.editableDefaultCategories);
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
          edit && (
            <Link className="button button-primary" to={edit.to}>
              {edit.label === "Edit" ? "Edit Access Profile" : edit.label}
            </Link>
          )
        }
      />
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
                <h2>Assigned users</h2>
                {item.users.length ? (
                  <ul className="access-rows">
                    {item.users.map((person) => (
                      <li key={person.accountId}>
                        <Link
                          className="iam-quiet-link"
                          to={userHref(person.accountId)}
                        >
                          {person.name}
                        </Link>
                        <span>
                          {person.reference} · {categoryLabels[person.category]}
                        </span>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p>No assignments in your scope.</p>
                )}
                {(item.assignedCount > item.pageSize || page > 1) && (
                  <PageControl
                    page={page}
                    pageSize={item.pageSize}
                    count={item.assignedCount}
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

function ProfileForm({
  item,
  permissions,
  managed,
}: {
  item?: ProfileDetail;
  permissions: Permission[];
  managed: IdentityCategory[];
}) {
  const [draft, setDraft] = useState<ProfileDraft>(() => ({
    name: item?.name ?? "",
    description: item?.description ?? "",
    categories: item?.categories ?? [],
    permissions: item?.permissions.map(({ id }) => id) ?? [],
    analystAssignable: item?.policy === "analyst",
    disabled: item?.disabled ?? false,
  }));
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
      !permission.configurable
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
    [draft.categories, allowedScopeTypes],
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
  const directory = useAccessQuery<Directory>("/profiles", !id);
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
