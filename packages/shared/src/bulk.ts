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

export type BulkWard = {
  reference: string;
  kind: "parent" | "guardian";
  expiresAt?: string;
};

export type LifecycleReason =
  "operator_request" | "institutional_change" | "access_review";

export type BulkFormFieldPreference = {
  field: string;
  hidden: boolean;
  defaultValue: string;
  section?: import("./index.js").IdentityProfileSection;
};

export type BulkOnboardingForm = {
  category: IdentityCategory;
  revision: string;
  fields: BulkFormFieldPreference[];
  canConfigure: boolean;
};

export type BulkImportMapping = {
  columns?: number[];
  transforms?: import("./index.js").BulkTextTransform[];
  wards?: number[];
  existingPerson?: number;
  attributes: Record<string, number>;
  profile: Record<string, number>;
  overrides: Record<string, number>;
  reset?: number;
  headerRow: number;
  delimiter: string;
};

export type BulkImportMappingTemplate = {
  id: string;
  name: string;
  revision: string;
  mapping: BulkImportMapping;
};

export type BulkGrantConfiguration = {
  profileId: string;
  scope: string;
  startsAt?: string;
  expiresAt?: string;
};

export type BulkSettings = {
  grants?: BulkGrantConfiguration[];
  additionalUnitCodes?: string[];
  reportingReference?: string;
  revokeAllDirect?: boolean;
  formRevision?: string;
  studioReview?: boolean;
  reviewRevision?: string;
  processingStartedAt?: string;
  combinedLifecycle?: "suspend" | "reactivate" | "deactivate";
  reasonCode?: LifecycleReason;
  operation: BulkOperation;
  category?: IdentityCategory;
  profileId?: string;
  affiliationUnitId?: string;
  organizationCode?: string;
  originalYear?: number;
  commonProfile?: Record<string, string>;
  wards?: BulkWard[];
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
  reviewRevision?: string;
  processingStartedAt?: string;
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
  canCorrect?: boolean;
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
  targetCategories?: Partial<Record<BulkOperation, IdentityCategory[]>>;
  exportDirectory: boolean;
  institutionMonitoring: boolean;
};
