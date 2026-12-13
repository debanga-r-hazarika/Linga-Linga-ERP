export type HealthStatus = { status: "ok" };

export type SessionState = { mustChangePassword: boolean };
export type CurrentIdentity = {
  accountId: string;
  username: string;
  identityId: string;
  institutionalReference: string;
  displayName: string;
  category: IdentityCategory;
  state: "active" | "suspended" | "deactivated";
  iamOverview?: boolean;
  userAccess?: boolean;
  activityHistory?: boolean;
  userManagement?: boolean;
  accessProfiles?: boolean;
  accessAssignments?: boolean;
  bulkOperations?: boolean;
};

export type * from "./user-management.js";
export type {
  DomainScopeType,
  IdentityCategory,
  ProfileDefinition,
  ResourceScope,
} from "./iam.js";
import type { IdentityCategory } from "./iam.js";
export type * from "./bulk.js";

export type * from "./iam-workspace.js";
