import {
  ArrowRight,
  ArrowUpRight,
  CircleUserRound,
  Clock,
  IdCard,
  Search,
  ShieldCheck,
  type LucideIcon,
} from "lucide-react";
import { useMemo, useState } from "react";
import { Link } from "react-router";
import { useIdentity } from "../auth";
import { Avatar, Button, Card, EmptyState } from "../components/ui";
import { categoryLabels, institution } from "../institution";
import { preloadRoute } from "../route-loaders";

type WorkspaceModule = {
  id: string;
  title: string;
  subtitle: string;
  description: string;
  footerLabel: string;
  footerAction: string;
  to: string;
  keywords: string;
  Icon: LucideIcon;
};

const dateFormatter = new Intl.DateTimeFormat(institution.locale, {
  day: "2-digit",
  month: "short",
  year: "numeric",
  timeZone: institution.timeZone,
});

export default function Workspace() {
  const person = useIdentity().data;
  const [search, setSearch] = useState("");

  const hasIam = Boolean(
    person?.iamOverview ||
    person?.userManagement ||
    person?.bulkOperations ||
    person?.accessProfiles ||
    person?.accessAssignments ||
    person?.userAccess ||
    person?.activityHistory,
  );

  const modules = useMemo<WorkspaceModule[]>(() => {
    const list: WorkspaceModule[] = [];
    if (hasIam) {
      list.push({
        id: "fusion-iam",
        title: "Fusion IAM",
        subtitle: "Users & access",
        description: "Manage user accounts, roles, and activity.",
        footerLabel: "Access control",
        footerAction: "Open Fusion IAM",
        to: "/iam",
        keywords:
          "fusion iam user management access profiles assignments bulk operations activity history",
        Icon: ShieldCheck,
      });
    } else {
      list.push({
        id: "my-profile",
        title: "My Profile",
        subtitle: "Account & settings",
        description: "Update your password, sessions, and theme.",
        footerLabel: "Account",
        footerAction: "Open profile",
        to: "/profile",
        keywords:
          "my profile account security password sessions preferences theme",
        Icon: CircleUserRound,
      });
    }

    list.push({
      id: "temporary-access",
      title: "Temporary Access",
      subtitle: "Short-term access",
      description: "View temporary access shared with or by you.",
      footerLabel: "Access",
      footerAction: "View access",
      to: "/profile/temporary-access",
      keywords: "temporary access delegation grants permissions",
      Icon: Clock,
    });
    return list;
  }, [hasIam]);

  const visibleModules = useMemo(() => {
    const query = search.trim().toLowerCase();
    return query
      ? modules.filter((mod) =>
          `${mod.title} ${mod.subtitle} ${mod.description} ${mod.keywords}`
            .toLowerCase()
            .includes(query),
        )
      : modules;
  }, [modules, search]);

  if (!person) return null;

  const formattedDate = dateFormatter.format(new Date());

  return (
    <div className="flex flex-col gap-4">
      <h1 className="sr-only">My Workspace</h1>
      <span className="sr-only">
        {categoryLabels[person.category]} workspace
      </span>

      {/* Welcome Banner */}
      <Card variant="elevated" className="px-4 py-3.5 sm:px-5 sm:py-4">
        <div className="flex flex-col gap-1 max-w-prose">
          <h2
            id="workspace-greeting"
            className="font-display text-[26px] leading-[32px] lg:text-[32px] lg:leading-[38px] tracking-[-0.015em] text-foreground font-normal"
          >
            Welcome, {person.displayName}.
          </h2>
          <p className="text-[13px] leading-[19px] text-muted-foreground">
            {institution.copy.workspaceSubtitle}
          </p>
        </div>
      </Card>

      {/* 2/3 Module Directory + 1/3 Identity & Account Rail */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
        {/* Left 2/3: University Modules */}
        <section
          className="lg:col-span-8 flex flex-col gap-3 min-w-0"
          aria-labelledby="modules-heading"
        >
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
            <div>
              <h2
                id="modules-heading"
                className="text-[16px] leading-6 font-semibold tracking-[-0.01em] text-foreground"
              >
                University Modules
              </h2>
              <p className="text-[12.5px] leading-[18px] text-muted-foreground">
                Tools and apps available for your account.
              </p>
            </div>

            <div className="relative w-full sm:w-52">
              <Search
                size={14}
                strokeWidth={1.75}
                aria-hidden="true"
                className="text-muted-foreground absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none"
              />
              <input
                type="search"
                value={search}
                onChange={(event) => setSearch(event.target.value)}
                placeholder="Filter modules..."
                aria-label="Filter university modules"
                className="w-full pl-8 pr-2.5 py-1.5 min-h-[34px] rounded-DEFAULT bg-surface-container-lowest border border-input text-[12.5px] text-foreground placeholder:text-muted-foreground"
              />
            </div>
          </div>

          {visibleModules.length ? (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3 items-stretch">
              {visibleModules.map((mod) => {
                const Icon = mod.Icon;
                return (
                  <Link
                    key={mod.id}
                    to={mod.to}
                    onMouseEnter={() => preloadRoute(mod.to)}
                    onFocus={() => preloadRoute(mod.to)}
                    className="group h-full bg-card border border-border hover:border-primary rounded-md p-4 flex flex-col justify-between gap-3 no-underline transition-colors duration-120 ease-out"
                  >
                    <header className="flex items-start justify-between gap-2.5">
                      <div className="flex items-center gap-2.5 min-w-0">
                        <span className="w-8 h-8 rounded-DEFAULT bg-surface-container-low text-primary flex items-center justify-center shrink-0">
                          <Icon
                            size={16}
                            strokeWidth={1.65}
                            aria-hidden="true"
                          />
                        </span>
                        <div className="min-w-0">
                          <h3 className="text-[14px] leading-5 font-semibold text-foreground group-hover:text-primary truncate">
                            {mod.title}
                          </h3>
                          <p className="text-[12px] leading-4 text-muted-foreground truncate">
                            {mod.subtitle}
                          </p>
                        </div>
                      </div>
                      <ArrowUpRight
                        size={15}
                        strokeWidth={1.65}
                        aria-hidden="true"
                        className="text-muted-foreground group-hover:text-primary shrink-0 mt-0.5"
                      />
                    </header>

                    <p className="text-[13px] leading-[19px] text-muted-foreground">
                      {mod.description}
                    </p>

                    <div className="pt-2.5 border-t border-border flex items-center justify-between gap-2">
                      <span className="text-[11px] leading-4 font-medium text-muted-foreground">
                        {mod.footerLabel}
                      </span>
                      <span className="text-[11.5px] leading-4 font-semibold text-primary">
                        {mod.footerAction}
                      </span>
                    </div>
                  </Link>
                );
              })}
            </div>
          ) : (
            <EmptyState
              icon={<Search size={16} strokeWidth={1.65} aria-hidden="true" />}
              title="No matching modules"
              description="Try another keyword."
              action={
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => setSearch("")}
                >
                  Clear filter
                </Button>
              }
            />
          )}
        </section>

        {/* Right 1/3: Identity & Account Cards */}
        <aside
          className="lg:col-span-4 flex flex-col gap-3 min-w-0"
          aria-label="Identity and account summary"
        >
          <Card
            variant="elevated"
            className="p-4 flex flex-col gap-3"
            aria-labelledby="identity-heading"
          >
            <header className="flex items-center gap-2">
              <IdCard
                size={16}
                strokeWidth={1.65}
                className="text-primary shrink-0"
                aria-hidden="true"
              />
              <h3
                id="identity-heading"
                className="text-[14px] leading-5 font-semibold text-foreground"
              >
                Your identity
              </h3>
            </header>

            <div className="flex items-center gap-2.5 p-2.5 rounded-DEFAULT bg-surface-container-low">
              <Avatar name={person.displayName} size="sm" />
              <div className="min-w-0">
                <div className="text-[13.5px] leading-tight font-semibold text-foreground truncate">
                  {person.displayName}
                </div>
                <div className="text-[12px] leading-4 text-muted-foreground truncate">
                  {categoryLabels[person.category]} · {institution.name}
                </div>
              </div>
            </div>

            <dl className="flex flex-col gap-2 pt-2.5 border-t border-border">
              <div className="flex items-center justify-between gap-2">
                <dt className="text-[12px] leading-4 text-muted-foreground">
                  Username
                </dt>
                <dd className="font-mono text-[12px] leading-4 font-medium text-foreground text-right">
                  {person.username}
                </dd>
              </div>
              <div className="flex items-center justify-between gap-2">
                <dt className="text-[12px] leading-4 text-muted-foreground">
                  Date
                </dt>
                <dd className="font-mono text-[12px] leading-4 font-medium text-foreground tabular-nums text-right">
                  {formattedDate}
                </dd>
              </div>
              <div className="flex items-center justify-between gap-2">
                <dt className="text-[12px] leading-4 text-muted-foreground">
                  Timezone
                </dt>
                <dd className="font-mono text-[12px] leading-4 font-medium text-foreground text-right">
                  {institution.timeZone}
                </dd>
              </div>
            </dl>
          </Card>

          <Card
            variant="elevated"
            className="p-4 flex flex-col gap-3"
            aria-labelledby="account-heading"
          >
            <header className="flex items-center gap-2">
              <CircleUserRound
                size={16}
                strokeWidth={1.65}
                className="text-primary shrink-0"
                aria-hidden="true"
              />
              <h3
                id="account-heading"
                className="text-[14px] leading-5 font-semibold text-foreground"
              >
                Your account
              </h3>
            </header>

            <p className="text-[13px] leading-[19px] text-muted-foreground">
              Update your password, sessions, and theme.
            </p>

            <footer>
              <Link className="button button-primary w-full" to="/profile">
                <span>Open My Profile</span>
                <ArrowRight size={15} strokeWidth={1.75} aria-hidden="true" />
              </Link>
            </footer>
          </Card>
        </aside>
      </div>
    </div>
  );
}
