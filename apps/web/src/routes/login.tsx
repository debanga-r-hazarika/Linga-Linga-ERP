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
      <div className="auth-heading">
        <h1>Sign in</h1>
        <p>Use your {institution.name} account to continue.</p>
      </div>
      {passwordChanged && (
        <Feedback tone="success">
          Password updated. Sign in with your new password.
        </Feedback>
      )}
      {notice && <Feedback>{notice}</Feedback>}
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
          required
          error={errors.username}
        />
        <Field
          label="Password"
          name="password"
          type="password"
          autoComplete="current-password"
          maxLength={256}
          required
          error={errors.password}
        />
        <label className="check-label">
          <input type="checkbox" name="remember" />
          <span>Remember me</span>
        </label>
        <Button
          type="submit"
          variant="primary"
          disabled={busy}
          className="sign-in-button"
        >
          {busy ? "Signing in…" : "Sign in"}
          <ArrowRight size={17} aria-hidden="true" />
        </Button>
      </form>
    </AuthLayout>
  );
}
