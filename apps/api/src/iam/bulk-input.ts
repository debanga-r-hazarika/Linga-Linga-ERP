import { BadRequestException } from "@nestjs/common";
import type {
  BulkFilters,
  BulkOperation,
  BulkSelection,
  BulkSettings,
  IdentityCategory,
  ResourceScope,
} from "@great/shared";
import { identityProfileFields } from "@great/shared";
import { categories } from "./catalogue.js";
import type { IamMutation } from "./authority.js";
import { maxBulkRows } from "./bulk-workbook.js";

export const bulkOperations = {
  create: ["iam.bulk.onboard", "iam.account.create"],
  update: ["iam.bulk.manage", "iam.account.update"],
  grant: ["iam.bulk.manage", "iam.assignment.grant"],
  revoke: ["iam.bulk.manage", "iam.assignment.revoke"],
  reset: ["iam.bulk.manage", "iam.account.reset-password"],
  suspend: ["iam.bulk.manage", "iam.account.suspend"],
  reactivate: ["iam.bulk.manage", "iam.account.reactivate"],
  deactivate: ["iam.bulk.manage", "iam.account.deactivate"],
} as const satisfies Record<BulkOperation, readonly [IamMutation, IamMutation]>;

export type BulkInput = {
  reference: string;
  accountId?: string;
  category?: IdentityCategory;
  revision?: string;
  baselineRevision?: string;
  idRuleRevision?: string;
  idPattern?: string;
  organizationId?: string;
  organizationCode?: string;
  affiliationUnitId?: string;
  affiliationUnitRevision?: string;
  affiliationLabel?: string;
  previousFullName?: string;
  removalProfileName?: string;
  resetPassword?: boolean;
  operationOverrides?: import("./bulk-workbook.js").WorkbookRow["operation"];
  attributes?: Record<string, import("@great/shared").AttributeValue | null>;
  attributeCells?: Record<string, string>;
  profile?: Record<string, string>;
  attributeRevision?: string;
  originalYear?: number;
  fullName?: string;
  username?: string;
  profileId?: string;
  profileName?: string;
  profileRevision?: string;
  assignmentId?: string;
  assignmentState?: string;
  scope?: ResourceScope;
  startsAt?: string;
  expiresAt?: string;
};

export const credentialOperation = (operation: BulkOperation) =>
  operation === "create" || operation === "reset";
export const ultraProfile = (profile?: string) =>
  profile === "iam.manager" || profile === "iam.analyst";
export const uuidPattern = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/iu;
export const rowMessages = {
  cell_type: "Use plain text cells. Enter dates as ISO 8601 timestamps.",
  invalid_reference: "Enter an institutional ID as text.",
  invalid_attributes:
    "Review required custom fields, allowed values and import permissions.",
  invalid_name: "Enter a full name with 2–120 characters.",
  invalid_affiliation:
    "Choose an authorized active affiliation and original year required by the ID convention.",
  invalid_username: "Enter a username with 3–32 permitted characters.",
  invalid_password:
    "Supply an individual temporary password with 8–256 characters.",
  duplicate: "This record duplicates another row.",
  collision: "The institutional ID or username is already in use.",
  unavailable: "This record is unavailable for the selected operation.",
  invalid_scope: "Enter a valid profile, scope and optional validity period.",
  assignment_conflict:
    "An overlapping assignment already exists or the account is at its assignment limit.",
  invalid_assignment: "Choose a current or scheduled direct assignment.",
  no_change: "The account already has the requested value.",
  stale:
    "The reviewed account, profile or assignment has changed. Review its current state.",
  processing_error: "This record could not be applied. Review and retry it.",
  interrupted: "Processing stopped before this record was applied.",
} as const;
export type RowCode = keyof typeof rowMessages;

export type BulkWarning = { code: "shared_temporary_password"; rows: number[] };

export function asObject(value: unknown): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value))
    throw new BadRequestException("Enter valid operation details.");
  return value as Record<string, unknown>;
}

export function operationValue(value: unknown): BulkOperation {
  if (typeof value === "string" && Object.hasOwn(bulkOperations, value))
    return value as BulkOperation;
  throw new BadRequestException("Choose a supported bulk operation.");
}

function bounded(value: unknown, length: number) {
  if (value === undefined || value === "") return undefined;
  if (
    typeof value !== "string" ||
    value.length > length ||
    /\p{Cc}/u.test(value)
  )
    throw new BadRequestException("Enter valid operation details.");
  return value.trim() || undefined;
}

export function categoryValue(value: unknown) {
  if (value === undefined || value === "") return undefined;
  if (!categories.includes(value as IdentityCategory))
    throw new BadRequestException("Choose a supported identity category.");
  return value as IdentityCategory;
}

