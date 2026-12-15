import {
  AlertTriangle,
  KeyRound,
  ShieldAlert,
  ShieldCheck,
  ShieldMinus,
  ShieldPlus,
  UserCheck,
  UserCog,
  UserMinus,
  UserPlus,
  UserX,
  type LucideIcon,
} from "lucide-react";
import {
  identityProfileFields,
  type BulkOperation,
  type IdentityCategory,
} from "@great/shared";
import { Feedback } from "../components/ui";
import { categoryLabels } from "./api";
import { bulkLabels, consequences } from "./bulk-api";
import { OnboardingAccess, type OnboardingProfile } from "./onboarding-access";
import type { Directory } from "./access/api";

export type RiskLevel = "standard" | "elevated" | "high" | "destructive";

export const operationMeta: Record<
  BulkOperation,
  {
    icon: LucideIcon;
    risk: RiskLevel;
    riskLabel: string;
    guardrail: string;
  }
> = {
  create: {
    icon: UserPlus,
    risk: "standard",
    riskLabel: "Standard",
    guardrail:
      "Accounts receive Default Access for their category and permanent University IDs. Users must change temporary passwords at first sign-in.",
  },
  update: {
    icon: UserCog,
    risk: "standard",
    riskLabel: "Standard",
    guardrail:
      "Updates full names, non-sensitive identity fields, affiliations, and optional per-row overrides. Every change is previewed before execution.",
  },
  grant: {
    icon: ShieldPlus,
    risk: "elevated",
    riskLabel: "Elevated Access",
    guardrail:
      "Grants permissions across the selected profile, scope, and validity window. Verify target categories carefully to prevent unintended privilege escalation.",
  },
  revoke: {
    icon: ShieldMinus,
    risk: "elevated",
    riskLabel: "Elevated Access",
    guardrail:
      "Revokes matching direct assignments and automatically ends dependent temporary delegations for those assignments.",
  },
  reset: {
    icon: KeyRound,
    risk: "high",
    riskLabel: "High Security",
    guardrail:
      "Immediately terminates all active user sessions and enforces a password change on next sign-in. Generated credentials are available once for 15 minutes.",
  },
  suspend: {
    icon: UserMinus,
    risk: "high",
    riskLabel: "High Security",
    guardrail:
      "Immediately blocks sign-in and terminates active sessions while retaining all existing access assignments.",
  },
  reactivate: {
    icon: UserCheck,
    risk: "standard",
    riskLabel: "Standard",
    guardrail:
      "Restores sign-in for eligible suspended or deactivated accounts. Previously revoked assignments remain revoked.",
  },
  deactivate: {
    icon: UserX,
    risk: "destructive",
    riskLabel: "Destructive",
    guardrail:
      "Blocks sign-in, terminates all sessions, and permanently revokes all current and scheduled access assignments.",
  },
};

export function OperationGuardrailBanner({
  operation,
}: {
  operation: BulkOperation;
}) {
  const meta = operationMeta[operation];
  const Icon =
    meta.risk === "destructive"
      ? ShieldAlert
      : meta.risk === "high" || meta.risk === "elevated"
        ? AlertTriangle
        : ShieldCheck;
  return (
    <div className={`bulk-guardrail bulk-guardrail-${meta.risk}`}>
      <Icon size={16} aria-hidden="true" />
      <div>
        <div className="bulk-guardrail-head">
          <strong>{bulkLabels[operation]}</strong>
          <span className={`bulk-risk-pill bulk-risk-${meta.risk}`}>
            {meta.riskLabel}
          </span>
        </div>
        <p>{meta.guardrail}</p>
      </div>
    </div>
  );
}

