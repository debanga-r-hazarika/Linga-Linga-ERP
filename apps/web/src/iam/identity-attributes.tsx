import { useState, type FormEvent } from "react";
import { useQueryClient } from "@tanstack/react-query";
import type {
  AttributeDefinition,
  AttributeValue,
  AttributeValues,
  UserDetail,
} from "@great/shared";
import { Button, Feedback, Field } from "../components/ui";
import { userError, usersRequest } from "./api";

const fieldName = (key: string) => "attributes." + key;
export const attributeLabel = (value?: AttributeValue | null) =>
  Array.isArray(value)
    ? value.join(", ")
    : value === true
      ? "Yes"
      : value === false
        ? "No"
        : String(value ?? "—");

export function attributeFormValues(
  form: FormData,
  definitions: AttributeDefinition[],
) {
  const entries: [string, AttributeValue | null][] = [];
  for (const field of definitions) {
    const name = fieldName(field.key);
    const input = form.get(name);
    if (field.type === "multiselect") {
      if (!form.has(name + ".present")) continue;
      const values = form.getAll(name).map(String);
      entries.push([field.key, values.length ? values : null]);
    } else if (typeof input === "string") {
      entries.push([
        field.key,
        input === ""
          ? null
          : field.type === "number"
            ? Number(input)
            : field.type === "boolean"
              ? input === "true"
              : input,
      ]);
    }
  }
  return Object.fromEntries(entries);
}

export function AttributeFields({
  definitions,
  values,
  sensitive,
  onboarding = false,
}: {
  definitions: AttributeDefinition[];
  values?: AttributeValues;
  sensitive: boolean;
  onboarding?: boolean;
}) {
  return (
    <div className="iam-details-grid">
      {definitions.map((def) => {
        const name = fieldName(def.key);
        const value =
          values?.[def.key] ?? (onboarding ? def.defaultValue : null);
        if (def.archived || (def.sensitive && !sensitive))
          return (
            <dl key={def.key} className="iam-data-list">
              <div>
                <dt>
                  {def.label}
                  {def.archived ? " · Archived" : ""}
                </dt>
                <dd>{attributeLabel(value)}</dd>
              </div>
            </dl>
          );
        if (def.type === "multiselect")
          return (
            <fieldset className="field" key={def.key}>
              <legend>
                {def.label}
                {def.required ? " (required)" : ""}
              </legend>
              {def.help && <small>{def.help}</small>}
              <input type="hidden" name={name + ".present"} value="1" />
              {def.options.map((option) => (
                <label key={option} className="access-choice">
                  <input
                    type="checkbox"
                    name={name}
                    value={option}
                    defaultChecked={
                      Array.isArray(value) && value.includes(option)
                    }
                  />{" "}
                  {option}
                </label>
              ))}
            </fieldset>
          );
        if (def.type === "select" || def.type === "boolean")
          return (
            <label key={def.key} className="field">
              {def.label}
              {def.help && <small>{def.help}</small>}
              <select
                name={name}
                defaultValue={String(value ?? "")}
                required={def.required}
              >
                <option value="">Select a value</option>
                {def.type === "boolean" ? (
                  <>
                    <option value="true">Yes</option>
                    <option value="false">No</option>
                  </>
                ) : (
                  def.options.map((item) => <option key={item}>{item}</option>)
                )}
              </select>
            </label>
          );
        if (def.type === "multiline")
          return (
            <label key={def.key} className="field iam-profile-textarea">
              {def.label}
              {def.help && <small>{def.help}</small>}
              <textarea
                name={name}
                defaultValue={String(value ?? "")}
                rows={3}
                minLength={def.minimum ?? undefined}
                maxLength={def.maximum ?? 2000}
                required={def.required}
              />
            </label>
          );
        return (
          <Field
            key={def.key}
            label={def.label}
            name={name}
            hint={def.help}
            type={def.type}
            required={def.required}
            defaultValue={String(value ?? "")}
            step={def.type === "number" ? "any" : undefined}
            min={def.type === "number" ? (def.minimum ?? undefined) : undefined}
            max={def.type === "number" ? (def.maximum ?? undefined) : undefined}
            minLength={
              def.type === "text" ? (def.minimum ?? undefined) : undefined
            }
            maxLength={def.type === "text" ? (def.maximum ?? 254) : undefined}
          />
        );
      })}
    </div>
  );
}

