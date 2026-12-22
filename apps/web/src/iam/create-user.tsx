import { useQueryClient } from "@tanstack/react-query";
import {
  ArrowLeft,
  Building2,
  IdCard,
  KeyRound,
  Mail,
  ShieldCheck,
} from "lucide-react";
import { useRef, useState, type FormEvent } from "react";
import { Link, useLocation, useNavigate, useSearchParams } from "react-router";
import {
  identityProfileFields,
  identityProfileSections,
  type AttributeDefinition,
  type IdentityCategory,
  type IdentityProfile,
  type IdentityProfileSection,
} from "@great/shared";
import {
  AttributeFields,
  attributeFormValues,
  attributeLabel,
} from "./identity-attributes";
import { OnboardingAccess, type OnboardingProfile } from "./onboarding-access";
import { IdentityProfileInputs, readIdentityProfile } from "./identity-profile";
import { Button, Dialog, Feedback, Field, Loading } from "../components/ui";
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

import { useIamWorkspace, WorkflowSteps } from "./workspace-components";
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
  const customAttributes = useIamWorkspace<{
    definitions: AttributeDefinition[];
    profiles: OnboardingProfile[];
  }>(
    "configuration/identity-attributes/onboarding/" + category,
    Boolean(
      category && query.data?.identityProfileCategories.includes(category),
    ),
  );
  const definitions = customAttributes.data?.definitions ?? [];
  const rules = useIamWorkspace<{
    rules: {
      category: IdentityCategory;
      includeYear: boolean;
      organizationType: string | null;
      active: boolean;
      prefix: string;
      separator: string;
      segmentOrder: string[];
      serialLength: number;
    }[];
  }>("configuration/university-ids");
  const [organizationSearch, setOrganizationSearch] = useState("");
  const [organizationPage, setOrganizationPage] = useState(1);
  const [organization, setOrganization] = useState<{
    id: string;
    name: string;
    code: string;
  } | null>(null);
  const rule = rules.data?.rules.find((item) => item.category === category);
  const organizationParams = new URLSearchParams({
    status: "active",
    pageSize: "200",
    page: String(organizationPage),
  });
  if (category) organizationParams.set("category", category);
  if (organizationSearch.trim())
    organizationParams.set("search", organizationSearch.trim());
  const organizations = useIamWorkspace<{
    units: {
      id: string;
      name: string;
      code: string;
      unitType: string;
      customType?: string | null;
      applicableCategories: IdentityCategory[];
    }[];
    count: number;
    pageSize: number;
  }>(
    "configuration/organization?" + organizationParams,
    Boolean(category && rule?.organizationType),
  );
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
  const formRef = useRef<HTMLFormElement>(null);
  const [review, setReview] = useState<{
    year: string;
    profile: IdentityProfile;
    attributes: ReturnType<typeof attributeFormValues>;
    accessProfileId: string;
    accessScope: string;
  }>();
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
    await provision(event.currentTarget);
  }

  async function provision(form: HTMLFormElement, confirmed = false) {
    if (lock.current || !category || !rule?.active) return;
    const values = new FormData(form);
    const secret = passwordFields(values);
    const accessProfileId = String(values.get("accessProfileId") ?? "");
    const accessScope = String(values.get("accessScope") ?? "");
    const attributes = attributeFormValues(values, definitions);
    const missing = definitions.find(
      ({ key, required }) =>
        required && Object.hasOwn(attributes, key) && attributes[key] === null,
    );
    if (missing) {
      setFeedback("Enter a value for " + missing.label + ".");
      return;
    }
    const profile = Object.fromEntries(
      Object.entries(readIdentityProfile(values)).filter(([, value]) => value),
    );
    const canEditIdentity = Boolean(
      category && query.data?.identityProfileCategories.includes(category),
    );
    const canEditSensitive = Boolean(
      category &&
      query.data?.sensitiveIdentityEditCategories.includes(category),
    );
    const institutionalEmail = (profile.institutionalEmail ?? "").trim();
    const primaryPhone = (profile.primaryPhone ?? "").trim();
    const originalYear = String(values.get("originalYear") ?? "").trim();
    const issues = {
      fullName:
        name.trim().length < 2 ? "Enter the user’s full name." : undefined,
      organizationId:
        rule?.organizationType && !organization
          ? "Choose an organizational affiliation."
          : undefined,
      originalYear:
        rule?.includeYear && !/^(19|[2-9][0-9])\d{2}$/.test(originalYear)
          ? "Enter the original year."
          : undefined,
      "identityProfile.institutionalEmail":
        canEditIdentity &&
        (!institutionalEmail ||
          !/^[^@\s]+@[^@\s]+\.[^@\s]+$/u.test(institutionalEmail))
          ? "Enter a valid institutional email address."
          : undefined,
      "identityProfile.primaryPhone":
        canEditSensitive &&
        (!primaryPhone ||
          !/^[+\d ()x.-]{5,40}$/iu.test(primaryPhone) ||
          !/\d/u.test(primaryPhone))
          ? "Enter a valid primary phone number."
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
    if (!confirmed) {
      setReview({
        year: originalYear,
        profile,
        attributes,
        accessProfileId,
        accessScope,
      });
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
          ...(accessProfileId ? { accessProfileId, accessScope } : {}),
          ...(Object.keys(profile).length ? { profile } : {}),
          ...(Object.keys(attributes).length ? { attributes } : {}),
          ...(organization ? { organizationId: organization.id } : {}),
          ...(originalYear ? { originalYear: Number(originalYear) } : {}),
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
      setReview(undefined);
      if (error instanceof UserRequestError && error.field) {
        setErrors({ [error.field]: error.message });
        const invalidField =
          form.elements.namedItem(error.field) ??
          form.elements.namedItem("identityProfile." + error.field);
        if (invalidField instanceof HTMLElement) {
          const section = invalidField.closest("details");
          if (section) section.open = true;
          invalidField.focus();
        }
        if (
          Object.hasOwn(profile, error.field) ||
          error.field.startsWith("attributes.")
        )
          setFeedback(error.message);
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
        <span>Central Directory</span>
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
          ref={formRef}
          className="iam-create-grid"
          onSubmit={(event) => void submit(event)}
          noValidate
          aria-busy={busy}
        >
          <div className="iam-onboarding-progress">
            <WorkflowSteps
              steps={[
                {
                  label: "Identity details",
                  state: !name.trim() && !review ? "current" : "done",
                  jump: () =>
                    (
                      formRef.current?.elements.namedItem(
                        "fullName",
                      ) as HTMLElement | null
                    )?.focus(),
                },
                ...(rule?.organizationType
                  ? [
                      {
                        label: "Organizational affiliation",
                        state: organization
                          ? ("done" as const)
                          : name.trim() && !review
                            ? ("current" as const)
                            : ("pending" as const),
                        jump: () =>
                          (
                            formRef.current?.elements.namedItem(
                              "organizationId",
                            ) as HTMLElement | null
                          )?.focus(),
                      },
                    ]
                  : []),
                {
                  label: "Credentials and access",
                  state: review
                    ? "done"
                    : name.trim() && (!rule?.organizationType || organization)
                      ? "current"
                      : "pending",
                  jump: () =>
                    (
                      formRef.current?.elements.namedItem(
                        "username",
                      ) as HTMLElement | null
                    )?.focus(),
                },
                {
                  label: "Review and create",
                  state: review ? "current" : "pending",
                },
              ]}
            />
          </div>
          <div className="iam-form-main">
            {feedback && <Feedback>{feedback}</Feedback>}
            <section className="iam-panel iam-section">
              <div className="iam-panel-heading">
                <div>
                  <h2>
                    <Building2
                      size={16}
                      strokeWidth={1.65}
                      aria-hidden="true"
                    />
                    <span>Account &amp; Affiliation</span>
                  </h2>
                  <p className="iam-muted">
                    Core institutional identity, category, and structural
                    placement.
                  </p>
                </div>
              </div>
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
                  placeholder="e.g. Ananya Borah"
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
                      setOrganization(null);
                      setOrganizationPage(1);
                      setOrganizationSearch("");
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
                {rules.isPending && (
                  <Loading label="Loading University ID convention…" />
                )}
                {rules.isError && <Feedback>{userError(rules.error)}</Feedback>}
                {rule && !rule.active && (
                  <Feedback>
                    The University ID convention for this category is inactive.
                  </Feedback>
                )}
                {rule?.includeYear && (
                  <Field
                    label="Original enrollment or joining year"
                    name="originalYear"
                    type="number"
                    placeholder="e.g. 2026"
                    min="1900"
                    max="2199"
                    error={errors.originalYear}
                    required
                  />
                )}
                {rule?.organizationType && (
                  <div className="access-stack">
                    {(organizations.data?.count ?? 0) > 15 && (
                      <label className="field">
                        Filter affiliations
                        <input
                          type="search"
                          placeholder="Search unit name or code"
                          value={organizationSearch}
                          onChange={(event) => {
                            setOrganizationSearch(event.target.value);
                            setOrganizationPage(1);
                          }}
                        />
                      </label>
                    )}
                    <label className="field">
                      Organizational affiliation
                      <select
                        name="organizationId"
                        value={organization?.id ?? ""}
                        onChange={(event) => {
                          const unit = organizations.data?.units.find(
                            (item) => item.id === event.target.value,
                          );
                          setOrganization(unit ?? null);
                        }}
                      >
                        <option value="">Select an affiliation…</option>
                        {organization &&
                          !organizations.data?.units.some(
                            (item) => item.id === organization.id,
                          ) && (
                            <option value={organization.id}>
                              {organization.name} ({organization.code})
                            </option>
                          )}
                        {organizations.data?.units
                          .filter(
                            (item) =>
                              category &&
                              item.applicableCategories.includes(category),
                          )
                          .map((item) => {
                            const typeLabels: Record<string, string> = {
                              institution: "Institution",
                              administrative_department:
                                "Administrative department",
                              school: "School / Faculty / Education Dept",
                              programme: "Programme",
                              executive_office: "Executive office",
                              other: "Other",
                            };
                            const typeText =
                              item.unitType === "other" &&
                              item.customType?.trim()
                                ? item.customType.trim()
                                : (typeLabels[item.unitType] ?? item.unitType);
                            return (
                              <option key={item.id} value={item.id}>
                                {item.name} ({item.code}) · {typeText}
                              </option>
                            );
                          })}
                      </select>
                    </label>
                    {errors.organizationId && (
                      <Feedback>{errors.organizationId}</Feedback>
                    )}
                    {organizations.isError && (
                      <Feedback>{userError(organizations.error)}</Feedback>
                    )}
                  </div>
                )}
              </div>
              {rule?.active && (
                <p className="iam-muted">
                  University ID format:{" "}
                  <code>
                    {[
                      rule.prefix,
                      rule.includeYear ? "YYYY" : null,
                      rule.organizationType
                        ? (organization?.code ?? "UNIT")
                        : null,
                      "0".repeat(Math.max(1, rule.serialLength - 1)) + "1",
                    ]
                      .filter(Boolean)
                      .join(rule.separator)}
                  </code>{" "}
                  (allocated automatically on creation)
                </p>
              )}
            </section>

            {category &&
              query.data?.identityProfileCategories.includes(category) && (
                <section className="iam-panel iam-section">
                  <div className="iam-panel-heading">
                    <div>
                      <h2>
                        <Mail size={16} strokeWidth={1.65} aria-hidden="true" />
                        <span>Contact Information</span>
                      </h2>
                      <p className="iam-muted">
                        Primary email and phone used for directory lookup and
                        institutional communication.
                      </p>
                    </div>
                  </div>
                  <div className="iam-form-grid">
                    <Field
                      label="Institutional email"
                      name="identityProfile.institutionalEmail"
                      type="email"
                      placeholder="e.g. ananya.borah@debuni.edu"
                      maxLength={254}
                      autoComplete="off"
                      error={errors["identityProfile.institutionalEmail"]}
                      required
                    />
                    {query.data.sensitiveIdentityEditCategories.includes(
                      category,
                    ) && (
                      <>
                        <Field
                          label="Primary phone"
                          name="identityProfile.primaryPhone"
                          type="tel"
                          placeholder="e.g. +91 98765 43210"
                          maxLength={40}
                          autoComplete="off"
                          error={errors["identityProfile.primaryPhone"]}
                          required
                        />
                        <Field
                          label="Personal email"
                          name="identityProfile.personalEmail"
                          type="email"
                          placeholder="Optional personal email"
                          maxLength={254}
                          autoComplete="off"
                        />
                      </>
                    )}
                  </div>
                </section>
              )}

            <section className="iam-panel iam-section">
              <div className="iam-panel-heading">
                <div>
                  <h2>
                    <KeyRound size={16} strokeWidth={1.65} aria-hidden="true" />
                    <span>Sign-In Credentials</span>
                  </h2>
                  <p className="iam-muted">
                    Username and initial temporary password (user must update
                    password at first sign-in).
                  </p>
                </div>
              </div>
              <div className="iam-form-grid">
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
              <TemporaryPasswordFields errors={errors} />
            </section>

            {category &&
              query.data?.identityProfileCategories.includes(category) && (
                <section className="iam-panel iam-section">
                  <h2>
                    <IdCard size={16} strokeWidth={1.65} aria-hidden="true" />
                    <span>Additional Identity Details</span>
                  </h2>
                  {Object.entries(identityProfileSections).map(
                    ([id, label]) => {
                      const section = id as IdentityProfileSection;
                      const sensitive = Boolean(
                        query.data?.sensitiveIdentityEditCategories.includes(
                          category,
                        ),
                      );
                      if (
                        !Object.values(
                          identityProfileFields(category)[section],
                        ).some((field) => sensitive || !field[2])
                      )
                        return null;
                      return (
                        <details
                          key={category + section}
                          className="iam-edit-section"
                        >
                          <summary>{label}</summary>
                          <div className="iam-edit-section-body">
                            <IdentityProfileInputs
                              category={category}
                              section={section}
                              sensitive={sensitive}
                              exclude={[
                                "institutionalEmail",
                                "primaryPhone",
                                "personalEmail",
                              ]}
                            />
                          </div>
                        </details>
                      );
                    },
                  )}
                </section>
              )}
            {(customAttributes.isError || definitions.length > 0) && (
              <section className="iam-panel iam-section">
                <h2>Custom attributes</h2>
                {customAttributes.isError ? (
                  <Feedback>{userError(customAttributes.error)}</Feedback>
                ) : (
                  <AttributeFields
                    key={category}
                    definitions={definitions}
                    onboarding
                    sensitive={Boolean(
                      category &&
                      query.data?.sensitiveIdentityEditCategories.includes(
                        category,
                      ),
                    )}
                  />
                )}
              </section>
            )}
            <div className="iam-form-actions">
              <Link className="button button-secondary" to={returnTo}>
                Cancel
              </Link>
              <Button variant="primary" type="submit" disabled={busy}>
                Review onboarding
              </Button>
            </div>
          </div>
          <aside className="iam-panel iam-section iam-default">
            <h2>
              <ShieldCheck size={16} strokeWidth={1.65} aria-hidden="true" />
              <span>Default Access</span>
            </h2>
            <strong>{categoryLabels[category]} Base Access</strong>
            <OnboardingAccess
              key={category}
              profiles={customAttributes.data?.profiles ?? []}
            />
            <p>
              Automatically includes My Workspace, My Profile and account
              security.
            </p>
          </aside>
        </form>
      )}
      {review && category && rule && (
        <Dialog
          title="Review onboarding"
          className="iam-dialog"
          onClose={() => {
            if (!lock.current) setReview(undefined);
          }}
        >
          <dl className="iam-data-list">
            <div>
              <dt>Full name</dt>
              <dd>{name}</dd>
            </div>
            <div>
              <dt>Category</dt>
              <dd>{categoryLabels[category]}</dd>
            </div>
            <div>
              <dt>Username</dt>
              <dd>{username.trim().toLowerCase()}</dd>
            </div>
            {organization && (
              <div>
                <dt>ID affiliation</dt>
                <dd>
                  {organization.name} · {organization.code}
                </dd>
              </div>
            )}
            {review.year && (
              <div>
                <dt>Original year</dt>
                <dd>{review.year}</dd>
              </div>
            )}
            <div>
              <dt>University ID format</dt>
              <dd className="iam-identifier">
                {rule.segmentOrder
                  .map(
                    (key) =>
                      ({
                        prefix: rule.prefix,
                        year: rule.includeYear ? review.year : "",
                        organization: rule.organizationType
                          ? organization?.code
                          : "",
                        serial: "#".repeat(rule.serialLength),
                      })[key],
                  )
                  .filter(Boolean)
                  .join(rule.separator)}
              </dd>
            </div>
            <div>
              <dt>Default Access</dt>
              <dd>{categoryLabels[category]} Base Access</dd>
            </div>
            <div>
              <dt>Sign-in</dt>
              <dd>Temporary password must be changed at first sign-in.</dd>
            </div>
            {review.accessProfileId && (
              <div>
                <dt>Additional access</dt>
                <dd>
                  {
                    customAttributes.data?.profiles.find(
                      (profile) => profile.id === review.accessProfileId,
                    )?.name
                  }{" "}
                  · {review.accessScope}
                </dd>
              </div>
            )}
            {source.data && (
              <div>
                <dt>Existing person link</dt>
                <dd>{source.data.fullName}</dd>
              </div>
            )}
          </dl>
          {Object.entries(identityProfileFields(category)).map(
            ([section, fields]) => {
              const values = Object.entries(fields).filter(([key]) =>
                Object.hasOwn(review.profile, key),
              );
              return values.length ? (
                <section className="iam-section" key={section}>
                  <h3>
                    {identityProfileSections[section as IdentityProfileSection]}
                  </h3>
                  <dl className="iam-data-list">
                    {values.map(([key, [label]]) => (
                      <div key={key}>
                        <dt>{label}</dt>
                        <dd>{review.profile[key]}</dd>
                      </div>
                    ))}
                  </dl>
                </section>
              ) : null;
            },
          )}
          {definitions.some(({ key }) =>
            Object.hasOwn(review.attributes, key),
          ) && (
            <section className="iam-section">
              <h3>Custom attributes</h3>
              <dl className="iam-data-list">
                {definitions
                  .filter(({ key }) => Object.hasOwn(review.attributes, key))
                  .map(({ key, label }) => (
                    <div key={key}>
                      <dt>{label}</dt>
                      <dd>{attributeLabel(review.attributes[key])}</dd>
                    </div>
                  ))}
              </dl>
            </section>
          )}
          <div className="iam-form-actions">
            <Button disabled={busy} onClick={() => setReview(undefined)}>
              Back to edit
            </Button>
            <Button
              variant="primary"
              disabled={busy}
              onClick={() =>
                formRef.current && void provision(formRef.current, true)
              }
            >
              {busy ? "Creating user…" : "Create User"}
            </Button>
          </div>
        </Dialog>
      )}
    </div>
  );
}
