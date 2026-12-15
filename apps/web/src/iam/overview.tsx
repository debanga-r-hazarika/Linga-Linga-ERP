import type { IamOverview } from "@great/shared";
import {
  AlertTriangle,
  ArrowUpRight,
  Building2,
  FileSpreadsheet,
  GitFork,
  History,
  KeyRound,
  Layers,
  ShieldCheck,
  UserPlus,
  type LucideIcon,
} from "lucide-react";
import { Link } from "react-router";
import { ActivityTable } from "./activity";
import { categoryLabels } from "./api";
import { bulkLabels } from "./bulk-api";
import {
  ChartCard,
  DonutSummary,
  HorizontalBarList,
  TrendBarChart,
} from "./charts";
import {
  IamHeading,
  QueryState,
  ScrollTable,
  useIamWorkspace,
} from "./workspace-components";

const shortcuts: Record<
  IamOverview["actions"][number],
  { label: string; to: string; Icon: LucideIcon }
> = {
  "create-user": { label: "Create User", to: "/iam/users/new", Icon: UserPlus },
  assign: { label: "Assign Access", to: "/iam/assignments", Icon: KeyRound },
  "create-profile": {
    label: "Create Access Profile",
    to: "/iam/profiles/new",
    Icon: Layers,
  },
  bulk: {
    label: "Start Bulk Operation",
    to: "/iam/bulk?start=1",
    Icon: FileSpreadsheet,
  },
  inspect: {
    label: "Access Intelligence",
    to: "/iam/user-access",
    Icon: GitFork,
  },
  history: {
    label: "Open Audit Logs",
    to: "/iam/activity",
    Icon: History,
  },
};

