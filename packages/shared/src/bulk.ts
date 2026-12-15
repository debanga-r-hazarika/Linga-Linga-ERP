import type { AccountStatus } from "./user-management.js";
import type { IdentityCategory } from "./iam.js";

export type BulkOperation =
  | "create"
  | "update"
  | "grant"
  | "revoke"
  | "reset"
  | "suspend"
  | "reactivate"
  | "deactivate";
export type BulkStatus =
  | "ready"
  | "processing"
  | "completed"
  | "completed_with_errors"
  | "interrupted"
  | "canceled";
export type BulkRowStatus =
  "ready" | "invalid" | "skipped" | "succeeded" | "failed";

export type BulkFilters = {
  search?: string;
  category?: IdentityCategory;
  status?: AccountStatus;
  organizationId?: string;
  originalYear?: number;
  attributeKey?: string;
  attributeValue?: string;
  criteria?: string;
};
export type BulkSelection =
  | { mode: "selected"; ids: string[] }
  | { mode: "filtered"; filters: BulkFilters; excluded?: string[] }
  | { mode: "all" };

export type BulkSettings = {
  operation: BulkOperation;
  category?: IdentityCategory;
  profileId?: string;
  affiliationUnitId?: string;
  organizationCode?: string;
  originalYear?: number;
  commonProfile?: Record<string, string>;
  removeProfileId?: string;
  scope?: string;
  startsAt?: string;
  expiresAt?: string;
};
export type BulkPreset = { id: string; name: string; settings: BulkSettings };

export type BulkBatch = {
  id: string;
  operation: BulkOperation;
  category?: IdentityCategory;
  status: BulkStatus;
  source: string;
  initiator: string;
  createdAt: string;
  completedAt?: string;
  expiresAt: string;
  total: number;
  ready: number;
  invalid: number;
  skipped: number;
  succeeded: number;
  failed: number;
  protectedChange: boolean;
  credentialInputRequired: boolean;
  usesCredentials: boolean;
  retryOf?: string;
  canDelete: boolean;
  canControl: boolean;
  generatedCredentialsAvailable: boolean;
  warnings: { code: "shared_temporary_password"; rows: number[] }[];
};
export type BulkRow = {
  number: number;
  reference?: string;
  detail?: string;
  status: BulkRowStatus;
  code?: string;
  message?: string;
  canInspectImpact?: boolean;
};

export type BulkAccessImpact = {
  profile: string;
  action: "add" | "remove";
  startsAt?: string;
  expiresAt?: string;
  planned: boolean;
  currentAccessRestricted: boolean;
  permissionsChanged: string[];
  equivalentCoverage: string[];
  unresolvedOverlap: string[];
  retainedProfiles: string[];
  visibleDependentGrants: number;
};
export type BulkPage<T> = { items: T[]; page: number; total: number };
export type BulkCapabilities = {
  operations: BulkOperation[];
  exportDirectory: boolean;
  institutionMonitoring: boolean;
};
