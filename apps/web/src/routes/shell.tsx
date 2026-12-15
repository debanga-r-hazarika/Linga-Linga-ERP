import {
  ChevronDown,
  ChevronRight,
  CircleUserRound,
  FileSpreadsheet,
  Gauge,
  GitFork,
  History,
  KeyRound,
  Layers,
  LayoutGrid,
  LogOut,
  Menu,
  PanelLeftClose,
  PanelLeftOpen,
  ShieldCheck,
  Settings,
  Users,
  X,
} from "lucide-react";
import type { CurrentIdentity } from "@great/shared";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { Link, NavLink, useLocation } from "react-router";
import { useAuthentication, useIdentity } from "../auth";
import { Brand } from "../components/brand";
import {
  Avatar,
  Button,
  Dialog,
  Feedback,
  IconButton,
  Loading,
} from "../components/ui";
import { categoryLabels, institution } from "../institution";
import { cn } from "../lib/utils";
import { preloadRoute } from "../route-loaders";

const destinations = [
  { to: "/workspace", label: "My Workspace", Icon: LayoutGrid },
  { to: "/profile", label: "My Profile", Icon: CircleUserRound },
];

const iamDestinations = [
  {
    to: "/iam/overview",
    label: "Overview",
    flag: "iamOverview",
    Icon: Gauge,
  },
  {
    to: "/iam/users",
    label: "Central Directory",
    flag: "userManagement",
    Icon: Users,
  },
  {
    to: "/iam/bulk",
    label: "Bulk Management",
    flag: "bulkOperations",
    Icon: FileSpreadsheet,
  },
  {
    to: "/iam/profiles",
    label: "Access Profiles",
    flag: "accessProfiles",
    Icon: Layers,
  },
  {
    to: "/iam/assignments",
    label: "Access Assignments",
    flag: "accessAssignments",
    Icon: KeyRound,
  },
  {
    to: "/iam/user-access",
    label: "User Access",
    flag: "userAccess",
    Icon: GitFork,
  },
  {
    to: "/iam/activity",
    label: "Audit Logs",
    flag: "activityHistory",
    Icon: History,
  },
  {
    to: "/iam/configuration",
    label: "Configuration",
    flag: "configuration",
    Icon: Settings,
  },
] as const;

type EnabledIamItem = (typeof iamDestinations)[number];

