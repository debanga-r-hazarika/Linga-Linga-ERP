import { Circle, CircleCheck } from "lucide-react";
import { useRef, useState, type FormEvent } from "react";
import { AuthError, useAuthentication } from "../auth";
import { cn } from "../lib/utils";
import { Button, Feedback, Field } from "./ui";

export function PasswordForm({ initial = false }: { initial?: boolean }) {
  const { changePassword } = useAuthentication();
  const lock = useRef(false);
  const [pending, setPending] = useState(false);
  const [notice, setNotice] = useState("");
  const [currentValue, setCurrentValue] = useState("");
  const [passwordValue, setPasswordValue] = useState("");
  const [confirmValue, setConfirmValue] = useState("");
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

  const lengthOk =
    [...passwordValue].length >= 8 && passwordValue.length <= 256;
  const differentOk =
    passwordValue.length > 0 && currentValue !== passwordValue;
  const confirmOk = confirmValue.length > 0 && confirmValue === passwordValue;

  const requirements = [
    { label: "At least 8 characters (up to 256)", met: lengthOk },
    {
      label: initial
        ? "Different from your temporary password"
        : "Different from your current password",
      met: differentOk,
    },
    { label: "Confirmation matches new password", met: confirmOk },
  ];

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
        placeholder={
          initial ? "Enter temporary password" : "Enter current password"
        }
        maxLength={256}
        required
        value={currentValue}
        onChange={(event) => setCurrentValue(event.target.value)}
        error={errors.current}
      />
      <Field
        label="New password"
        name="password"
        type="password"
        autoComplete="new-password"
        placeholder="Create a permanent password"
        maxLength={256}
        required
        value={passwordValue}
        onChange={(event) => setPasswordValue(event.target.value)}
        error={errors.password}
      />
      <Field
        label="Confirm new password"
        name="confirm"
        type="password"
        autoComplete="new-password"
        placeholder="Re-enter your new password"
        maxLength={256}
        required
        value={confirmValue}
        onChange={(event) => setConfirmValue(event.target.value)}
        error={errors.confirm}
      />

      <ul
        className="flex flex-col gap-1 px-3 py-2.5 rounded-DEFAULT bg-surface-container-low border border-border list-none m-0"
        aria-label="Password requirements"
      >
        {requirements.map((item) => (
          <li
            key={item.label}
            className={cn(
              "flex items-center gap-2 text-[12px] leading-[17px]",
              item.met
                ? "text-secondary-brand font-medium"
                : "text-muted-foreground",
            )}
          >
            {item.met ? (
              <CircleCheck
                size={14}
                strokeWidth={1.85}
                aria-hidden="true"
                className="shrink-0"
              />
            ) : (
              <Circle
                size={14}
                strokeWidth={1.65}
                aria-hidden="true"
                className="shrink-0"
              />
            )}
            <span>{item.label}</span>
          </li>
        ))}
      </ul>

      <div>
        <Button
          type="submit"
          variant="primary"
          size="md"
          fullWidth={initial}
          disabled={pending}
        >
          {pending ? "Updating password…" : "Update password"}
        </Button>
      </div>
    </form>
  );
}
