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
};
export type {
  DomainScopeType,
  IdentityCategory,
  ProfileDefinition,
  ResourceScope,
} from "./iam.js";
import type { IdentityCategory } from "./iam.js";
