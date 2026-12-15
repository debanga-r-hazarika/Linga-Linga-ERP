import { useState, type FormEvent } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router";
import type { IdentityRelationshipKind, UserDetail } from "@great/shared";
import { Button, Feedback, Field } from "../components/ui";
import {
  categoryLabels,
  useDirectory,
  userError,
  userHref,
  usersRequest,
} from "./api";
import { dateLabel } from "./access/api";

const labels: Record<IdentityRelationshipKind, string> = {
  parent: "Parent",
  guardian: "Guardian",
  reports_to: "Reports to",
};
const professional = ["staff", "faculty", "executive"];

export function IdentityRelationships({ detail }: { detail: UserDetail }) {
  const client = useQueryClient();
  const [editing, setEditing] = useState(false);
  const [ending, setEnding] = useState<string>();
  const [search, setSearch] = useState("");
  const [selected, setSelected] = useState<{ id: string; name: string }>();
  const [page, setPage] = useState(1);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const canAdd =
    detail.canManageRelationships &&
    (detail.category === "parent" || professional.includes(detail.category));
  const units = useDirectory(
    new URLSearchParams({
      search,
      page: String(page),
      status: "active",
      ...(detail.category === "parent" ? { category: "student" } : {}),
    }).toString(),
    editing,
  );
  const candidates = (units.data?.users ?? []).filter(
    (user) =>
      user.accountId !== detail.accountId &&
      (detail.category === "parent"
        ? user.category === "student"
        : professional.includes(user.category)),
  );

  async function change(body: object) {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await usersRequest(
        client,
        "/" + encodeURIComponent(detail.accountId) + "/relationships",
        {
          method: "POST",
          body: { ...body, revision: detail.revision },
        },
      );
      await client.invalidateQueries({ queryKey: ["iam", "user"] });
      setEditing(false);
      setSelected(undefined);
      setEnding(undefined);
      setNotice("Identity relationships updated.");
    } catch (failure) {
      setError(userError(failure));
    } finally {
      setBusy(false);
    }
  }
  async function add(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selected) return;
    const data = new FormData(event.currentTarget);
    const date = (key: string) => {
      const value = String(data.get(key) ?? "");
      return value ? new Date(value).toISOString() : undefined;
    };
    await change({
      action: "add",
      relatedId: selected.id,
      kind: detail.category === "parent" ? data.get("kind") : "reports_to",
      startsAt: date("startsAt"),
      expiresAt: date("expiresAt"),
    });
  }
  return (
    <div className="iam-section">
      <div className="iam-panel-heading">
        <h2>Identity relationships</h2>
        {canAdd && !editing && (
          <Button
            onClick={() => {
              setEditing(true);
              setNotice("");
            }}
          >
            Add relationship
          </Button>
        )}
      </div>
      {error && <Feedback>{error}</Feedback>}
      {notice && <Feedback tone="success">{notice}</Feedback>}
      {editing && (
        <form className="form-stack" onSubmit={(event) => void add(event)}>
          {detail.category === "parent" && (
            <label className="field">
              Relationship
              <select name="kind">
                <option value="parent">Parent</option>
                <option value="guardian">Guardian</option>
              </select>
            </label>
          )}
          <Field
            label={
              detail.category === "parent"
                ? "Search students"
                : "Search professional accounts"
            }
            value={search}
            onChange={(event) => {
              setSearch(event.target.value);
              setPage(1);
            }}
          />
          <label className="field">
            Related account
            <select
              required
              value={selected?.id ?? ""}
              onChange={(event) => {
                const selected = candidates.find(
                  (candidate) => candidate.accountId === event.target.value,
                );
                setSelected(
                  selected
                    ? {
                        id: selected.accountId,
                        name:
                          selected.fullName +
                          " · " +
                          selected.institutionalReference,
                      }
                    : undefined,
                );
              }}
            >
              <option value="">Choose an account</option>
              {selected &&
                !candidates.some(
                  (candidate) => candidate.accountId === selected.id,
                ) && <option value={selected.id}>{selected.name}</option>}
              {candidates.map((candidate) => (
                <option key={candidate.accountId} value={candidate.accountId}>
                  {candidate.fullName} · {candidate.institutionalReference}
                </option>
              ))}
            </select>
          </label>
          {units.data && (
            <div className="bulk-actions">
              <Button disabled={page <= 1} onClick={() => setPage(page - 1)}>
                Previous accounts
              </Button>
              <span>Page {page}</span>
              <Button
                disabled={page * units.data.pageSize >= units.data.count}
                onClick={() => setPage(page + 1)}
              >
                Next accounts
              </Button>
            </div>
          )}
          <div className="iam-details-grid">
            <Field
              label="Valid from (optional)"
              type="datetime-local"
              name="startsAt"
            />
            <Field
              label="Valid through (optional)"
              type="datetime-local"
              name="expiresAt"
            />
          </div>
          <div className="iam-form-actions">
            <Button
              disabled={busy}
              onClick={() => {
                setEditing(false);
                setSelected(undefined);
              }}
            >
              Cancel
            </Button>
            <Button
              disabled={busy || !selected}
              type="submit"
              variant="primary"
            >
              Add relationship
            </Button>
          </div>
        </form>
      )}
      {detail.relationships.length ? (
        <ul className="iam-activity-list">
          {detail.relationships.map((row) => {
            const current =
              !row.endedAt &&
              (!row.expiresAt || Date.parse(row.expiresAt) > Date.now());
            const label = row.outgoing
              ? row.kind === "reports_to"
                ? "Reports to"
                : "Student"
              : row.kind === "reports_to"
                ? "Direct report"
                : labels[row.kind];
            return (
              <li key={row.id}>
                <div>
                  <Link to={userHref(row.relatedId)}>
                    <strong>{row.fullName}</strong>
                  </Link>
                  <span>
                    {label} · {categoryLabels[row.category]} ·{" "}
                    {row.universityId}
                  </span>
                  <span>
                    {dateLabel(row.startsAt)}
                    {row.endedAt
                      ? " · Ended " + dateLabel(row.endedAt)
                      : row.expiresAt
                        ? " · Until " + dateLabel(row.expiresAt)
                        : ""}
                  </span>
                </div>
                {current &&
                  row.outgoing &&
                  detail.canManageRelationships &&
                  (ending === row.id ? (
                    <div className="bulk-actions">
                      <Button
                        disabled={busy}
                        onClick={() => setEnding(undefined)}
                      >
                        Keep relationship
                      </Button>
                      <Button
                        disabled={busy}
                        onClick={() =>
                          void change({ action: "end", relationshipId: row.id })
                        }
                      >
                        Confirm end
                      </Button>
                    </div>
                  ) : (
                    <Button onClick={() => setEnding(row.id)}>
                      End relationship
                    </Button>
                  ))}
              </li>
            );
          })}
        </ul>
      ) : (
        <p>No relationships recorded.</p>
      )}
    </div>
  );
}
