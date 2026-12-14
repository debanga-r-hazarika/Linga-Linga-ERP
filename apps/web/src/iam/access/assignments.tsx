import { useIdentity } from "../../auth";
import { useQueryClient } from "@tanstack/react-query";
import { Clock, Plus, Search, ShieldCheck, UserRound } from "lucide-react";
import { useEffect, useState, type FormEvent } from "react";
import { Link, useSearchParams } from "react-router";
import type { IdentityCategory, ResourceScope } from "@great/shared";
import { Button, Dialog, Feedback, Field } from "../../components/ui";
import { categoryLabels, useDirectory, userError, userHref } from "../api";
import { AccessStatusPill } from "../components";
import {
  accessRequest,
  type AccountAccess,
  type Assignable,
  assignmentsRoot,
  dateLabel,
  refreshAccess,
  scopeLabel,
  temporaryRoot,
  useAccessQuery,
} from "./api";
import { AccessHeading, AccessLoad, IncludedPermissions } from "./components";

type Selection = {
  accountId: string;
  fullName: string;
  institutionalReference: string;
  category: IdentityCategory;
};
type ProfileAction =
  | { mode: "assign" }
  | {
      mode: "assistant";
      roleId: string;
      existingId?: string;
      target?: Selection;
    };
type AccountAction =
  | ProfileAction
  | { mode: "role"; id?: string; name?: string }
  | {
      mode: "confirm";
      title: string;
      consequences: string;
      path: string;
      confirm?: boolean;
    };

