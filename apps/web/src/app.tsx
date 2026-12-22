import { lazy, Suspense, useEffect, type ReactNode } from "react";
import {
  Navigate,
  Outlet,
  Route,
  Routes,
  Link,
  useLocation,
  useParams,
} from "react-router";
import { useAuthentication, useIdentity, useSessionEvents } from "./auth";
import { Button, Feedback, Loading } from "./components/ui";
import { institution } from "./institution";
import { preloadRoute, routeLoaders } from "./route-loaders";

const Login = lazy(routeLoaders.login);
const FirstTimeSetup = lazy(routeLoaders.setup);
const InitialPassword = lazy(routeLoaders.initialPassword);
const Shell = lazy(routeLoaders.shell);
const Workspace = lazy(routeLoaders.workspace);
const Profile = lazy(routeLoaders.profile);
const UserDirectory = lazy(routeLoaders.userDirectory);
const BulkOperations = lazy(routeLoaders.bulkOperations);
const CreateUser = lazy(routeLoaders.createUser);
const UserDetails = lazy(routeLoaders.userDetails);
const AccessProfiles = lazy(routeLoaders.accessProfiles);
const ProfileDetails = lazy(() =>
  routeLoaders.accessProfiles().then((module) => ({
    default: module.ProfileDetails,
  })),
);
const ProfileEditor = lazy(() =>
  routeLoaders.accessProfiles().then((module) => ({
    default: module.ProfileEditor,
  })),
);
const DefaultAccess = lazy(() =>
  routeLoaders.accessProfiles().then((module) => ({
    default: module.DefaultAccessPage,
  })),
);
const Entitlements = lazy(() =>
  routeLoaders.accessProfiles().then((module) => ({
    default: module.EntitlementsPage,
  })),
);
const AccessAssignments = lazy(routeLoaders.accessAssignments);
const TemporaryAccess = lazy(routeLoaders.temporaryAccess);

const Configuration = lazy(() => import("./iam/configuration"));
const IamOverview = lazy(routeLoaders.iamOverview);
const IamUserAccess = lazy(routeLoaders.iamUserAccess);
const IamActivity = lazy(routeLoaders.iamActivity);
const IamActivityDetails = lazy(() =>
  routeLoaders.iamActivity().then((module) => ({
    default: module.ActivityDetails,
  })),
);
function IamLanding() {
  const { data } = useIdentity();
  const to = data?.iamOverview
    ? "/iam/overview"
    : data?.userManagement
      ? "/iam/users"
      : data?.bulkOperations
        ? "/iam/bulk"
        : data?.accessProfiles
          ? "/iam/profiles"
          : data?.accessAssignments
            ? "/iam/assignments"
            : data?.userAccess
              ? "/iam/user-access"
              : data?.activityHistory
                ? "/iam/activity"
                : "/workspace";
  return <Navigate to={to} replace />;
}
function IamUserAccessRoute() {
  const { id } = useParams();
  return <IamUserAccess id={id} />;
}
function IamActivityRoute() {
  const { id } = useParams();
  return id ? <IamActivityDetails id={id} /> : <IamActivity />;
}

