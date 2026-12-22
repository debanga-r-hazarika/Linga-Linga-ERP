import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowLeft,
  Ellipsis,
  GitFork,
  History,
  IdCard,
  Pencil,
  Plus,
  ShieldCheck,
} from "lucide-react";
import { useRef, useState, type FormEvent } from "react";
import { Link, useLocation, useParams } from "react-router";
import {
  identityProfileSections,
  type IdentityProfileSection,
  type UserAction,
  type UserActivity,
  type UserDetail,
} from "@great/shared";
import { IdentityRelationships } from "./identity-relationships";
import { UserAttributes } from "./identity-attributes";
import { IdentityAffiliations } from "./identity-affiliations";
import {
  IdentityProfileDetail,
  IdentityProfileInputs,
  readIdentityProfile,
} from "./identity-profile";
import {
  Avatar,
  Button,
  Dialog,
  Feedback,
  Field,
  Loading,
} from "../components/ui";
import { useIdentity } from "../auth";
import {
  type AccountAccess,
  dateLabel,
  refreshAccess,
  scopeLabel,
  useAccessQuery,
} from "./access/api";
import { IncludedPermissions } from "./access/components";
import {
  actionLabels,
  categoryLabels,
  directoryKey,
  useUser,
  userError,
  userRoot,
  UserRequestError,
  usersRequest,
} from "./api";
import {
  AccessStatusPill,
  StatusBadge,
  passwordFields,
  TemporaryPasswordFields,
} from "./components";

const actionDescriptions = {
  edit: "Update the account name and directory profile fields for this user.",
  reset:
    "This ends all of the user’s current sessions. They’ll sign in with the temporary password and choose a new one.",
  suspend:
    "The user will be signed out and unable to sign in until reactivated. Their access assignments and history are retained.",
  reactivate:
    "The user can sign in again. They’ll start a new session, and revoked or expired access stays revoked.",
  deactivate:
    "The user will be signed out and their access assignments will be revoked. Their institutional record and activity will be retained.",
  hide: "This user will be hidden from the default Central Directory list. Authorized operators can still view and unhide them by enabling Show hidden users.",
  unhide:
    "This user will become visible in the default Central Directory list again.",
};

const nextNotice: Record<UserAction, string> = {
  edit: "User updated.",
  reset: "Password reset. The user’s previous sessions have ended.",
  suspend: "User suspended.",
  reactivate: "User reactivated.",
  deactivate: "User deactivated.",
  hide: "User hidden from directory.",
  unhide: "User is now visible in directory.",
};

const historyLabels: Record<string, string> = {
  "iam.account.create": "User created",
  "iam.account.update": "User updated",
  "iam.account.reset-password": "Password reset",
  "iam.account.suspend": "User suspended",
  "iam.account.reactivate": "User reactivated",
  "iam.account.deactivate": "User deactivated",
};

const reasonLabels: Record<string, string> = {
  operator_request: "Operator request",
  institutional_change: "Institutional change",
  access_review: "Access review",
};

