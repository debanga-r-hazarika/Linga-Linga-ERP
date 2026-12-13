import { useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, KeyRound, ShieldCheck } from "lucide-react";
import { useRef, useState, type FormEvent } from "react";
import { Link, useLocation, useNavigate, useSearchParams } from "react-router";
import type { IdentityCategory } from "@great/shared";
import { Button, Feedback, Field, Loading } from "../components/ui";
import {
  categoryLabels,
  directoryKey,
  useDirectory,
  useUser,
  userError,
  userHref,
  usersRequest,
  userRoot,
  UserRequestError,
} from "./api";

import { passwordFields, TemporaryPasswordFields } from "./components";

export default function CreateUserPage() {
  const query = useDirectory();
  const [params] = useSearchParams();
  const linkAccountId = params.get("person") ?? "";
  const source = useUser(linkAccountId, Boolean(linkAccountId));
  const location = useLocation();
  const returnTo =
    (location.state as { returnTo?: string } | null)?.returnTo ?? userRoot;
  const options = query.data?.createCategories ?? [];
  const [chosen, setChosen] = useState<IdentityCategory>();
  const category =
    chosen ??
    (source.data?.category === "staff" && options.includes("parent")
      ? "parent"
      : options[0]);
  const [fullName, setFullName] = useState<string>();
  const name = fullName ?? source.data?.fullName ?? "";
  const [username, setUsername] = useState("");
  const [suggestion, setSuggestion] = useState<string | null>(null);
  const [usernameNotice, setUsernameNotice] = useState("");
  const [errors, setErrors] = useState<Record<string, string | undefined>>({});
  const [feedback, setFeedback] = useState("");
  const [busy, setBusy] = useState(false);
  const [checking, setChecking] = useState(false);
  const manuallyEdited = useRef(false);
  const checkSequence = useRef(0);
  const lock = useRef(false);
  const client = useQueryClient();
  const navigate = useNavigate();

  async function checkUsername(requested?: string) {
    if (!category || (!name.trim() && requested === undefined)) return;
    const sequence = ++checkSequence.current;
    setChecking(true);
    setSuggestion(null);
    setUsernameNotice("");
    setErrors((errors) => ({ ...errors, username: undefined }));
    try {
      const params = new URLSearchParams({ category, fullName: name });
      if (requested !== undefined) params.set("username", requested);
      const result = await usersRequest<{
        username: string;
        available: boolean;
        suggestion: string | null;
      }>(client, "/username?" + params);
      if (sequence !== checkSequence.current) return;
      if (requested === undefined && manuallyEdited.current) return;
      if (requested === undefined) {
        setUsername(result.suggestion ?? result.username);
        setUsernameNotice(
          result.suggestion ? "Suggested username is available." : "",
        );
      } else {
        setUsername(result.username);
        setUsernameNotice(result.available ? "Username is available." : "");
        if (!result.available) {
          setSuggestion(result.suggestion);
          setErrors((errors) => ({
            ...errors,
            username: "That username is already in use.",
          }));
        }
      }
    } catch (error) {
      if (sequence === checkSequence.current)
        setErrors((errors) => ({ ...errors, username: userError(error) }));
    } finally {
      if (sequence === checkSequence.current) setChecking(false);
    }
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (lock.current || !category) return;
    const form = event.currentTarget;
    const values = new FormData(form);
    const secret = passwordFields(values);
    const reference = String(values.get("institutionalReference") ?? "").trim();
    const issues = {
      fullName:
        name.trim().length < 2 ? "Enter the user’s full name." : undefined,
      institutionalReference: !reference
        ? "Enter an institutional ID."
        : undefined,
      username: !/^[a-z0-9][a-z0-9._-]{2,31}$/i.test(username.trim())
        ? "Use 3–32 letters, numbers, periods, underscores or hyphens."
        : undefined,
      ...secret.errors,
    };
    setErrors(issues);
    setFeedback("");
    const first = Object.entries(issues).find(([, error]) => error)?.[0];
    if (first) {
      (form.elements.namedItem(first) as HTMLElement)?.focus();
      return;
    }
    lock.current = true;
    setBusy(true);
    try {
      const result = await usersRequest<{ accountId: string }>(client, "", {
        method: "POST",
        body: {
          fullName: name,
          category,
          institutionalReference: reference,
          username,
          password: secret.password,
          confirmPassword: secret.confirmPassword,
          ...(linkAccountId ? { linkAccountId } : {}),
        },
      });
      form.reset();
      void client.invalidateQueries({ queryKey: directoryKey });
      navigate(userHref(result.accountId), {
        replace: true,
        state: {
          returnTo,
          notice:
            "User created. They can sign in with their temporary password.",
        },
      });
    } catch (error) {
      if (error instanceof UserRequestError && error.field) {
        setErrors({ [error.field]: error.message });
        (form.elements.namedItem(error.field) as HTMLElement)?.focus();
        if (error.field === "username") void checkUsername(username);
      } else setFeedback(userError(error));
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }

  return (
    <div className="iam-page">
      <Link className="iam-back" to={returnTo}>
        <ArrowLeft size={15} strokeWidth={1.75} aria-hidden="true" />
        <span>User Management</span>
      </Link>
      <header className="iam-header">
        <div>
          <h1>Create User</h1>
          <p>Set up an institutional account and temporary sign-in password.</p>
        </div>
      </header>
      {query.isPending || (linkAccountId && source.isPending) ? (
        <Loading label="Loading account options…" />
      ) : !category || (linkAccountId && !source.data?.canLinkPerson) ? (
        <Feedback>
          {query.isError
            ? userError(query.error)
            : "You don’t have permission to create this account."}
        </Feedback>
      ) : (
        <form
          className="iam-create-grid"
          onSubmit={(event) => void submit(event)}
          noValidate
          aria-busy={busy}
        >
          <div className="iam-form-main">
            {feedback && <Feedback>{feedback}</Feedback>}
            <section className="iam-panel iam-section">
              <h2>Account details</h2>
              {source.data && (
                <div className="iam-link-notice">
                  Creating a separate account for{" "}
                  <strong>{source.data.fullName}</strong>.
                </div>
              )}
              <div className="iam-form-grid">
                <Field
                  label="Full name"
                  name="fullName"
                  autoComplete="off"
                  value={name}
                  onChange={(event) => setFullName(event.target.value)}
                  onBlur={() => {
                    if (!manuallyEdited.current) void checkUsername();
                  }}
                  maxLength={120}
                  error={errors.fullName}
                  required
                />
                <label className="field">
                  <span>Identity category</span>
                  <select
                    name="category"
                    value={category}
                    onChange={(event) => {
                      setChosen(event.target.value as IdentityCategory);
                      setUsernameNotice("");
                    }}
                  >
                    {options.map((option) => (
                      <option key={option} value={option}>
                        {categoryLabels[option]}
                      </option>
                    ))}
                  </select>
                </label>
                <Field
                  label="Institutional ID"
                  name="institutionalReference"
                  autoComplete="off"
                  maxLength={80}
                  error={errors.institutionalReference}
                  required
                />
                <div>
                  <Field
                    label="Username"
                    name="username"
                    value={username}
                    error={errors.username}
                    autoComplete="off"
                    onChange={(event) => {
                      checkSequence.current++;
                      manuallyEdited.current = true;
                      setChecking(false);
                      setUsername(event.target.value);
                      setSuggestion(null);
                      setUsernameNotice("");
                      setErrors((errors) => ({
                        ...errors,
                        username: undefined,
                      }));
                    }}
                    maxLength={32}
                    required
                  />
                  <div className="iam-username-tools">
                    <button
                      type="button"
                      className="iam-quiet-link"
                      disabled={checking || (!username && !name.trim())}
                      onClick={() => void checkUsername(username || undefined)}
                    >
                      {username ? "Check username" : "Suggest username"}
                    </button>
                    {suggestion && (
                      <button
                        type="button"
                        className="iam-quiet-link"
                        onClick={() => {
                          manuallyEdited.current = true;
                          setUsername(suggestion);
                          setUsernameNotice("Suggested username is available.");
                          setSuggestion(null);
                          setErrors((errors) => ({
                            ...errors,
                            username: undefined,
                          }));
                        }}
                      >
                        Use {suggestion}
                      </button>
                    )}
                  </div>
                  <div className="iam-username-notice" role="status">
                    {checking ? "Checking username…" : usernameNotice}
                  </div>
                </div>
              </div>
            </section>
            <section className="iam-panel iam-section">
              <h2>
                <KeyRound size={16} strokeWidth={1.65} aria-hidden="true" />
                <span>Temporary password</span>
              </h2>
              <p>The user will choose a new password at first sign-in.</p>
              <TemporaryPasswordFields errors={errors} />
            </section>
            <div className="iam-form-actions">
              <Link className="button button-secondary" to={returnTo}>
                Cancel
              </Link>
              <Button variant="primary" type="submit" disabled={busy}>
                {busy ? "Creating user…" : "Create User"}
              </Button>
            </div>
          </div>
          <aside className="iam-panel iam-section iam-default">
            <h2>
              <ShieldCheck size={16} strokeWidth={1.65} aria-hidden="true" />
              <span>Default Access</span>
            </h2>
            <strong>{categoryLabels[category]} Base Access</strong>
            <p>
              Automatically includes My Workspace, My Profile and account
              security.
            </p>
          </aside>
        </form>
      )}
    </div>
  );
}
