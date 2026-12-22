export const routeLoaders = {
  login: () => import("./routes/login"),
  setup: () => import("./routes/setup"),
  initialPassword: () => import("./routes/initial-password"),
  shell: () => import("./routes/shell"),
  workspace: () => import("./routes/workspace"),
  profile: () => import("./routes/profile"),
  userDirectory: () => import("./iam/directory"),
  bulkOperations: () => import("./iam/bulk"),
  createUser: () => import("./iam/create-user"),
  userDetails: () => import("./iam/user-details"),
  accessProfiles: () => import("./iam/access/profiles"),
  accessAssignments: () => import("./iam/access/assignments"),
  temporaryAccess: () => import("./iam/access/temporary"),
  iamOverview: () => import("./iam/overview"),
  iamUserAccess: () => import("./iam/user-access"),
  iamActivity: () => import("./iam/activity"),
} as const;

const preloaded = new Set<string>();

function trigger(key: keyof typeof routeLoaders) {
  if (preloaded.has(key)) return;
  preloaded.add(key);
  void routeLoaders[key]().catch(() => {
    preloaded.delete(key);
  });
}

export function preloadRoute(pathname: string) {
  if (pathname === "/login") {
    trigger("login");
    return;
  }
  if (pathname === "/setup") {
    trigger("setup");
    return;
  }
  if (pathname === "/change-initial-password") {
    trigger("initialPassword");
    return;
  }
  trigger("shell");
  if (pathname === "/" || pathname === "/workspace" || pathname === "/iam") {
    trigger("workspace");
    if (pathname === "/iam") trigger("iamOverview");
    return;
  }
  if (pathname === "/profile") {
    trigger("profile");
  } else if (pathname === "/profile/temporary-access") {
    trigger("temporaryAccess");
  } else if (pathname === "/iam/overview") {
    trigger("iamOverview");
  } else if (pathname === "/iam/users") {
    trigger("userDirectory");
  } else if (pathname === "/iam/users/new") {
    trigger("createUser");
  } else if (pathname.startsWith("/iam/users/")) {
    trigger("userDetails");
  } else if (pathname === "/iam/bulk" || pathname.startsWith("/iam/bulk/")) {
    trigger("bulkOperations");
  } else if (
    pathname === "/iam/profiles" ||
    pathname.startsWith("/iam/profiles/")
  ) {
    trigger("accessProfiles");
  } else if (pathname === "/iam/assignments") {
    trigger("accessAssignments");
  } else if (
    pathname === "/iam/user-access" ||
    pathname.startsWith("/iam/user-access/")
  ) {
    trigger("iamUserAccess");
  } else if (
    pathname === "/iam/activity" ||
    pathname.startsWith("/iam/activity/")
  ) {
    trigger("iamActivity");
  }
}
