import {
  identityProfileFields,
  identityProfileSections,
  type IdentityCategory,
  type IdentityProfile,
  type IdentityProfileSection,
  type UserDetail,
} from "@great/shared";
import { Field } from "../components/ui";

function fields(
  category: IdentityCategory,
  section: IdentityProfileSection,
  sensitive: boolean,
) {
  return Object.entries(identityProfileFields(category)[section]).filter(
    ([, field]) => sensitive || !field[2],
  );
}

export function readIdentityProfile(form: FormData) {
  return Object.fromEntries(
    Array.from(form.entries())
      .filter(([key]) => key.startsWith("identityProfile."))
      .map(([key, value]) => [
        key.slice("identityProfile.".length),
        String(value).trim(),
      ]),
  );
}

export function IdentityProfileInputs({
  category,
  section,
  profile,
  sensitive,
  editSensitive = sensitive,
  exclude = [],
}: {
  category: IdentityCategory;
  section: IdentityProfileSection;
  profile?: IdentityProfile;
  sensitive: boolean;
  editSensitive?: boolean;
  exclude?: readonly string[];
}) {
  return (
    <div className="iam-details-grid">
      {fields(category, section, sensitive)
        .filter(([key]) => !exclude.includes(key))
        .map(([key, [label, type, isSensitive]]) => {
          const name = "identityProfile." + key;
          const readOnly = Boolean(isSensitive && !editSensitive);
          const value = profile?.[key] ?? "";
          if (readOnly)
            return (
              <dl className="iam-data-list" key={key}>
                <div>
                  <dt>{label}</dt>
                  <dd>{value || "—"}</dd>
                </div>
              </dl>
            );
          return type === "multiline" ? (
            <label className="field iam-profile-textarea" key={key}>
              <span>{label}</span>
              <textarea
                name={name}
                className="ui-input"
                rows={3}
                maxLength={2000}
                defaultValue={value}
              />
            </label>
          ) : (
            <Field
              key={key}
              label={label}
              name={name}
              type={type}
              maxLength={254}
              defaultValue={value}
              autoComplete="off"
            />
          );
        })}
    </div>
  );
}

export function IdentityProfileDetail({
  detail,
  section,
}: {
  detail: UserDetail;
  section: IdentityProfileSection;
}) {
  const items = fields(
    detail.category,
    section,
    Boolean(detail.canViewSensitiveProfile),
  );
  const title = identityProfileSections[section];

  return (
    <div className="iam-section">
      <div className="iam-panel-heading">
        <h2>{title}</h2>
      </div>
      {items.length ? (
        <dl className="iam-data-list">
          {items.map(([key, [label]]) => (
            <div key={key}>
              <dt>{label}</dt>
              <dd>{detail.profile?.[key] || "—"}</dd>
            </div>
          ))}
        </dl>
      ) : (
        <p className="iam-muted">No fields available in this section.</p>
      )}
    </div>
  );
}
