import type { IamOverview } from "@great/shared";
import {
  AlertTriangle,
  ArrowUpRight,
  FileSpreadsheet,
  GitFork,
  History,
  KeyRound,
  Layers,
  UserPlus,
  type LucideIcon,
} from "lucide-react";
import { Link } from "react-router";
import { ActivityTable } from "./activity";
import { categoryLabels } from "./api";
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
    label: "Inspect User Access",
    to: "/iam/user-access",
    Icon: GitFork,
  },
  history: {
    label: "View Activity History",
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
      label: "Accounts pending initial password change",
      to: "/iam/users",
    },
    {
      count: data?.access.expiring ?? 0,
      label: "Temporary grants approaching expiry within 7 days",
      to: "/iam/user-access",
    },
    {
      count: data?.attention?.interrupted ?? 0,
      label: "Interrupted batches",
      to: "/iam/bulk?status=interrupted",
    },
    {
      count: data?.attention?.failed ?? 0,
      label: "Failed batch records",
      to: "/iam/bulk?status=completed_with_errors",
    },
  ] as const;

  const populationMetrics = [
    { label: "Visible accounts", value: accounts, dotClass: "" },
    { label: "Active", value: total("active"), dotClass: "bg-secondary-brand" },
    {
      label: "Suspended",
      value: total("suspended"),
      dotClass: "bg-warning-text",
    },
    {
      label: "Deactivated",
      value: total("deactivated"),
      dotClass: "bg-danger-text",
    },
  ];

  return (
    <div className="iam-page">
      <IamHeading
        title="Overview"
        description="Accounts, assignments, and operational attention across your authorized scope."
      />
      <QueryState
        pending={query.isPending}
        error={query.error}
        retry={() => void query.refetch()}
      >
        {data && (
          <>
            <section className="iam-panel iam-section" aria-label="Accounts">
              <h2>Accounts</h2>
              <dl className="iam-metrics">
                {populationMetrics.map(({ label, value, dotClass }) => (
                  <div key={label}>
                    <dt className="flex items-center gap-1.5">
                      {dotClass && (
                        <span
                          className={`w-2 h-2 rounded-full shrink-0 ${dotClass}`}
                          aria-hidden="true"
                        />
                      )}
                      <span>{label}</span>
                    </dt>
                    <dd>{value.toLocaleString()}</dd>
                  </div>
                ))}
              </dl>
            </section>

            <div className="iam-workspace-grid">
              <div className="iam-workspace-column">
                <section
                  className="iam-panel"
                  aria-labelledby="accounts-by-category"
                >
                  <div className="iam-section iam-panel-heading">
                    <h2 id="accounts-by-category">Accounts by category</h2>
                  </div>
                  <ScrollTable label="Accounts by category">
                    <thead>
                      <tr>
                        <th scope="col">Category</th>
                        <th scope="col" className="iam-number">
                          Active
                        </th>
                        <th scope="col" className="iam-number">
                          Accounts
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
                          <td className="iam-number iam-muted">
                            {row.active.toLocaleString()}
                          </td>
                          <td className="iam-number font-semibold">
                            {(
                              row.active +
                              row.suspended +
                              row.deactivated
                            ).toLocaleString()}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </ScrollTable>
                  {!data.accounts.length && (
                    <div className="iam-empty">
                      <p>No accounts in your Overview scope.</p>
                    </div>
                  )}
                </section>

                <section className="iam-panel iam-section">
                  <h2>Access assignments</h2>
                  <p>
                    Recorded assignments include history. Effective assignments
                    passed the current authorization and scope checks.
                  </p>
                  <ul className="iam-metric-list">
                    {[
                      ["Available profiles", data.access.profiles],
                      ["Recorded assignments", data.access.recordedAssignments],
                      [
                        "Effective assignments",
                        data.access.effectiveAssignments,
                      ],
                      ["Effective temporary access", data.access.temporary],
                      ["Effective assistant grants", data.access.assistants],
                      ["Effective protected grants", data.access.protected],
                    ].map(
                      ([label, value]) =>
                        value !== undefined && (
                          <li key={label}>
                            <span>{label}</span>
                            <strong>{value.toLocaleString()}</strong>
                          </li>
                        ),
                    )}
                  </ul>
                </section>
              </div>

              <div className="iam-workspace-column">
                <section className="iam-panel iam-section">
                  <h2>Operational attention</h2>
                  {attention.some(({ count }) => count > 0) ? (
                    <ul className="iam-metric-list">
                      {attention
                        .filter(({ count }) => count > 0)
                        .map(({ count, label, to }) => (
                          <li key={label}>
                            <Link
                              to={to}
                              className="flex items-center gap-2 text-foreground hover:text-primary no-underline min-w-0"
                            >
                              <AlertTriangle
                                size={14}
                                strokeWidth={1.75}
                                className="text-warning-text shrink-0"
                                aria-hidden="true"
                              />
                              <span className="truncate">{label}</span>
                            </Link>
                            <strong className="shrink-0">
                              {count.toLocaleString()}
                            </strong>
                          </li>
                        ))}
                    </ul>
                  ) : (
                    <p>No attention items in your current scope.</p>
                  )}
                </section>

                {!!data.actions.length && (
                  <section className="iam-panel iam-section">
                    <h2>Quick actions</h2>
                    <ul className="iam-action-list">
                      {data.actions.map((action) => {
                        const item = shortcuts[action];
                        const Icon = item.Icon;
                        return (
                          <li key={action}>
                            <Link to={item.to}>
                              <span className="flex items-center gap-2 min-w-0">
                                <Icon
                                  size={15}
                                  strokeWidth={1.65}
                                  aria-hidden="true"
                                  className="shrink-0"
                                />
                                <span>{item.label}</span>
                              </span>
                              <ArrowUpRight
                                size={15}
                                strokeWidth={1.65}
                                aria-hidden="true"
                                className="shrink-0"
                              />
                            </Link>
                          </li>
                        );
                      })}
                    </ul>
                  </section>
                )}
              </div>
            </div>

            {data.actions.includes("history") && (
              <section className="iam-panel" aria-labelledby="recent-activity">
                <div className="iam-section iam-panel-heading">
                  <h2 id="recent-activity">Recent activity</h2>
                  <Link className="iam-quiet-link" to="/iam/activity">
                    View all activity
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
