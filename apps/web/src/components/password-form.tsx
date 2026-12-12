import { useRef, useState, type FormEvent } from "react";
import { AuthError, useAuthentication } from "../auth";
import { Button, Feedback, Field } from "./ui";

export function PasswordForm({ initial = false }: { initial?: boolean }) {
  const { changePassword } = useAuthentication();
  const lock = useRef(false);
  const [pending, setPending] = useState(false);
  const [notice, setNotice] = useState("");
  const [errors, setErrors] = useState({
    current: "",
    password: "",
    confirm: "",
  });
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (lock.current) return;
    const form = event.currentTarget;
    const data = new FormData(form);
    const current = String(data.get("current") ?? "");
    const password = String(data.get("password") ?? "");
    const confirm = String(data.get("confirm") ?? "");
    const issues = {
      current: current ? "" : "Enter your current password.",
      password:
        [...password].length < 8
          ? "Use at least eight characters."
          : password.length > 256
            ? "Use at most 256 characters."
            : current === password
              ? "Choose a different password."
              : "",
      confirm:
        !confirm || confirm !== password
          ? "Enter the same new password again."
          : "",
    };
    setErrors(issues);
    setNotice("");
    const invalid = (Object.keys(issues) as (keyof typeof issues)[]).find(
      (key) => issues[key],
    );
    if (invalid) {
      (form.elements.namedItem(invalid) as HTMLInputElement).focus();
      return;
    }
    lock.current = true;
    setPending(true);
    try {
      await changePassword(current, password);
    } catch (error) {
      setNotice(
        error instanceof AuthError && error.status === 400
          ? "The current password could not be verified. Check it and try again."
          : "We couldn’t update your password. Try again.",
      );
    } finally {
      lock.current = false;
      setPending(false);
    }
  }
  return (
    <form
      className="form-stack password-form"
      onSubmit={(event) => void submit(event)}
      noValidate
      aria-busy={pending}
    >
      {notice && <Feedback>{notice}</Feedback>}
      <Field
        label={initial ? "Temporary password" : "Current password"}
        name="current"
        type="password"
        autoComplete="current-password"
        maxLength={256}
        required
        error={errors.current}
      />
      <Field
        label="New password"
        name="password"
        type="password"
        autoComplete="new-password"
        maxLength={256}
        required
        error={errors.password}
        hint="Use at least eight characters."
      />
      <Field
        label="Confirm new password"
        name="confirm"
        type="password"
        autoComplete="new-password"
        maxLength={256}
        required
        error={errors.confirm}
      />
      <div>
        <Button type="submit" variant="primary" disabled={pending}>
          {pending ? "Updating password…" : "Update password"}
        </Button>
      </div>
    </form>
  );
}
