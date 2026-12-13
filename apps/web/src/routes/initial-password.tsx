import { KeyRound } from "lucide-react";
import { useState } from "react";
import { useAuthentication } from "../auth";
import { PasswordForm } from "../components/password-form";
import { Badge, Button, Feedback } from "../components/ui";
import { institution } from "../institution";
import { AuthLayout } from "./auth-layout";

export default function InitialPassword() {
  const { signOut, transitioning } = useAuthentication();
  const [error, setError] = useState(false);

  return (
    <AuthLayout>
      <header className="flex flex-col gap-1.5">
        <Badge
          variant="neutral"
          className="w-fit text-primary bg-surface-container-low"
        >
          <KeyRound size={11} strokeWidth={1.75} aria-hidden="true" />
          <span>Temporary Password</span>
        </Badge>
        <h1 className="font-display text-[26px] leading-[32px] lg:text-[30px] lg:leading-[36px] tracking-[-0.015em] text-foreground font-normal">
          {institution.copy.resetPasswordHeading}
        </h1>
        <p className="text-[13px] leading-[19px] text-muted-foreground">
          {institution.copy.resetPasswordDescription}
        </p>
      </header>

      <PasswordForm initial />

      {error && (
        <Feedback className="mb-0">
          We couldn’t sign you out. Try again.
        </Feedback>
      )}

      <div className="pt-2 border-t border-border flex justify-start">
        <Button
          variant="quiet"
          size="sm"
          disabled={transitioning}
          onClick={() => void signOut().catch(() => setError(true))}
        >
          Sign out
        </Button>
      </div>
    </AuthLayout>
  );
}
