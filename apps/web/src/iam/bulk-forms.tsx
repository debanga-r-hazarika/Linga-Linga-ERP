import {
  KeyRound,
  ShieldMinus,
  ShieldPlus,
  UserCheck,
  UserCog,
  UserMinus,
  UserPlus,
  UserX,
  type LucideIcon,
} from "lucide-react";
import { type BulkOperation, type IdentityCategory } from "@great/shared";
import { Feedback } from "../components/ui";
import { categoryLabels } from "./api";
import { consequences } from "./bulk-api";
import type { Directory } from "./access/api";

export type RiskLevel = "standard" | "elevated" | "high" | "destructive";

export const operationMeta: Record<
  BulkOperation,
  {
    icon: LucideIcon;
    risk: RiskLevel;
    riskLabel: string;
    summary: string;
    guardrail: string;
  }
> = {
  create: {
    icon: UserPlus,
    risk: "standard",
    riskLabel: "Standard",
    summary: "Onboard new accounts from Excel or the data grid.",
    guardrail:
      "Creates accounts with Default Access and permanent University IDs.",
  },
  update: {
    icon: UserCog,
    risk: "standard",
    riskLabel: "Standard",
    summary: "Edit names, identity fields, affiliations, and access.",
    guardrail:
      "Every identity, affiliation, and access change is previewed before execution.",
  },
  grant: {
    icon: ShieldPlus,
    risk: "elevated",
    riskLabel: "Elevated Access",
    summary: "Grant an access profile, scope, and validity window.",
    guardrail:
      "Verify target categories carefully to avoid unintended access scope.",
  },
  revoke: {
    icon: ShieldMinus,
    risk: "elevated",
    riskLabel: "Elevated Access",
    summary: "Remove direct access profiles and dependent delegations.",
    guardrail:
      "Revokes matching direct assignments and ends dependent temporary delegations.",
  },
  reset: {
    icon: KeyRound,
    risk: "high",
    riskLabel: "High Security",
    summary: "Issue temporary passwords and end active sessions.",
    guardrail:
      "Ends active sessions immediately and enforces a password change at sign-in.",
  },
  suspend: {
    icon: UserMinus,
    risk: "high",
    riskLabel: "High Security",
    summary: "Temporarily block sign-in while keeping assignments.",
    guardrail:
      "Blocks sign-in and ends active sessions while retaining access assignments.",
  },
  reactivate: {
    icon: UserCheck,
    risk: "standard",
    riskLabel: "Standard",
    summary: "Restore sign-in for suspended or deactivated accounts.",
    guardrail:
      "Restores sign-in only; previously revoked assignments remain revoked.",
  },
  deactivate: {
    icon: UserX,
    risk: "destructive",
    riskLabel: "Destructive",
    summary: "Block sign-in and permanently revoke all access.",
    guardrail:
      "Blocks sign-in, ends all sessions, and revokes current and scheduled access.",
  },
};

export function OperationNoticeBanner({
  operation,
}: {
  operation: BulkOperation;
}) {
  const meta = operationMeta[operation];
  if (meta.risk === "standard") return null;
  return (
    <Feedback tone={meta.risk === "destructive" ? "error" : "warning"}>
      {meta.guardrail}
    </Feedback>
  );
}

