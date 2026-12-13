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
};