function ScopeAndValidityFields({
  scope,
  setScope,
  scopeCategories,
  setScopeCategories,
  startsAt,
  setStartsAt,
  expiresAt,
  setExpiresAt,
}: {
  scope: string;
  setScope: (v: string) => void;
  scopeCategories: IdentityCategory[];
  setScopeCategories: (
    updater: (prev: IdentityCategory[]) => IdentityCategory[],
  ) => void;
  startsAt: string;
  setStartsAt: (v: string) => void;
  expiresAt: string;
  setExpiresAt: (v: string) => void;
}) {
  return (
    <>
      <div className="iam-details-grid">
        <label className="field">
          <span>Access scope</span>
          <small className="snow-hint">Boundary of granted access</small>
          <select
            value={scope}
            onChange={(event) => setScope(event.target.value)}
          >
            <option value="institution">Institution</option>
            <option value="self">Own account (Self)</option>
          </select>
        </label>
        <label className="field">
          <span>Starts at</span>
          <small className="snow-hint">Optional activation timestamp</small>
          <input
            type="datetime-local"
            value={startsAt}
            onChange={(event) => setStartsAt(event.target.value)}
          />
        </label>
        <label className="field">
          <span>Ends at</span>
          <small className="snow-hint">Optional expiry timestamp</small>
          <input
            type="datetime-local"
            value={expiresAt}
            onChange={(event) => setExpiresAt(event.target.value)}
          />
        </label>
      </div>
      {scope === "institution" && (
        <fieldset>
          <legend>Target categories for institutional permissions</legend>
          <small className="snow-hint">Limit scope to categories</small>
          <div className="iam-inline-chips">
            {Object.entries(categoryLabels).map(([value, label]) => (
              <label key={value} className="access-choice">
                <input
                  type="checkbox"
                  checked={scopeCategories.includes(value as IdentityCategory)}
                  onChange={(event) =>
                    setScopeCategories((prior) =>
                      event.target.checked
                        ? [...prior, value as IdentityCategory]
                        : prior.filter((item) => item !== value),
                    )
                  }
                />
                <span>{label}</span>
              </label>
            ))}
          </div>
        </fieldset>
      )}
    </>
  );
}

