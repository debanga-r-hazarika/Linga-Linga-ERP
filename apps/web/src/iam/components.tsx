import type { DirectoryUser } from "@great/shared";
import { Field } from "../components/ui";
import { statusLabels } from "./api";
import "./users.css";

export function StatusBadge({ status }: { status: DirectoryUser["status"] }) {
  return (
    <span className={"iam-status iam-status-" + status}>
      <span aria-hidden="true" />
      {statusLabels[status]}
    </span>
  );
}

export function TemporaryPasswordFields({
  errors = {},
}: {
  errors?: { password?: string; confirmPassword?: string };
}) {
  return (
    <div className="iam-form-grid">
      <Field
        label="Temporary password"
        name="password"
        type="password"
        autoComplete="new-password"
        maxLength={256}
        required
        hint="Use at least eight characters."
        error={errors.password}
      />
      <Field
        label="Confirm temporary password"
        name="confirmPassword"
        type="password"
        autoComplete="new-password"
        maxLength={256}
        required
        error={errors.confirmPassword}
      />
    </div>
  );
}

export function passwordFields(data: FormData) {
  const password = String(data.get("password") ?? "");
  const confirmPassword = String(data.get("confirmPassword") ?? "");
  return {
    password,
    confirmPassword,
    errors: {
      password:
        [...password].length < 8 ? "Use at least eight characters." : undefined,
      confirmPassword:
        !confirmPassword || password !== confirmPassword
          ? "Enter the same password again."
          : undefined,
    },
  };
}