function AccountAction({
  detail,
  action,
  close,
  complete,
}: {
  detail: UserDetail;
  action: UserAction;
  close: () => void;
  complete: (message: string) => void;
}) {
  const client = useQueryClient();
  const [notice, setNotice] = useState("");
  const [errors, setErrors] = useState<Record<string, string | undefined>>({});
  const [busy, setBusy] = useState(false);
  const [draftName, setDraftName] = useState(detail.fullName);
  const lock = useRef(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (lock.current) return;
    const form = event.currentTarget;
    const fields = new FormData(form);
    const base = "/" + encodeURIComponent(detail.accountId);
    let path = base;
    let method: "POST" | "PATCH" = "POST";
    let body: object;
    setNotice("");
    if (action === "edit") {
      method = "PATCH";
      const fullName = String(fields.get("fullName") ?? "").trim();
      if (fullName.length < 2) {
        setErrors({ fullName: "Enter the user’s full name." });
        (form.elements.namedItem("fullName") as HTMLElement)?.focus();
        return;
      }
      const profileValues = detail.profile ? readIdentityProfile(fields) : {};
      const profilePatch = Object.fromEntries(
        Object.entries(profileValues).filter(
          ([key, value]) => value !== (detail.profile?.[key] ?? ""),
        ),
      );
      body = {
        revision: detail.revision,
        fullName,
        ...(Object.keys(profilePatch).length ? { profile: profilePatch } : {}),
      };
    } else if (action === "reset") {
      path += "/reset-password";
      const { errors, password, confirmPassword } = passwordFields(fields);
      setErrors(errors);
      if (errors.password || errors.confirmPassword) {
        (
          form.elements.namedItem(
            errors.password ? "password" : "confirmPassword",
          ) as HTMLElement
        )?.focus();
        return;
      }
      body = { revision: detail.revision, password, confirmPassword };
    } else if (action === "hide" || action === "unhide") {
      method = "PATCH";
      path += "/visibility";
      body = { revision: detail.revision, hidden: action === "hide" };
    } else {
      path += "/lifecycle";
      body = {
        revision: detail.revision,
        action,
        reasonCode: fields.get("reasonCode"),
      };
    }
    setBusy(true);
    lock.current = true;
    try {
      await usersRequest(client, path, { method, body });
      form.reset();
      await Promise.all([
        refreshAccess(client),
        client.invalidateQueries({ queryKey: directoryKey }),
      ]);
      complete(nextNotice[action]);
    } catch (error) {
      setNotice(userError(error));
      if (error instanceof UserRequestError && error.status === 409)
        void client.invalidateQueries({
          queryKey: ["iam", "user", detail.accountId],
        });
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }

  return (
    <Dialog
      title={actionLabels[action]}
      onClose={() => {
        if (!lock.current) close();
      }}
      className={
        action === "edit" ? "iam-dialog org-unit-dialog" : "iam-dialog"
      }
    >
      <p>
        <strong>{detail.fullName}</strong> ·{" "}
        <span className="iam-identifier">{detail.institutionalReference}</span>
      </p>
      <p>
        {action === "reactivate" && detail.status === "deactivated"
          ? "The user can sign in again with Default Access. Revoked access assignments stay revoked."
          : actionDescriptions[action]}
      </p>
      <form
        className="form-stack"
        noValidate
        aria-busy={busy}
        onSubmit={(event) => void submit(event)}
      >
        {notice && <Feedback>{notice}</Feedback>}
        {action === "edit" ? (
          <>
            <Field
              name="fullName"
              label="Full name"
              defaultValue={detail.fullName}
              maxLength={120}
              required
              onChange={(event) => setDraftName(event.currentTarget.value)}
              error={errors.fullName}
            />
            {draftName.trim() !== detail.fullName && (
              <div className="iam-subpanel" aria-live="polite">
                <strong>Before → After preview</strong>
                <dl className="iam-data-list">
                  <div>
                    <dt>Current name</dt>
                    <dd>{detail.fullName}</dd>
                  </div>
                  <div>
                    <dt>Proposed name</dt>
                    <dd>{draftName.trim() || "—"}</dd>
                  </div>
                </dl>
              </div>
            )}
            {detail.profile &&
              profileTabs.map(([section, label]) => (
                <details
                  key={section}
                  className="iam-edit-section"
                  open={section === "contact"}
                >
                  <summary>{label}</summary>
                  <div className="iam-edit-section-body">
                    <IdentityProfileInputs
                      category={detail.category}
                      section={section}
                      profile={detail.profile}
                      sensitive={Boolean(detail.canViewSensitiveProfile)}
                      editSensitive={Boolean(detail.canEditSensitiveProfile)}
                    />
                  </div>
                </details>
              ))}
          </>
        ) : action === "reset" ? (
          <TemporaryPasswordFields errors={errors} />
        ) : action === "hide" || action === "unhide" ? null : (
          <>
            <div className="iam-subpanel">
              <strong>Lifecycle transition impact</strong>
              <dl className="iam-data-list">
                <div>
                  <dt>Current status</dt>
                  <dd>{detail.status}</dd>
                </div>
                <div>
                  <dt>Proposed status</dt>
                  <dd>
                    {action === "suspend"
                      ? "suspended"
                      : action === "deactivate"
                        ? "deactivated"
                        : "active"}
                  </dd>
                </div>
              </dl>
            </div>
            <label className="field">
              <span>Reason</span>
              <select name="reasonCode" defaultValue="operator_request">
                {Object.entries(reasonLabels).map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
          </>
        )}
        <div className="iam-form-actions">
          <Button type="button" onClick={close} disabled={busy}>
            Cancel
          </Button>
          <Button
            type="submit"
            variant={action === "deactivate" ? "danger" : "primary"}
            disabled={busy}
          >
            {busy
              ? "Saving…"
              : action === "edit"
                ? "Save changes"
                : actionLabels[action]}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

const profileTabs = Object.entries(identityProfileSections) as [
  IdentityProfileSection,
  string,
][];
type DetailTab =
  | "overview"
  | "access"
  | "activity"
  | IdentityProfileSection
  | "affiliations"
  | "attributes"
  | "relationships";

export default function UserDetailsPage() {
  const id = useParams().id ?? "";
  const location = useLocation();
  const state = location.state as {
    returnTo?: string;
    action?: UserAction;
    notice?: string;
  } | null;
  const [action, setAction] = useState<UserAction | undefined>(state?.action);
  const [notice, setNotice] = useState(state?.notice ?? "");
  const [tab, setTab] = useState<DetailTab>("overview");
  const query = useUser(id);
  const client = useQueryClient();
  const detail = query.data;
  const identity = useIdentity();
  const canOpenAccess = Boolean(detail && identity.data?.accessAssignments);
  const access = useAccessQuery<AccountAccess>(
    "/users/" + encodeURIComponent(id),
    canOpenAccess,
  );
  const activity = useQuery({
    queryKey: ["iam", "user", id, "activity"],
    enabled: Boolean(detail?.canViewActivity),
    retry: false,
    staleTime: 30_000,
    queryFn: ({ signal }) =>
      usersRequest<UserActivity[]>(
        client,
        "/" + encodeURIComponent(id) + "/activity",
        { signal },
      ),
  });

  const tabs: { id: DetailTab; label: string; visible: boolean }[] = [
    { id: "overview", label: "Overview & Account", visible: true },
    ...profileTabs.map(([id, label]) => ({
      id,
      label,
      visible: Boolean(detail?.profile),
    })),
    {
      id: "affiliations",
      label: "Affiliations",
      visible: Boolean(
        detail?.canManageAffiliations ||
        detail?.originalAffiliation ||
        detail?.affiliations.length,
      ),
    },
    {
      id: "attributes",
      label: "Custom attributes",
      visible: Boolean(detail?.customAttributes?.definitions.length),
    },
    {
      id: "relationships",
      label: "Relationships",
      visible: Boolean(
        detail?.canManageRelationships || detail?.relationships.length,
      ),
    },
    {
      id: "access",
      label: "Access & Responsibilities",
      visible: Boolean(detail?.canViewAccess || canOpenAccess),
    },
    {
      id: "activity",
      label: "Recent Activity",
      visible: Boolean(detail?.canViewActivity),
    },
  ];
  const activeTab = tabs.some((item) => item.id === tab && item.visible)
    ? tab
    : "overview";

  return (
    <div className="iam-page">
      <Link className="iam-back" to={state?.returnTo ?? userRoot}>
        <ArrowLeft size={15} strokeWidth={1.75} aria-hidden="true" />
        <span>Central Directory</span>
      </Link>
      {query.isPending ? (
        <Loading label="Loading user details…" />
      ) : query.isError || !detail ? (
        <Feedback>{userError(query.error)}</Feedback>
      ) : (
        <>
          <header className="iam-panel iam-section">
            <div className="iam-header">
              <div className="iam-user-title">
                <Avatar large name={detail.fullName} />
                <div>
                  <h1>{detail.fullName}</h1>
                  <p>
                    <span className="iam-identifier">
                      {detail.institutionalReference}
                    </span>{" "}
                    · {categoryLabels[detail.category]} ·{" "}
                    <span className="iam-identifier">{detail.username}</span>
                  </p>
                  <div className="flex flex-wrap items-center gap-2 mt-1.5">
                    <StatusBadge status={detail.status} />
                    {detail.mustChangePassword && (
                      <span className="iam-status">
                        Password change required
                      </span>
                    )}
                  </div>
                </div>
              </div>

              <div className="iam-detail-actions">
                {(detail.canViewAccess || canOpenAccess) && (
                  <Link
                    className="button button-secondary"
                    to={
                      "/iam/user-access/" + encodeURIComponent(detail.accountId)
                    }
                  >
                    <GitFork
                      size={14.5}
                      strokeWidth={1.65}
                      aria-hidden="true"
                    />
                    <span>Inspect Effective Access</span>
                  </Link>
                )}
                {detail.actions.includes("edit") && (
                  <Button variant="primary" onClick={() => setAction("edit")}>
                    <Pencil size={14} strokeWidth={1.65} aria-hidden="true" />
                    <span>Edit User</span>
                  </Button>
                )}
                {detail.actions.some((item) => item !== "edit") && (
                  <details className="iam-row-menu">
                    <summary className="button button-secondary">
                      <Ellipsis
                        size={15}
                        strokeWidth={1.75}
                        aria-hidden="true"
                      />
                      <span>Actions</span>
                    </summary>
                    <div className="iam-row-popover">
                      {detail.actions
                        .filter((item) => item !== "edit")
                        .map((item) => (
                          <button
                            key={item}
                            onClick={(event) => {
                              const menu =
                                event.currentTarget.closest("details");
                              menu?.querySelector("summary")?.focus();
                              if (menu) menu.open = false;
                              setAction(item);
                            }}
                          >
                            {actionLabels[item]}
                          </button>
                        ))}
                    </div>
                  </details>
                )}
              </div>
            </div>
          </header>

          {notice && <Feedback tone="success">{notice}</Feedback>}

          <section className="iam-panel" aria-label="Identity workspace">
            <nav className="iam-view-nav" aria-label="User detail sections">
              {tabs
                .filter((item) => item.visible)
                .map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    aria-current={activeTab === item.id ? "page" : undefined}
                    onClick={() => setTab(item.id)}
                  >
                    {item.label}
                  </button>
                ))}
            </nav>

            {activeTab === "overview" && (
              <div className="iam-section">
                <div className="iam-details-grid">
                  <div className="flex flex-col gap-3">
                    <h2>
                      <IdCard size={16} strokeWidth={1.65} aria-hidden="true" />
                      <span>Account &amp; security</span>
                    </h2>
                    <dl className="iam-data-list">
                      <div>
                        <dt>Institutional ID</dt>
                        <dd className="iam-identifier">
                          {detail.institutionalReference}
                        </dd>
                      </div>
                      <div>
                        <dt>Username</dt>
                        <dd className="iam-identifier">{detail.username}</dd>
                      </div>
                      <div>
                        <dt>Identity category</dt>
                        <dd>{categoryLabels[detail.category]}</dd>
                      </div>
                      {detail.originalAffiliation && (
                        <div>
                          <dt>Original affiliation</dt>
                          <dd>
                            {detail.originalAffiliation.name} ·{" "}
                            {detail.originalAffiliation.code}
                            {detail.originalAffiliation.archived
                              ? " · Archived"
                              : ""}
                          </dd>
                        </div>
                      )}
                      {detail.onboardingDate && (
                        <div>
                          <dt>Onboarding date</dt>
                          <dd>{dateLabel(detail.onboardingDate)}</dd>
                        </div>
                      )}
                      {detail.originalYear && (
                        <div>
                          <dt>Original year</dt>
                          <dd>{detail.originalYear}</dd>
                        </div>
                      )}
                      <div>
                        <dt>Password</dt>
                        <dd>
                          {!detail.passwordConfigured
                            ? "No password configured"
                            : detail.mustChangePassword
                              ? "Change required at sign-in"
                              : "Set"}
                        </dd>
                      </div>
                    </dl>
                    {detail.canLinkPerson && (
                      <Link
                        className="iam-back"
                        to={
                          userRoot +
                          "/new?person=" +
                          encodeURIComponent(detail.accountId)
                        }
                        state={{ returnTo: state?.returnTo ?? userRoot }}
                      >
                        <Plus size={15} strokeWidth={1.75} aria-hidden="true" />
                        <span>Create another account for this person</span>
                      </Link>
                    )}
                  </div>

                  <div className="flex flex-col gap-3">
                    <h2>
                      <ShieldCheck
                        size={16}
                        strokeWidth={1.65}
                        aria-hidden="true"
                      />
                      <span>Baseline access</span>
                    </h2>
                    <dl className="iam-data-list">
                      <div>
                        <dt>Default Access</dt>
                        <dd>{detail.defaultAccess}</dd>
                      </div>
                      {access.data && (
                        <div>
                          <dt>Additional assignments</dt>
                          <dd>
                            {
                              access.data.assignments.filter(
                                (item) => !item.temporary,
                              ).length
                            }{" "}
                            profiles ·{" "}
                            {
                              access.data.assignments.filter(
                                (item) => item.temporary,
                              ).length
                            }{" "}
                            temporary
                          </dd>
                        </div>
                      )}
                    </dl>
                    <div className="iam-detail-actions">
                      {identity.data?.bulkOperations &&
                        detail.actions.length > 0 && (
                          <Link
                            className="iam-back"
                            to="/iam/bulk"
                            state={{
                              selection: {
                                mode: "selected",
                                ids: [detail.accountId],
                              },
                              returnTo: location.pathname,
                            }}
                          >
                            Open Bulk Management
                          </Link>
                        )}
                      {canOpenAccess && (
                        <Link
                          className="iam-back"
                          to={
                            "/iam/assignments?user=" +
                            encodeURIComponent(detail.accountId)
                          }
                        >
                          Manage Access
                        </Link>
                      )}
                      {detail.canViewActivity && (
                        <Link
                          className="iam-back"
                          to={
                            "/iam/activity?target=" +
                            encodeURIComponent(detail.accountId)
                          }
                        >
                          View Audit Logs
                        </Link>
                      )}
                      {detail.originalAffiliation && (
                        <Link className="iam-back" to="/iam/configuration">
                          Organization Explorer
                        </Link>
                      )}
                    </div>
                  </div>
                </div>
              </div>
            )}

            {profileTabs.map(
              ([section]) =>
                activeTab === section &&
                detail.profile && (
                  <IdentityProfileDetail
                    key={id + section}
                    detail={detail}
                    section={section}
                  />
                ),
            )}
            {activeTab === "affiliations" && (
              <IdentityAffiliations detail={detail} />
            )}
            {activeTab === "attributes" && (
              <UserAttributes key={id} detail={detail} />
            )}
            {activeTab === "relationships" && (
              <IdentityRelationships key={id} detail={detail} />
            )}
            {activeTab === "access" && (
              <div className="iam-section">
                <div className="iam-panel-heading">
                  <h2>
                    <ShieldCheck
                      size={16}
                      strokeWidth={1.65}
                      aria-hidden="true"
                    />
                    <span>Access &amp; responsibilities</span>
                  </h2>
                  <div className="iam-detail-actions">
                    <Link
                      className="iam-quiet-link"
                      to={
                        "/iam/user-access/" +
                        encodeURIComponent(detail.accountId)
                      }
                    >
                      Inspect Effective Access
                    </Link>
                    {canOpenAccess && (
                      <Link
                        className="iam-back"
                        to={
                          "/iam/assignments?user=" +
                          encodeURIComponent(detail.accountId)
                        }
                      >
                        Manage Access
                      </Link>
                    )}
                  </div>
                </div>
                <dl className="iam-data-list">
                  <div>
                    <dt>Default Access</dt>
                    <dd>{detail.defaultAccess}</dd>
                  </div>
                </dl>
                {canOpenAccess &&
                  (access.isPending ? (
                    <Loading label="Loading access profiles…" />
                  ) : access.isError ? (
                    <Feedback>{userError(access.error)}</Feedback>
                  ) : (
                    <>
                      {access.data.superuser && (
                        <Feedback tone="warning" className="mb-0">
                          Protected Superuser authority is active on this
                          account.
                        </Feedback>
                      )}
                      <IncludedPermissions
                        permissions={access.data.defaultPermissions}
                      />
                      <div className="iam-details-grid">
                        {[false, true].map((temporary) => {
                          const rows = access.data.assignments.filter(
                            (entry) => entry.temporary === temporary,
                          );
                          return (
                            <div
                              className="iam-data-list"
                              key={String(temporary)}
                            >
                              <strong>
                                {temporary
                                  ? "Temporary Access"
                                  : "Assigned Access Profiles"}
                              </strong>
                              {!rows.length && (
                                <p>
                                  {temporary
                                    ? "No temporary access received."
                                    : "No additional profiles."}
                                </p>
                              )}
                              {rows.slice(0, 8).map((entry) => (
                                <div key={entry.id}>
                                  <span>
                                    {entry.name}
                                    <IncludedPermissions
                                      permissions={entry.permissions}
                                    />
                                  </span>
                                  <div className="flex flex-wrap items-center gap-2">
                                    <AccessStatusPill status={entry.status} />
                                    <small>
                                      {scopeLabel(entry.scope)}
                                      {entry.expiresAt
                                        ? " · Until " +
                                          dateLabel(entry.expiresAt)
                                        : ""}
                                    </small>
                                  </div>
                                </div>
                              ))}
                            </div>
                          );
                        })}
                      </div>
                    </>
                  ))}
              </div>
            )}

            {activeTab === "activity" && detail.canViewActivity && (
              <div className="iam-section">
                <div className="iam-panel-heading">
                  <h2>
                    <History size={16} strokeWidth={1.65} aria-hidden="true" />
                    <span>Recent account activity</span>
                  </h2>
                  <Link
                    className="iam-quiet-link"
                    to={"/iam/activity?target=" + encodeURIComponent(id)}
                  >
                    View account history
                  </Link>
                </div>
                {activity.isPending ? (
                  <Loading label="Loading activity…" />
                ) : activity.isError ? (
                  <Feedback>{userError(activity.error)}</Feedback>
                ) : activity.data.length ? (
                  <ul className="iam-activity-list">
                    {activity.data.map((entry) => (
                      <li key={entry.id}>
                        <div>
                          <strong>
                            {historyLabels[entry.operation] ??
                              "Account activity"}
                          </strong>
                          {entry.reasonCode && (
                            <span>{reasonLabels[entry.reasonCode]}</span>
                          )}
                        </div>
                        <time
                          className="iam-identifier"
                          dateTime={entry.occurredAt}
                        >
                          {dateLabel(entry.occurredAt)}
                        </time>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p>No account activity recorded yet.</p>
                )}
              </div>
            )}
          </section>

          {action && detail.actions.includes(action) && (
            <AccountAction
              key={action}
              detail={detail}
              action={action}
              close={() => setAction(undefined)}
              complete={(message) => {
                setNotice(message);
                setAction(undefined);
              }}
            />
          )}
        </>
      )}
    </div>
  );
}
