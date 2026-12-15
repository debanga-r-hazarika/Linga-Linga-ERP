import { useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { IdentityCategory, UserDetail } from "@great/shared";
import { Button, Feedback, Field, Loading } from "../components/ui";
import { dateLabel } from "./access/api";
import { userError, usersRequest } from "./api";
import { useIamWorkspace } from "./workspace-components";

type Unit = {
  id: string;
  name: string;
  code: string;
  applicableCategories: IdentityCategory[];
};

export function IdentityAffiliations({ detail }: { detail: UserDetail }) {
  const client = useQueryClient();
  const [adding, setAdding] = useState(false);
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const [selected, setSelected] = useState<Unit>();
  const [ending, setEnding] = useState<string>();
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const query = new URLSearchParams({
    search,
    status: "active",
    category: detail.category,
    page: String(page),
  });
  const units = useIamWorkspace<{
    units: Unit[];
    count: number;
    pageSize: number;
  }>(
    "configuration/organization?" + query,
    adding && detail.canManageAffiliations,
  );
  const current = detail.affiliations.filter((row) => !row.endedAt);
  const previous = detail.affiliations.filter((row) => row.endedAt);

  async function change(unitId: string, action: "add" | "end") {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await usersRequest(
        client,
        "/" + encodeURIComponent(detail.accountId) + "/affiliations",
        {
          method: "POST",
          body: { unitId, action, revision: detail.revision },
        },
      );
      await client.invalidateQueries({
        queryKey: ["iam", "user", detail.accountId],
      });
      setEnding(undefined);
      setSelected(undefined);
      setAdding(false);
      setNotice(action === "add" ? "Affiliation added." : "Affiliation ended.");
    } catch (error) {
      setError(userError(error));
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }

  return (
    <div className="iam-section">
      <div className="iam-panel-heading">
        <h2>Organizational affiliations</h2>
        {detail.canManageAffiliations && !adding && (
          <Button
            onClick={() => {
              setEnding(undefined);
              setSelected(undefined);
              setAdding(true);
            }}
          >
            Add affiliation
          </Button>
        )}
      </div>
      <p className="iam-muted">
        IAM is the system of record for identity records, institutional
        affiliations, relationships and attributes; downstream ERP modules read
        these records rather than maintaining duplicate people profiles.
      </p>
      {notice && <Feedback tone="success">{notice}</Feedback>}
      {error && <Feedback>{error}</Feedback>}
      {adding && detail.canManageAffiliations && (
        <div className="iam-section">
          <Field
            label="Search eligible units"
            value={search}
            onChange={(event) => {
              setSearch(event.target.value);
              setPage(1);
            }}
          />
          {units.isPending ? (
            <Loading label="Loading eligible units…" />
          ) : units.isError ? (
            <Feedback>{userError(units.error)}</Feedback>
          ) : (
            <>
              <label className="iam-select">
                <span>Organizational unit</span>
                <select
                  value={selected?.id ?? ""}
                  onChange={(event) =>
                    setSelected(
                      units.data.units.find(
                        (unit) => unit.id === event.target.value,
                      ),
                    )
                  }
                >
                  <option value="">Choose a unit</option>
                  {selected &&
                    !units.data.units.some(
                      (unit) => unit.id === selected.id,
                    ) && (
                      <option value={selected.id}>
                        {selected.name} · {selected.code}
                      </option>
                    )}
                  {units.data.units
                    .filter(
                      (unit) =>
                        unit.applicableCategories.includes(detail.category) &&
                        !current.some((row) => row.unitId === unit.id),
                    )
                    .map((unit) => (
                      <option key={unit.id} value={unit.id}>
                        {unit.name} · {unit.code}
                      </option>
                    ))}
                </select>
              </label>
              <div className="iam-form-actions">
                <Button disabled={page === 1} onClick={() => setPage(page - 1)}>
                  Previous
                </Button>
                <span>Page {page}</span>
                <Button
                  disabled={page * units.data.pageSize >= units.data.count}
                  onClick={() => setPage(page + 1)}
                >
                  Next
                </Button>
              </div>
            </>
          )}
          <div className="iam-form-actions">
            <Button
              disabled={busy}
              onClick={() => {
                setAdding(false);
                setSelected(undefined);
              }}
            >
              Cancel
            </Button>
            <Button
              variant="primary"
              disabled={!selected || busy}
              onClick={() => selected && void change(selected.id, "add")}
            >
              Confirm affiliation
            </Button>
          </div>
        </div>
      )}
      {detail.originalAffiliation && (
        <dl className="iam-data-list">
          <div>
            <dt>University ID origin</dt>
            <dd>
              {detail.originalAffiliation.name} ·{" "}
              {detail.originalAffiliation.code}
              {detail.originalAffiliation.archived ? " · Archived" : ""}
            </dd>
          </div>
        </dl>
      )}
      <h3>Current affiliations</h3>
      {current.length ? (
        <ul className="iam-activity-list">
          {current.map((row) => (
            <li key={row.id}>
              <div>
                <strong>
                  {row.name} · {row.code}
                </strong>
                <span>Since {dateLabel(row.startedAt)}</span>
              </div>
              {detail.canManageAffiliations &&
                (ending === row.unitId ? (
                  <div className="iam-form-actions">
                    <Button
                      disabled={busy}
                      onClick={() => setEnding(undefined)}
                    >
                      Keep affiliation
                    </Button>
                    <Button
                      disabled={busy}
                      onClick={() => void change(row.unitId, "end")}
                    >
                      Confirm end
                    </Button>
                  </div>
                ) : (
                  <Button
                    disabled={busy}
                    onClick={() => {
                      setAdding(false);
                      setEnding(row.unitId);
                    }}
                  >
                    End affiliation
                  </Button>
                ))}
            </li>
          ))}
        </ul>
      ) : (
        <p>No current affiliations recorded.</p>
      )}
      {previous.length > 0 && (
        <details>
          <summary>Previous affiliations</summary>
          <dl className="iam-data-list">
            {previous.map((row) => (
              <div key={row.id}>
                <dt>
                  {row.name} · {row.code}
                </dt>
                <dd>
                  {dateLabel(row.startedAt)} – {dateLabel(row.endedAt!)}
                </dd>
              </div>
            ))}
          </dl>
        </details>
      )}
    </div>
  );
}
