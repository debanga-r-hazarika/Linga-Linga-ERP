import { useIdentity } from "../../auth";
import { useQueryClient } from "@tanstack/react-query";
import {
  ArrowLeft,
  Clock,
  Download,
  Plus,
  Search,
  ShieldCheck,
  SlidersHorizontal,
  UserRound,
  X,
} from "lucide-react";
import { useEffect, useState, type FormEvent } from "react";
import { Link, useSearchParams } from "react-router";
import type {
  AccessSimulationResult,
  AccountStatus,
  AssignmentLandscapeItem,
  IdentityCategory,
  ResourceScope,
} from "@great/shared";
import { Button, Dialog, Feedback, Field } from "../../components/ui";
import {
  categoryLabels,
  iamRequest,
  useDirectory,
  userError,
  userHref,
} from "../api";
import { AccessStatusPill, StatusBadge } from "../components";
import { ChartCard, DiffMetricStrip, DonutSummary } from "../charts";
import { WorkflowSteps } from "../workspace-components";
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
import {
  AccessHeading,
  AccessLoad,
  IncludedPermissions,
  PageControl,
} from "./components";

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
          placeholder="Find a user by name, username, ID, or email"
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
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <strong>{person.fullName}</strong>
                      {person.status !== "active" && (
                        <StatusBadge status={person.status} />
                      )}
                    </div>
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
  const [simResult, setSimResult] = useState<AccessSimulationResult>();
  const [simPending, setSimPending] = useState(false);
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

  async function check(event: FormEvent<HTMLFormElement>) {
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
    if (userId) {
      setSimPending(true);
      try {
        const sim = await iamRequest<AccessSimulationResult>(
          client,
          "/iam/user-access/simulate",
          {
            method: "POST",
            body: { userId, mode: "grant", profileId: profile.id, scope },
          },
        );
        setSimResult(sim);
      } catch {
        setSimResult(undefined);
      } finally {
        setSimPending(false);
      }
    }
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
      <WorkflowSteps
        steps={[
          { label: "1. Identity", state: userId ? "done" : "current" },
          {
            label: "2. Eligible Profiles",
            state: profile ? "done" : userId ? "current" : "pending",
          },
          {
            label: "3. Scope",
            state: review ? "done" : profile ? "current" : "pending",
          },
          {
            label: "4. Validity",
            state: review ? "done" : profile ? "current" : "pending",
          },
          {
            label: "5. Impact Review",
            state: review ? "current" : "pending",
          },
          {
            label: "6. Confirm",
            state:
              review && (!review.profile.ultra || confirm)
                ? "current"
                : "pending",
          },
        ]}
      />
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
          {simPending && (
            <p className="iam-muted">Calculating effective impact…</p>
          )}
          {simResult && (
            <div className="iam-subpanel">
              <strong>Projected effective access delta</strong>
              <DiffMetricStrip
                items={[
                  {
                    label: "Gained",
                    value: simResult.gained.length,
                    tone: "gain",
                  },
                  {
                    label: "Retained",
                    value: simResult.retained.length,
                    tone: "neutral",
                  },
                  {
                    label: "Lost",
                    value: simResult.lost.length,
                    tone: simResult.lost.length ? "loss" : "neutral",
                  },
                ]}
              />
            </div>
          )}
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
        <form className="access-stack" onSubmit={(event) => void check(event)}>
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

function AssignmentLandscape({
  onSelectUser,
}: {
  onSelectUser: (person: Selection) => void;
}) {
  const client = useQueryClient();
  const [search, setSearch] = useState("");
  const [term, setTerm] = useState("");
  const [category, setCategory] = useState("");
  const [sourceType, setSourceType] = useState("");
  const [status, setStatus] = useState("");
  const [scopeType, setScopeType] = useState("");
  const [page, setPage] = useState(1);
  const [exporting, setExporting] = useState(false);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [revoking, setRevoking] = useState<AssignmentLandscapeItem>();
  const [confirmUltra, setConfirmUltra] = useState(false);
  const [revokeError, setRevokeError] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const t = setTimeout(() => setTerm(search.trim()), 150);
    return () => clearTimeout(t);
  }, [search]);

  const queryParams = new URLSearchParams({
    page: String(page),
    pageSize: "25",
    ...(term ? { search: term } : {}),
    ...(category ? { category } : {}),
    ...(sourceType ? { sourceType } : {}),
    ...(status ? { status } : {}),
    ...(scopeType ? { scopeType } : {}),
  });

  const landscape = useAccessQuery<{
    items: AssignmentLandscapeItem[];
    count: number;
    page: number;
    pageSize: number;
  }>("/assignments?" + queryParams);

  const items = landscape.data?.items ?? [];

  async function exportLandscape() {
    setExporting(true);
    try {
      const response = await fetch(
        "/api/iam/access/assignments/export?" + queryParams,
        { method: "POST", credentials: "include" },
      );
      if (!response.ok) throw new Error("Unable to export assignments.");
      const blob = await response.blob();
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = "iam-access-assignments.xlsx";
      link.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    } finally {
      setExporting(false);
    }
  }

  async function confirmRevoke() {
    if (!revoking || busy) return;
    setBusy(true);
    setRevokeError("");
    try {
      await accessRequest(client, "/assignments/" + revoking.id + "/revoke", {
        method: "POST",
        body: { confirmed: confirmUltra },
      });
      await Promise.all([refreshAccess(client), landscape.refetch()]);
      setRevoking(undefined);
      setConfirmUltra(false);
    } catch (err) {
      setRevokeError(userError(err));
    } finally {
      setBusy(false);
    }
  }

  const activeCount = items.filter((i) => i.status === "Active").length;
  const scheduledCount = items.filter((i) => i.status === "Scheduled").length;
  const expiredCount = items.filter((i) => i.status === "Expired").length;
  const revokedOrInactive =
    items.length - activeCount - scheduledCount - expiredCount;

  return (
    <section
      className="iam-panel iam-section"
      aria-label="Assignment landscape"
    >
      <div className="iam-panel-heading">
        <div>
          <h2>Institutional assignment landscape</h2>
          <p className="iam-muted">
            Monitor direct grants, assistant delegations, and temporary access
            across active, scheduled, expired, and revoked states.
          </p>
        </div>
        <Button disabled={exporting} onClick={() => void exportLandscape()}>
          <Download size={15} strokeWidth={1.65} aria-hidden="true" />
          <span>
            {exporting ? "Preparing Excel…" : "Export assignments Excel"}
          </span>
        </Button>
      </div>

      {landscape.data && (
        <div className="iam-split-grid">
          <ChartCard
            title="Current page status breakdown"
            subtitle="Click a status chip or filter below"
          >
            <DonutSummary
              centerLabel="Matching"
              centerValue={landscape.data.count}
              segments={[
                {
                  id: "active",
                  label: "Active",
                  value: activeCount,
                  tone: "ok",
                  onSelect: () => {
                    setStatus(status === "active" ? "" : "active");
                    setPage(1);
                  },
                },
                {
                  id: "scheduled",
                  label: "Scheduled",
                  value: scheduledCount,
                  tone: "c2",
                  onSelect: () => {
                    setStatus(status === "scheduled" ? "" : "scheduled");
                    setPage(1);
                  },
                },
                {
                  id: "expired",
                  label: "Expired",
                  value: expiredCount,
                  tone: "warn",
                  onSelect: () => {
                    setStatus(status === "expired" ? "" : "expired");
                    setPage(1);
                  },
                },
                {
                  id: "revoked",
                  label: "Revoked / Inactive",
                  value: revokedOrInactive,
                  tone: "danger",
                  onSelect: () => {
                    setStatus(status === "revoked" ? "" : "revoked");
                    setPage(1);
                  },
                },
              ]}
            />
          </ChartCard>
          <ChartCard
            title="Assignment source distribution"
            subtitle="Direct grants vs assistant & temporary delegation"
          >
            <DonutSummary
              centerLabel="On page"
              centerValue={items.length}
              segments={[
                {
                  id: "direct",
                  label: "Direct assignment",
                  value: items.filter((i) => i.sourceType === "direct").length,
                  tone: "c1",
                  onSelect: () => {
                    setSourceType(sourceType === "direct" ? "" : "direct");
                    setPage(1);
                  },
                },
                {
                  id: "assistant",
                  label: "Assistant",
                  value: items.filter((i) => i.sourceType === "assistant")
                    .length,
                  tone: "c3",
                  onSelect: () => {
                    setSourceType(
                      sourceType === "assistant" ? "" : "assistant",
                    );
                    setPage(1);
                  },
                },
                {
                  id: "temporary",
                  label: "Temporary",
                  value: items.filter((i) => i.sourceType === "temporary")
                    .length,
                  tone: "c4",
                  onSelect: () => {
                    setSourceType(
                      sourceType === "temporary" ? "" : "temporary",
                    );
                    setPage(1);
                  },
                },
              ]}
            />
          </ChartCard>
        </div>
      )}

      {(() => {
        const activeFilterCount = [
          category,
          sourceType,
          status,
          scopeType,
        ].filter(Boolean).length;
        return (
          <>
            <div className="iam-toolbar iam-toolbar-directory org-toolbar">
              <label className="iam-search">
                <Search size={15} strokeWidth={1.75} aria-hidden="true" />
                <span className="sr-only">Search assignments</span>
                <input
                  type="search"
                  placeholder="Search user, ID, email, or profile name"
                  maxLength={120}
                  value={search}
                  onChange={(event) => {
                    setSearch(event.target.value);
                    setPage(1);
                  }}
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
              </div>
            </div>
            {filtersOpen && (
              <section
                className="iam-sn-filter-panel"
                aria-label="Filter assignments"
              >
                <header className="iam-sn-filter-header">
                  <div>
                    <strong>Filter assignments</strong>
                    <span className="iam-sn-filter-subtitle">
                      Narrow by identity category, source type, status, or scope
                    </span>
                  </div>
                  <button
                    type="button"
                    className="iam-close-btn"
                    aria-label="Close assignment filters"
                    onClick={() => setFiltersOpen(false)}
                  >
                    <X size={16} aria-hidden="true" />
                  </button>
                </header>
                <div className="iam-sn-form iam-audit-filter-body">
                  <div className="iam-details-grid">
                    <label className="field">
                      Identity category
                      <select
                        value={category}
                        onChange={(event) => {
                          setCategory(event.target.value);
                          setPage(1);
                        }}
                      >
                        <option value="">All categories</option>
                        {Object.entries(categoryLabels).map(([k, label]) => (
                          <option key={k} value={k}>
                            {label}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label className="field">
                      Source type
                      <select
                        value={sourceType}
                        onChange={(event) => {
                          setSourceType(event.target.value);
                          setPage(1);
                        }}
                      >
                        <option value="">All sources</option>
                        <option value="direct">Direct assignment</option>
                        <option value="assistant">
                          Assistant relationship
                        </option>
                        <option value="temporary">Temporary delegation</option>
                      </select>
                    </label>
                    <label className="field">
                      Status
                      <select
                        value={status}
                        onChange={(event) => {
                          setStatus(event.target.value);
                          setPage(1);
                        }}
                      >
                        <option value="">All statuses</option>
                        <option value="active">Active</option>
                        <option value="scheduled">Scheduled</option>
                        <option value="expired">Expired</option>
                        <option value="revoked">Revoked</option>
                      </select>
                    </label>
                    <label className="field">
                      Scope type
                      <select
                        value={scopeType}
                        onChange={(event) => {
                          setScopeType(event.target.value);
                          setPage(1);
                        }}
                      >
                        <option value="">All scopes</option>
                        <option value="self">Own account</option>
                        <option value="institution">Institution</option>
                        <option value="resource">
                          Organizational / resource
                        </option>
                      </select>
                    </label>
                  </div>
                  {(activeFilterCount > 0 || search) && (
                    <div className="iam-sn-footer">
                      <span className="iam-sn-limit-note">
                        {activeFilterCount > 0
                          ? `${activeFilterCount} active ${activeFilterCount === 1 ? "filter" : "filters"}`
                          : "Search filter active"}
                      </span>
                      <Button
                        type="button"
                        onClick={() => {
                          setSearch("");
                          setCategory("");
                          setSourceType("");
                          setStatus("");
                          setScopeType("");
                          setPage(1);
                        }}
                      >
                        Clear filters
                      </Button>
                    </div>
                  )}
                </div>
              </section>
            )}
          </>
        );
      })()}

      <AccessLoad
        pending={landscape.isPending}
        error={landscape.error}
        retry={() => void landscape.refetch()}
      >
        {items.length ? (
          <div className="iam-workspace-scroll">
            <table className="iam-table">
              <thead>
                <tr>
                  <th>Identity</th>
                  <th>Access profile</th>
                  <th>Source</th>
                  <th>Scope</th>
                  <th>Validity</th>
                  <th>Status</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>
                {items.map((item) => (
                  <tr key={item.id}>
                    <th scope="row">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <button
                          type="button"
                          className="iam-quiet-link"
                          onClick={() =>
                            onSelectUser({
                              accountId: item.accountId,
                              fullName: item.fullName,
                              institutionalReference:
                                item.institutionalReference,
                              category: item.category,
                            })
                          }
                        >
                          {item.fullName}
                        </button>
                        {item.accountStatus &&
                          item.accountStatus !== "active" && (
                            <StatusBadge status={item.accountStatus} />
                          )}
                      </div>
                      <small className="iam-muted">
                        <code>{item.institutionalReference}</code> ·{" "}
                        {categoryLabels[item.category]}
                      </small>
                    </th>
                    <td>
                      <strong>{item.profileName}</strong>
                      {item.responsibilityName && (
                        <small className="iam-muted">
                          Role: {item.responsibilityName}
                        </small>
                      )}
                    </td>
                    <td className="iam-capitalize">{item.sourceType}</td>
                    <td>{scopeLabel(item.scope)}</td>
                    <td>
                      {dateLabel(item.startsAt)}
                      {item.expiresAt
                        ? " → " + dateLabel(item.expiresAt)
                        : " · Open-ended"}
                    </td>
                    <td>
                      <AccessStatusPill status={item.status} />
                    </td>
                    <td>
                      <div className="iam-row-actions">
                        <Button
                          onClick={() =>
                            onSelectUser({
                              accountId: item.accountId,
                              fullName: item.fullName,
                              institutionalReference:
                                item.institutionalReference,
                              category: item.category,
                            })
                          }
                        >
                          Manage
                        </Button>
                        {item.canRevoke && (
                          <Button
                            onClick={() => {
                              setRevokeError("");
                              setConfirmUltra(false);
                              setRevoking(item);
                            }}
                          >
                            Revoke
                          </Button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="iam-muted">No assignments match these filters.</p>
        )}
        {landscape.data && (
          <PageControl
            page={landscape.data.page}
            pageSize={landscape.data.pageSize}
            count={landscape.data.count}
            onChange={setPage}
          />
        )}
      </AccessLoad>

      {revoking && (
        <Dialog
          title={"Revoke " + revoking.profileName}
          className="iam-dialog"
          onClose={() => {
            if (!busy) setRevoking(undefined);
          }}
        >
          <p>
            Remove <strong>{revoking.profileName}</strong> from{" "}
            <strong>{revoking.fullName}</strong> (
            {revoking.institutionalReference})? Any dependent temporary
            delegations will also end.
          </p>
          <label className="access-choice">
            <input
              type="checkbox"
              checked={confirmUltra}
              onChange={(event) => setConfirmUltra(event.target.checked)}
            />
            {revoking.profilePolicy === "protected"
              ? "I confirm removal of ultra-privileged access."
              : "I confirm revoking this access assignment."}
          </label>
          {revokeError && <Feedback>{revokeError}</Feedback>}
          <div className="iam-form-actions">
            <Button disabled={busy} onClick={() => setRevoking(undefined)}>
              Cancel
            </Button>
            <Button
              variant="danger"
              disabled={busy || !confirmUltra}
              onClick={() => void confirmRevoke()}
            >
              Confirm revocation
            </Button>
          </div>
        </Dialog>
      )}
    </section>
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
  const [pickerOpen, setPickerOpen] = useState(false);
  const [notice, setNotice] = useState("");
  function choose(person: Selection) {
    setNotice("");
    setAction(undefined);
    setPickerOpen(false);
    setParams({ user: person.accountId });
  }
  function done(message: string) {
    setNotice(message);
    setAction(undefined);
  }
  return (
    <div className="iam-page">
      {id && (
        <button
          type="button"
          className="iam-back"
          onClick={() => {
            setNotice("");
            setAction(undefined);
            setParams({});
          }}
        >
          <ArrowLeft size={15} strokeWidth={1.75} aria-hidden="true" />
          <span>All assignments</span>
        </button>
      )}
      <AccessHeading
        title="Access Assignments"
        description="Assign profiles, manage responsibilities and review when access takes effect."
        actions={
          <div className="bulk-actions">
            {!id && (
              <Button variant="primary" onClick={() => setPickerOpen(true)}>
                <Plus size={15} strokeWidth={1.75} aria-hidden="true" />
                <span>Assign to User</span>
              </Button>
            )}
            <Link className="button button-secondary" to={temporaryRoot}>
              <Clock size={14.5} strokeWidth={1.65} aria-hidden="true" />
              <span>My Temporary Access</span>
            </Link>
          </div>
        }
      />
      {pickerOpen && (
        <Dialog
          title="Choose a user"
          className="iam-dialog"
          onClose={() => setPickerOpen(false)}
        >
          <p className="iam-muted">
            Search by name, username, institutional ID, or email to inspect or
            assign access.
          </p>
          <PersonPicker choose={choose} value={id} />
        </Dialog>
      )}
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
                    <div className="flex flex-wrap items-center gap-2">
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
                      <StatusBadge status={account.state as AccountStatus} />
                    </div>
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
                {account.state !== "active" && (
                  <Feedback tone="warning">
                    This account is currently {account.state}. Access
                    assignments remain on record but do not grant access while{" "}
                    {account.state}.
                  </Feedback>
                )}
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
      {!id && <AssignmentLandscape onSelectUser={choose} />}
    </div>
  );
}

export { assignmentsRoot };