function Navigation({
  close,
  enabledIam,
  iamOpen,
  onToggleIam,
  collapsed = false,
  mobile = false,
  isIamActive = false,
  iamFlyout = false,
  iamFlyoutId,
  iamTriggerRef,
  onToggleFlyout,
}: {
  close?: () => void;
  enabledIam: EnabledIamItem[];
  iamOpen: boolean;
  onToggleIam: () => void;
  collapsed?: boolean;
  mobile?: boolean;
  isIamActive?: boolean;
  iamFlyout?: boolean;
  iamFlyoutId?: string;
  iamTriggerRef?: React.RefObject<HTMLButtonElement | null>;
  onToggleFlyout?: () => void;
}) {
  const iamMenuId = useId();

  if (collapsed) {
    return (
      <nav
        className="flex-1 overflow-y-auto px-1.5 py-3 flex flex-col items-center gap-1"
        aria-label="Main navigation"
      >
        {destinations.map(({ to, label, Icon }) => (
          <NavLink
            key={to}
            to={to}
            title={label}
            aria-label={label}
            onMouseEnter={() => preloadRoute(to)}
            onFocus={() => preloadRoute(to)}
            className={({ isActive }) =>
              cn(
                "w-10 h-10 rounded-DEFAULT flex items-center justify-center transition-colors duration-120 ease-out no-underline",
                isActive
                  ? "bg-surface-container-low text-primary ring-1 ring-inset ring-primary/20"
                  : "text-muted-foreground hover:bg-surface-container-low hover:text-foreground",
              )
            }
          >
            <Icon size={17} strokeWidth={1.65} aria-hidden="true" />
          </NavLink>
        ))}

        {!!enabledIam.length && (
          <>
            <div
              className="w-6 h-px bg-sidebar-border my-1.5 shrink-0"
              aria-hidden="true"
            />
            <button
              ref={iamTriggerRef}
              type="button"
              title="Fusion IAM"
              aria-label="Fusion IAM"
              aria-expanded={iamFlyout}
              aria-controls={iamFlyout ? iamFlyoutId : undefined}
              onClick={onToggleFlyout}
              className={cn(
                "w-10 h-10 rounded-DEFAULT flex items-center justify-center transition-colors duration-120 ease-out",
                isIamActive || iamFlyout
                  ? "bg-surface-container-low text-primary ring-1 ring-inset ring-primary/20"
                  : "text-muted-foreground hover:bg-surface-container-low hover:text-foreground",
              )}
            >
              <ShieldCheck size={17} strokeWidth={1.65} aria-hidden="true" />
            </button>
          </>
        )}
      </nav>
    );
  }

  return (
    <nav
      className="flex-1 overflow-y-auto px-2.5 py-3 flex flex-col gap-4"
      aria-label="Main navigation"
    >
      <div className="flex flex-col gap-0.5">
        {destinations.map(({ to, label, Icon }) => (
          <NavLink
            key={to}
            to={to}
            onClick={close}
            onMouseEnter={() => preloadRoute(to)}
            onFocus={() => preloadRoute(to)}
            className={({ isActive }) =>
              cn(
                "relative flex items-center gap-2.5 px-2.5 rounded-DEFAULT transition-colors duration-120 ease-out no-underline",
                mobile
                  ? "min-h-[42px] py-2 text-[13.5px] leading-5"
                  : "min-h-[34px] py-1.5 text-[13px] leading-[18px]",
                isActive
                  ? "bg-surface-container-low text-primary font-semibold ring-1 ring-inset ring-primary/15"
                  : "text-muted-foreground hover:bg-surface-container-low hover:text-foreground font-medium",
              )
            }
          >
            {({ isActive }) => (
              <>
                {isActive && (
                  <span
                    className="w-[3px] h-4 rounded-r-full bg-primary absolute left-0"
                    aria-hidden="true"
                  />
                )}
                <Icon
                  size={16}
                  strokeWidth={isActive ? 1.85 : 1.65}
                  aria-hidden="true"
                  className="shrink-0"
                />
                <span className="truncate">{label}</span>
              </>
            )}
          </NavLink>
        ))}
      </div>

      {!!enabledIam.length && (
        <div className="flex flex-col gap-1">
          <div className="px-2.5 text-[10px] leading-3.5 font-semibold uppercase tracking-[0.08em] text-muted-foreground">
            Modules
          </div>
          <div>
            <button
              type="button"
              className={cn(
                "nav-group-toggle w-full flex items-center justify-between gap-2 px-2.5 rounded-DEFAULT transition-colors duration-120 ease-out",
                mobile
                  ? "min-h-[42px] py-2 text-[13.5px] leading-5"
                  : "min-h-[34px] py-1.5 text-[13px] leading-[18px]",
                isIamActive && !iamOpen
                  ? "bg-surface-container-low text-primary font-semibold ring-1 ring-inset ring-primary/15"
                  : "text-foreground hover:bg-surface-container-low font-medium",
              )}
              aria-expanded={iamOpen}
              aria-controls={iamMenuId}
              onClick={onToggleIam}
            >
              <span className="flex items-center gap-2.5 min-w-0">
                <ShieldCheck
                  size={16}
                  strokeWidth={1.65}
                  aria-hidden="true"
                  className={cn(
                    "shrink-0",
                    isIamActive ? "text-primary" : "text-muted-foreground",
                  )}
                />
                <span className="truncate">Fusion IAM</span>
              </span>
              <ChevronDown
                size={14}
                strokeWidth={1.75}
                aria-hidden="true"
                className={cn(
                  "text-muted-foreground shrink-0 transition-transform duration-150 ease-out",
                  !iamOpen && "-rotate-90",
                )}
              />
            </button>

            <div
              id={iamMenuId}
              hidden={!iamOpen}
              className="ml-[18px] pl-2.5 mt-1 border-l border-sidebar-border flex flex-col gap-0.5"
            >
              {enabledIam.map(({ to, label, Icon }) => (
                <NavLink
                  key={to}
                  to={to}
                  onClick={close}
                  onMouseEnter={() => preloadRoute(to)}
                  onFocus={() => preloadRoute(to)}
                  className={({ isActive }) =>
                    cn(
                      "flex items-center gap-2 px-2 rounded-DEFAULT transition-colors duration-120 ease-out no-underline",
                      mobile
                        ? "min-h-[38px] py-1.5 text-[13px] leading-[18px]"
                        : "min-h-[30px] py-1 text-[12.5px] leading-[17px]",
                      isActive
                        ? "bg-surface-container-low text-primary font-semibold"
                        : "text-muted-foreground hover:bg-surface-container-low hover:text-foreground",
                    )
                  }
                >
                  <Icon
                    size={14.5}
                    strokeWidth={1.65}
                    aria-hidden="true"
                    className="shrink-0"
                  />
                  <span className="truncate">{label}</span>
                </NavLink>
              ))}
            </div>
          </div>
        </div>
      )}
    </nav>
  );
}