const allCategoryKeys = Object.keys(categoryLabels) as IdentityCategory[];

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
  const allSelected =
    allCategoryKeys.length > 0 &&
    allCategoryKeys.every((cat) => scopeCategories.includes(cat));
  return (
    <>
      <div className="iam-details-grid">
        <label className="field">
          Access scope
          <select
            value={scope}
            onChange={(event) => setScope(event.target.value)}
          >
            <option value="institution">Institution</option>
            <option value="self">Own account (Self)</option>
          </select>
        </label>
        <label className="field">
          Starts at (optional)
          <input
            type="datetime-local"
            value={startsAt}
            onChange={(event) => setStartsAt(event.target.value)}
          />
        </label>
        <label className="field">
          Ends at (optional)
          <input
            type="datetime-local"
            value={expiresAt}
            onChange={(event) => setExpiresAt(event.target.value)}
          />
        </label>
      </div>
      {scope === "institution" && (
        <fieldset>
          <div className="bulk-fieldset-head">
            <span>Target categories for institutional access</span>
            <button
              type="button"
              className="bulk-text-btn"
              onClick={() =>
                setScopeCategories(() => (allSelected ? [] : allCategoryKeys))
              }
            >
              {allSelected ? "Clear all" : "Select all"}
            </button>
          </div>
          <div className="bulk-chip-group">
            {Object.entries(categoryLabels).map(([value, label]) => (
              <label key={value} className="bulk-chip-toggle">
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
  allowedCategories,
  onCategoryChange,
  rule,
  commonUnit,
  setCommonUnit,
  units,
  commonYear,
  setCommonYear,
  generate,
  setGenerate,
  sharedPassword,
  setSharedPassword,
}: {
  category: IdentityCategory | "";
  allowedCategories?: IdentityCategory[];
  onCategoryChange: (next: IdentityCategory) => void;
  rule?: { includeYear: boolean; organizationType: string | null };
  commonUnit: string;
  setCommonUnit: (v: string) => void;
  units: { id: string; name: string; code: string }[];
  commonYear: string;
  setCommonYear: (v: string) => void;
  generate: boolean;
  setGenerate: (v: boolean) => void;
  sharedPassword: string;
  setSharedPassword: (v: string) => void;
}) {
  return (
    <div className="bulk-section-stack">
      <section className="bulk-card" id="bulk-operation-settings" tabIndex={-1}>
        <header className="bulk-card-head">
          <div className="bulk-card-head-left">
            <span className="bulk-step-badge">1</span>
            <h2>Category &amp; Defaults</h2>
          </div>
          <span className="bulk-card-tag">Default access auto-granted</span>
        </header>
        <div className="iam-details-grid">
          <label className="field">
            Identity category *
            <select
              aria-label="Identity category"
              required
              value={category}
              onChange={(event) =>
                onCategoryChange(event.target.value as IdentityCategory)
              }
            >
              <option value="">Choose a category…</option>
              {Object.entries(categoryLabels)
                .filter(
                  ([value]) =>
                    !allowedCategories ||
                    allowedCategories.includes(value as IdentityCategory),
                )
                .map(([value, label]) => (
                  <option value={value} key={value}>
                    {label}
                  </option>
                ))}
            </select>
          </label>
          {category && rule?.organizationType && (
            <label className="field">
              Common affiliation code
              <select
                value={commonUnit}
                onChange={(event) => setCommonUnit(event.target.value)}
              >
                <option value="">Use spreadsheet / grid column</option>
                {commonUnit &&
                  !units.some((unit) => unit.code === commonUnit) && (
                    <option value={commonUnit}>{commonUnit}</option>
                  )}
                {units.map((unit) => (
                  <option key={unit.id} value={unit.code}>
                    {unit.name} · {unit.code}
                  </option>
                ))}
              </select>
            </label>
          )}
          {category && rule?.includeYear && (
            <label className="field">
              Common enrollment / joining year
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
      </section>

      <section className="bulk-card">
        <header className="bulk-card-head">
          <div className="bulk-card-head-left">
            <span className="bulk-step-badge">2</span>
            <h2>Temporary Passwords</h2>
          </div>
          <span className="bulk-card-tag">First sign-in security</span>
        </header>
        <label className="bulk-checkbox">
          <input
            type="checkbox"
            checked={generate}
            onChange={(event) => setGenerate(event.target.checked)}
          />
          <span>
            Generate unique temporary passwords for blank password cells
          </span>
        </label>
        {generate && (
          <Feedback tone="info">
            Collect generated credentials once from the completed batch within
            15 minutes.
          </Feedback>
        )}
        <details className="bulk-collapsible">
          <summary>Shared temporary password fallback (optional)</summary>
          <div className="bulk-form">
            <label className="field">
              Temporary password fallback
              <input
                type="password"
                autoComplete="new-password"
                placeholder="Used only if password cell is blank and auto-generate is off"
                value={sharedPassword}
                maxLength={256}
                onChange={(event) => setSharedPassword(event.target.value)}
              />
            </label>
            {sharedPassword && (
              <Feedback tone="info">
                Blank password cells will use this shared temporary password.
                Users must change it at first sign-in.
              </Feedback>
            )}
          </div>
        </details>
      </section>
    </div>
  );
}

export function UpdateUsersFormSection({
  category,
  allowedCategories,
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
  allowedCategories?: IdentityCategory[];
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
    <div className="bulk-section-stack">
      <section className="bulk-card" id="bulk-operation-settings" tabIndex={-1}>
        <header className="bulk-card-head">
          <div className="bulk-card-head-left">
            <span className="bulk-step-badge">1</span>
            <h2>Category &amp; Affiliation</h2>
          </div>
          <span className="bulk-card-tag">Shared profile updates</span>
        </header>
        <div className="iam-details-grid">
          <label className="field">
            Category filter
            <select
              aria-label="Identity category"
              value={category}
              onChange={(event) =>
                onCategoryChange(event.target.value as IdentityCategory | "")
              }
            >
              <option value="">All eligible categories</option>
              {Object.entries(categoryLabels)
                .filter(
                  ([value]) =>
                    !allowedCategories ||
                    allowedCategories.includes(value as IdentityCategory),
                )
                .map(([value, label]) => (
                  <option value={value} key={value}>
                    {label}
                  </option>
                ))}
            </select>
          </label>
          <label className="field">
            Add organizational affiliation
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
              Filter units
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

      <section className="bulk-card">
        <header className="bulk-card-head">
          <div className="bulk-card-head-left">
            <span className="bulk-step-badge">2</span>
            <h2>Access Changes (Optional)</h2>
          </div>
          <span className="bulk-card-tag">Bulk grant or revoke</span>
        </header>
        <div className="iam-details-grid">
          <label className="field">
            Add access profile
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
            Remove direct access profile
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
        <section className="bulk-card">
          <header className="bulk-card-head">
            <div className="bulk-card-head-left">
              <span className="bulk-step-badge">3</span>
              <h2>Template Override Columns</h2>
            </div>
            <span className="bulk-card-tag">Per-row Excel options</span>
          </header>
          <div className="bulk-actions">
            <label className="bulk-checkbox">
              <input
                type="checkbox"
                checked={templateReset}
                onChange={(event) => setTemplateReset(event.target.checked)}
              />
              <span>Include per-row password reset column</span>
            </label>
            <label className="bulk-checkbox">
              <input
                type="checkbox"
                checked={templateOverrides}
                onChange={(event) => setTemplateOverrides(event.target.checked)}
              />
              <span>Include per-row affiliation &amp; access overrides</span>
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
    <section className="bulk-card" id="bulk-operation-settings" tabIndex={-1}>
      <header className="bulk-card-head">
        <div className="bulk-card-head-left">
          <span className="bulk-step-badge">1</span>
          <h2>Profile, Scope &amp; Validity</h2>
        </div>
        <span className="bulk-card-tag">Role assignment settings</span>
      </header>
      <label className="field">
        Access profile {!needsFile ? "*" : ""}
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
    <section className="bulk-card" id="bulk-operation-settings" tabIndex={-1}>
      <header className="bulk-card-head">
        <div className="bulk-card-head-left">
          <span className="bulk-step-badge">1</span>
          <h2>Profile to Revoke</h2>
        </div>
        <span className="bulk-card-tag">Direct assignment removal</span>
      </header>
      <label className="field">
        Access profile {!needsFile ? "*" : ""}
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
    </section>
  );
}

export function ResetPasswordsFormSection({
  generate,
  setGenerate,
  sharedPassword,
  setSharedPassword,
}: {
  generate: boolean;
  setGenerate: (v: boolean) => void;
  sharedPassword: string;
  setSharedPassword: (v: string) => void;
}) {
  return (
    <section className="bulk-card" id="bulk-operation-settings" tabIndex={-1}>
      <header className="bulk-card-head">
        <div className="bulk-card-head-left">
          <span className="bulk-step-badge">1</span>
          <h2>Temporary Password Policy</h2>
        </div>
        <span className="bulk-card-tag">Credential reset settings</span>
      </header>
      <label className="bulk-checkbox">
        <input
          type="checkbox"
          checked={generate}
          onChange={(event) => setGenerate(event.target.checked)}
        />
        <span>
          Generate unique temporary passwords for blank password cells
        </span>
      </label>
      {generate && (
        <Feedback tone="info">
          Collect generated credentials once from the finished batch within 15
          minutes.
        </Feedback>
      )}
      <details className="bulk-collapsible">
        <summary>Shared temporary password fallback (optional)</summary>
        <div className="bulk-form">
          <label className="field">
            Temporary password fallback
            <input
              type="password"
              autoComplete="new-password"
              placeholder="Used only if password cell is blank and auto-generate is off"
              value={sharedPassword}
              maxLength={256}
              onChange={(event) => setSharedPassword(event.target.value)}
            />
          </label>
          {sharedPassword && (
            <Feedback tone="info">
              Blank password cells will use this shared temporary password.
              Users must change it at first sign-in.
            </Feedback>
          )}
        </div>
      </details>
    </section>
  );
}

export function LifecycleActionFormSection({
  operation,
  reasonCode,
  setReasonCode,
}: {
  operation: "suspend" | "reactivate" | "deactivate";
  reasonCode: string;
  setReasonCode: (v: string) => void;
}) {
  return (
    <section className="bulk-card" id="bulk-operation-settings" tabIndex={-1}>
      <header className="bulk-card-head">
        <div className="bulk-card-head-left">
          <span className="bulk-step-badge">1</span>
          <h2>Lifecycle Policy</h2>
        </div>
        <span className="bulk-card-tag">Account state transition</span>
      </header>
      <p className="iam-muted">{consequences[operation]}</p>
      <label className="field">
        Lifecycle reason
        <select
          value={reasonCode}
          onChange={(event) => setReasonCode(event.target.value)}
        >
          <option value="operator_request">Operator request</option>
          <option value="institutional_change">Institutional change</option>
          <option value="access_review">Access review</option>
        </select>
      </label>
    </section>
  );
}
