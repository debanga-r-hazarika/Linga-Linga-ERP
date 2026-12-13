import {
  Clock,
  IdCard,
  KeyRound,
  LockKeyhole,
  LogOut,
  Monitor,
  MonitorSmartphone,
  Moon,
  SlidersHorizontal,
  Sun,
} from "lucide-react";
import { useState } from "react";
import { Link } from "react-router";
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
  Badge,
  Button,
  Card,
  Dialog,
  Feedback,
  Loading,
} from "../components/ui";
import { categoryLabels, institution } from "../institution";
import { cn } from "../lib/utils";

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
    <Card
      variant="elevated"
      className="p-4 sm:p-5 flex flex-col gap-3.5 scroll-mt-16"
      id="sessions"
      aria-labelledby="sessions-title"
    >
      <header className="flex flex-col sm:flex-row sm:items-start justify-between gap-2.5">
        <div>
          <h2
            id="sessions-title"
            tabIndex={-1}
            className="text-[16px] leading-6 font-semibold tracking-[-0.01em] text-foreground"
          >
            Active sessions
          </h2>
          <p className="text-[12.5px] leading-[18px] text-muted-foreground mt-0.5">
            Where you’re signed in ({institution.timeZone}).
          </p>
        </div>
        {sessions.data?.length ? (
          <Button
            variant="secondary"
            size="sm"
            className="text-destructive hover:bg-danger-surface hover:text-danger-text hover:border-destructive/30 w-full sm:w-auto shrink-0"
            onClick={() => {
              setError("");
              setTarget("all");
            }}
          >
            <LogOut size={14} strokeWidth={1.65} aria-hidden="true" />
            <span>Sign out from all devices</span>
          </Button>
        ) : null}
      </header>

      {notice && (
        <Feedback tone="success" className="mb-0">
          {notice}
        </Feedback>
      )}

      {sessions.isPending ? (
        <Loading label="Loading sessions…" />
      ) : sessions.isError ? (
        <div className="flex flex-col items-start gap-2.5">
          <Feedback className="mb-0 w-full">
            We couldn’t load your sessions.
          </Feedback>
          <Button size="sm" onClick={() => void sessions.refetch()}>
            Try again
          </Button>
        </div>
      ) : sessions.data.length ? (
        <ul className="list-none p-0 m-0 flex flex-col gap-2.5">
          {[...sessions.data]
            .sort(
              (a, b) =>
                Number(b.current) - Number(a.current) ||
                b.createdAt.localeCompare(a.createdAt),
            )
            .map((session) => (
              <li
                key={session.id}
                className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 p-3 rounded-DEFAULT bg-surface-container-low border border-border"
              >
                <div className="flex items-start gap-2.5 min-w-0">
                  <span className="w-8 h-8 rounded-DEFAULT bg-card border border-border text-primary flex items-center justify-center shrink-0">
                    <Clock size={15} strokeWidth={1.65} aria-hidden="true" />
                  </span>
                  <div className="flex flex-col gap-0.5 min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <strong className="text-[13.5px] leading-5 font-semibold text-foreground">
                        {session.current ? "Current session" : "Other session"}
                      </strong>
                      {session.current && (
                        <Badge variant="status">This browser</Badge>
                      )}
                    </div>
                    <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 font-mono text-[11.5px] sm:text-[12px] leading-4 text-muted-foreground tabular-nums">
                      <span>
                        Started{" "}
                        <time dateTime={session.createdAt}>
                          {date.format(new Date(session.createdAt))}
                        </time>
                      </span>
                      <span className="hidden sm:inline" aria-hidden="true">
                        ·
                      </span>
                      <span>
                        Expires{" "}
                        <time dateTime={session.expiresAt}>
                          {date.format(new Date(session.expiresAt))}
                        </time>
                      </span>
                    </div>
                  </div>
                </div>

                <Button
                  variant="secondary"
                  size="sm"
                  className="w-full sm:w-auto shrink-0"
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
        <p className="text-[13px] text-muted-foreground">
          There are no active sessions to display.
        </p>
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
            <Button
              size="sm"
              autoFocus
              disabled={busy}
              onClick={() => setTarget(null)}
            >
              Cancel
            </Button>
            <Button
              variant="danger"
              size="sm"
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
    </Card>
  );
}

const modes = [
  { value: "light", label: "Light", Icon: Sun },
  { value: "dark", label: "Dark", Icon: Moon },
  { value: "system", label: "System", Icon: Monitor },
] as const;

const sections = [
  { id: "details", label: "Profile details", Icon: IdCard },
  { id: "security", label: "Account security", Icon: LockKeyhole },
  { id: "sessions", label: "Active sessions", Icon: MonitorSmartphone },
  { id: "preferences", label: "Preferences", Icon: SlidersHorizontal },
] as const;

export default function Profile() {
  const person = useIdentity().data;
  const { appearance, setAppearance } = useAppearance();
  const [passwordOpen, setPasswordOpen] = useState(false);
  const [activeSection, setActiveSection] = useState<string>("details");
  if (!person) return null;

  const statusTone =
    person.state === "active"
      ? "status"
      : person.state === "suspended"
        ? "warning"
        : "danger";

  return (
    <div className="flex flex-col gap-4">
      {/* Compact Unboxed Page Heading */}
      <header className="flex flex-col gap-0.5 pb-1">
        <h1 className="font-display text-[26px] leading-[32px] lg:text-[32px] lg:leading-[38px] tracking-[-0.015em] text-foreground font-normal">
          My Profile
        </h1>
        <p className="text-[13px] leading-[19px] text-muted-foreground">
          Your details, sign-in settings, and theme.
        </p>
      </header>

      {/* Section Sub-navigation + Stacked Profile Cards */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
        {/* Mobile Scrollable Section Anchor Pills */}
        <nav
          className="lg:hidden flex items-center gap-1.5 overflow-x-auto pb-0.5"
          aria-label="On this page"
        >
          {sections.map(({ id, label, Icon }) => {
            const selected = activeSection === id;
            return (
              <a
                key={id}
                href={"#" + id}
                onClick={() => setActiveSection(id)}
                className={cn(
                  "inline-flex items-center gap-1.5 px-2.5 py-1 min-h-[32px] rounded-full text-[12px] font-semibold whitespace-nowrap shrink-0 no-underline transition-colors duration-120 ease-out",
                  selected
                    ? "bg-primary text-primary-foreground"
                    : "bg-card text-muted-foreground border border-border hover:bg-surface-container-low hover:text-foreground",
                )}
              >
                <Icon size={13} strokeWidth={1.65} aria-hidden="true" />
                <span>{label}</span>
              </a>
            );
          })}
        </nav>

        {/* Desktop Left Sticky Anchor Rail */}
        <nav
          className="hidden lg:flex lg:col-span-3 bg-card border border-border rounded-md p-1.5 flex-col gap-0.5 sticky top-18"
          aria-label="Profile sections"
        >
          {sections.map(({ id, label, Icon }) => {
            const selected = activeSection === id;
            return (
              <a
                key={id}
                href={"#" + id}
                onClick={() => setActiveSection(id)}
                className={cn(
                  "flex items-center gap-2 px-2.5 py-1.5 min-h-[34px] rounded-DEFAULT text-[13px] leading-[18px] no-underline transition-colors duration-120 ease-out",
                  selected
                    ? "bg-surface-container-low text-primary font-semibold"
                    : "text-muted-foreground hover:bg-surface-container-low hover:text-foreground",
                )}
              >
                <Icon
                  size={15}
                  strokeWidth={1.65}
                  aria-hidden="true"
                  className="shrink-0"
                />
                <span>{label}</span>
              </a>
            );
          })}
        </nav>

        {/* Stacked Profile Cards */}
        <div className="lg:col-span-9 flex flex-col gap-4 min-w-0">
          {/* 1. Profile details */}
          <Card
            variant="elevated"
            className="p-4 sm:p-5 flex flex-col gap-3.5 scroll-mt-16"
            id="details"
            aria-labelledby="details-title"
          >
            <header className="flex items-center justify-between gap-3">
              <h2
                id="details-title"
                className="text-[16px] leading-6 font-semibold tracking-[-0.01em] text-foreground"
              >
                Profile details
              </h2>
              <Badge variant={statusTone} dot className="capitalize shrink-0">
                {person.state === "active" ? "Verified Identity" : person.state}
              </Badge>
            </header>

            <div className="flex items-center gap-3 p-3 rounded-DEFAULT bg-surface-container-low">
              <Avatar name={person.displayName} large />
              <div className="min-w-0">
                <div className="text-[14px] leading-5 font-semibold text-foreground truncate">
                  {person.displayName}
                </div>
                <p className="text-[12px] leading-4 text-muted-foreground truncate">
                  {categoryLabels[person.category]} · {institution.name}
                </p>
              </div>
            </div>

            <dl className="grid grid-cols-1 md:grid-cols-2 gap-3.5 pt-3 border-t border-border">
              <div className="flex flex-col gap-0.5">
                <dt className="text-[10.5px] leading-4 font-semibold uppercase tracking-[0.04em] text-muted-foreground">
                  Full name
                </dt>
                <dd className="text-[13.5px] leading-5 font-medium text-foreground">
                  {person.displayName}
                </dd>
              </div>
              <div className="flex flex-col gap-0.5">
                <dt className="text-[10.5px] leading-4 font-semibold uppercase tracking-[0.04em] text-muted-foreground">
                  Institution
                </dt>
                <dd className="text-[13.5px] leading-5 font-medium text-foreground">
                  {institution.name}
                </dd>
              </div>
              <div className="flex flex-col gap-0.5">
                <dt className="text-[10.5px] leading-4 font-semibold uppercase tracking-[0.04em] text-muted-foreground">
                  University ID
                </dt>
                <dd className="font-mono text-[12.5px] leading-4 font-medium text-foreground tabular-nums">
                  {person.institutionalReference}
                </dd>
              </div>
              <div className="flex flex-col gap-0.5">
                <dt className="text-[10.5px] leading-4 font-semibold uppercase tracking-[0.04em] text-muted-foreground">
                  Category
                </dt>
                <dd className="text-[13.5px] leading-5 font-medium text-foreground">
                  {categoryLabels[person.category]}
                </dd>
              </div>
            </dl>
          </Card>

          {/* 2. Account security */}
          <Card
            variant="elevated"
            className="p-4 sm:p-5 flex flex-col gap-3.5 scroll-mt-16"
            id="security"
            aria-labelledby="security-title"
          >
            <header className="flex flex-col sm:flex-row sm:items-start justify-between gap-2.5">
              <div>
                <h2
                  id="security-title"
                  className="text-[16px] leading-6 font-semibold tracking-[-0.01em] text-foreground"
                >
                  Account security
                </h2>
                <p className="text-[12.5px] leading-[18px] text-muted-foreground mt-0.5">
                  Sign-in username and password settings.
                </p>
              </div>
              <Button
                variant="secondary"
                size="sm"
                className="w-full sm:w-auto shrink-0"
                onClick={() => setPasswordOpen(!passwordOpen)}
                aria-expanded={passwordOpen}
                aria-controls={passwordOpen ? "change-password" : undefined}
              >
                <KeyRound size={14} strokeWidth={1.65} aria-hidden="true" />
                <span>
                  {passwordOpen ? "Close password form" : "Change password"}
                </span>
              </Button>
            </header>

            <dl className="grid grid-cols-1 md:grid-cols-2 gap-3.5 pt-3 border-t border-border">
              <div className="flex flex-col gap-1">
                <dt className="text-[10.5px] leading-4 font-semibold uppercase tracking-[0.04em] text-muted-foreground">
                  Username
                </dt>
                <dd className="flex flex-wrap items-center gap-2">
                  <span className="font-mono text-[12.5px] leading-4 font-medium text-foreground">
                    {person.username}
                  </span>
                  <Link
                    className="inline-flex items-center gap-1 px-2 py-0.5 min-h-[26px] rounded-DEFAULT bg-surface-container-low border border-border text-[11.5px] font-semibold text-foreground hover:border-primary no-underline transition-colors duration-120 ease-out"
                    to="/profile/temporary-access"
                  >
                    <Clock size={12} strokeWidth={1.65} aria-hidden="true" />
                    <span>Temporary Access</span>
                  </Link>
                </dd>
              </div>
              <div className="flex flex-col gap-1">
                <dt className="text-[10.5px] leading-4 font-semibold uppercase tracking-[0.04em] text-muted-foreground">
                  Account status
                </dt>
                <dd>
                  <Badge variant={statusTone} dot className="capitalize">
                    {person.state}
                  </Badge>
                </dd>
              </div>
            </dl>

            {passwordOpen && (
              <div
                className="pt-3.5 border-t border-border flex flex-col gap-2.5 max-w-sm"
                id="change-password"
              >
                <p className="text-[12.5px] leading-[18px] text-muted-foreground">
                  Changing your password signs you out of all devices.
                </p>
                <PasswordForm />
              </div>
            )}
          </Card>

          {/* 3. Active sessions */}
          <Sessions accountId={person.accountId} />

          {/* 4. Preferences */}
          <Card
            variant="elevated"
            className="p-4 sm:p-5 flex flex-col gap-3.5 scroll-mt-16"
            id="preferences"
            aria-labelledby="preferences-title"
          >
            <header>
              <h2
                id="preferences-title"
                className="text-[16px] leading-6 font-semibold tracking-[-0.01em] text-foreground"
              >
                Preferences
              </h2>
              <p className="text-[12.5px] leading-[18px] text-muted-foreground mt-0.5">
                Applies only to this browser.
              </p>
            </header>

            <div className="pt-3 border-t border-border">
              <fieldset className="border-0 p-0 m-0">
                <legend className="text-[10.5px] leading-4 font-semibold uppercase tracking-[0.04em] text-muted-foreground mb-2">
                  Appearance
                </legend>
                <div className="grid grid-cols-3 sm:flex sm:flex-wrap items-center gap-2">
                  {modes.map(({ value, label, Icon }) => {
                    const checked = appearance === value;
                    return (
                      <label
                        key={value}
                        className={cn(
                          "relative inline-flex items-center justify-center gap-1.5 px-3 py-1.5 min-h-[36px] rounded-DEFAULT border text-[13px] leading-4 font-semibold cursor-pointer transition-colors duration-120 ease-out",
                          checked
                            ? "bg-primary text-primary-foreground border-primary"
                            : "bg-card text-foreground border-border hover:bg-surface-container-low",
                        )}
                      >
                        <input
                          type="radio"
                          name="appearance"
                          value={value}
                          checked={checked}
                          onChange={() => setAppearance(value)}
                          className="appearance-none absolute inset-0 w-full h-full rounded-DEFAULT cursor-pointer m-0"
                        />
                        <Icon
                          size={14}
                          strokeWidth={1.75}
                          aria-hidden="true"
                          className="relative pointer-events-none"
                        />
                        <span className="relative pointer-events-none">
                          {label}
                        </span>
                      </label>
                    );
                  })}
                </div>
              </fieldset>
            </div>
          </Card>
        </div>
      </div>
    </div>
  );
}