export function UserAttributes({ detail }: { detail: UserDetail }) {
  const client = useQueryClient();
  const [snapshot, setSnapshot] = useState<UserDetail>();
  const [review, setReview] =
    useState<ReturnType<typeof attributeFormValues>>();
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const current = snapshot ?? detail;
  const definitions = current.customAttributes?.definitions ?? [];
  const values = current.customAttributes?.values ?? {};

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || !snapshot) return;
    setError("");
    if (!review) {
      const submitted = attributeFormValues(
        new FormData(event.currentTarget),
        definitions,
      );
      const changes = Object.fromEntries(
        Object.entries(submitted).filter(
          ([key, value]) =>
            JSON.stringify(value) !== JSON.stringify(values[key] ?? null),
        ),
      );
      if (Object.keys(changes).length) setReview(changes);
      else setSnapshot(undefined);
      return;
    }
    setBusy(true);
    try {
      await usersRequest(client, "/" + encodeURIComponent(detail.accountId), {
        method: "PATCH",
        body: {
          revision: snapshot.revision,
          fullName: snapshot.fullName,
          attributes: review,
        },
      });
      await client.invalidateQueries({
        queryKey: ["iam", "user", detail.accountId],
      });
      setSnapshot(undefined);
      setReview(undefined);
      setNotice("Custom attributes updated.");
    } catch (failure) {
      setError(userError(failure));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="iam-section">
      <div className="iam-panel-heading">
        <h2>Custom attributes</h2>
        {!snapshot &&
          detail.actions.includes("edit") &&
          definitions.some(
            (def) =>
              !def.archived &&
              (!def.sensitive || detail.canEditSensitiveProfile),
          ) && (
            <Button
              onClick={() => {
                setSnapshot(detail);
                setNotice("");
              }}
            >
              Edit custom attributes
            </Button>
          )}
      </div>
      {error && <Feedback>{error}</Feedback>}
      {notice && <Feedback tone="success">{notice}</Feedback>}
      {snapshot ? (
        <form onSubmit={(event) => void submit(event)}>
          <div hidden={Boolean(review)}>
            <AttributeFields
              definitions={definitions}
              values={values}
              sensitive={Boolean(detail.canEditSensitiveProfile)}
            />
          </div>
          {review && (
            <div className="iam-details-grid">
              {definitions
                .filter(({ key }) => Object.hasOwn(review, key))
                .map(({ key, label }) => (
                  <dl className="iam-data-list" key={key}>
                    <div>
                      <dt>{label} · Current</dt>
                      <dd>{attributeLabel(values[key])}</dd>
                    </div>
                    <div>
                      <dt>{label} · Proposed</dt>
                      <dd>{attributeLabel(review[key])}</dd>
                    </div>
                  </dl>
                ))}
            </div>
          )}
          <div className="iam-form-actions">
            <Button
              disabled={busy}
              onClick={() => {
                setReview(undefined);
                setSnapshot(undefined);
                setError("");
              }}
            >
              Cancel
            </Button>
            {review && (
              <Button disabled={busy} onClick={() => setReview(undefined)}>
                Back to edit
              </Button>
            )}
            <Button variant="primary" type="submit" disabled={busy}>
              {review ? "Save changes" : "Review changes"}
            </Button>
          </div>
        </form>
      ) : (
        <dl className="iam-data-list">
          {definitions.map(({ key, label, archived }) => (
            <div key={key}>
              <dt>
                {label}
                {archived ? " · Archived" : ""}
              </dt>
              <dd>{attributeLabel(values[key])}</dd>
            </div>
          ))}
        </dl>
      )}
    </div>
  );
}