function PersonPicker({
  choose,
  value,
}: {
  choose: (person: Selection) => void;
  value?: string;
}) {
  const [term, setTerm] = useState("");
  const [search, setSearch] = useState("");
  useEffect(() => {
    const timer = setTimeout(() => setSearch(term.trim()), 140);
    return () => clearTimeout(timer);
  }, [term]);
  const directory = useDirectory(
    "search=" + encodeURIComponent(search),
    search.length > 0,
  );
  return (
    <div className="access-stack">
      <label className="iam-search">
        <Search size={15} strokeWidth={1.75} aria-hidden="true" />
        <span className="sr-only">Find a user</span>
        <input
          type="search"
          placeholder="Find a user by name, username or ID"
          value={term}
          maxLength={120}
          onChange={(event) => setTerm(event.target.value)}
        />
      </label>
      {search && (
        <AccessLoad pending={directory.isPending} error={directory.error}>
          {directory.data?.users.length ? (
            <ul className="access-user-results" aria-label="Matching users">
              {directory.data.users.map((person) => (
                <li key={person.accountId}>
                  <button
                    type="button"
                    aria-pressed={value === person.accountId}
                    onClick={() => choose(person)}
                  >
                    <strong>{person.fullName}</strong>
                    <span>
                      {person.institutionalReference} ·{" "}
                      {categoryLabels[person.category]}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <p className="iam-muted">No users match your search.</p>
          )}
        </AccessLoad>
      )}
    </div>
  );
}

function AssignmentDialog({
  account,
  action,
  close,
  done,
}: {
  account: AccountAccess;
  action: ProfileAction;
  close: () => void;
  done: (message: string) => void;
}) {
  const [assistant, setAssistant] = useState<Selection | undefined>(
    action.mode === "assistant" ? action.target : undefined,
  );
  const userId =
    action.mode === "assign" ? account.accountId : (assistant?.accountId ?? "");
  const opener = useAccessQuery<Assignable[]>(
    "/users/" + encodeURIComponent(userId) + "/options",
    Boolean(userId),
  );
  const [profileId, setProfileId] = useState("");
  const [scopeType, setScopeType] = useState("");
  const [classes, setClasses] = useState<IdentityCategory[]>([]);
  const [review, setReview] = useState<{
    profile: Assignable;
    scope: ResourceScope;
    startsAt?: string;
    expiresAt?: string;
  }>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const client = useQueryClient();
  const profile = opener.data?.find((item) => item.id === profileId);
  const currentScope =
    scopeType || (profile?.institutional ? "institution" : "self");
  const title =
    action.mode === "assign"
      ? "Assign Access"
      : action.existingId
        ? "Change Assistant Access"
        : "Add Assistant";
  const holder =
    action.mode === "assistant"
      ? account.roles.find((item) => item.id === action.roleId)
      : undefined;

  function check(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    if (!profile || (!profile.self && !profile.institutional)) {
      setError("Choose an available access profile.");
      return;
    }
    if (
      currentScope === "institution" &&
      profile.targetCategories.length > 0 &&
      !classes.length
    ) {
      setError("Choose at least one target category.");
      return;
    }
    const form = new FormData(event.currentTarget);
    const start = String(form.get("startsAt") ?? "");
    const end = String(form.get("expiresAt") ?? "");
    if (
      (start && !Number.isFinite(new Date(start).getTime())) ||
      (end && !Number.isFinite(new Date(end).getTime()))
    ) {
      setError("Enter valid dates and times.");
      return;
    }
    const scope: ResourceScope =
      currentScope === "self"
        ? { type: "self" }
        : {
            type: "institution",
            ...(profile.targetCategories.length
              ? { targetCategories: classes }
              : {}),
          };
    setReview({
      profile,
      scope,
      startsAt: start ? new Date(start).toISOString() : undefined,
      expiresAt: end ? new Date(end).toISOString() : undefined,
    });
  }

  async function submit() {
    if (!review || busy) return;
    setBusy(true);
    setError("");
    try {
      await accessRequest(
        client,
        action.mode === "assign"
          ? "/assignments"
          : "/assistants" + (action.existingId ? "/" + action.existingId : ""),
        {
          method:
            action.mode === "assistant" && action.existingId ? "PATCH" : "POST",
          body: {
            userId,
            profileId: review.profile.id,
            scope: review.scope,
            startsAt: review.startsAt,
            expiresAt: review.expiresAt,
            confirmed: confirm,
            ...(action.mode === "assistant"
              ? { responsibilityId: action.roleId }
              : {}),
          },
        },
      );
      await refreshAccess(client);
      done(
        action.mode === "assign"
          ? "Access assigned."
          : action.existingId
            ? "Assistant access updated."
            : "Assistant added with a separate access assignment.",
      );
    } catch (failure) {
      setError(userError(failure));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog
      title={
        review
          ? "Review " +
            (action.mode === "assign"
              ? "Access Assignment"
              : "Assistant Access")
          : title
      }
      className="iam-dialog access-dialog"
      onClose={() => {
        if (!busy) close();
      }}
    >
      <p>
        {action.mode === "assign"
          ? account.name + " · " + account.reference
          : "Supporting " + account.name + (holder ? " · " + holder.name : "")}
      </p>
      {error && <Feedback>{error}</Feedback>}
      {review ? (
        <div className="access-stack">
          <dl className="iam-data-list">
            <div>
              <dt>User</dt>
              <dd>{assistant?.fullName ?? account.name}</dd>
            </div>
            <div>
              <dt>Access profile</dt>
              <dd>{review.profile.name}</dd>
            </div>
            <div>
              <dt>Access scope</dt>
              <dd>{scopeLabel(review.scope)}</dd>
            </div>
            <div>
              <dt>Validity</dt>
              <dd>
                {review.startsAt
                  ? dateLabel(review.startsAt)
                  : "Starts immediately"}{" "}
                ·{" "}
                {review.expiresAt ? dateLabel(review.expiresAt) : "No end date"}
              </dd>
            </div>
          </dl>
          {review.profile.ultra && (
            <label className="access-choice">
              <input
                type="checkbox"
                checked={confirm}
                onChange={(event) => setConfirm(event.target.checked)}
              />
              I confirm this ultra-privileged assignment.
            </label>
          )}
          <div className="iam-form-actions">
            <Button
              disabled={busy}
              onClick={() => {
                setReview(undefined);
                setConfirm(false);
              }}
            >
              Back
            </Button>
            <Button
              variant="primary"
              disabled={busy || (review.profile.ultra && !confirm)}
              onClick={() => void submit()}
            >
              {title}
            </Button>
          </div>
        </div>
      ) : (
        <form className="access-stack" onSubmit={check}>
          {action.mode === "assistant" && !action.target && (
            <PersonPicker
              choose={(person) => {
                setAssistant(person);
                setProfileId("");
                setScopeType("");
                setClasses([]);
              }}
              value={assistant?.accountId}
            />
          )}
          {assistant && (
            <p>
              Assistant <strong>{assistant.fullName}</strong>
            </p>
          )}
          {userId && (
            <AccessLoad pending={opener.isPending} error={opener.error}>
              <label className="field">
                <span>Access profile</span>
                <select
                  value={profileId}
                  onChange={(event) => {
                    setProfileId(event.target.value);
                    setClasses([]);
                    setScopeType("");
                  }}
                >
                  <option value="">Choose a profile</option>
                  {opener.data
                    ?.filter(
                      (item) =>
                        (item.self || item.institutional) &&
                        (action.mode === "assign" || !item.ultra),
                    )
                    .map((item) => (
                      <option key={item.id} value={item.id}>
                        {item.name}
                        {item.ultra ? " · Ultra-privileged" : ""}
                      </option>
                    ))}
                </select>
              </label>
              {profile && (
                <>
                  <label className="field">
                    <span>Access Scope</span>
                    <select
                      value={currentScope}
                      onChange={(event) => setScopeType(event.target.value)}
                    >
                      {profile.self && (
                        <option value="self">Own account</option>
                      )}
                      {profile.institutional && (
                        <option value="institution">Institution</option>
                      )}
                    </select>
                  </label>
                  {currentScope === "institution" &&
                    profile.targetCategories.length > 0 && (
                      <fieldset className="access-fieldset">
                        <legend>Target categories</legend>
                        <div className="access-checks">
                          {profile.targetCategories.map((category) => (
                            <label className="access-choice" key={category}>
                              <input
                                type="checkbox"
                                checked={classes.includes(category)}
                                onChange={(event) =>
                                  setClasses((items) =>
                                    event.target.checked
                                      ? [...items, category]
                                      : items.filter(
                                          (item) => item !== category,
                                        ),
                                  )
                                }
                              />
                              {categoryLabels[category]}
                            </label>
                          ))}
                        </div>
                      </fieldset>
                    )}
                </>
              )}
            </AccessLoad>
          )}
          {action.mode === "assign" && (
            <div className="iam-form-grid">
              <Field
                label="Starts at"
                type="datetime-local"
                name="startsAt"
                hint="Leave blank for immediate access."
              />
              <Field
                label="Ends at"
                type="datetime-local"
                name="expiresAt"
                hint="Leave blank for no end date."
              />
            </div>
          )}
          <div className="iam-form-actions">
            <Button onClick={close}>Cancel</Button>
            <Button type="submit" variant="primary" disabled={!profile}>
              Review Changes
            </Button>
          </div>
        </form>
      )}
    </Dialog>
  );
}

function AccountDialog({
  account,
  action,
  close,
  done,
}: {
  account: AccountAccess;
  action: Exclude<AccountAction, ProfileAction>;
  close: () => void;
  done: (message: string) => void;
}) {
  const client = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [confirmation, setConfirmation] = useState(false);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const form = new FormData(event.currentTarget);
    setBusy(true);
    setError("");
    try {
      if (action.mode === "role") {
        await accessRequest(
          client,
          "/responsibilities" + (action.id ? "/" + action.id : ""),
          {
            method: action.id ? "PATCH" : "POST",
            body: { accountId: account.accountId, name: form.get("name") },
          },
        );
      } else
        await accessRequest(client, action.path, {
          method: "POST",
          body: { confirmed: confirmation },
        });
      await refreshAccess(client);
      done(
        action.mode === "role"
          ? "Responsibility saved."
          : "Access records updated.",
      );
    } catch (failure) {
      setError(userError(failure));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog
      title={
        action.mode === "role"
          ? action.id
            ? "Edit Responsibility"
            : "Add Responsibility"
          : action.title
      }
      className="iam-dialog"
      onClose={() => {
        if (!busy) close();
      }}
    >
      <form className="access-stack" onSubmit={(event) => void submit(event)}>
        {error && <Feedback>{error}</Feedback>}
        {action.mode === "role" ? (
          <Field
            label="Responsibility name"
            name="name"
            required
            maxLength={100}
            defaultValue={action.name}
            hint="A responsibility describes what the person does. Assign access separately."
          />
        ) : (
          <>
            <p>{action.consequences}</p>
            {action.confirm && (
              <label className="access-choice">
                <input
                  type="checkbox"
                  checked={confirmation}
                  onChange={(event) => setConfirmation(event.target.checked)}
                />
                I confirm removal of ultra-privileged access.
              </label>
            )}
          </>
        )}
        <div className="iam-form-actions">
          <Button disabled={busy} onClick={close}>
            Cancel
          </Button>
          <Button
            type="submit"
            variant={action.mode === "confirm" ? "danger" : "primary"}
            disabled={
              busy ||
              (action.mode === "confirm" && action.confirm && !confirmation)
            }
          >
            {action.mode === "role" ? "Save Responsibility" : action.title}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

export default function AssignmentsPage() {
  const [params, setParams] = useSearchParams();
  const id = params.get("user") ?? "";
  const query = useAccessQuery<AccountAccess>(
    "/users/" + encodeURIComponent(id),
    Boolean(id),
  );
  const account = query.data;
  const identity = useIdentity().data;
  const [action, setAction] = useState<AccountAction>();
  const [notice, setNotice] = useState("");
  function choose(person: Selection) {
    setNotice("");
    setAction(undefined);
    setParams({ user: person.accountId });
  }
  function done(message: string) {
    setNotice(message);
    setAction(undefined);
  }
  return (
    <div className="iam-page">
      <AccessHeading
        title="Access Assignments"
        description="Assign profiles, manage responsibilities and review when access takes effect."
        actions={
          <Link className="button button-secondary" to={temporaryRoot}>
            <Clock size={14.5} strokeWidth={1.65} aria-hidden="true" />
            <span>My Temporary Access</span>
          </Link>
        }
      />
      <section className="iam-panel iam-section">
        <h2>Choose a user</h2>
        <PersonPicker choose={choose} value={id} />
      </section>
      {notice && <Feedback tone="success">{notice}</Feedback>}
      {id && (
        <AccessLoad
          pending={query.isPending}
          error={query.error}
          retry={() => void query.refetch()}
        >
          {account && (
            <>
              <section className="iam-panel iam-section">
                <div className="access-section-header">
                  <div>
                    <Link
                      to={userHref(account.accountId)}
                      className="iam-quiet-link inline-flex items-center gap-1.5"
                    >
                      <UserRound
                        size={15}
                        strokeWidth={1.65}
                        aria-hidden="true"
                      />
                      <span>{account.name}</span>
                    </Link>
                    <p className="mt-0.5">
                      <span className="iam-identifier">
                        {account.reference}
                      </span>{" "}
                      · {categoryLabels[account.category]}
                    </p>
                  </div>
                  {account.canAssign && (
                    <Button
                      variant="primary"
                      onClick={() => setAction({ mode: "assign" })}
                    >
                      <Plus size={15} strokeWidth={1.75} aria-hidden="true" />
                      <span>Assign Access</span>
                    </Button>
                  )}
                </div>
                <div className="access-default-strip">
                  <ShieldCheck
                    size={17}
                    strokeWidth={1.65}
                    aria-hidden="true"
                  />
                  <div>
                    <strong>Default Access</strong>
                    <p>{account.defaultAccess ?? "Unavailable"}</p>
                    <IncludedPermissions
                      permissions={account.defaultPermissions}
                    />
                  </div>
                </div>
                {account.superuser && (
                  <Feedback tone="warning" className="mb-0">
                    Protected Superuser
                  </Feedback>
                )}
                <div className="access-section-header">
                  <h2>Assigned Access Profiles</h2>
                  {identity?.userAccess && (
                    <Link
                      className="iam-quiet-link"
                      to={"/iam/user-access/" + encodeURIComponent(id)}
                    >
                      Inspect Effective Access
                    </Link>
                  )}
                </div>
                {!account.assignments.some((entry) => !entry.temporary) && (
                  <p>No additional profile assignments.</p>
                )}
                <ul className="access-rows">
                  {account.assignments
                    .filter((entry) => !entry.temporary)
                    .map((entry) => (
                      <li key={entry.id}>
                        <div>
                          <div className="flex flex-wrap items-center gap-2">
                            <strong>{entry.name}</strong>
                            <AccessStatusPill status={entry.status} />
                          </div>
                          <span>
                            {scopeLabel(entry.scope)}
                            {entry.ultra ? " · Ultra-privileged" : ""}
                          </span>
                          <span>
                            From {dateLabel(entry.startsAt)}
                            {entry.expiresAt
                              ? " to " + dateLabel(entry.expiresAt)
                              : " · No end date"}
                          </span>
                          <IncludedPermissions
                            permissions={entry.permissions}
                          />
                        </div>
                        {entry.canRevoke && (
                          <Button
                            onClick={() =>
                              setAction({
                                mode: "confirm",
                                title: "Remove Access",
                                consequences:
                                  "Remove " +
                                  entry.name +
                                  " from " +
                                  account.name +
                                  "? Dependent Temporary Access will end.",
                                path: "/assignments/" + entry.id + "/revoke",
                                confirm: entry.ultra,
                              })
                            }
                          >
                            Remove Access
                          </Button>
                        )}
                      </li>
                    ))}
                </ul>
              </section>
              <section className="iam-panel iam-section">
                <h2>Temporary Access</h2>
                {!account.assignments.some((entry) => entry.temporary) && (
                  <p>No temporary access received.</p>
                )}
                <ul className="access-rows">
                  {account.assignments
                    .filter((entry) => entry.temporary)
                    .map((entry) => (
                      <li key={entry.id}>
                        <div>
                          <div className="flex flex-wrap items-center gap-2">
                            <strong>{entry.name}</strong>
                            <AccessStatusPill status={entry.status} />
                          </div>
                          <span>
                            {scopeLabel(entry.scope)}
                            {entry.expiresAt
                              ? " · Until " + dateLabel(entry.expiresAt)
                              : ""}
                          </span>
                          <IncludedPermissions
                            permissions={entry.permissions}
                          />
                        </div>
                        {entry.canRevoke && (
                          <Button
                            onClick={() =>
                              setAction({
                                mode: "confirm",
                                title: "Remove Temporary Access",
                                consequences: "End this temporary access now?",
                                path: "/temporary/" + entry.id + "/revoke",
                              })
                            }
                          >
                            Remove Temporary Access
                          </Button>
                        )}
                      </li>
                    ))}
                </ul>
              </section>
              <section className="iam-panel iam-section">
                <div className="access-section-header">
                  <h2>Responsibilities & Assistants</h2>
                  {account.canAssist && (
                    <Button onClick={() => setAction({ mode: "role" })}>
                      <Plus size={14.5} strokeWidth={1.75} aria-hidden="true" />
                      <span>Add Responsibility</span>
                    </Button>
                  )}
                </div>
                {!account.roles.some((role) => !role.endedAt) &&
                  !account.assistants.length && (
                    <p>
                      No active responsibilities or assistant relationships.
                    </p>
                  )}
                <ul className="access-rows">
                  {account.roles
                    .filter((role) => !role.endedAt)
                    .map((role) => (
                      <li key={role.id}>
                        <strong>{role.name}</strong>
                        {account.canAssist && (
                          <div className="access-actions">
                            {role.sourceModule === "iam" && (
                              <>
                                <Button
                                  onClick={() =>
                                    setAction({
                                      mode: "role",
                                      id: role.id,
                                      name: role.name,
                                    })
                                  }
                                >
                                  Edit
                                </Button>
                                <Button
                                  onClick={() =>
                                    setAction({
                                      mode: "confirm",
                                      title: "End Responsibility",
                                      consequences:
                                        "End " +
                                        role.name +
                                        " and remove only the assistant access assigned to this responsibility?",
                                      path:
                                        "/responsibilities/" + role.id + "/end",
                                    })
                                  }
                                >
                                  End
                                </Button>
                              </>
                            )}
                            <Button
                              onClick={() =>
                                setAction({
                                  mode: "assistant",
                                  roleId: role.id,
                                })
                              }
                            >
                              Add Assistant
                            </Button>
                          </div>
                        )}
                      </li>
                    ))}
                </ul>
                {account.assistants.length > 0 && (
                  <>
                    <h3>Assistant relationships</h3>
                    <ul className="access-rows">
                      {account.assistants.map((entry) => (
                        <li key={entry.id}>
                          <div>
                            <strong>
                              {entry.assistantName} supports {entry.name}
                            </strong>
                            <span>
                              {entry.responsibility} · {entry.profile}
                            </span>
                          </div>
                          {account.canAssist && (
                            <div className="access-actions">
                              {entry.accountId !== account.accountId && (
                                <Button
                                  onClick={() =>
                                    setAction({
                                      mode: "assistant",
                                      roleId: entry.responsibilityId,
                                      existingId: entry.id,
                                      target: {
                                        accountId: entry.accountId,
                                        fullName: entry.assistantName,
                                        institutionalReference: "",
                                        category: "staff",
                                      },
                                    })
                                  }
                                >
                                  Change Access
                                </Button>
                              )}
                              <Button
                                onClick={() =>
                                  setAction({
                                    mode: "confirm",
                                    title: "End Assistant Relationship",
                                    consequences:
                                      "Remove this relationship and its dedicated access? Other assignments will remain in place.",
                                    path: "/assistants/" + entry.id + "/end",
                                  })
                                }
                              >
                                End Relationship
                              </Button>
                            </div>
                          )}
                        </li>
                      ))}
                    </ul>
                  </>
                )}
              </section>
              {account.history.length > 0 && (
                <section className="iam-panel iam-section">
                  <h2>Recent access activity</h2>
                  <ul className="access-rows">
                    {account.history.map((entry, index) => (
                      <li key={entry.time + index}>
                        <strong>{entry.action}</strong>
                        <time>{dateLabel(entry.time)}</time>
                      </li>
                    ))}
                  </ul>
                </section>
              )}
              {action &&
                (action.mode === "assign" || action.mode === "assistant" ? (
                  <AssignmentDialog
                    account={account}
                    action={action}
                    close={() => setAction(undefined)}
                    done={done}
                  />
                ) : (
                  <AccountDialog
                    account={account}
                    action={action}
                    close={() => setAction(undefined)}
                    done={done}
                  />
                ))}
            </>
          )}
        </AccessLoad>
      )}
      {!id && (
        <div className="iam-panel iam-empty">
          <UserRound size={24} strokeWidth={1.65} aria-hidden="true" />
          <p>Choose a user to review their current access.</p>
        </div>
      )}
    </div>
  );
}

export { assignmentsRoot };
