import type { IdentityCategory } from "./iam.js";

export type AccountStatus = "active" | "suspended" | "deactivated";
export type UserSort =
  "name" | "reference" | "username" | "category" | "status";
export type UserAction =
  "edit" | "reset" | "suspend" | "reactivate" | "deactivate";

export type DirectoryUser = {
  accountId: string;
  fullName: string;
  institutionalReference: string;
  username: string;
  category: IdentityCategory;
  status: AccountStatus;
  defaultAccess: string;
  actions: UserAction[];
};

export type UserDirectory = {
  users: DirectoryUser[];
  count: number;
  page: number;
  pageSize: number;
  categories: IdentityCategory[];
  createCategories: IdentityCategory[];
};

export type UserDetail = DirectoryUser & {
  revision: string;
  mustChangePassword: boolean;
  passwordConfigured: boolean;
  canLinkPerson: boolean;
  canViewAccess: boolean;
  canViewActivity: boolean;
};

export type UserAccessSummary = {
  defaultAccess: string;
  profiles: string[];
  active: boolean;
  superuser: boolean;
};

export type UserActivity = {
  id: string;
  operation: string;
  occurredAt: string;
  reasonCode: string | null;
};

export type CreateUserInput = {
  fullName: string;
  category: IdentityCategory;
  institutionalReference: string;
  username: string;
  password: string;
  confirmPassword: string;
  linkAccountId?: string;
};

export type ResetUserPasswordInput = {
  password: string;
  confirmPassword: string;
  revision: string;
};
