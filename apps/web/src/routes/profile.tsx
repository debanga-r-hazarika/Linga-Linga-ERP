import { Clock3, Monitor, Moon, Sun } from "lucide-react";
import { useState } from "react";
import { useAppearance } from "../appearance";
import {
  AuthError,
  useAuthentication,
  useIdentity,
  useOwnedSessions,
  type OwnedSession,
} from "../auth";
import { PasswordForm } from "../components/password-form";
import {
  Avatar,
  Button,
  Dialog,
  Feedback,
  Loading,
  PageHeader,
} from "../components/ui";
import { categoryLabels, institution } from "../institution";

const date = new Intl.DateTimeFormat(institution.locale, {
  dateStyle: "medium",
  timeStyle: "short",
  timeZone: institution.timeZone,
});
type Target = OwnedSession | "all";

function Sessions({ accountId }: { accountId: string }) {
  const sessions = useOwnedSessions(accountId);
  const { revokeSession, signOut } = useAuthentication();
  const [target, setTarget] = useState<Target | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  async function confirm() {
    if (!target || busy) return;
    setBusy(true);
    setError("");
    try {
      if (target === "all") await signOut(true);
      else {
        await revokeSession(target);
        setNotice("Session revoked.");
        requestAnimationFrame(() =>
          document.getElementById("sessions-title")?.focus(),
        );
      }
      setTarget(null);
    } catch (failure) {
      if (failure instanceof AuthError && failure.status === 404) {
        setTarget(null);
        setNotice("That session has already ended.");
      } else setError("We couldn’t end the session. Try again.");
    } finally {
      setBusy(false);
    }
  }
  const title =
    target === "all"
      ? "Sign out from all devices?"
      : target?.current
        ? "Sign out of this session?"
        : "Revoke this session?";
  return (
    <section
      className="panel profile-panel"
      id="sessions"
      aria-labelledby="sessions-title"
    >
      <div className="panel-header">
        <div>
          <h2 id="sessions-title" tabIndex={-1}>
            Active sessions
          </h2>
          <p>
            Review where your account is signed in. Times use{" "}
            {institution.timeZone}.
          </p>
        </div>
        {sessions.data?.length ? (
          <Button
            variant="secondary"
            onClick={() => {
              setError("");
              setTarget("all");
            }}
          >
            Sign out from all devices
          </Button>
        ) : null}
      </div>
      {notice && <Feedback tone="success">{notice}</Feedback>}
      {sessions.isPending ? (
        <Loading label="Loading sessions…" />
      ) : sessions.isError ? (
        <>
          <Feedback>We couldn’t load your sessions.</Feedback>
          <Button onClick={() => void sessions.refetch()}>Try again</Button>
        </>
      ) : sessions.data.length ? (
        <ul className="session-list">
          {[...sessions.data]
            .sort(
              (a, b) =>
                Number(b.current) - Number(a.current) ||
                b.createdAt.localeCompare(a.createdAt),
            )
            .map((session) => (
              <li key={session.id}>
                <Clock3 className="session-icon" size={19} aria-hidden="true" />
                <div className="session-data">
                  <strong>
                    {session.current ? "Current session" : "Other session"}
                  </strong>
                  <span>
                    Started{" "}
                    <time dateTime={session.createdAt}>
                      {date.format(new Date(session.createdAt))}
                    </time>
                  </span>
                  <span>
                    Expires{" "}
                    <time dateTime={session.expiresAt}>
                      {date.format(new Date(session.expiresAt))}
                    </time>
                  </span>
                </div>
                <Button
                  aria-label={
                    session.current
                      ? "Sign out of current session"
                      : "Revoke session started " +
                        date.format(new Date(session.createdAt))
                  }
                  onClick={() => {
                    setError("");
                    setNotice("");
                    setTarget(session);
                  }}
                >
                  {session.current ? "Sign out" : "Revoke"}
                </Button>
              </li>
            ))}
        </ul>
      ) : (
        <p className="empty">There are no active sessions to display.</p>
      )}
      {target && (
        <Dialog
          title={title}
          onClose={() => {
            if (!busy) setTarget(null);
          }}
        >
          <p>
            {target === "all"
              ? "This ends every active session, including this one. Sign in again to return to the ERP."
              : target.current
                ? "You’ll need to sign in again to continue on this device."
                : "That session will lose access immediately. This session will stay signed in."}
          </p>
          {error && <Feedback>{error}</Feedback>}
          <div className="dialog-actions">
            <Button autoFocus disabled={busy} onClick={() => setTarget(null)}>
              Cancel
            </Button>
            <Button
              variant="danger"
              disabled={busy}
              onClick={() => void confirm()}
            >
              {busy
                ? "Ending session…"
                : target === "all" || target.current
                  ? "Sign out"
                  : "Revoke session"}
            </Button>
          </div>
        </Dialog>
      )}
    </section>
  );
}
const modes = [
  { value: "light", Icon: Sun },
  { value: "dark", Icon: Moon },
  { value: "system", Icon: Monitor },
] as const;
export default function Profile() {
  const person = useIdentity().data;
  const { appearance, setAppearance } = useAppearance();
  const [passwordOpen, setPasswordOpen] = useState(false);
  if (!person) return null;
  return (
    <div className="page-flow">
      <PageHeader
        title="My Profile"
        description="View your institutional details and manage your account."
      />
      <div className="profile-layout">
        <nav className="profile-nav" aria-label="On this page">
          <a href="#details">Profile details</a>
          <a href="#security">Account security</a>
          <a href="#sessions">Active sessions</a>
          <a href="#preferences">Preferences</a>
        </nav>
        <div className="profile-sections">
          <section
            className="panel profile-panel"
            id="details"
            aria-labelledby="details-title"
          >
            <div className="panel-header">
              <div>
                <h2 id="details-title">Profile details</h2>
                <p>Personal and institutional information</p>
              </div>
            </div>
            <div className="profile-person">
              <Avatar name={person.displayName} large />
              <div>
                <strong>{person.displayName}</strong>
                <p>
                  {categoryLabels[person.category]} · {institution.name}
                </p>
              </div>
            </div>
            <dl className="facts">
              <div>
                <dt>Full name</dt>
                <dd>{person.displayName}</dd>
              </div>
              <div>
                <dt>Institution</dt>
                <dd>{institution.name}</dd>
              </div>
              <div>
                <dt>Institutional identifier</dt>
                <dd>{person.institutionalReference}</dd>
              </div>
              <div>
                <dt>Identity category</dt>
                <dd>{categoryLabels[person.category]}</dd>
              </div>
            </dl>
          </section>
          <section
            className="panel profile-panel"
            id="security"
            aria-labelledby="security-title"
          >
            <div className="panel-header">
              <div>
                <h2 id="security-title">Account security</h2>
                <p>Review your sign-in details or change your password.</p>
              </div>
              <Button
                onClick={() => setPasswordOpen(!passwordOpen)}
                aria-expanded={passwordOpen}
                aria-controls={passwordOpen ? "change-password" : undefined}
              >
                {passwordOpen ? "Close password form" : "Change password"}
              </Button>
            </div>
            <dl className="facts">
              <div>
                <dt>Username</dt>
                <dd>{person.username}</dd>
              </div>
              <div>
                <dt>Account status</dt>
                <dd className="account-status">{person.state}</dd>
              </div>
            </dl>
            {passwordOpen && (
              <div className="password-section" id="change-password">
                <p>Updating your password signs you out from all devices.</p>
                <PasswordForm />
              </div>
            )}
          </section>
          <Sessions accountId={person.accountId} />
          <section
            className="panel profile-panel"
            id="preferences"
            aria-labelledby="preferences-title"
          >
            <div className="panel-header">
              <div>
                <h2 id="preferences-title">Preferences</h2>
                <p>Appearance applies to this browser only.</p>
              </div>
            </div>
            <fieldset className="appearance-options">
              <legend>Appearance</legend>
              {modes.map(({ value, Icon }) => (
                <label className="appearance-option" key={value}>
                  <input
                    type="radio"
                    name="appearance"
                    value={value}
                    checked={appearance === value}
                    onChange={() => setAppearance(value)}
                  />
                  <Icon size={17} aria-hidden="true" />
                  <span>{value}</span>
                </label>
              ))}
            </fieldset>
          </section>
        </div>
      </div>
    </div>
  );
}
