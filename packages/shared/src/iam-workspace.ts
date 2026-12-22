import type { IdentityCategory, ResourceScope } from "./iam.js";
import type { AccountStatus } from "./user-management.js";

export type IamPage<T> = {
  items: T[];
  page: number;
  pageSize: number;
  count: number;
};

export type InspectableAccount = {
  accountId: string;
  fullName: string;
  username: string;
  institutionalReference: string;
  category: IdentityCategory;
  status: AccountStatus;
  mustChangePassword: boolean;
};

export type InspectablePermission = {
  id: string;
  label: string;
  module: string;
};
export type AccessSourceType = "default" | "direct" | "assistant" | "temporary";
export type AccessSource = {
  id: string;
  type: AccessSourceType;
  profile: string;
  permissions: InspectablePermission[];
  effectivePermissionIds: string[];
  scope?: ResourceScope;
  startsAt?: string;
  expiresAt?: string;
  status: "Effective" | "Revoked" | "Expired" | "Scheduled" | "Inactive";
  reason: string;
  grantedBy?: string;
  relationship?: string;
  originalProfile?: string;
  removal?: { lose: number; retain: number };
};

export type AccessInspection = {
  account: InspectableAccount;
  sources: AccessSource[];
  responsibilities: { id: string; name: string; ended: boolean }[];
  superuser: boolean;
  hasMoreSources: boolean;
};

export type AccessRecipient = InspectableAccount & {
  grants?: {
    profile: string;
    scope: ResourceScope;
    type: AccessSourceType;
  }[];
  superuser?: boolean;
};

export type IamActivity = {
  id: string;
  time: string;
  actor?: string;
  target?: string;
  category?: IdentityCategory;
  profile?: string;
  operation: string;
  description?: string;
  outcome: string;
};

export type IamActivityDetail = IamActivity & {
  reason?: string;
  previous?: string;
  updated?: string;
  batchId?: string;
  batchOperation?: string;
  scope?: ResourceScope;
  added: string[];
  removed: string[];
};

export type IamOverview = {
  accounts: {
    category: IdentityCategory;
    active: number;
    suspended: number;
    deactivated: number;
    pendingPassword: number;
  }[];
  access: {
    profiles: number;
    recordedAssignments: number;
    effectiveAssignments: number;
    temporary: number;
    expiring: number;
    assistants: number;
    protected?: number;
  };
  attention?: { interrupted: number; failed: number };
  recent: IamActivity[];
  actions: (
    "create-user" | "assign" | "create-profile" | "bulk" | "inspect" | "history"
  )[];
  organizations?: {
    unitId: string;
    name: string;
    code: string;
    unitType: string;
    customType?: string | null;
    count: number;
  }[];
  topProfiles?: {
    id: string;
    name: string;
    kind: string;
    policy: string;
    assignedCount: number;
  }[];
  bulk?: {
    ready: number;
    processing: number;
    completed: number;
    completedWithErrors: number;
    interrupted: number;
    canceled: number;
    recent: {
      id: string;
      operation: string;
      status: string;
      total: number;
      succeeded: number;
      failed: number;
      createdAt: string;
      completedAt?: string;
    }[];
  };
  activityTrend?: { date: string; succeeded: number; failed: number }[];
};

export type AccessGraphNodeKind =
  | "identity"
  | "source"
  | "profile"
  | "responsibility"
  | "module"
  | "entitlement"
  | "scope";

export type AccessGraphNode = {
  id: string;
  kind: AccessGraphNodeKind;
  label: string;
  subtitle?: string;
  status?: string;
  sourceType?: AccessSourceType;
  meta?: Record<string, string | number | boolean>;
};

export type AccessGraphEdge = {
  id: string;
  from: string;
  to: string;
  label?: string;
  active: boolean;
};

export type AccessGraph = {
  account: InspectableAccount;
  superuser: boolean;
  nodes: AccessGraphNode[];
  edges: AccessGraphEdge[];
  truncated: boolean;
  modules: string[];
};

export type EffectiveAccessMatrixRow = {
  entitlementId: string;
  label: string;
  module: string;
  scopes: {
    scopeKey: string;
    scopeLabel: string;
    scope: ResourceScope;
    sources: { id: string; type: AccessSourceType; profile: string }[];
  }[];
};

export type AccessComparisonEntry = {
  entitlementId: string;
  label: string;
  module: string;
  leftScopes: string[];
  rightScopes: string[];
  leftSources: string[];
  rightSources: string[];
  status: "shared" | "left_only" | "right_only" | "scope_diff";
};

export type AccessComparison = {
  left: InspectableAccount & { superuser: boolean };
  right: InspectableAccount & { superuser: boolean };
  summary: {
    shared: number;
    leftOnly: number;
    rightOnly: number;
    scopeDiff: number;
  };
  entries: AccessComparisonEntry[];
};

export type AccessSimulationInput = {
  userId: string;
  mode: "grant" | "replace" | "revoke";
  profileId?: string;
  assignmentId?: string;
  scope?: ResourceScope;
};

export type AccessSimulationResult = {
  account: InspectableAccount;
  superuser: boolean;
  gained: {
    entitlementId: string;
    label: string;
    module: string;
    scope: string;
  }[];
  lost: {
    entitlementId: string;
    label: string;
    module: string;
    scope: string;
  }[];
  retained: {
    entitlementId: string;
    label: string;
    module: string;
    scope: string;
    via: string[];
  }[];
  summary: { gained: number; lost: number; retained: number };
};

export type AccessTimelineItem = {
  id: string;
  time: string;
  kind:
    | "assignment"
    | "revocation"
    | "expiration"
    | "profile"
    | "responsibility"
    | "history";
  title: string;
  profile?: string;
  actor?: string;
  outcome: string;
  detail?: string;
};

export type AuditSummary = {
  total: number;
  outcomes: { outcome: string; count: number }[];
  operations: { operation: string; count: number }[];
  categories: { category: IdentityCategory; count: number }[];
  daily: { date: string; succeeded: number; failed: number }[];
};

export type AssignmentLandscapeItem = {
  id: string;
  accountId: string;
  fullName: string;
  username: string;
  institutionalReference: string;
  category: IdentityCategory;
  accountStatus?: AccountStatus;
  profileId: string;
  profileName: string;
  profilePolicy: string;
  sourceType: "direct" | "assistant" | "temporary";
  scope: ResourceScope;
  status: "Active" | "Scheduled" | "Expired" | "Revoked" | "Inactive";
  startsAt: string;
  expiresAt: string | null;
  revokedAt: string | null;
  grantedByName: string | null;
  responsibilityName: string | null;
  canRevoke: boolean;
};

export type ProfileComparison = {
  left: {
    id: string;
    name: string;
    description: string;
    kind: string;
    policy: string;
    disabled: boolean;
    categories: IdentityCategory[];
    assignedCount: number;
  };
  right: {
    id: string;
    name: string;
    description: string;
    kind: string;
    policy: string;
    disabled: boolean;
    categories: IdentityCategory[];
    assignedCount: number;
  };
  sharedPermissions: InspectablePermission[];
  leftOnlyPermissions: InspectablePermission[];
  rightOnlyPermissions: InspectablePermission[];
};

export type OrganizationTreeNode = {
  id: string;
  name: string;
  code: string;
  shortName: string;
  unitType: string;
  customType?: string | null;
  parentId: string | null;
  parentName?: string | null;
  description: string;
  applicableCategories: IdentityCategory[];
  archivedAt: string | null;
  revision: string;
  children: number;
  activeChildren: number;
  identityCount: number;
  activeAffiliations: number;
};
