import { ArrowRight, CheckCircle2, ShieldCheck } from "lucide-react";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { Link } from "react-router";
import { Button, Feedback, Field, Loading } from "../components/ui";
import { institution } from "../institution";
import { AuthLayout } from "./auth-layout";

type SetupStatus = {
  available: boolean;
  reason?: string;
  databaseReady: boolean;
  bootstrapClosed: boolean;
  hasProductionAnchor: boolean;
};

const usernameRegex = /^[a-z0-9][a-z0-9._-]{2,31}$/;

export default function FirstTimeSetup() {
  const pending = useRef(false);
  const [status, setStatus] = useState<SetupStatus | null>(null);
  const [loadError, setLoadError] = useState("");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [completedUser, setCompletedUser] = useState("");
  const [errors, setErrors] = useState({
    bootstrapToken: "",
    displayName: "",
    username: "",
    password: "",
    confirmPassword: "",
  });

  useEffect(() => {
    let cancelled = false;
    async function loadStatus() {
      try {
        const res = await fetch("/api/setup/status", {
          credentials: "same-origin",
          cache: "no-store",
        });
        if (!res.ok) throw new Error("Unable to check setup status.");
        const data = (await res.json()) as SetupStatus;
        if (!cancelled) setStatus(data);
      } catch {
        if (!cancelled) {
          setLoadError(
            "Unable to reach the ERP setup service. Ensure the backend is running and try again.",
          );
        }
      }
    }
    void loadStatus();
    return () => {
      cancelled = true;
    };
  }, []);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending.current) return;

    const form = event.currentTarget;
    const data = new FormData(form);
    const bootstrapToken = String(data.get("bootstrapToken") ?? "").trim();
    const displayName = String(data.get("displayName") ?? "").trim();
    const username = String(data.get("username") ?? "")
      .trim()
      .toLowerCase();
    const password = String(data.get("password") ?? "");
    const confirmPassword = String(data.get("confirmPassword") ?? "");
    const institutionName = String(data.get("institutionName") ?? "").trim();
    const institutionShortName = String(
      data.get("institutionShortName") ?? "",
    ).trim();
    const timeZone = String(data.get("timeZone") ?? "").trim();
    const locale = String(data.get("locale") ?? "").trim();

    const nextErrors = {
      bootstrapToken: !bootstrapToken
        ? "Enter the one-time setup token shown by SETUP.ps1."
        : "",
      displayName:
        displayName.length < 2
          ? "Enter the administrator's full name (at least 2 characters)."
          : "",
      username: !username
        ? "Enter an administrator username."
        : !usernameRegex.test(username)
          ? "Use 3–32 lowercase letters, numbers, dots, underscores, or hyphens."
          : "",
      password:
        [...password].length < 8
          ? "Password must be at least 8 characters."
          : password.length > 256
            ? "Password must be 256 characters or fewer."
            : "",
      confirmPassword:
        password !== confirmPassword ? "Passwords do not match." : "",
    };

    setErrors(nextErrors);
    setNotice("");

    const firstInvalid = (
      Object.keys(nextErrors) as (keyof typeof nextErrors)[]
    ).find((key) => nextErrors[key]);
    if (firstInvalid) {
      (
        form.elements.namedItem(firstInvalid) as HTMLInputElement | null
      )?.focus();
      return;
    }

    pending.current = true;
    setBusy(true);
    try {
      const response = await fetch("/api/setup/bootstrap", {
        method: "POST",
        credentials: "same-origin",
        cache: "no-store",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          bootstrapToken,
          displayName,
          username,
          password,
          institutionName: institutionName || undefined,
          institutionShortName: institutionShortName || undefined,
          timeZone: timeZone || undefined,
          locale: locale || undefined,
        }),
      });
      const payload = (await response.json().catch(() => null)) as {
        ok?: boolean;
        username?: string;
        message?: string | string[];
      } | null;
      if (!response.ok || !payload?.ok) {
        const msg = Array.isArray(payload?.message)
          ? payload.message.join(" ")
          : payload?.message;
        setNotice(
          msg ||
            "First-time setup could not be completed. Check your setup token and try again.",
        );
        return;
      }
      setCompletedUser(payload.username ?? username);
    } catch {
      setNotice(
        "Unable to reach the ERP setup service. Check your connection and try again.",
      );
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }

  if (!status && !loadError) {
    return <Loading label="Checking installation readiness…" />;
  }

  if (loadError) {
    return (
      <AuthLayout>
        <header className="flex flex-col gap-0.5">
          <h1 className="font-display text-[28px] leading-[34px] text-foreground font-normal">
            First-time setup
          </h1>
        </header>
        <Feedback className="mb-0">{loadError}</Feedback>
        <Link
          className="button button-secondary w-full text-center"
          to="/login"
        >
          Go to sign in
        </Link>
      </AuthLayout>
    );
  }

  if (completedUser) {
    return (
      <AuthLayout>
        <header className="flex flex-col gap-1">
          <div className="inline-flex items-center gap-2 text-primary text-[12.5px] font-medium">
            <CheckCircle2 size={16} aria-hidden="true" />
            <span>Initialization complete</span>
          </div>
          <h1 className="font-display text-[28px] leading-[34px] text-foreground font-normal">
            SuperAdmin created
          </h1>
          <p className="text-[13px] leading-[19px] text-muted-foreground">
            First-time setup is now permanently closed. Sign in with{" "}
            <strong className="text-foreground font-medium">
              {completedUser}
            </strong>{" "}
            to configure {institution.name}.
          </p>
        </header>
        <Link
          className="button button-primary w-full inline-flex items-center justify-center gap-2"
          to="/login"
        >
          <span>Continue to sign in</span>
          <ArrowRight size={15} strokeWidth={1.75} aria-hidden="true" />
        </Link>
      </AuthLayout>
    );
  }

  if (!status?.available) {
    return (
      <AuthLayout>
        <header className="flex flex-col gap-0.5">
          <h1 className="font-display text-[28px] leading-[34px] text-foreground font-normal">
            Setup unavailable
          </h1>
          <p className="text-[13px] leading-[19px] text-muted-foreground">
            {status?.reason ??
              "First-time setup is not available for this installation."}
          </p>
        </header>
        <Link
          className="button button-primary w-full inline-flex items-center justify-center gap-2"
          to="/login"
        >
          <span>Go to sign in</span>
          <ArrowRight size={15} strokeWidth={1.75} aria-hidden="true" />
        </Link>
      </AuthLayout>
    );
  }

  return (
    <AuthLayout>
      <header className="flex flex-col gap-0.5">
        <div className="inline-flex items-center gap-1.5 text-primary text-[12px] font-medium">
          <ShieldCheck size={15} aria-hidden="true" />
          <span>Database ready · Fresh installation</span>
        </div>
        <h1 className="font-display text-[28px] leading-[34px] lg:text-[32px] lg:leading-[38px] tracking-[-0.015em] text-foreground font-normal">
          First-time setup
        </h1>
        <p className="text-[13px] leading-[19px] text-muted-foreground">
          Create the initial SuperAdmin account for {institution.name}.
        </p>
      </header>

      {notice && <Feedback className="mb-0">{notice}</Feedback>}

      <form
        className="form-stack"
        onSubmit={(event) => void submit(event)}
        noValidate
        aria-busy={busy}
      >
        <Field
          label="One-time setup token"
          name="bootstrapToken"
          type="password"
          autoComplete="off"
          placeholder="Paste token from SETUP.ps1"
          required
          error={errors.bootstrapToken}
        />
        <Field
          label="Administrator full name"
          name="displayName"
          autoComplete="name"
          placeholder="e.g. University Administrator"
          required
          error={errors.displayName}
        />
        <Field
          label="Administrator username"
          name="username"
          autoComplete="username"
          autoCapitalize="none"
          spellCheck={false}
          placeholder="e.g. sysadmin"
          required
          error={errors.username}
        />
        <Field
          label="Password"
          name="password"
          type="password"
          autoComplete="new-password"
          placeholder="At least 8 characters"
          maxLength={256}
          required
          error={errors.password}
        />
        <Field
          label="Confirm password"
          name="confirmPassword"
          type="password"
          autoComplete="new-password"
          placeholder="Re-enter password"
          maxLength={256}
          required
          error={errors.confirmPassword}
        />
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <Field
            label="Institution name"
            name="institutionName"
            defaultValue={institution.name}
          />
          <Field
            label="Short name"
            name="institutionShortName"
            defaultValue={institution.shortName}
          />
          <Field
            label="Time zone"
            name="timeZone"
            defaultValue={institution.timeZone}
          />
          <Field
            label="Locale"
            name="locale"
            defaultValue={institution.locale}
          />
        </div>
        <Button
          type="submit"
          variant="primary"
          size="md"
          fullWidth
          disabled={busy}
        >
          <span>
            {busy ? "Creating SuperAdmin…" : "Complete first-time setup"}
          </span>
          <ArrowRight size={15} strokeWidth={1.75} aria-hidden="true" />
        </Button>
      </form>
    </AuthLayout>
  );
}
