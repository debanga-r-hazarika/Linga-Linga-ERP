import { useState, type FormEvent } from "react";
import { Plus, X } from "lucide-react";
import {
  directoryConditionFields,
  directoryConditionOperations,
  type AttributeDefinition,
  type DirectoryCondition,
  type DirectoryConditionGroup,
} from "@great/shared";
import { Button } from "../components/ui";

const operators: Record<string, string> = {
  is: "is",
  contains: "contains",
  starts: "starts with",
  gte: "is on or after / ≥",
  lte: "is on or before / ≤",
  empty: "is empty",
  present: "is not empty",
};

const blank = (): DirectoryCondition => ({
  field: "status",
  operator: "is",
  value: "",
});

function readGroups(raw: string | undefined): DirectoryConditionGroup[] {
  try {
    const parsed: DirectoryConditionGroup[] = JSON.parse(raw ?? "[]");
    if (!Array.isArray(parsed)) return [];
    return parsed
      .slice(0, 3)
      .filter((group) => group && Array.isArray(group.conditions))
      .map((group) => ({
        match: group.match === "any" ? "any" : "all",
        conditions: group.conditions
          .slice(0, 8)
          .filter(
            (condition) =>
              condition &&
              Object.hasOwn(directoryConditionFields, condition.field),
          ),
      }));
  } catch {
    return [];
  }
}

export type OrganizationOption = {
  id: string;
  name: string;
  code: string;
};

export type ProfileOption = {
  id: string;
  name: string;
  retiredAt?: string | null;
};

