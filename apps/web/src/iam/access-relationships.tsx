import type { AccessInspection, AccessSourceType } from "@great/shared";
import { RotateCcw } from "lucide-react";
import { useMemo, useState } from "react";
import { Button } from "../components/ui";
import { moduleLabel, scopeLabel } from "./access/api";
import { sourceLabels } from "./user-access";
import { SelectFilter } from "./workspace-components";

export default function AccessRelationships({
  data,
}: {
  data: AccessInspection;
}) {
  const [type, setType] = useState("");
  const [module, setModule] = useState("");
  const [scope, setScope] = useState("");
  const [limit, setLimit] = useState(12);
  const [reset, setReset] = useState(0);
  const { modules, scopes } = useMemo(
    () => ({
      modules: [
        ...new Set(
          data.sources.flatMap((item) =>
            item.permissions.map((permission) => permission.module),
          ),
        ),
      ].sort(),
      scopes: [
        ...new Set(data.sources.map((item) => scopeLabel(item.scope))),
      ].sort(),
    }),
    [data.sources],
  );
  const sources = useMemo(
    () =>
      data.sources.filter(
        (item) =>
          (!type || item.type === type) &&
          (!scope || scopeLabel(item.scope) === scope) &&
          (!module ||
            item.permissions.some(
              (permission) => permission.module === module,
            )),
      ),
    [data.sources, type, scope, module],
  );
  const hasFilters = Boolean(type || module || scope);
  return (
    <section className="iam-panel iam-section">
      <div className="iam-panel-heading">
        <div>
          <h2>Access relationships</h2>
          <p className="iam-muted">
            Expand an access source to trace its profile, permission groups, and
            resource scope.
          </p>
        </div>
        {hasFilters && (
          <Button
            type="button"
            onClick={() => {
              setType("");
              setModule("");
              setScope("");
              setLimit(12);
              setReset((value) => value + 1);
            }}
          >
            <RotateCcw size={13} aria-hidden="true" />
            <span>Reset</span>
          </Button>
        )}
      </div>
      <div className="iam-audit-filter-grid">
        <SelectFilter
          label="Access source"
          value={type}
          onChange={(value) => {
            setType(value);
            setLimit(12);
          }}
        >
          <option value="">All sources</option>
          {Object.entries(sourceLabels).map(([id, label]) => (
            <option key={id} value={id}>
              {label}
            </option>
          ))}
        </SelectFilter>
        <SelectFilter
          label="Module"
          value={module}
          onChange={(value) => {
            setModule(value);
            setLimit(12);
          }}
        >
          <option value="">All modules</option>
          {modules.map((id) => (
            <option key={id} value={id}>
              {moduleLabel(id)}
            </option>
          ))}
        </SelectFilter>
        <SelectFilter
          label="Scope"
          value={scope}
          onChange={(value) => {
            setScope(value);
            setLimit(12);
          }}
        >
          <option value="">All scopes</option>
          {scopes.map((value) => (
            <option key={value}>{value}</option>
          ))}
        </SelectFilter>
      </div>
      <div className="iam-tree" key={reset}>
        <strong>{data.account.fullName}</strong>
        {data.superuser && <p>Protected Superuser authority</p>}
        {!!data.responsibilities.length && (
          <details>
            <summary>
              Institutional responsibilities ({data.responsibilities.length})
            </summary>
            <ul>
              {data.responsibilities.map((role) => (
                <li key={role.id}>
                  {role.name} · {role.ended ? "Ended" : "Current"}
                </li>
              ))}
            </ul>
          </details>
        )}
        {!sources.length && <p>No access sources match these filters.</p>}
        {sources.slice(0, limit).map((source) => (
          <details key={source.id}>
            <summary>
              <strong>{sourceLabels[source.type as AccessSourceType]}</strong> ·{" "}
              {source.profile} <span>{source.status}</span>
            </summary>
            <div className="iam-tree-branch">
              <p>{source.reason}</p>
              {source.relationship && (
                <p>Responsibility · {source.relationship}</p>
              )}
              {source.originalProfile && (
                <p>Delegated from · {source.originalProfile}</p>
              )}
              {source.grantedBy && (
                <p>
                  {source.type === "temporary" ? "Delegated by" : "Granted by"}{" "}
                  · {source.grantedBy}
                </p>
              )}
              {[
                ...new Set(
                  source.permissions.map((permission) => permission.module),
                ),
              ]
                .filter((id) => !module || id === module)
                .map((id) => (
                  <details key={id}>
                    <summary>
                      {moduleLabel(id)} · {scopeLabel(source.scope)}
                    </summary>
                    <ul>
                      {source.permissions
                        .filter((permission) => permission.module === id)
                        .map((permission) => (
                          <li key={permission.id}>
                            {permission.label} ·{" "}
                            {source.effectivePermissionIds.includes(
                              permission.id,
                            )
                              ? "Effective"
                              : "Inactive"}
                          </li>
                        ))}
                    </ul>
                  </details>
                ))}
            </div>
          </details>
        ))}
      </div>
      {limit < sources.length && (
        <Button onClick={() => setLimit((value) => value + 12)}>
          Show more sources
        </Button>
      )}
    </section>
  );
}
