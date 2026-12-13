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

const Login = lazy(() => import("./routes/login"));
const InitialPassword = lazy(() => import("./routes/initial-password"));
const Shell = lazy(() => import("./routes/shell"));
const Workspace = lazy(() => import("./routes/workspace"));
const Profile = lazy(() => import("./routes/profile"));
const UserDirectory = lazy(() => import("./iam/directory"));
const BulkOperations = lazy(() => import("./iam/bulk"));
const CreateUser = lazy(() => import("./iam/create-user"));
const UserDetails = lazy(() => import("./iam/user-details"));
const AccessProfiles = lazy(() => import("./iam/access/profiles"));
const ProfileDetails = lazy(() =>
  import("./iam/access/profiles").then((module) => ({
    default: module.ProfileDetails,
  })),
);
const ProfileEditor = lazy(() =>
  import("./iam/access/profiles").then((module) => ({
    default: module.ProfileEditor,
  })),
);
const DefaultAccess = lazy(() =>
  import("./iam/access/profiles").then((module) => ({
    default: module.DefaultAccessPage,
  })),
);
const AccessAssignments = lazy(() => import("./iam/access/assignments"));
const TemporaryAccess = lazy(() => import("./iam/access/temporary"));

const IamOverview = lazy(() => import("./iam/overview"));
const IamUserAccess = lazy(() => import("./iam/user-access"));
const IamActivity = lazy(() => import("./iam/activity"));
const IamActivityDetails = lazy(() =>
  import("./iam/activity").then((module) => ({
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
    const titles: Record<string, string> = {
      "/login": "Sign in",
      "/change-initial-password": "Change temporary password",
      "/workspace": "My Workspace",
      "/profile": "My Profile",
      "/iam/overview": "Fusion IAM Overview",
      "/iam/user-access": "User Access",
      "/iam/activity": "Activity History",
      "/iam/users": "User Management",
      "/iam/bulk": "Bulk Operations",
      "/iam/users/new": "Create User",
      "/iam/profiles": "Access Profiles",
      "/iam/profiles/new": "Create Access Profile",
      "/iam/profiles/defaults": "Default Access",
      "/iam/assignments": "Access Assignments",
      "/profile/temporary-access": "Temporary Access",
    };
    document.title =
      (titles[pathname] ??
        (pathname.startsWith("/iam/users/")
          ? "User Details"
          : pathname.startsWith("/iam/user-access/")
            ? "User Access"
            : pathname.startsWith("/iam/activity/")
              ? "Activity Details"
              : pathname.startsWith("/iam/profiles/")
                ? "Access Profile Details"
                : pathname.startsWith("/iam/bulk/")
                  ? "Bulk Operations"
                  : "The Great ERP")) +
      " | " +
      institution.name;
    window.scrollTo(0, 0);
  }, [pathname]);
  return (
    <Routes>
      <Route path="/" element={<Navigate to="/workspace" replace />} />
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
        <Route path="/iam/overview" element={<IamOverview />} />
        <Route path="/iam/user-access/:id?" element={<IamUserAccessRoute />} />
        <Route path="/iam/activity/:id?" element={<IamActivityRoute />} />
        <Route path="/iam/users" element={<UserDirectory />} />
        <Route path="/iam/bulk" element={<BulkOperations />} />
        <Route path="/iam/bulk/:id" element={<BulkOperations />} />
        <Route path="/iam/users/new" element={<CreateUser />} />
        <Route path="/iam/users/:id" element={<UserDetails />} />
        <Route path="/iam/profiles" element={<AccessProfiles />} />
        <Route path="/iam/profiles/new" element={<ProfileEditor />} />
        <Route path="/iam/profiles/defaults" element={<DefaultAccess />} />
        <Route path="/iam/profiles/:id" element={<ProfileDetails />} />
        <Route path="/iam/profiles/:id/edit" element={<ProfileEditor />} />
        <Route path="/iam/assignments" element={<AccessAssignments />} />
        <Route path="/profile/temporary-access" element={<TemporaryAccess />} />
        <Route path="*" element={<NotFound />} />
      </Route>
    </Routes>
  );
}
