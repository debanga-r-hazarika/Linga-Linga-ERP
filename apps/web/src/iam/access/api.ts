import {
  useQuery,
  useQueryClient,
  type QueryClient,
} from "@tanstack/react-query";
import type { IdentityCategory, ResourceScope } from "@great/shared";
import { iamRequest, categoryLabels } from "../api";

export const profilesRoot = "/iam/profiles";
export const assignmentsRoot = "/iam/assignments";
export const temporaryRoot = "/profile/temporary-access";
export const profilesKey = ["iam", "access-operations"];

export type Permission = {
  id: string;
  label: string;
  module: string;
  resource: string;
  description: string;
  eligibleCategories: IdentityCategory[];
  configurable: boolean;
  assignment: "system" | "configurable";
  scopeTypes: string[];
  baseline: boolean;
  required: boolean;
  defaultCategories: IdentityCategory[];
  boundProfiles?: {
    id: string;
    name: string;
    kind: "custom" | "standard" | "baseline";
    policy: "manager" | "analyst" | "protected" | "default_only";
    disabled: boolean;
  }[];
};
export type ProfileDraft = {
  name: string;
  description: string;
  categories: IdentityCategory[];
  permissions: string[];
  analystAssignable: boolean;
  disabled: boolean;
};
export type ProfileRow = {
  id: string;
  name: string;
  description: string;
  kind: "custom" | "standard" | "baseline";
  policy: "manager" | "analyst" | "protected" | "default_only";
  disabled: boolean;
  categories: IdentityCategory[];
  permissionCount: number;
  assignedCount: number;
};
export type ProfileDetail = ProfileRow & {
  revision: string;
  canManage: boolean;
  editableDefaultCategories: IdentityCategory[];
  users: {
    accountId: string;
    name: string;
    reference: string;
    category: IdentityCategory;
  }[];
  permissions: Pick<Permission, "id" | "label" | "module">[];
  history: { action: string; time: string }[];
  page: number;
  pageSize: number;
  managedCategories: IdentityCategory[];
};
export type Directory = {
  profiles: ProfileRow[];
  page: number;
  pageSize: number;
  count: number;
  canManage: boolean;
  canManageStandard?: boolean;
  canViewDefaults: boolean;
  editableDefaultCategories: IdentityCategory[];
  managedCategories: IdentityCategory[];
};
export type Impact = {
  token: string;
  affectedAccounts: number;
  added: string[];
  removed: string[];
  addedCategories?: IdentityCategory[];
  removedCategories?: IdentityCategory[];
  assignments?: number;
  delegations?: number;
  alreadyInDefaults?: number;
  sample?: { name: string; reference: string }[];
  effective?: {
    gained: number;
    lost: number;
    retained: number;
    scopeChanged: number;
    unresolved: number;
    effectiveAssignmentsInvalid: number;
    effectiveDelegationsInvalid: number;
  };
};
export type Baseline = {
  category: IdentityCategory;
  name: string;
  revision: string;
  permissions: string[];
  canEdit: boolean;
  options: Permission[];
};
export type AccountAccess = {
  accountId: string;
  name: string;
  reference: string;
  category: IdentityCategory;
  state: string;
  defaultAccess: string;
  defaultPermissions: string[];
  canAssign: boolean;
  canAssist: boolean;
  superuser: boolean;
  assignments: {
    id: string;
    name: string;
    scope?: ResourceScope;
    startsAt: string;
    expiresAt: string | null;
    status: string;
    temporary: boolean;
    assistant?: boolean;
    ultra: boolean;
    canRevoke: boolean;
    permissions: string[];
  }[];
  roles: {
    id: string;
    name: string;
    endedAt: string | null;
    sourceModule: string;
  }[];
  assistants: {
    id: string;
    name: string;
    profile: string;
    responsibility: string;
    accountId: string;
    responsibilityId: string;
    assistantName: string;
  }[];
  history: { action: string; time: string }[];
};
export type Assignable = {
  id: string;
  name: string;
  ultra: boolean;
  self: boolean;
  institutional: boolean;
  targetCategories: IdentityCategory[];
};
export type TemporaryAccess = {
  sources: {
    id: string;
    title: string;
    scope?: ResourceScope;
    expiresAt: string | null;
    profiles: { id: string; name: string }[];
  }[];
  entries: {
    id: string;
    title: string;
    name: string;
    scope?: ResourceScope;
    startsAt: string;
    expiresAt: string;
    status: string;
    outgoing: boolean;
    canRevoke: boolean;
  }[];
};
export function accessRequest<T>(
  client: QueryClient,
  path: string,
  options?: Parameters<typeof iamRequest>[2],
) {
  return iamRequest<T>(client, "/iam/access" + path, options);
}
export function useAccessQuery<T>(path: string, enabled = true) {
  const client = useQueryClient();
  return useQuery({
    queryKey: [...profilesKey, path],
    enabled,
    staleTime: 20_000,
    retry: false,
    queryFn: ({ signal }) => accessRequest<T>(client, path, { signal }),
  });
}
export async function refreshAccess(client: QueryClient) {
  await Promise.all([
    client.invalidateQueries({ queryKey: profilesKey }),
    client.invalidateQueries({ queryKey: ["iam", "user"] }),
    client.invalidateQueries({ queryKey: ["account", "identity"] }),
  ]);
}
export function scopeLabel(scope?: ResourceScope) {
  if (!scope) return "Unavailable";
  if (scope.type === "self") return "Own account";
  if (scope.type === "resource")
    return scope.scopeType.replaceAll("-", " ") + " · " + scope.resourceId;
  return scope.targetCategories?.length
    ? scope.targetCategories
        .map((category) => categoryLabels[category])
        .join(", ")
    : "Institution";
}
export function dateLabel(date: string) {
  return new Date(date).toLocaleString(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  });
}
export const moduleLabel = (module: string) =>
  module === "iam"
    ? "Fusion IAM"
    : module === "account"
      ? "Account & security"
      : module === "workspace"
        ? "My Workspace"
        : module.replace(
            /(^|[-_. ])([a-z])/g,
            (_all, separator: string, letter: string) =>
              (separator ? " " : "") + letter.toUpperCase(),
          );