export function bulkSettings(value: unknown): BulkSettings {
  const body = asObject(value);
  const operation = operationValue(body.operation);
  const category = categoryValue(body.category);
  if (operation === "create" && !category)
    throw new BadRequestException(
      "Choose an identity category for the new accounts.",
    );
  const affiliationUnitId = bounded(body.affiliationUnitId, 36);
  if (
    affiliationUnitId &&
    (operation !== "update" || !uuidPattern.test(affiliationUnitId))
  )
    throw new BadRequestException("Choose a valid organizational affiliation.");
  const organizationCode =
    operation === "create"
      ? bounded(body.organizationCode, 32)?.toUpperCase()
      : undefined;
  const originalYear = operation === "create" ? body.originalYear : undefined;
  if (
    originalYear !== undefined &&
    (typeof originalYear !== "number" ||
      !Number.isInteger(originalYear) ||
      originalYear < 1900 ||
      originalYear > 9999)
  )
    throw new BadRequestException(
      "Enter a valid common enrollment or joining year.",
    );
  let commonProfile: Record<string, string> | undefined;
  if (body.commonProfile !== undefined) {
    if (operation !== "create" || !category)
      throw new BadRequestException(
        "Choose an onboarding category for common identity fields.",
      );
    const supported = identityProfileFields(category).institutional;
    const entries = Object.entries(asObject(body.commonProfile));
    if (
      entries.length > 20 ||
      entries.some(
        ([key, value]) =>
          !Object.hasOwn(supported, key) ||
          supported[key]?.[2] ||
          typeof value !== "string" ||
          value.length > 512,
      )
    )
      throw new BadRequestException(
        "Choose supported common onboarding values.",
      );
    commonProfile = Object.fromEntries(
      entries.filter(
        (entry): entry is [string, string] =>
          typeof entry[1] === "string" && entry[1].trim().length > 0,
      ),
    );
  }
  return {
    operation,
    category,
    organizationCode,
    originalYear,
    commonProfile,
    affiliationUnitId,
    removeProfileId:
      operation === "update" ? bounded(body.removeProfileId, 128) : undefined,
    profileId: bounded(body.profileId, 128),
    scope: bounded(body.scope, 256),
    startsAt: bounded(body.startsAt, 50),
    expiresAt: bounded(body.expiresAt, 50),
  };
}

function idList(value: unknown) {
  if (
    !Array.isArray(value) ||
    value.length > maxBulkRows ||
    value.some(
      (id) =>
        typeof id !== "string" ||
        id.length < 1 ||
        id.length > 128 ||
        /\p{C}/u.test(id),
    )
  )
    throw new BadRequestException("Choose up to 10,000 directory records.");
  return [...new Set(value as string[])].sort();
}

export function selectionValue(value: unknown): BulkSelection {
  const source = asObject(value);
  if (source.mode === "selected")
    return { mode: "selected", ids: idList(source.ids) };
  if (source.mode === "all") return { mode: "all" };
  if (source.mode !== "filtered")
    throw new BadRequestException("Choose a directory selection.");
  const options = asObject(source.filters);
  const status = options.status || undefined;
  if (
    status !== undefined &&
    status !== "active" &&
    status !== "suspended" &&
    status !== "deactivated"
  )
    throw new BadRequestException("Choose a supported account status.");
  const organizationId = bounded(options.organizationId, 36);
  if (organizationId && !uuidPattern.test(organizationId))
    throw new BadRequestException("Choose a valid organizational unit.");
  const originalYear = options.originalYear;
  if (
    originalYear !== undefined &&
    (typeof originalYear !== "number" ||
      !Number.isInteger(originalYear) ||
      originalYear < 1900 ||
      originalYear > 9999)
  )
    throw new BadRequestException("Choose a valid original year.");
  const filters: BulkFilters = {
    organizationId,
    originalYear,
    attributeKey: bounded(options.attributeKey, 48),
    attributeValue: bounded(options.attributeValue, 512),
    criteria: bounded(options.criteria, 4096),
    category: categoryValue(options.category),
    status,
    search: bounded(options.search, 120),
  };
  return {
    mode: "filtered",
    filters,
    excluded: source.excluded === undefined ? [] : idList(source.excluded),
  };
}

export function scopeValue(value: string): ResourceScope | undefined {
  if (value === "self") return { type: "self" };
  if (value === "institution") return { type: "institution" };
  if (value.startsWith("institution:")) {
    const targetCategories = [
      ...new Set(
        value
          .slice(12)
          .split(",")
          .map((entry) => entry.trim()),
      ),
    ].sort() as IdentityCategory[];
    if (targetCategories.every((item) => categories.includes(item)))
      return { type: "institution", targetCategories };
  }
  const resource =
    /^resource:([a-z][a-z0-9._-]{0,63}):([^:\p{C}]{1,128})$/u.exec(value);
  if (resource)
    return {
      type: "resource",
      scopeType: resource[1] as Extract<
        ResourceScope,
        { type: "resource" }
      >["scopeType"],
      resourceId: resource[2]!,
    };
}

export function dateValue(value: string) {
  if (
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})$/u.test(
      value,
    )
  )
    throw new Error("Invalid date");
  const calendarDate = value.slice(0, 10);
  const midnight = new Date(calendarDate + "T00:00:00Z");
  if (midnight.toISOString().slice(0, 10) !== calendarDate)
    throw new Error("Invalid date");
  return new Date(value).toISOString();
}
