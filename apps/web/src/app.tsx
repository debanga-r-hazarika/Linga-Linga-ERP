import { lazy, Suspense, useEffect, type ReactNode } from "react";
import {
  Navigate,
  Outlet,
  Route,
  Routes,
  Link,
  useLocation,
} from "react-router";
import { useAuthentication, useSessionEvents } from "./auth";
import { Button, Feedback, Loading } from "./components/ui";
import { institution } from "./institution";

const Login = lazy(() => import("./routes/login"));
const InitialPassword = lazy(() => import("./routes/initial-password"));
const Shell = lazy(() => import("./routes/shell"));
const Workspace = lazy(() => import("./routes/workspace"));
const Profile = lazy(() => import("./routes/profile"));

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
    };
    document.title =
      (titles[pathname] ?? "The Great ERP") + " | " + institution.name;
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
        <Route path="*" element={<NotFound />} />
      </Route>
    </Routes>
  );
}
