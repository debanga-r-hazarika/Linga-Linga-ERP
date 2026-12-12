import {
  ChevronDown,
  LayoutDashboard,
  LogOut,
  Menu,
  PanelLeftClose,
  PanelLeftOpen,
  UserRound,
  X,
} from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Link, NavLink, useLocation } from "react-router";
import { useAuthentication, useIdentity } from "../auth";
import { Brand } from "../components/brand";
import { Avatar, Button, Dialog, Feedback, Loading } from "../components/ui";

const destinations = [
  { to: "/workspace", label: "My Workspace", Icon: LayoutDashboard },
  { to: "/profile", label: "My Profile", Icon: UserRound },
];
function Navigation({ close }: { close?: () => void }) {
  return (
    <nav className="primary-nav" aria-label="Main navigation">
      {destinations.map(({ to, label, Icon }) => (
        <NavLink key={to} to={to} title={label} onClick={close}>
          <Icon size={20} aria-hidden="true" />
          <span>{label}</span>
        </NavLink>
      ))}
    </nav>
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
  const [collapsed, setCollapsed] = useState(readCollapse);
  const [drawer, setDrawer] = useState(false);
  const [menu, setMenu] = useState(false);
  const [error, setError] = useState(false);
  const accountMenu = useRef<HTMLDivElement>(null);
  const accountButton = useRef<HTMLButtonElement>(null);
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
    const media = matchMedia("(min-width: 1024px)");
    const hideDrawer = () => {
      if (media.matches) setDrawer(false);
    };
    media.addEventListener("change", hideDrawer);
    return () => media.removeEventListener("change", hideDrawer);
  }, []);
  function toggle() {
    const next = !collapsed;
    setCollapsed(next);
    try {
      localStorage.setItem(
        "great-erp.sidebar",
        next ? "collapsed" : "expanded",
      );
    } catch {
      /* In-memory navigation still works. */
    }
  }
  if (identity.isPending) return <Loading label="Loading your account…" />;
  if (identity.isError)
    return (
      <main className="standalone">
        <Feedback>We couldn’t load your account.</Feedback>
        <Button onClick={() => void identity.refetch()}>Try again</Button>
        <Button onClick={() => void signOut().catch(() => setError(true))}>
          Sign out
        </Button>
        {error && <Feedback>Sign-out failed. Try again.</Feedback>}
      </main>
    );
  const person = identity.data;
  const page =
    destinations.find((destination) => destination.to === pathname)?.label ??
    "The Great ERP";
  return (
    <div className={collapsed ? "app-shell collapsed" : "app-shell"}>
      <a href="#main-content" className="skip-link">
        Skip to main content
      </a>
      <aside className="sidebar">
        <Brand />
        <Navigation />
      </aside>
      <div className="shell-body">
        <header className="app-header">
          <div className="header-start">
            <button
              className="icon-button desktop-toggle"
              onClick={toggle}
              aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
              aria-expanded={!collapsed}
            >
              {collapsed ? (
                <PanelLeftOpen size={19} aria-hidden="true" />
              ) : (
                <PanelLeftClose size={19} aria-hidden="true" />
              )}
            </button>
            <button
              className="icon-button mobile-toggle"
              onClick={() => setDrawer(true)}
              aria-label="Open navigation"
              aria-haspopup="dialog"
            >
              <Menu size={21} aria-hidden="true" />
            </button>
            <span className="header-page">{page}</span>
          </div>
          <div
            className="account-menu"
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
              className="account-trigger"
              aria-label="Account options"
              aria-expanded={menu}
              aria-controls={menu ? "account-actions" : undefined}
              onClick={() => setMenu(!menu)}
            >
              <Avatar name={person.displayName} />
              <span>{person.displayName}</span>
              <ChevronDown size={15} aria-hidden="true" />
            </button>
            {menu && (
              <div className="account-actions" id="account-actions">
                <Link
                  to="/profile"
                  onClick={() => {
                    setMenu(false);
                    accountButton.current?.focus();
                  }}
                >
                  <UserRound size={16} aria-hidden="true" />
                  My Profile
                </Link>
                <button
                  disabled={transitioning}
                  onClick={() =>
                    void signOut().catch(() => {
                      setError(true);
                      setMenu(false);
                      accountButton.current?.focus();
                    })
                  }
                >
                  <LogOut size={16} aria-hidden="true" />
                  {transitioning ? "Signing out…" : "Sign out"}
                </button>
              </div>
            )}
          </div>
        </header>
        <main id="main-content" tabIndex={-1} className="page-content">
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
          <button
            className="icon-button drawer-close"
            aria-label="Close navigation"
            autoFocus
            onClick={() => setDrawer(false)}
          >
            <X size={20} aria-hidden="true" />
          </button>
          <Brand />
          <Navigation close={() => setDrawer(false)} />
        </Dialog>
      )}
    </div>
  );
}
