import type { IdentityCategory } from "./iam.js";

import type {
  AttributeDefinition,
  AttributeValues,
  AttributePatch,
  IdentityProfile,
} from "./index.js";

export type AccountStatus = "active" | "suspended" | "deactivated";
export type UserSort =
  "name" | "reference" | "username" | "category" | "status";
export type UserAction =
  | "edit"
  | "reset"
  | "suspend"
  | "reactivate"
  | "deactivate"
  | "hide"
  | "unhide";

export type DirectoryUser = {
  accountId: string;
  fullName: string;
  institutionalReference: string;
  username: string;
  category: IdentityCategory;
  status: AccountStatus;
  hiddenFromDirectory?: boolean;
  defaultAccess: string;
  actions: UserAction[];
  affiliation?: string;
  originalYear?: number;
  institutionalEmail?: string;
  designation?: string;
  semesterReference?: string;
  joiningDate?: string;
  specialization?: string;
  appointmentReference?: string;
  wardCount?: number;
};

export type DirectorySummary = {
  totalAccounts: number;
  statuses: Record<AccountStatus, number>;
  categories: { category: IdentityCategory; count: number }[];
  organizations: {
    unitId: string;
    name: string;
    code: string;
    count: number;
  }[];
  attention: {
    pendingPasswordChange: number;
    suspended: number;
    withoutActiveAffiliation: number;
  };
};

export type SavedDirectoryView = {
  id: string;
  name: string;
  query: [string, string][];
  columns: string[];
};

export type UserDirectory = {
  users: DirectoryUser[];
  count: number;
  page: number;
  pageSize: number;
  categories: IdentityCategory[];
  createCategories: IdentityCategory[];
  identityProfileCategories: IdentityCategory[];
  sensitiveIdentityEditCategories: IdentityCategory[];
  canShowHidden?: boolean;
  canFilterOrganization: boolean;
  filterableAttributes: Pick<
    AttributeDefinition,
    "key" | "label" | "type" | "options" | "applicableCategories"
  >[];
};

export type IdentityAffiliation = {
  id: string;
  unitId: string;
  name: string;
  code: string;
  startedAt: string;
  endedAt: string | null;
  archived: boolean;
};

export type IdentityRelationshipKind = "parent" | "guardian" | "reports_to";
export type IdentityRelationship = {
  id: string;
  relatedId: string;
  fullName: string;
  universityId: string;
  category: IdentityCategory;
  kind: IdentityRelationshipKind;
  outgoing: boolean;
  startsAt: string;
  expiresAt: string | null;
  endedAt: string | null;
};

export type UserDetail = DirectoryUser & {
  revision: string;
  mustChangePassword: boolean;
  passwordConfigured: boolean;
  canLinkPerson: boolean;
  affiliations: IdentityAffiliation[];
  canManageAffiliations: boolean;
  relationships: IdentityRelationship[];
  canManageRelationships: boolean;
  canViewAccess: boolean;
  canViewActivity: boolean;
  originalAffiliation?: { name: string; code: string; archived: boolean };
  originalYear?: number;
  onboardingDate?: string;
  profile?: IdentityProfile;
  customAttributes?: {
    definitions: AttributeDefinition[];
    values: AttributeValues;
  };
  canViewSensitiveProfile?: boolean;
  canEditSensitiveProfile?: boolean;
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
  institutionalReference?: string;
  organizationId?: string;
  originalYear?: number;
  username: string;
  password: string;
  confirmPassword: string;
  linkAccountId?: string;
  accessProfileId?: string;
  accessScope?: string;
  accessStartsAt?: string;
  accessExpiresAt?: string;
  attributes?: AttributePatch;
  profile?: IdentityProfile;
};

export type ResetUserPasswordInput = {
  password: string;
  confirmPassword: string;
  revision: string;
};