export function ConditionGroups({
  value,
  apply,
  clearAll,
  customFields,
  canFilterOrganization,
  organizations,
  profiles,
  attributes,
  attributeKey,
  attributeValue,
  onAttributeChange,
  hasActiveLegacyFilters,
}: {
  value?: string;
  apply: (criteria: string) => void;
  clearAll: () => void;
  customFields: boolean;
  canFilterOrganization: boolean;
  organizations: OrganizationOption[];
  profiles: ProfileOption[];
  attributes: Pick<AttributeDefinition, "key" | "label" | "type" | "options">[];
  attributeKey: string;
  attributeValue: string;
  onAttributeChange: (key: string, value: string) => void;
  hasActiveLegacyFilters: boolean;
}) {
  const initial = readGroups(value);
  const [groups, setGroups] = useState<DirectoryConditionGroup[]>(() =>
    initial.length ? initial : [{ match: "all", conditions: [blank()] }],
  );
  const count = groups.reduce(
    (total, group) => total + group.conditions.length,
    0,
  );
  const replace = (index: number, group: DirectoryConditionGroup) =>
    setGroups(groups.map((item, i) => (i === index ? group : item)));

  const allowedFields = Object.entries(directoryConditionFields).filter(
    ([field]) => {
      if (field === "organizationId" && !canFilterOrganization) return false;
      if (customFields) return true;
      return [
        "fullName",
        "status",
        "organizationId",
        "reference",
        "username",
        "originalYear",
        "onboardingDate",
        "mustChangePassword",
      ].includes(field);
    },
  );

  const chosenAttr = attributes.find((item) => item.key === attributeKey);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const populated = groups
      .map((group) => ({
        ...group,
        conditions: group.conditions.filter(
          (condition) =>
            ["empty", "present"].includes(condition.operator) ||
            condition.value.trim().length > 0,
        ),
      }))
      .filter((group) => group.conditions.length > 0);
    apply(populated.length ? JSON.stringify(populated) : "");
  }

  return (
    <form className="iam-sn-form" onSubmit={submit}>
      {groups.map((group, index) => (
        <div key={index} className="iam-sn-group-wrap">
          {index > 0 && (
            <div className="iam-sn-and-divider" aria-hidden="true">
              <span>AND</span>
            </div>
          )}
          <div className="iam-sn-group">
            <div className="iam-sn-group-bar">
              <div className="iam-sn-group-match">
                <span>Match</span>
                <select
                  aria-label={`Condition group ${index + 1} match`}
                  value={group.match}
                  onChange={(event) =>
                    replace(index, {
                      ...group,
                      match: event.target.value === "any" ? "any" : "all",
                    })
                  }
                >
                  <option value="all">ALL conditions (AND)</option>
                  <option value="any">ANY condition (OR)</option>
                </select>
              </div>
              <div className="iam-sn-group-actions">
                <button
                  type="button"
                  className="iam-sn-inline-btn"
                  disabled={count >= 8}
                  onClick={() =>
                    replace(index, {
                      ...group,
                      conditions: [...group.conditions, blank()],
                    })
                  }
                >
                  <Plus size={13} aria-hidden="true" />
                  <span>{group.match === "any" ? "OR" : "AND"} condition</span>
                </button>
                {groups.length > 1 && (
                  <button
                    type="button"
                    className="iam-sn-inline-btn iam-sn-remove-link"
                    aria-label={`Remove condition group ${index + 1}`}
                    onClick={() =>
                      setGroups(groups.filter((_, i) => i !== index))
                    }
                  >
                    Remove group
                  </button>
                )}
              </div>
            </div>

            <div className="iam-sn-rows">
              {group.conditions.map((condition, position) => {
                const type = directoryConditionFields[condition.field].type;
                const label = `Group ${index + 1}, condition ${position + 1}`;
                const needsValue = !["empty", "present"].includes(
                  condition.operator,
                );
                const change = (modified: DirectoryCondition) =>
                  replace(index, {
                    ...group,
                    conditions: group.conditions.map((current, i) =>
                      i === position ? modified : current,
                    ),
                  });
                const isLastSoleRow =
                  groups.length === 1 && group.conditions.length === 1;

                return (
                  <div className="iam-sn-row" key={position}>
                    {position > 0 ? (
                      <span className="iam-sn-connector">
                        {group.match === "any" ? "OR" : "AND"}
                      </span>
                    ) : (
                      <span className="iam-sn-connector iam-sn-connector-where">
                        Where
                      </span>
                    )}
                    <select
                      className="iam-sn-control"
                      aria-label={label + " field"}
                      value={condition.field}
                      onChange={(event) => {
                        const field = event.target
                          .value as DirectoryCondition["field"];
                        change({
                          field,
                          operator:
                            directoryConditionOperations[
                              directoryConditionFields[field].type
                            ][0],
                          value: "",
                        });
                      }}
                    >
                      {allowedFields.map(([field, meta]) => (
                        <option key={field} value={field}>
                          {meta.label}
                        </option>
                      ))}
                    </select>

                    <select
                      className="iam-sn-control iam-sn-operator"
                      aria-label={label + " operator"}
                      value={condition.operator}
                      onChange={(event) =>
                        change({ ...condition, operator: event.target.value })
                      }
                    >
                      {directoryConditionOperations[type].map((key) => (
                        <option key={key} value={key}>
                          {operators[key]}
                        </option>
                      ))}
                    </select>

                    <div className="iam-sn-value">
                      {!needsValue ? (
                        <span className="iam-sn-no-value">—</span>
                      ) : type === "status" ? (
                        <select
                          className="iam-sn-control"
                          aria-label={label + " value"}
                          value={condition.value}
                          onChange={(event) =>
                            change({ ...condition, value: event.target.value })
                          }
                        >
                          <option value="">Choose status…</option>
                          <option value="active">Active</option>
                          <option value="suspended">Suspended</option>
                          <option value="deactivated">Deactivated</option>
                        </select>
                      ) : type === "organization" ? (
                        <select
                          className="iam-sn-control"
                          aria-label={label + " value"}
                          value={condition.value}
                          onChange={(event) =>
                            change({ ...condition, value: event.target.value })
                          }
                        >
                          <option value="">Choose affiliation…</option>
                          {organizations.map((unit) => (
                            <option key={unit.id} value={unit.id}>
                              {unit.name} ({unit.code})
                            </option>
                          ))}
                        </select>
                      ) : type === "profile" && profiles.length > 0 ? (
                        <select
                          className="iam-sn-control"
                          aria-label={label + " value"}
                          value={condition.value}
                          onChange={(event) =>
                            change({ ...condition, value: event.target.value })
                          }
                        >
                          <option value="">Choose access profile…</option>
                          {profiles
                            .filter((profile) => !profile.retiredAt)
                            .map((profile) => (
                              <option key={profile.id} value={profile.id}>
                                {profile.name}
                              </option>
                            ))}
                        </select>
                      ) : type === "boolean" ? (
                        <select
                          className="iam-sn-control"
                          aria-label={label + " value"}
                          value={condition.value}
                          onChange={(event) =>
                            change({ ...condition, value: event.target.value })
                          }
                        >
                          <option value="">Choose value…</option>
                          <option value="true">Yes</option>
                          <option value="false">No</option>
                        </select>
                      ) : (
                        <input
                          className="iam-sn-control"
                          aria-label={label + " value"}
                          type={type === "profile" ? "text" : type}
                          maxLength={200}
                          min={type === "number" ? 1900 : undefined}
                          max={type === "number" ? 9999 : undefined}
                          placeholder={
                            type === "number"
                              ? "e.g. 2026"
                              : type === "profile"
                                ? "Access profile ID"
                                : "Enter value…"
                          }
                          value={condition.value}
                          onChange={(event) =>
                            change({ ...condition, value: event.target.value })
                          }
                        />
                      )}
                    </div>

                    <button
                      type="button"
                      className="iam-sn-row-remove"
                      aria-label={"Remove " + label.toLowerCase()}
                      onClick={() => {
                        if (isLastSoleRow) {
                          replace(index, {
                            ...group,
                            conditions: [blank()],
                          });
                        } else {
                          replace(index, {
                            ...group,
                            conditions: group.conditions.filter(
                              (_, i) => i !== position,
                            ),
                          });
                        }
                      }}
                    >
                      <X size={14} aria-hidden="true" />
                    </button>
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      ))}

      {attributes.length > 0 && (
        <div className="iam-sn-attr-row">
          <span className="iam-sn-connector">AND</span>
          <span className="iam-sn-attr-label">Custom field</span>
          <select
            className="iam-sn-control"
            aria-label="Custom field"
            value={attributeKey}
            onChange={(event) => onAttributeChange(event.target.value, "")}
          >
            <option value="">Any custom field</option>
            {attributes.map((item) => (
              <option key={item.key} value={item.key}>
                {item.label}
              </option>
            ))}
          </select>
          {chosenAttr &&
            (chosenAttr.options.length || chosenAttr.type === "boolean" ? (
              <select
                className="iam-sn-control"
                aria-label="Custom field value"
                required
                value={attributeValue}
                onChange={(event) =>
                  onAttributeChange(attributeKey, event.target.value)
                }
              >
                <option value="">Choose value…</option>
                {chosenAttr.type === "boolean" ? (
                  <>
                    <option value="true">Yes</option>
                    <option value="false">No</option>
                  </>
                ) : (
                  chosenAttr.options.map((item) => (
                    <option key={item} value={item}>
                      {item}
                    </option>
                  ))
                )}
              </select>
            ) : (
              <input
                className="iam-sn-control"
                aria-label="Custom field value"
                type={
                  chosenAttr.type === "number"
                    ? "number"
                    : chosenAttr.type === "date"
                      ? "date"
                      : "text"
                }
                placeholder="Enter value…"
                value={attributeValue}
                maxLength={512}
                required
                onChange={(event) =>
                  onAttributeChange(attributeKey, event.target.value)
                }
              />
            ))}
        </div>
      )}

      <div className="iam-sn-footer">
        <div className="iam-sn-footer-left">
          <Button
            type="button"
            disabled={groups.length >= 3 || count >= 8}
            onClick={() =>
              setGroups([...groups, { match: "all", conditions: [blank()] }])
            }
          >
            + Add condition group
          </Button>
          <span className="iam-sn-limit-note">
            {count} of 8 conditions used
          </span>
        </div>
        <div className="iam-sn-footer-right">
          {(Boolean(value) ||
            hasActiveLegacyFilters ||
            Boolean(attributeKey)) && (
            <Button
              type="button"
              onClick={() => {
                setGroups([{ match: "all", conditions: [blank()] }]);
                clearAll();
              }}
            >
              Clear all
            </Button>
          )}
          <Button variant="primary" type="submit">
            Run filter
          </Button>
        </div>
      </div>
    </form>
  );
}
