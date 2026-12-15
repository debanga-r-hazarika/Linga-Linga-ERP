import { useState, type FormEvent } from "react";
import { useQueryClient } from "@tanstack/react-query";
import {
  attributeTypes,
  identityProfileSections,
  type AttributeDefinition,
  type AttributeType,
} from "@great/shared";
import { Button, Dialog, Feedback, Field } from "../components/ui";
import { categoryLabels, iamRequest, userError } from "./api";
import { QueryState, useIamWorkspace } from "./workspace-components";

const root = "configuration/identity-attributes";
const typeLabels: Record<AttributeType, string> = {
  text: "Text",
  multiline: "Multiline text",
  number: "Number",
  date: "Date",
  boolean: "Yes or no",
  select: "Single selection",
  multiselect: "Multiple selection",
};
function parseDefault(raw: string, type: AttributeType) {
  if (!raw) return null;
  if (type === "number") return Number(raw);
  if (type === "boolean") {
    if (raw !== "true" && raw !== "false")
      throw new Error("Enter true or false for the default value.");
    return raw === "true";
  }
  return type === "multiselect"
    ? raw
        .split("\n")
        .map((item) => item.trim())
        .filter(Boolean)
    : raw;
}

function AttributeEditor({
  editing,
  close,
  saved,
}: {
  editing: AttributeDefinition | null;
  close: () => void;
  saved: () => Promise<unknown>;
}) {
  const client = useQueryClient();
  const impact = useIamWorkspace<{
    eligible: number;
    populated: number;
    missing: number;
  }>(root + "/" + editing?.key + "/impact", Boolean(editing));
  const [type, setType] = useState<AttributeType>(editing?.type ?? "text");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const data = new FormData(event.currentTarget);
    const value = (name: string) => String(data.get(name) ?? "").trim();
    const number = (name: string) => (value(name) ? Number(value(name)) : null);
    setError("");
    setBusy(true);
    try {
      await iamRequest(
        client,
        "/iam/" + root + "/" + encodeURIComponent(value("key")),
        {
          method: "PATCH",
          body: {
            revision: editing?.revision,
            label: value("label"),
            help: value("help"),
            type,
            applicableCategories: data.getAll("category"),
            sensitive: data.has("sensitive"),
            required: data.has("required"),
            archived: data.has("archived"),
            section: value("section"),
            displayOrder: number("displayOrder") ?? 0,
            minimum: number("minimum"),
            maximum: number("maximum"),
            options: value("options")
              .split("\n")
              .map((item) => item.trim())
              .filter(Boolean),
            defaultValue: parseDefault(value("defaultValue"), type),
            importable: data.has("importable"),
            exportable: data.has("exportable"),
            filterable: data.has("filterable"),
          },
        },
      );
      await saved();
      close();
    } catch (error) {
      setError(error instanceof Error ? error.message : userError(error));
    } finally {
      setBusy(false);
    }
  }
  const defaultValue = editing?.defaultValue;
  return (
    <Dialog
      title={editing ? "Edit custom attribute" : "Create custom attribute"}
      className="iam-dialog"
      onClose={() => {
        if (!busy) close();
      }}
    >
      <form className="form-stack" onSubmit={(event) => void submit(event)}>
        {impact.data && (
          <div className="iam-section">
            <h3>Existing records</h3>
            <dl className="iam-data-list">
              <div>
                <dt>Applicable identities</dt>
                <dd>{impact.data.eligible}</dd>
              </div>
              <div>
                <dt>With a value</dt>
                <dd>{impact.data.populated}</dd>
              </div>
              <div>
                <dt>Missing a value</dt>
                <dd>{impact.data.missing}</dd>
              </div>
            </dl>
            <p>
              New required fields apply to future onboarding. Existing values
              are retained when an attribute is archived.
            </p>
          </div>
        )}
        {error && <Feedback>{error}</Feedback>}
        <div className="iam-details-grid">
          <Field
            label="Stable key"
            name="key"
            defaultValue={editing?.key}
            readOnly={Boolean(editing)}
            pattern="[a-z][a-z0-9_]{2,47}"
            required
          />
          <Field
            label="Display label"
            name="label"
            defaultValue={editing?.label}
            maxLength={100}
            required
          />
        </div>
        <label className="field iam-profile-textarea">
          Help text
          <textarea name="help" defaultValue={editing?.help} maxLength={500} />
        </label>
        <div className="iam-details-grid">
          <label className="field">
            Field type
            <select
              value={type}
              onChange={(event) => setType(event.target.value as AttributeType)}
            >
              {attributeTypes.map((value) => (
                <option key={value} value={value}>
                  {typeLabels[value]}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            Identity section
            <select
              name="section"
              defaultValue={editing?.section ?? "institutional"}
            >
              {Object.entries(identityProfileSections).map(([key, label]) => (
                <option key={key} value={key}>
                  {label}
                </option>
              ))}
            </select>
          </label>
        </div>
        <fieldset className="field">
          <legend>Applicable categories</legend>
          <div className="iam-detail-actions">
            {Object.entries(categoryLabels).map(([key, label]) => (
              <label key={key} className="access-choice">
                <input
                  type="checkbox"
                  name="category"
                  value={key}
                  defaultChecked={editing?.applicableCategories.some(
                    (category) => category === key,
                  )}
                />
                {label}
              </label>
            ))}
          </div>
        </fieldset>
        {(type === "select" || type === "multiselect") && (
          <label className="field iam-profile-textarea">
            Options, one per line{" "}
            <textarea
              name="options"
              rows={3}
              defaultValue={editing?.options.join("\n")}
            />
          </label>
        )}
        <label className="field iam-profile-textarea">
          Default value
          {type === "multiselect" && <small>Enter one option per line.</small>}
          {type === "boolean" && <small>Enter true or false.</small>}
          <textarea
            name="defaultValue"
            rows={2}
            defaultValue={
              Array.isArray(defaultValue)
                ? defaultValue.join("\n")
                : String(defaultValue ?? "")
            }
          />
        </label>
        <div className="iam-details-grid">
          {["text", "multiline", "number"].includes(type) && (
            <>
              <Field
                label={type === "number" ? "Minimum value" : "Minimum length"}
                name="minimum"
                type="number"
                defaultValue={editing?.minimum ?? undefined}
              />
              <Field
                label={type === "number" ? "Maximum value" : "Maximum length"}
                name="maximum"
                type="number"
                defaultValue={editing?.maximum ?? undefined}
              />
            </>
          )}
          <Field
            label="Display order"
            name="displayOrder"
            type="number"
            min={0}
            max={10000}
            defaultValue={editing?.displayOrder ?? 0}
          />
        </div>
        <div className="iam-details-grid">
          {(
            [
              ["required", "Required for new identities"],
              ["sensitive", "Restricted personal information"],
              ["archived", "Archived"],
              ["importable", "Eligible for import"],
              ["exportable", "Eligible for export"],
              ["filterable", "Eligible for filtering"],
            ] as const
          ).map(([key, label]) => (
            <label className="access-choice" key={key}>
              <input
                type="checkbox"
                name={key}
                defaultChecked={editing?.[key]}
              />
              {label}
            </label>
          ))}
        </div>
        <div className="iam-form-actions">
          <Button disabled={busy} onClick={close}>
            Cancel
          </Button>
          <Button variant="primary" type="submit" disabled={busy}>
            {busy ? "Saving…" : "Save attribute"}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

export function AttributeConfiguration({ enabled }: { enabled: boolean }) {
  const query = useIamWorkspace<{ definitions: AttributeDefinition[] }>(
    root,
    enabled,
  );
  const [editing, setEditing] = useState<AttributeDefinition | null>();
  const [categoryFilter, setCategoryFilter] = useState<string>("all");
  const [statusFilter, setStatusFilter] = useState<string>("all");
  if (!enabled) return null;
  const definitions = query.data?.definitions ?? [];
  const filtered = definitions.filter((item) => {
    if (
      categoryFilter !== "all" &&
      !item.applicableCategories.includes(
        categoryFilter as AttributeDefinition["applicableCategories"][number],
      )
    ) {
      return false;
    }
    if (statusFilter === "active" && item.archived) return false;
    if (statusFilter === "archived" && !item.archived) return false;
    if (statusFilter === "sensitive" && !item.sensitive) return false;
    if (statusFilter === "required" && !item.required) return false;
    return true;
  });
  return (
    <section className="iam-panel iam-section">
      <div className="iam-panel-heading">
        <div>
          <h2>Custom identity attributes</h2>
          <p className="iam-muted">
            Typed profile fields organized by category, privacy class, and bulk
            eligibility. Historical attribute values remain preserved when rules
            change.
          </p>
        </div>
        <Button variant="primary" onClick={() => setEditing(null)}>
          Create attribute
        </Button>
      </div>
      <div
        className="iam-inline-row"
        role="group"
        aria-label="Filter attributes"
      >
        <label className="field">
          Category
          <select
            value={categoryFilter}
            onChange={(event) => setCategoryFilter(event.target.value)}
          >
            <option value="all">All categories ({definitions.length})</option>
            {Object.entries(categoryLabels).map(([id, label]) => (
              <option key={id} value={id}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          Attribute state
          <select
            value={statusFilter}
            onChange={(event) => setStatusFilter(event.target.value)}
          >
            <option value="all">All rules</option>
            <option value="active">Active</option>
            <option value="required">Required on onboarding</option>
            <option value="sensitive">Sensitive personal info</option>
            <option value="archived">Archived</option>
          </select>
        </label>
      </div>
      <QueryState
        pending={query.isPending}
        error={query.error}
        retry={() => void query.refetch()}
      >
        {filtered.length ? (
          <div className="iam-workspace-scroll">
            <table className="iam-table">
              <thead>
                <tr>
                  <th>Attribute &amp; section</th>
                  <th>Type</th>
                  <th>Categories</th>
                  <th>Controls</th>
                  <th>Status</th>
                  <th>Action</th>
                </tr>
              </thead>
              <tbody>
                {filtered.map((item) => (
                  <tr key={item.key}>
                    <th scope="row">
                      <div>{item.label}</div>
                      <small className="iam-muted">
                        <code>{item.key}</code> ·{" "}
                        {identityProfileSections[
                          item.section as keyof typeof identityProfileSections
                        ] ?? item.section}
                      </small>
                    </th>
                    <td>{typeLabels[item.type]}</td>
                    <td>
                      <div className="iam-inline-chips">
                        {item.applicableCategories.map((category) => (
                          <span key={category} className="iam-chip">
                            {categoryLabels[category]}
                          </span>
                        ))}
                      </div>
                    </td>
                    <td>
                      <div className="iam-inline-chips">
                        {item.sensitive && (
                          <span className="iam-chip iam-chip-warn">
                            Sensitive PII
                          </span>
                        )}
                        {item.importable && (
                          <span className="iam-chip">Import</span>
                        )}
                        {item.exportable && (
                          <span className="iam-chip">Export</span>
                        )}
                        {item.filterable && (
                          <span className="iam-chip">Filter</span>
                        )}
                      </div>
                    </td>
                    <td>
                      <span
                        className={
                          item.archived
                            ? "iam-chip iam-chip-muted"
                            : item.required
                              ? "iam-chip iam-chip-accent"
                              : "iam-chip iam-chip-ok"
                        }
                      >
                        {item.archived
                          ? "Archived"
                          : item.required
                            ? "Required on onboarding"
                            : "Active"}
                      </span>
                    </td>
                    <td>
                      <Button
                        onClick={() => setEditing(item)}
                        aria-label={"Edit " + item.label}
                      >
                        Edit
                      </Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="iam-muted">
            {definitions.length
              ? "No custom identity attributes match this filter."
              : "No custom identity attributes configured."}
          </p>
        )}
      </QueryState>
      {editing !== undefined && (
        <AttributeEditor
          editing={editing}
          close={() => setEditing(undefined)}
          saved={() => query.refetch()}
        />
      )}
    </section>
  );
}
