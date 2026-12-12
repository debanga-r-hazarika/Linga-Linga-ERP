import { useState } from "react";
import { useAuthentication } from "../auth";
import { Button, Feedback } from "../components/ui";
import { PasswordForm } from "../components/password-form";
import { AuthLayout } from "./auth-layout";

export default function InitialPassword() {
  const { signOut, transitioning } = useAuthentication();
  const [error, setError] = useState(false);
  return (
    <AuthLayout>
      <div className="auth-heading">
        <h1>Change your temporary password</h1>
        <p>
          Choose a new password to replace the temporary one issued by your
          institution. You’ll sign in again after updating it.
        </p>
      </div>
      <PasswordForm initial />
      {error && <Feedback>We couldn’t sign you out. Try again.</Feedback>}
      <Button
        variant="quiet"
        className="auth-sign-out"
        disabled={transitioning}
        onClick={() => void signOut().catch(() => setError(true))}
      >
        Sign out
      </Button>
    </AuthLayout>
  );
}