export function CreateUsersFormSection({
  category,
  onCategoryChange,
  rule,
  commonUnit,
  setCommonUnit,
  commonYear,
  setCommonYear,
  commonProfile,
  setCommonProfile,
  presetId,
  onboardingProfile,
  onboardingScope,
  onboardingProfiles,
  onOnboardingChange,
  generate,
  setGenerate,
}: {
  category: IdentityCategory | "";
  onCategoryChange: (next: IdentityCategory) => void;
  rule?: { includeYear: boolean; organizationType: string | null };
  commonUnit: string;
  setCommonUnit: (v: string) => void;
  commonYear: string;
  setCommonYear: (v: string) => void;
  commonProfile: Record<string, string>;
  setCommonProfile: (v: Record<string, string>) => void;
  presetId: string;
  onboardingProfile: string;
  onboardingScope: string;
  onboardingProfiles: OnboardingProfile[];
  onOnboardingChange: (id: string, scope: string) => void;
  generate: boolean;
  setGenerate: (v: boolean) => void;
}) {
  return (
    <div className="snow-section-stack">
      <section className="snow-card">
        <header className="snow-card-head">
          <strong>1. Identity Category &amp; Common Defaults</strong>
          <span>Shared onboarding values</span>
        </header>
        <div className="iam-details-grid">
          <label className="field">
            <span>Identity category *</span>
            <small className="snow-hint">Target account type</small>
            <select
              aria-label="Identity category"
              required
              value={category}
              onChange={(event) =>
                onCategoryChange(event.target.value as IdentityCategory)
              }
            >
              <option value="">Choose a category…</option>
              {Object.entries(categoryLabels).map(([value, label]) => (
                <option value={value} key={value}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          {category && rule?.organizationType && (
            <label className="field">
              <span>Common affiliation code</span>
              <small className="snow-hint">Fallback org unit code</small>
              <input
                placeholder="e.g. BCA, CSE, IT"
                value={commonUnit}
                maxLength={32}
                onChange={(event) =>
                  setCommonUnit(event.target.value.toUpperCase())
                }
              />
            </label>
          )}
          {category && rule?.includeYear && (
            <label className="field">
              <span>Common enrollment / joining year</span>
              <small className="snow-hint">Fallback cohort year</small>
              <input
                placeholder="e.g. 2026"
                value={commonYear}
                type="number"
                min={1900}
                max={9999}
                onChange={(event) => setCommonYear(event.target.value)}
              />
            </label>
          )}
        </div>
        {category && (
          <details className="iam-edit-section">
            <summary>Additional common institutional fields (optional)</summary>
            <div className="iam-edit-section-body">
              <div className="iam-details-grid">
                {Object.entries(identityProfileFields(category).institutional)
                  .filter(([, [, , restricted]]) => !restricted)
                  .map(([key, [label, type]]) => (
                    <label className="field" key={key}>
                      <span>{label}</span>
                      <small className="snow-hint">
                        Fallback profile value
                      </small>
                      <input
                        type={type === "date" ? "date" : "text"}
                        maxLength={512}
                        value={commonProfile[key] ?? ""}
                        onChange={(event) =>
                          setCommonProfile({
                            ...commonProfile,
                            [key]: event.target.value,
                          })
                        }
                      />
                    </label>
                  ))}
              </div>
            </div>
          </details>
        )}
      </section>

      {category && (
        <section className="snow-card">
          <header className="snow-card-head">
            <strong>2. Initial Access Assignment</strong>
            <span>Optional onboarding role</span>
          </header>
          <OnboardingAccess
            key={category + presetId}
            initialProfile={onboardingProfile}
            initialScope={onboardingScope}
            profiles={onboardingProfiles}
            change={onOnboardingChange}
          />
        </section>
      )}

      <section className="snow-card">
        <header className="snow-card-head">
          <strong>3. Temporary Password Policy</strong>
          <span>First sign-in security</span>
        </header>
        <label className="bulk-checkbox">
          <input
            type="checkbox"
            checked={generate}
            onChange={(event) => setGenerate(event.target.checked)}
          />
          <div>
            <span>
              Generate unique temporary passwords for blank password cells
            </span>
            <small className="snow-hint">Auto-create secure passwords</small>
          </div>
        </label>
        {generate && (
          <Feedback tone="info">
            Collect generated credentials once from the completed batch within
            15 minutes.
          </Feedback>
        )}
      </section>
    </div>
  );
}

export function UpdateUsersFormSection({
  category,
  onCategoryChange,
  affiliation,
  setAffiliation,
  units,
  unitSearch,
  setUnitSearch,
  profileId,
  setProfileId,
  removeProfileId,
  setRemoveProfileId,
  profiles,
  scope,
  setScope,
  scopeCategories,
  setScopeCategories,
  startsAt,
  setStartsAt,
  expiresAt,
  setExpiresAt,
  needsFile,
  templateReset,
  setTemplateReset,
  templateOverrides,
  setTemplateOverrides,
}: {
  category: IdentityCategory | "";
  onCategoryChange: (next: IdentityCategory | "") => void;
  affiliation?: { id: string; name: string };
  setAffiliation: (v: { id: string; name: string } | undefined) => void;
  units: { id: string; name: string; code: string }[];
  unitSearch: string;
  setUnitSearch: (v: string) => void;
  profileId: string;
  setProfileId: (v: string) => void;
  removeProfileId: string;
  setRemoveProfileId: (v: string) => void;
  profiles: Directory["profiles"];
  scope: string;
  setScope: (v: string) => void;
  scopeCategories: IdentityCategory[];
  setScopeCategories: (
    updater: (prev: IdentityCategory[]) => IdentityCategory[],
  ) => void;
  startsAt: string;
  setStartsAt: (v: string) => void;
  expiresAt: string;
  setExpiresAt: (v: string) => void;
  needsFile: boolean;
  templateReset: boolean;
  setTemplateReset: (v: boolean) => void;
  templateOverrides: boolean;
  setTemplateOverrides: (v: boolean) => void;
}) {
  const nonBaseline = profiles.filter((p) => p.kind !== "baseline");
  return (
    <div className="snow-section-stack">
      <section className="snow-card">
        <header className="snow-card-head">
          <strong>1. Category &amp; Organizational Affiliation</strong>
          <span>Shared profile updates</span>
        </header>
        <div className="iam-details-grid">
          <label className="field">
            <span>Category filter</span>
            <small className="snow-hint">Limit eligible accounts</small>
            <select
              aria-label="Identity category"
              value={category}
              onChange={(event) =>
                onCategoryChange(event.target.value as IdentityCategory | "")
              }
            >
              <option value="">All eligible categories</option>
              {Object.entries(categoryLabels).map(([value, label]) => (
                <option value={value} key={value}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            <span>Add organizational affiliation</span>
            <small className="snow-hint">Attach shared org unit</small>
            <select
              value={affiliation?.id ?? ""}
              onChange={(event) => {
                const unit = units.find(({ id }) => id === event.target.value);
                setAffiliation(
                  unit
                    ? { id: unit.id, name: unit.name + " · " + unit.code }
                    : undefined,
                );
              }}
            >
              <option value="">Leave affiliations unchanged</option>
              {affiliation &&
                !units.some(({ id }) => id === affiliation.id) && (
                  <option value={affiliation.id}>{affiliation.name}</option>
                )}
              {units.map((unit) => (
                <option key={unit.id} value={unit.id}>
                  {unit.name} · {unit.code}
                </option>
              ))}
            </select>
          </label>
          {units.length > 15 && (
            <label className="field">
              <span>Filter organizational units</span>
              <small className="snow-hint">Narrow unit list</small>
              <input
                type="search"
                placeholder="Search unit name or code"
                value={unitSearch}
                onChange={(event) => setUnitSearch(event.target.value)}
              />
            </label>
          )}
        </div>
      </section>

      <section className="snow-card">
        <header className="snow-card-head">
          <strong>2. Shared Access Changes (Optional)</strong>
          <span>Bulk grant or revoke</span>
        </header>
        <div className="iam-details-grid">
          <label className="field">
            <span>Add access profile</span>
            <small className="snow-hint">Shared profile to grant</small>
            <select
              value={profileId}
              onChange={(event) => setProfileId(event.target.value)}
            >
              <option value="">Do not add a profile</option>
              {nonBaseline
                .filter((p) => !p.disabled)
                .map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
            </select>
          </label>
          <label className="field">
            <span>Remove direct access profile</span>
            <small className="snow-hint">Shared profile to revoke</small>
            <select
              value={removeProfileId}
              onChange={(event) => setRemoveProfileId(event.target.value)}
            >
              <option value="">Do not remove a profile</option>
              {nonBaseline.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </label>
        </div>
        {profileId && (
          <ScopeAndValidityFields
            scope={scope}
            setScope={setScope}
            scopeCategories={scopeCategories}
            setScopeCategories={setScopeCategories}
            startsAt={startsAt}
            setStartsAt={setStartsAt}
            expiresAt={expiresAt}
            setExpiresAt={setExpiresAt}
          />
        )}
      </section>

      {needsFile && (
        <section className="snow-card">
          <header className="snow-card-head">
            <strong>3. Template Override Options</strong>
            <span>Per-row Excel columns</span>
          </header>
          <div className="bulk-actions">
            <label className="bulk-checkbox">
              <input
                type="checkbox"
                checked={templateReset}
                onChange={(event) => setTemplateReset(event.target.checked)}
              />
              <div>
                <span>Include per-row password reset column in template</span>
                <small className="snow-hint">Optional reset per row</small>
              </div>
            </label>
            <label className="bulk-checkbox">
              <input
                type="checkbox"
                checked={templateOverrides}
                onChange={(event) => setTemplateOverrides(event.target.checked)}
              />
              <div>
                <span>
                  Include per-row affiliation and access override columns
                </span>
                <small className="snow-hint">Per-row scope overrides</small>
              </div>
            </label>
          </div>
        </section>
      )}
    </div>
  );
}

export function AssignAccessFormSection({
  profileId,
  setProfileId,
  profiles,
  needsFile,
  scope,
  setScope,
  scopeCategories,
  setScopeCategories,
  startsAt,
  setStartsAt,
  expiresAt,
  setExpiresAt,
}: {
  profileId: string;
  setProfileId: (v: string) => void;
  profiles: Directory["profiles"];
  needsFile: boolean;
  scope: string;
  setScope: (v: string) => void;
  scopeCategories: IdentityCategory[];
  setScopeCategories: (
    updater: (prev: IdentityCategory[]) => IdentityCategory[],
  ) => void;
  startsAt: string;
  setStartsAt: (v: string) => void;
  expiresAt: string;
  setExpiresAt: (v: string) => void;
}) {
  const activeProfiles = profiles.filter(
    (p) => p.kind !== "baseline" && !p.disabled,
  );
  return (
    <section className="snow-card">
      <header className="snow-card-head">
        <strong>1. Profile, Scope &amp; Validity</strong>
        <span>Role assignment settings</span>
      </header>
      <label className="field">
        <span>Access profile {!needsFile ? "*" : ""}</span>
        <small className="snow-hint">Role permissions to grant</small>
        <select
          value={profileId}
          onChange={(event) => setProfileId(event.target.value)}
          required={!needsFile}
        >
          <option value="">Choose an access profile…</option>
          {activeProfiles.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
      </label>
      <ScopeAndValidityFields
        scope={scope}
        setScope={setScope}
        scopeCategories={scopeCategories}
        setScopeCategories={setScopeCategories}
        startsAt={startsAt}
        setStartsAt={setStartsAt}
        expiresAt={expiresAt}
        setExpiresAt={setExpiresAt}
      />
    </section>
  );
}

export function RemoveAccessFormSection({
  profileId,
  setProfileId,
  profiles,
  needsFile,
}: {
  profileId: string;
  setProfileId: (v: string) => void;
  profiles: Directory["profiles"];
  needsFile: boolean;
}) {
  const nonBaseline = profiles.filter((p) => p.kind !== "baseline");
  return (
    <section className="snow-card">
      <header className="snow-card-head">
        <strong>1. Profile to Revoke</strong>
        <span>Direct assignment removal</span>
      </header>
      <label className="field">
        <span>Access profile {!needsFile ? "*" : ""}</span>
        <small className="snow-hint">Role to remove from users</small>
        <select
          value={profileId}
          onChange={(event) => setProfileId(event.target.value)}
          required={!needsFile}
        >
          <option value="">Choose an access profile…</option>
          {nonBaseline.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
      </label>
      {!needsFile && (
        <p className="iam-muted">
          Only a single matching direct assignment per selected user can be
          removed via directory selection.
        </p>
      )}
    </section>
  );
}

export function ResetPasswordsFormSection({
  generate,
  setGenerate,
}: {
  generate: boolean;
  setGenerate: (v: boolean) => void;
}) {
  return (
    <section className="snow-card">
      <header className="snow-card-head">
        <strong>1. Temporary Password Policy</strong>
        <span>Credential reset settings</span>
      </header>
      <label className="bulk-checkbox">
        <input
          type="checkbox"
          checked={generate}
          onChange={(event) => setGenerate(event.target.checked)}
        />
        <div>
          <span>
            Generate unique temporary passwords for blank password cells
          </span>
          <small className="snow-hint">Auto-create one-time passwords</small>
        </div>
      </label>
      {generate && (
        <Feedback tone="info">
          Collect successful generated credentials once from the finished batch
          within 15 minutes.
        </Feedback>
      )}
    </section>
  );
}

export function LifecycleActionFormSection({
  operation,
}: {
  operation: "suspend" | "reactivate" | "deactivate";
}) {
  return (
    <section className="snow-card">
      <header className="snow-card-head">
        <strong>1. Lifecycle Transition Scope</strong>
        <span>Account state policy</span>
      </header>
      <p className="iam-muted">{consequences[operation]}</p>
    </section>
  );
}
