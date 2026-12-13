import { useQueryClient } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";
import { Button, Dialog, Feedback, Field } from "../../components/ui";
import { userError } from "../api";
import {
  accessRequest,
  dateLabel,
  refreshAccess,
  scopeLabel,
  type TemporaryAccess,
  useAccessQuery,
} from "./api";
import { AccessHeading, AccessLoad } from "./components";

export default function TemporaryAccessPage() {
  const query = useAccessQuery<TemporaryAccess>("/temporary");
  const [open, setOpen] = useState(false);
  const [sourceId, setSourceId] = useState("");
  const [removeId, setRemoveId] = useState("");
  const [review, setReview] = useState<{
    username: string;
    sourceId: string;
    profileId: string;
    expiresAt: string;
    startsAt?: string;
    reasonCode?: string;
  }>();
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const client = useQueryClient();
  const source = query.data?.sources.find((source) => source.id === sourceId);
  const removed = query.data?.entries.find((entry) => entry.id === removeId);
  function close() {
    if (!busy) {
      setOpen(false);
      setRemoveId("");
      setReview(undefined);
      setError("");
    }
  }
  function preview(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!source) return;
    const form = new FormData(event.currentTarget);
    const start = String(form.get("startsAt") ?? "");
    const end = new Date(String(form.get("expiresAt")));
    if (!Number.isFinite(end.getTime())) {
      setError("Enter a valid end time.");
      return;
    }
    setReview({
      username: String(form.get("username")).trim(),
      sourceId,
      profileId: String(form.get("profile")),
      ...(start ? { startsAt: new Date(start).toISOString() } : {}),
      expiresAt: end.toISOString(),
      ...(form.get("reason") ? { reasonCode: String(form.get("reason")) } : {}),
    });
    setError("");
  }
  async function apply() {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      if (removed)
        await accessRequest(client, "/temporary/" + removed.id + "/revoke", {
          method: "POST",
        });
      else if (review)
        await accessRequest(client, "/temporary", {
          method: "POST",
          body: review,
        });
      setNotice(
        removed ? "Temporary access removed." : "Temporary access granted.",
      );
      setOpen(false);
      setRemoveId("");
      setReview(undefined);
      await refreshAccess(client);
    } catch (failure) {
      setError(userError(failure));
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="iam-page">
      <AccessHeading
        title="Temporary Access"
        description="Review access you have granted or received."
        back={{ to: "/profile", label: "My Profile" }}
        actions={
          Boolean(query.data?.sources.length) && (
            <Button variant="primary" onClick={() => setOpen(true)}>
              Grant Temporary Access
            </Button>
          )
        }
      />
      {notice && <Feedback tone="success">{notice}</Feedback>}
      <AccessLoad pending={query.isPending} error={query.error}>
        {query.data && (
          <>
            <section className="iam-panel iam-section">
              <h2>Granted access</h2>
              {!query.data.entries.some((entry) => entry.outgoing) && (
                <p>You haven’t granted temporary access.</p>
              )}
              {!query.data.sources.length && (
                <p>None of your current assignments can be delegated.</p>
              )}
              <ul className="access-rows">
                {query.data.entries
                  .filter((entry) => entry.outgoing)
                  .map((entry) => (
                    <li key={entry.id}>
                      <div>
                        <strong>
                          {entry.title} · {entry.name}
                        </strong>
                        <div className="flex flex-wrap items-center gap-2 mt-1">
                          <span
                            className={
                              "iam-status " +
                              (entry.status === "Effective"
                                ? "iam-status-active"
                                : "")
                            }
                          >
                            <span aria-hidden="true" />
                            {entry.status}
                          </span>
                          <span>
                            {scopeLabel(entry.scope)} · Until{" "}
                            {dateLabel(entry.expiresAt)}
                          </span>
                        </div>
                      </div>
                      {entry.canRevoke && (
                        <Button onClick={() => setRemoveId(entry.id)}>
                          Remove Temporary Access
                        </Button>
                      )}
                    </li>
                  ))}
              </ul>
            </section>
            <section className="iam-panel iam-section">
              <h2>Received access</h2>
              {!query.data.entries.some((entry) => !entry.outgoing) && (
                <p>You haven’t received temporary access.</p>
              )}
              <ul className="access-rows">
                {query.data.entries
                  .filter((entry) => !entry.outgoing)
                  .map((entry) => (
                    <li key={entry.id}>
                      <div>
                        <strong>
                          {entry.title} from {entry.name}
                        </strong>
                        <div className="flex flex-wrap items-center gap-2 mt-1">
                          <span
                            className={
                              "iam-status " +
                              (entry.status === "Effective"
                                ? "iam-status-active"
                                : "")
                            }
                          >
                            <span aria-hidden="true" />
                            {entry.status}
                          </span>
                          <span>
                            {scopeLabel(entry.scope)} · Until{" "}
                            {dateLabel(entry.expiresAt)}
                          </span>
                        </div>
                      </div>
                    </li>
                  ))}
              </ul>
            </section>
          </>
        )}
      </AccessLoad>
      {(open || removed) && (
        <Dialog
          title={
            removed
              ? "Remove Temporary Access"
              : review
                ? "Review Temporary Access"
                : "Grant Temporary Access"
          }
          className="iam-dialog access-dialog"
          onClose={close}
        >
          {error && <Feedback>{error}</Feedback>}
          {removed || review ? (
            <div className="access-stack">
              {removed ? (
                <p>
                  End {removed.title} for {removed.name} now?
                </p>
              ) : (
                review && (
                  <dl className="iam-data-list">
                    <div>
                      <dt>Recipient</dt>
                      <dd>{review.username}</dd>
                    </div>
                    <div>
                      <dt>Access profile</dt>
                      <dd>
                        {
                          source?.profiles.find(
                            (profile) => profile.id === review.profileId,
                          )?.name
                        }
                      </dd>
                    </div>
                    <div>
                      <dt>Access Scope</dt>
                      <dd>{scopeLabel(source?.scope)}</dd>
                    </div>
                    <div>
                      <dt>Ends</dt>
                      <dd>{dateLabel(review.expiresAt)}</dd>
                    </div>
                  </dl>
                )
              )}
              <div className="iam-form-actions">
                <Button
                  disabled={busy}
                  onClick={removed ? close : () => setReview(undefined)}
                >
                  {removed ? "Cancel" : "Back"}
                </Button>
                <Button
                  disabled={busy}
                  variant={removed ? "danger" : "primary"}
                  onClick={() => void apply()}
                >
                  {removed
                    ? "Remove Temporary Access"
                    : "Grant Temporary Access"}
                </Button>
              </div>
            </div>
          ) : (
            <form className="access-stack" onSubmit={preview}>
              <Field
                label="Recipient username"
                name="username"
                required
                maxLength={32}
              />
              <label className="field">
                <span>Source assignment</span>
                <select
                  required
                  value={sourceId}
                  onChange={(event) => setSourceId(event.target.value)}
                >
                  <option value="">Choose an assignment</option>
                  {query.data?.sources.map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.title} · {scopeLabel(item.scope)}
                    </option>
                  ))}
                </select>
              </label>
              {source && (
                <>
                  <label className="field">
                    <span>Access profile</span>
                    <select name="profile" required defaultValue="">
                      <option value="">Choose a profile</option>
                      {source.profiles.map((item) => (
                        <option key={item.id} value={item.id}>
                          {item.name}
                        </option>
                      ))}
                    </select>
                  </label>
                  <p>Access Scope · {scopeLabel(source.scope)}</p>
                </>
              )}
              <div className="iam-form-grid">
                <Field
                  label="Starts at"
                  name="startsAt"
                  type="datetime-local"
                  hint="Leave blank to start now."
                />
                <Field
                  label="Ends at"
                  name="expiresAt"
                  type="datetime-local"
                  required
                />
              </div>
              <label className="field">
                <span>Reason (optional)</span>
                <select name="reason">
                  <option value="">Choose a reason</option>
                  <option value="operator_request">Operational request</option>
                  <option value="institutional_change">
                    Institutional change
                  </option>
                  <option value="access_review">Access review</option>
                </select>
              </label>
              <div className="iam-form-actions">
                <Button onClick={close}>Cancel</Button>
                <Button variant="primary" type="submit" disabled={!source}>
                  Review Changes
                </Button>
              </div>
            </form>
          )}
        </Dialog>
      )}
    </div>
  );
}