export default function Overview() {
  const query = useIamWorkspace<IamOverview>("overview");
  const data = query.data;
  const total = (
    key: "active" | "suspended" | "deactivated" | "pendingPassword",
  ) => data?.accounts.reduce((sum, row) => sum + row[key], 0) ?? 0;
  const accounts = total("active") + total("suspended") + total("deactivated");

  const attention = [
    {
      count: total("pendingPassword"),
      label: "Pending initial password change",
      detail: "Accounts waiting for first sign-in verification",
      to: "/iam/users",
      level: "info" as const,
    },
    {
      count: data?.access.expiring ?? 0,
      label: "Expiring temporary delegations",
      detail: "Scheduled to expire within the next 7 days",
      to: "/iam/assignments?status=active&sourceType=temporary",
      level: "warning" as const,
    },
    {
      count: data?.attention?.interrupted ?? 0,
      label: "Interrupted bulk batches",
      detail: "Require recovery review or selective retry",
      to: "/iam/bulk?status=interrupted",
      level: "warning" as const,
    },
    {
      count: data?.attention?.failed ?? 0,
      label: "Failed bulk records",
      detail: "Inspect errors or export error workbooks",
      to: "/iam/bulk?status=completed_with_errors",
      level: "danger" as const,
    },
  ];
  const activeAttention = attention.filter((item) => item.count > 0);

  const categoryDistribution = (data?.accounts ?? []).map((row) => ({
    id: row.category,
    label: categoryLabels[row.category],
    value: row.active + row.suspended + row.deactivated,
    to: "/iam/users?category=" + row.category,
  }));

  const orgDistribution = (data?.organizations ?? []).map((org) => ({
    id: org.unitId,
    label: org.name,
    detail: org.code,
    value: org.count,
    to: "/iam/users?organizationId=" + encodeURIComponent(org.unitId),
  }));

  const profileDistribution = (data?.topProfiles ?? []).map((profile) => ({
    id: profile.id,
    label: profile.name,
    detail:
      profile.policy === "protected"
        ? "Protected"
        : profile.policy === "analyst"
          ? "Analyst-eligible"
          : "Manager-controlled",
    value: profile.assignedCount,
    to: "/iam/profiles/" + encodeURIComponent(profile.id),
  }));

  return (
    <div className="iam-page">
      <IamHeading
        title="Overview"
        description="Institutional command centre for identities, effective access coverage, bulk execution, and audit activity."
        actions={
          <div className="bulk-actions">
            {data?.actions.includes("create-user") && (
              <Link className="button primary" to="/iam/users/new">
                <UserPlus size={15} aria-hidden="true" />
                <span>Create User</span>
              </Link>
            )}
            {data?.actions.includes("bulk") && (
              <Link className="button secondary" to="/iam/bulk?start=1">
                <FileSpreadsheet size={15} aria-hidden="true" />
                <span>Bulk Centre</span>
              </Link>
            )}
          </div>
        }
      />

      <QueryState
        pending={query.isPending}
        error={query.error}
        retry={() => void query.refetch()}
      >
        {data && (
          <>
            <section
              className="iam-panel iam-section"
              aria-label="Operational status"
            >
              <div className="iam-panel-heading">
                <div>
                  <h2>Accounts &amp; access posture</h2>
                  <p className="iam-muted">
                    Configured assignments represent stored policy grants;
                    effective assignments represent active accounts passing
                    current scope and validity checks.
                  </p>
                </div>
              </div>
              <dl className="iam-metrics">
                <div>
                  <dt>Authorized accounts</dt>
                  <dd className="iam-tabular">{accounts.toLocaleString()}</dd>
                </div>
                <div>
                  <dt>Active accounts</dt>
                  <dd className="iam-tabular">
                    {total("active").toLocaleString()}
                  </dd>
                </div>
                <div>
                  <dt>Suspended / Deactivated</dt>
                  <dd className="iam-tabular">
                    {(
                      total("suspended") + total("deactivated")
                    ).toLocaleString()}
                  </dd>
                </div>
                <div>
                  <dt>Configured profiles</dt>
                  <dd className="iam-tabular">
                    {data.access.profiles.toLocaleString()}
                  </dd>
                </div>
                <div>
                  <dt>Effective / Recorded grants</dt>
                  <dd className="iam-tabular">
                    {data.access.effectiveAssignments.toLocaleString()} /{" "}
                    {data.access.recordedAssignments.toLocaleString()}
                  </dd>
                </div>
              </dl>
            </section>

            {activeAttention.length > 0 && (
              <section aria-label="Operational attention">
                <div className="iam-attention-grid">
                  {activeAttention.map((item) => (
                    <Link
                      key={item.label}
                      to={item.to}
                      className="iam-attention-card"
                      data-level={item.level}
                    >
                      <div className="iam-panel-heading">
                        <span className="flex items-center gap-1.5 font-semibold text-[13px]">
                          <AlertTriangle
                            size={14}
                            aria-hidden="true"
                            className="shrink-0"
                          />
                          {item.label}
                        </span>
                        <strong className="iam-tabular text-[18px]">
                          {item.count.toLocaleString()}
                        </strong>
                      </div>
                      <span className="iam-muted text-[12px]">
                        {item.detail}
                      </span>
                    </Link>
                  ))}
                </div>
              </section>
            )}

            <div className="iam-command-grid">
              <ChartCard
                title="Identity category distribution"
                subtitle="Select any category segment or row to inspect matching directory accounts."
                action={
                  <Link className="iam-quiet-link" to="/iam/users">
                    Central Directory
                  </Link>
                }
              >
                {categoryDistribution.length ? (
                  <>
                    <DonutSummary
                      items={categoryDistribution}
                      centerValue={accounts.toLocaleString()}
                      centerLabel="Visible accounts"
                      ariaLabel="Identity distribution across authorized categories"
                    />
                    <ScrollTable label="Category lifecycle breakdown">
                      <thead>
                        <tr>
                          <th scope="col">Category</th>
                          <th scope="col" className="iam-number">
                            Active
                          </th>
                          <th scope="col" className="iam-number">
                            Suspended
                          </th>
                          <th scope="col" className="iam-number">
                            Pending Pw
                          </th>
                        </tr>
                      </thead>
                      <tbody>
                        {data.accounts.map((row) => (
                          <tr key={row.category}>
                            <th scope="row">
                              <Link
                                className="iam-quiet-link"
                                to={"/iam/users?category=" + row.category}
                              >
                                {categoryLabels[row.category]}
                              </Link>
                            </th>
                            <td className="iam-number iam-tabular">
                              {row.active.toLocaleString()}
                            </td>
                            <td className="iam-number iam-tabular iam-muted">
                              {row.suspended.toLocaleString()}
                            </td>
                            <td className="iam-number iam-tabular iam-muted">
                              {row.pendingPassword.toLocaleString()}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </ScrollTable>
                  </>
                ) : (
                  <p className="iam-muted">
                    No accounts in your Overview scope.
                  </p>
                )}
              </ChartCard>

              <div className="iam-workspace-column">
                <ChartCard
                  title="Organizational distribution"
                  subtitle="Authorized accounts across active institutional units."
                  action={
                    <Link className="iam-quiet-link" to="/iam/configuration">
                      <Building2 size={14} aria-hidden="true" /> Org chart
                    </Link>
                  }
                >
                  <HorizontalBarList
                    items={orgDistribution}
                    emptyLabel="No organizational affiliations in authorized scope."
                  />
                </ChartCard>

                <ChartCard
                  title="Access composition"
                  subtitle="Effective authority sources currently active."
                  action={
                    <Link className="iam-quiet-link" to="/iam/assignments">
                      Assignments
                    </Link>
                  }
                >
                  <ul className="iam-metric-list">
                    {[
                      [
                        "Recorded assignments (all states)",
                        data.access.recordedAssignments,
                      ],
                      [
                        "Effective direct/active assignments",
                        data.access.effectiveAssignments,
                      ],
                      [
                        "Effective temporary delegations",
                        data.access.temporary,
                      ],
                      ["Approaching expiry (<= 7 days)", data.access.expiring],
                      ["Effective assistant grants", data.access.assistants],
                      ["Protected Superuser grants", data.access.protected],
                    ].map(
                      ([label, value]) =>
                        value !== undefined && (
                          <li key={String(label)}>
                            <span>{label}</span>
                            <strong className="iam-tabular">
                              {Number(value).toLocaleString()}
                            </strong>
                          </li>
                        ),
                    )}
                  </ul>
                </ChartCard>
              </div>
            </div>

            <div className="iam-split-grid">
              <ChartCard
                title="Top assigned access profiles"
                subtitle="Active non-retired profiles ranked by current authorized assignees."
                action={
                  <Link className="iam-quiet-link" to="/iam/profiles">
                    Manage profiles
                  </Link>
                }
              >
                <HorizontalBarList
                  items={profileDistribution}
                  emptyLabel="No profile assignments in authorized scope."
                />
              </ChartCard>

              {data.bulk ? (
                <ChartCard
                  title="Bulk processing queue"
                  subtitle="Authorized recent batches and operational outcomes."
                  action={
                    <Link className="iam-quiet-link" to="/iam/bulk">
                      Open Bulk Centre
                    </Link>
                  }
                >
                  <dl className="iam-data-list">
                    <div>
                      <dt>Ready / Active</dt>
                      <dd className="iam-tabular">
                        {data.bulk.ready} ready · {data.bulk.processing}{" "}
                        processing
                      </dd>
                    </div>
                    <div>
                      <dt>Completed / With errors</dt>
                      <dd className="iam-tabular">
                        {data.bulk.completed} completed ·{" "}
                        {data.bulk.completedWithErrors} partial
                      </dd>
                    </div>
                    <div>
                      <dt>Interrupted / Canceled</dt>
                      <dd className="iam-tabular">
                        {data.bulk.interrupted} interrupted ·{" "}
                        {data.bulk.canceled} canceled
                      </dd>
                    </div>
                  </dl>
                  {data.bulk.recent.length > 0 && (
                    <ul className="iam-action-list">
                      {data.bulk.recent.map((batch) => (
                        <li key={batch.id}>
                          <Link to={"/iam/bulk/" + batch.id}>
                            <span>
                              {bulkLabels[
                                batch.operation as keyof typeof bulkLabels
                              ] ?? batch.operation}{" "}
                              · {batch.status.replaceAll("_", " ")}
                            </span>
                            <span className="iam-muted iam-tabular">
                              {batch.succeeded}/{batch.total}
                            </span>
                          </Link>
                        </li>
                      ))}
                    </ul>
                  )}
                </ChartCard>
              ) : (
                <ChartCard title="Quick actions">
                  <ul className="iam-action-list">
                    {data.actions.map((action) => {
                      const item = shortcuts[action];
                      const Icon = item.Icon;
                      return (
                        <li key={action}>
                          <Link to={item.to}>
                            <span className="flex items-center gap-2 min-w-0">
                              <Icon size={15} aria-hidden="true" />
                              <span>{item.label}</span>
                            </span>
                            <ArrowUpRight size={15} aria-hidden="true" />
                          </Link>
                        </li>
                      );
                    })}
                  </ul>
                </ChartCard>
              )}
            </div>

            {data.actions.includes("history") && (
              <div className="iam-command-grid">
                <ChartCard
                  title="14-day audit activity trend"
                  subtitle="Authorized daily administrative and batch outcomes."
                  action={
                    <Link className="iam-quiet-link" to="/iam/activity">
                      Open Audit Logs
                    </Link>
                  }
                >
                  <TrendBarChart
                    data={data.activityTrend ?? []}
                    ariaLabel="14 day audit activity outcomes"
                  />
                </ChartCard>

                <ChartCard title="Operator workflows">
                  <ul className="iam-action-list">
                    {data.actions.map((action) => {
                      const item = shortcuts[action];
                      const Icon = item.Icon;
                      return (
                        <li key={action}>
                          <Link to={item.to}>
                            <span className="flex items-center gap-2 min-w-0">
                              <Icon size={15} aria-hidden="true" />
                              <span>{item.label}</span>
                            </span>
                            <ArrowUpRight size={15} aria-hidden="true" />
                          </Link>
                        </li>
                      );
                    })}
                  </ul>
                </ChartCard>
              </div>
            )}

            {data.actions.includes("history") && (
              <section className="iam-panel" aria-labelledby="recent-activity">
                <div className="iam-section iam-panel-heading">
                  <div className="flex items-center gap-2">
                    <ShieldCheck size={17} aria-hidden="true" />
                    <h2 id="recent-activity">Recent audit events</h2>
                  </div>
                  <Link className="iam-quiet-link" to="/iam/activity">
                    Open Audit Logs
                  </Link>
                </div>
                <ActivityTable items={data.recent} returnTo="/iam/overview" />
              </section>
            )}
          </>
        )}
      </QueryState>
    </div>
  );
}
