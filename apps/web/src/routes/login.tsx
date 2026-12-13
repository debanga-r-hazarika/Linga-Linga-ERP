import { ArrowRight } from "lucide-react";
import { useRef, useState, type FormEvent } from "react";
import { AuthError, useAuthentication } from "../auth";
import { Button, Feedback, Field } from "../components/ui";
import { institution } from "../institution";
import { AuthLayout } from "./auth-layout";

export default function Login() {
  const { signIn, passwordChanged } = useAuthentication();
  const pending = useRef(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [errors, setErrors] = useState({ username: "", password: "" });

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending.current) return;
    const form = event.currentTarget;
    const data = new FormData(form);
    const username = String(data.get("username") ?? "").trim();
    const password = String(data.get("password") ?? "");
    const next = {
      username: !username
        ? "Enter your username."
        : !/^[a-zA-Z0-9][a-zA-Z0-9._-]{2,31}$/.test(username)
          ? "Enter a valid institution-issued username."
          : "",
      password: !password ? "Enter your password." : "",
    };
    setErrors(next);
    setNotice("");
    if (next.username || next.password) {
      (
        form.elements.namedItem(
          next.username ? "username" : "password",
        ) as HTMLInputElement
      ).focus();
      return;
    }
    pending.current = true;
    setBusy(true);
    try {
      await signIn(username, password, data.has("remember"));
    } catch (error) {
      setNotice(
        error instanceof AuthError && error.status === 429
          ? "Too many sign-in attempts. Try again in " +
              error.retryAfter +
              " seconds."
          : error instanceof AuthError && error.status === 401
            ? "The username or password is incorrect."
            : "We couldn’t sign you in. Check your connection and try again.",
      );
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }

  return (
    <AuthLayout>
      <header className="flex flex-col gap-0.5">
        <h1 className="font-display text-[28px] leading-[34px] lg:text-[32px] lg:leading-[38px] tracking-[-0.015em] text-foreground font-normal">
          {institution.copy.signInHeading}
        </h1>
        <p className="text-[13px] leading-[19px] text-muted-foreground">
          Sign in with your {institution.name} account.
        </p>
      </header>

      {passwordChanged && (
        <Feedback tone="success" className="mb-0">
          Password updated. Sign in with your new password.
        </Feedback>
      )}
      {notice && <Feedback className="mb-0">{notice}</Feedback>}

      <form
        className="form-stack"
        onSubmit={(event) => void submit(event)}
        noValidate
        aria-busy={busy}
      >
        <Field
          label="Username"
          name="username"
          autoComplete="username"
          autoCapitalize="none"
          spellCheck={false}
          placeholder="Enter your username"
          required
          error={errors.username}
        />
        <Field
          label="Password"
          name="password"
          type="password"
          autoComplete="current-password"
          placeholder="Enter your password"
          maxLength={256}
          required
          error={errors.password}
        />
        <label className="inline-flex items-center gap-2 min-h-[28px] w-fit cursor-pointer text-[12.5px] leading-[18px] text-muted-foreground">
          <input
            type="checkbox"
            name="remember"
            className="w-3.5 h-3.5 rounded-sm border border-input accent-primary shrink-0"
          />
          <span>Remember me</span>
        </label>
        <Button
          type="submit"
          variant="primary"
          size="md"
          fullWidth
          disabled={busy}
        >
          <span>{busy ? "Signing in…" : "Sign in"}</span>
          <ArrowRight size={15} strokeWidth={1.75} aria-hidden="true" />
        </Button>
      </form>
    </AuthLayout>
  );
}