function Gate({
  mode,
  children,
}: {
  mode: "login" | "initial" | "private";
  children: ReactNode;
}) {
  const { state } = useAuthentication();
  if (state.isPending) return <Loading label="Checking your session…" />;
  if (state.isError)
    return (
      <main className="standalone">
        <Feedback>
          We couldn’t check your session. Try again to continue.
        </Feedback>
        <Button onClick={() => void state.refetch()}>Try again</Button>
      </main>
    );
  if (!state.data)
    return mode === "login" ? children : <Navigate to="/login" replace />;
  const destination = state.data.mustChangePassword
    ? "/change-initial-password"
    : "/workspace";
  if (
    mode === "login" ||
    (mode === "initial") !== state.data.mustChangePassword
  )
    return <Navigate to={destination} replace />;
  return children;
}
function NotFound() {
  return (
    <div className="standalone">
      <h1>Page not found</h1>
      <p>Check the address or return to My Workspace.</p>
      <Link className="button button-primary" to="/workspace">
        Back to My Workspace
      </Link>
    </div>
  );
}
export function App() {
  useSessionEvents();
  const { pathname } = useLocation();
  useEffect(() => {
    preloadRoute(pathname);
  }, [pathname]);
  useEffect(() => {
    const titles: Record<string, string> = {
      "/login": "Sign in",
      "/setup": "First-time setup",
      "/change-initial-password": "Change temporary password",
      "/workspace": "My Workspace",
      "/profile": "My Profile",
      "/iam/configuration": "Configuration",
      "/iam/overview": "Fusion IAM Overview",
      "/iam/user-access": "User Access",
      "/iam/activity": "Audit Logs",
      "/iam/audit-logs": "Audit Logs",
      "/iam/users": "Central Directory",
      "/iam/bulk": "Bulk Management",
      "/iam/users/new": "Create User",
      "/iam/profiles": "Access Profiles",
      "/iam/profiles/new": "Create Access Profile",
      "/iam/profiles/defaults": "Default Access",
      "/iam/profiles/entitlements": "Entitlements",
      "/iam/assignments": "Access Assignments",
      "/profile/temporary-access": "Temporary Access",
    };
    document.title =
      (titles[pathname] ??
        (pathname.startsWith("/iam/users/")
          ? "User Details"
          : pathname.startsWith("/iam/user-access/")
            ? "User Access"
            : pathname.startsWith("/iam/activity/") ||
                pathname.startsWith("/iam/audit-logs/")
              ? "Audit Log Details"
              : pathname.startsWith("/iam/profiles/")
                ? "Access Profile Details"
                : pathname.startsWith("/iam/bulk/")
                  ? "Bulk Management"
                  : "The Great ERP")) +
      " | " +
      institution.name;
    window.scrollTo(0, 0);
  }, [pathname]);
  return (
    <Routes>
      <Route path="/" element={<Navigate to="/workspace" replace />} />
      <Route
        path="/setup"
        element={
          <Suspense fallback={<Loading label="Loading setup…" />}>
            <FirstTimeSetup />
          </Suspense>
        }
      />
      <Route
        path="/login"
        element={
          <Gate mode="login">
            <Login />
          </Gate>
        }
      />
      <Route
        path="/change-initial-password"
        element={
          <Gate mode="initial">
            <InitialPassword />
          </Gate>
        }
      />
      <Route
        element={
          <Gate mode="private">
            <Shell>
              <Suspense fallback={<Loading />}>
                <Outlet />
              </Suspense>
            </Shell>
          </Gate>
        }
      >
        <Route path="/workspace" element={<Workspace />} />
        <Route path="/profile" element={<Profile />} />
        <Route path="/iam" element={<IamLanding />} />
        <Route path="/iam/configuration" element={<Configuration />} />
        <Route path="/iam/overview" element={<IamOverview />} />
        <Route path="/iam/user-access/:id?" element={<IamUserAccessRoute />} />
        <Route path="/iam/activity/:id?" element={<IamActivityRoute />} />
        <Route path="/iam/audit-logs/:id?" element={<IamActivityRoute />} />
        <Route path="/iam/users" element={<UserDirectory />} />
        <Route
          path="/iam/directory"
          element={<Navigate to="/iam/users" replace />}
        />
        <Route
          path="/iam/directory"
          element={<Navigate to="/iam/users" replace />}
        />
        <Route path="/iam/bulk" element={<BulkOperations />} />
        <Route path="/iam/bulk/new/:operation" element={<BulkOperations />} />
        <Route path="/iam/bulk/:id" element={<BulkOperations />} />
        <Route path="/iam/users/new" element={<CreateUser />} />
        <Route path="/iam/users/:id" element={<UserDetails />} />
        <Route path="/iam/profiles" element={<AccessProfiles />} />
        <Route path="/iam/profiles/new" element={<ProfileEditor />} />
        <Route path="/iam/profiles/defaults" element={<DefaultAccess />} />
        <Route path="/iam/profiles/entitlements" element={<Entitlements />} />
        <Route path="/iam/profiles/:id" element={<ProfileDetails />} />
        <Route path="/iam/profiles/:id/edit" element={<ProfileEditor />} />
        <Route path="/iam/assignments" element={<AccessAssignments />} />
        <Route path="/profile/temporary-access" element={<TemporaryAccess />} />
        <Route path="*" element={<NotFound />} />
      </Route>
    </Routes>
  );
}