function SidebarFooter({ collapsed = false }: { collapsed?: boolean }) {
  if (collapsed) {
    return (
      <div
        className="h-10 border-t border-sidebar-border flex items-center justify-center shrink-0"
        title={`Academic Year ${institution.academicYear}`}
      >
        <span className="font-mono text-[10px] leading-none font-semibold text-muted-foreground tabular-nums">
          {institution.academicYear.replace(/^20/, "")}
        </span>
      </div>
    );
  }

  return (
    <div className="px-3 py-2.5 border-t border-sidebar-border shrink-0">
      <div className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-DEFAULT bg-surface-container-low/75">
        <span className="text-[11.5px] leading-4 text-muted-foreground">
          Academic Year
        </span>
        <span className="font-mono text-[11.5px] leading-4 font-medium text-foreground tabular-nums">
          {institution.academicYear}
        </span>
      </div>
    </div>
  );
}

function readCollapse() {
  try {
    return localStorage.getItem("great-erp.sidebar") === "collapsed";
  } catch {
    return false;
  }
}

export default function Shell({ children }: { children: ReactNode }) {
  const identity = useIdentity();
  const { signOut, transitioning } = useAuthentication();
  const { pathname } = useLocation();
  const iamFlyoutId = useId();
  const [collapsed, setCollapsed] = useState(readCollapse);
  const [iamOpen, setIamOpen] = useState(true);
  const [iamFlyout, setIamFlyout] = useState(false);
  const [flyoutTop, setFlyoutTop] = useState(112);
  const [drawer, setDrawer] = useState(false);
  const [menu, setMenu] = useState(false);
  const [headerHidden, setHeaderHidden] = useState(false);
  const [error, setError] = useState(false);
  const accountMenu = useRef<HTMLDivElement>(null);
  const accountButton = useRef<HTMLButtonElement>(null);
  const iamTriggerRef = useRef<HTMLButtonElement>(null);
  const iamFlyoutRef = useRef<HTMLDivElement>(null);
  const lastScrollY = useRef(0);

  useEffect(() => {
    setDrawer(false);
    setMenu(false);
    setIamFlyout(false);
    setHeaderHidden(false);
    if (pathname.startsWith("/iam")) {
      setIamOpen(true);
    }
  }, [pathname]);

  useEffect(() => {
    if (!collapsed) setIamFlyout(false);
  }, [collapsed]);

  useEffect(() => {
    if (!menu) return;
    function closeOutside(event: PointerEvent) {
      if (!accountMenu.current?.contains(event.target as Node)) setMenu(false);
    }
    function closeWithEscape(event: KeyboardEvent) {
      if (event.key === "Escape") {
        setMenu(false);
        accountButton.current?.focus();
      }
    }
    document.addEventListener("pointerdown", closeOutside);
    document.addEventListener("keydown", closeWithEscape);
    return () => {
      document.removeEventListener("pointerdown", closeOutside);
      document.removeEventListener("keydown", closeWithEscape);
    };
  }, [menu]);

  useEffect(() => {
    if (!iamFlyout) return;
    function closeOutside(event: PointerEvent) {
      const target = event.target as Node;
      if (
        !iamFlyoutRef.current?.contains(target) &&
        !iamTriggerRef.current?.contains(target)
      ) {
        setIamFlyout(false);
      }
    }
    function closeWithEscape(event: KeyboardEvent) {
      if (event.key === "Escape") {
        setIamFlyout(false);
        iamTriggerRef.current?.focus();
      }
    }
    document.addEventListener("pointerdown", closeOutside);
    document.addEventListener("keydown", closeWithEscape);
    return () => {
      document.removeEventListener("pointerdown", closeOutside);
      document.removeEventListener("keydown", closeWithEscape);
    };
  }, [iamFlyout]);

  useEffect(() => {
    const media = matchMedia("(min-width: 1024px)");
    const syncViewport = () => {
      if (media.matches) {
        setDrawer(false);
        setHeaderHidden(false);
      } else {
        setIamFlyout(false);
      }
    };
    media.addEventListener("change", syncViewport);
    return () => media.removeEventListener("change", syncViewport);
  }, []);

  // Auto-hide mobile top bar on scroll down; reveal on scroll up, top of page, or overlay open.
  useEffect(() => {
    const mobileQuery = matchMedia("(max-width: 1023px)");
    function onScroll() {
      if (!mobileQuery.matches || drawer || menu) {
        setHeaderHidden((prev) => (prev ? false : prev));
        lastScrollY.current = window.scrollY;
        return;
      }
      const current = window.scrollY;
      const delta = current - lastScrollY.current;
      if (current <= 24 || delta < -6) {
        setHeaderHidden((prev) => (prev ? false : prev));
      } else if (delta > 10 && current > 56) {
        setHeaderHidden((prev) => (prev ? prev : true));
      }
      lastScrollY.current = current;
    }
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, [drawer, menu]);

  function toggle() {
    const next = !collapsed;
    setCollapsed(next);
    setIamFlyout(false);
    try {
      localStorage.setItem(
        "great-erp.sidebar",
        next ? "collapsed" : "expanded",
      );
    } catch {
      /* In-memory navigation still works. */
    }
  }

  function handleToggleFlyout() {
    if (!iamFlyout && iamTriggerRef.current) {
      const rect = iamTriggerRef.current.getBoundingClientRect();
      setFlyoutTop(Math.max(12, Math.min(rect.top, window.innerHeight - 280)));
    }
    setIamFlyout((open) => !open);
  }

  if (identity.isPending) return <Loading label="Loading your account…" />;
  if (identity.isError)
    return (
      <main className="standalone">
        <Feedback>We couldn’t load your account.</Feedback>
        <div className="flex flex-wrap gap-2 mt-3">
          <Button onClick={() => void identity.refetch()}>Try again</Button>
          <Button onClick={() => void signOut().catch(() => setError(true))}>
            Sign out
          </Button>
        </div>
        {error && <Feedback>Sign-out failed. Try again.</Feedback>}
      </main>
    );

  const person: CurrentIdentity = identity.data;
  const enabledIam = iamDestinations.filter(({ flag }) => person[flag]);
  const isIamActive = pathname.startsWith("/iam");
  const page =
    [...destinations, ...iamDestinations].find(
      ({ to }) =>
        pathname === to ||
        (to.startsWith("/iam/") && pathname.startsWith(to + "/")),
    )?.label ??
    (pathname === "/profile/temporary-access"
      ? "Temporary Access"
      : institution.productName);

  return (
    <div className={collapsed ? "app-shell collapsed" : "app-shell"}>
      <a href="#main-content" className="skip-link">
        Skip to main content
      </a>

      {/* Desktop Focus Rail Sidebar */}
      <aside className="sidebar">
        <div
          className={cn(
            "h-[52px] border-b border-sidebar-border flex items-center shrink-0",
            collapsed ? "justify-center px-1.5" : "px-3.5",
          )}
        >
          <Brand compact />
        </div>

        <Navigation
          enabledIam={enabledIam}
          iamOpen={iamOpen}
          onToggleIam={() => setIamOpen((open) => !open)}
          collapsed={collapsed}
          isIamActive={isIamActive}
          iamFlyout={iamFlyout}
          iamFlyoutId={iamFlyoutId}
          iamTriggerRef={iamTriggerRef}
          onToggleFlyout={handleToggleFlyout}
        />

        <SidebarFooter collapsed={collapsed} />
      </aside>

      {/* Collapsed Sidebar Module Flyout */}
      {collapsed && iamFlyout && !!enabledIam.length && (
        <div
          ref={iamFlyoutRef}
          id={iamFlyoutId}
          role="region"
          aria-label="Fusion IAM module navigation"
          style={{ top: `${flyoutTop}px` }}
          className="hidden lg:flex fixed left-[64px] z-40 w-[224px] flex-col bg-popover text-popover-foreground border border-border rounded-md shadow-lg p-1.5"
        >
          <div className="flex items-center justify-between gap-2 px-2 py-1.5 border-b border-border mb-1">
            <span className="flex items-center gap-1.5 text-[12.5px] font-semibold text-foreground">
              <ShieldCheck
                size={14.5}
                strokeWidth={1.75}
                className="text-primary shrink-0"
                aria-hidden="true"
              />
              <span>Fusion IAM</span>
            </span>
            <button
              type="button"
              onClick={() => {
                setIamFlyout(false);
                setIamOpen(true);
                toggle();
              }}
              className="text-[11px] font-medium text-muted-foreground hover:text-primary px-1.5 py-0.5 rounded-sm transition-colors duration-120"
            >
              Expand rail
            </button>
          </div>
          <div className="flex flex-col gap-0.5">
            {enabledIam.map(({ to, label, Icon }) => (
              <NavLink
                key={to}
                to={to}
                onClick={() => setIamFlyout(false)}
                onMouseEnter={() => preloadRoute(to)}
                onFocus={() => preloadRoute(to)}
                className={({ isActive }) =>
                  cn(
                    "flex items-center gap-2 px-2 py-1.5 min-h-[32px] rounded-DEFAULT text-[12.5px] leading-[17px] transition-colors duration-120 ease-out no-underline",
                    isActive
                      ? "bg-surface-container-low text-primary font-semibold"
                      : "text-muted-foreground hover:bg-surface-container-low hover:text-foreground",
                  )
                }
              >
                <Icon
                  size={15}
                  strokeWidth={1.65}
                  aria-hidden="true"
                  className="shrink-0"
                />
                <span className="truncate">{label}</span>
              </NavLink>
            ))}
          </div>
        </div>
      )}

      {/* Main Content Column */}
      <div className="flex-1 min-w-0 flex flex-col">
        <header
          onFocusCapture={() => setHeaderHidden(false)}
          className={cn(
            "h-[52px] bg-card/95 backdrop-blur-md border-b border-border px-2.5 sm:px-4 lg:px-5 flex items-center justify-between gap-2.5 sticky top-0 z-20 transition-[transform,opacity] duration-200 ease-out lg:translate-y-0 lg:opacity-100 lg:pointer-events-auto",
            headerHidden && !drawer && !menu
              ? "-translate-y-full opacity-0 pointer-events-none"
              : "translate-y-0 opacity-100",
          )}
        >
          <div className="flex items-center gap-2 lg:gap-2.5 min-w-0">
            <IconButton
              variant="quiet"
              className="hidden lg:inline-flex"
              onClick={toggle}
              aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
              aria-expanded={!collapsed}
            >
              {collapsed ? (
                <PanelLeftOpen
                  size={16.5}
                  strokeWidth={1.65}
                  aria-hidden="true"
                />
              ) : (
                <PanelLeftClose
                  size={16.5}
                  strokeWidth={1.65}
                  aria-hidden="true"
                />
              )}
            </IconButton>

            <span
              className="hidden lg:block w-px h-4 bg-border shrink-0"
              aria-hidden="true"
            />

            <IconButton
              variant="quiet"
              className="lg:hidden"
              onClick={() => setDrawer((open) => !open)}
              aria-label="Open navigation"
              aria-expanded={drawer}
              aria-haspopup="dialog"
            >
              <Menu size={19} strokeWidth={1.75} aria-hidden="true" />
            </IconButton>

            <div className="lg:hidden shrink-0">
              <Brand compact className="[&_.brand-text]:hidden" />
            </div>

            <div className="flex flex-col lg:flex-row lg:items-center lg:gap-1.5 min-w-0">
              <span className="hidden lg:inline text-[12.5px] leading-4 text-muted-foreground truncate">
                {institution.shortName}
              </span>
              <ChevronRight
                size={13}
                strokeWidth={1.75}
                className="hidden lg:inline text-muted-foreground/70 shrink-0"
                aria-hidden="true"
              />
              <span className="text-[13.5px] lg:text-[13.5px] leading-tight font-semibold text-foreground truncate">
                {page}
              </span>
              <span className="lg:hidden text-[10.5px] leading-tight text-muted-foreground truncate">
                {institution.name}
              </span>
            </div>
          </div>

          <div
            className="relative min-w-0"
            ref={accountMenu}
            onBlur={(event) => {
              if (
                !event.currentTarget.contains(
                  event.relatedTarget as Node | null,
                )
              )
                setMenu(false);
            }}
          >
            <button
              ref={accountButton}
              type="button"
              className="inline-flex items-center justify-center gap-2 min-w-[44px] min-h-[44px] sm:min-w-0 sm:min-h-[34px] sm:pl-1.5 sm:pr-2 sm:py-1 rounded-full sm:rounded-DEFAULT hover:bg-surface-container-low transition-colors duration-120 ease-out"
              aria-label={
                "Account options for " +
                person.displayName +
                " " +
                categoryLabels[person.category]
              }
              aria-expanded={menu}
              aria-controls={menu ? "account-actions" : undefined}
              onClick={() => setMenu(!menu)}
            >
              <Avatar name={person.displayName} size="sm" />
              <span className="hidden sm:flex flex-col items-start text-left min-w-0">
                <span className="text-[12.5px] leading-tight font-semibold text-foreground truncate max-w-[160px]">
                  {person.displayName}
                </span>{" "}
                <span className="text-[10.5px] leading-tight font-medium text-muted-foreground">
                  {categoryLabels[person.category]}
                </span>
              </span>
              <ChevronDown
                size={13.5}
                strokeWidth={1.75}
                className="hidden sm:block text-muted-foreground shrink-0"
                aria-hidden="true"
              />
            </button>

            {menu && (
              <div
                className="absolute right-0 top-[calc(100%+6px)] z-30 min-w-[196px] bg-popover text-popover-foreground border border-border rounded-md p-1.5 shadow-lg flex flex-col gap-0.5"
                id="account-actions"
              >
                <div className="px-2.5 py-1.5 border-b border-border mb-0.5">
                  <div className="text-[12.5px] font-semibold text-foreground truncate">
                    {person.displayName}
                  </div>
                  <div className="text-[11px] text-muted-foreground truncate">
                    {categoryLabels[person.category]} · {person.username}
                  </div>
                </div>
                <Link
                  to="/profile"
                  className="flex items-center gap-2 px-2.5 py-1.5 min-h-[36px] rounded-DEFAULT text-[13px] font-medium text-foreground hover:bg-surface-container-low hover:text-primary no-underline transition-colors duration-120 ease-out"
                  onClick={() => {
                    setMenu(false);
                    accountButton.current?.focus();
                  }}
                >
                  <CircleUserRound
                    size={15}
                    strokeWidth={1.65}
                    aria-hidden="true"
                  />
                  <span>My Profile</span>
                </Link>
                <button
                  type="button"
                  className="flex items-center gap-2 w-full text-left px-2.5 py-1.5 min-h-[36px] rounded-DEFAULT text-[13px] font-medium text-foreground hover:bg-danger-surface hover:text-danger-text transition-colors duration-120 ease-out"
                  disabled={transitioning}
                  onClick={() =>
                    void signOut().catch(() => {
                      setError(true);
                      setMenu(false);
                      accountButton.current?.focus();
                    })
                  }
                >
                  <LogOut size={15} strokeWidth={1.65} aria-hidden="true" />
                  <span>{transitioning ? "Signing out…" : "Sign out"}</span>
                </button>
              </div>
            )}
          </div>
        </header>

        <main
          id="main-content"
          tabIndex={-1}
          className="flex-1 w-full max-w-[1200px] mx-auto px-3.5 py-4 md:px-5 md:py-5 scroll-mt-14"
        >
          {error && (
            <Feedback>
              We couldn’t sign you out. Try again from your account menu.
            </Feedback>
          )}
          {children}
        </main>
      </div>

      {drawer && (
        <Dialog
          title="Navigation"
          className="drawer"
          onClose={() => setDrawer(false)}
        >
          <div className="h-[52px] px-3.5 border-b border-sidebar-border flex items-center justify-between gap-2 shrink-0">
            <Brand compact />
            <IconButton
              variant="quiet"
              aria-label="Close navigation"
              autoFocus
              onClick={() => setDrawer(false)}
            >
              <X size={18} strokeWidth={1.75} aria-hidden="true" />
            </IconButton>
          </div>

          <Navigation
            close={() => setDrawer(false)}
            enabledIam={enabledIam}
            iamOpen={iamOpen}
            onToggleIam={() => setIamOpen((open) => !open)}
            mobile
            isIamActive={isIamActive}
          />

          <SidebarFooter />
        </Dialog>
      )}
    </div>
  );
}
