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
  configuration?: boolean;
  manageIdentityAttributes?: boolean;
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

export const identityProfileSections = {
  personal: "Personal information",
  contact: "Contact information",
  institutional: "Institutional information",
} as const;

export type IdentityProfileSection = keyof typeof identityProfileSections;
type ProfileInput = "text" | "multiline" | "date" | "email" | "tel";
type ProfileField = [label: string, input: ProfileInput, sensitive?: true];

export const commonIdentityFields = {
  personal: {
    preferredName: ["Preferred name", "text"],
    birthDate: ["Date of birth", "date", true],
    gender: ["Gender", "text", true],
  },
  contact: {
    institutionalEmail: ["Institutional email", "email"],
    personalEmail: ["Personal email", "email", true],
    primaryPhone: ["Primary phone", "tel", true],
    alternatePhone: ["Alternate phone", "tel", true],
    currentAddress: ["Current address", "multiline", true],
    permanentAddress: ["Permanent address", "multiline", true],
    city: ["City", "text", true],
    state: ["State or province", "text", true],
    postalCode: ["Postal code", "text", true],
    country: ["Country", "text", true],
  },
} satisfies Record<string, Record<string, ProfileField>>;

const employment = {
  employeeReference: ["Employee reference", "text"],
  designation: ["Designation", "text"],
  employmentType: ["Employment type", "text"],
  joiningDate: ["Joining date", "date"],
  qualifications: ["Qualifications", "multiline"],
  competencies: ["Professional competencies", "multiline"],
  responsibilities: ["Institutional responsibilities", "multiline"],
} satisfies Record<string, ProfileField>;

const categoryIdentityFields = {
  student: {
    admissionReference: ["Admission reference", "text"],
    enrollmentReference: ["Enrollment reference", "text"],
    specialization: ["Specialization", "text"],
    cohort: ["Batch or cohort", "text"],
    semesterReference: ["Semester or year reference", "text"],
    sectionReference: ["Section reference", "text"],
    enrollmentStatus: ["Enrollment status reference", "text"],
  },
  staff: {
    ...employment,
    employmentStatus: ["Employment status reference", "text"],
  },
  faculty: {
    ...employment,
    teachingSpecialization: ["Teaching specializations", "multiline"],
    appointments: ["Academic appointments", "multiline"],
  },
  executive: {
    designation: ["Designation", "text"],
    appointmentReference: ["Appointment reference", "text"],
    appointmentDate: ["Appointment date", "date"],
    appointmentEnds: ["Appointment valid through", "date"],
    responsibilities: ["Institutional responsibilities", "multiline"],
  },
  parent: {
    communicationPreferences: ["Communication preferences", "multiline", true],
  },
} satisfies Record<IdentityCategory, Record<string, ProfileField>>;

export function identityProfileFields(
  category: IdentityCategory,
): Record<IdentityProfileSection, Record<string, ProfileField>> {
  return {
    ...commonIdentityFields,
    institutional: categoryIdentityFields[category],
  };
}

export function bulkOnboardingProfileFields(category: IdentityCategory) {
  return Object.fromEntries(
    Object.values(identityProfileFields(category))
      .flatMap((section) => Object.entries(section))
      .filter(([, [, , sensitive]]) => !sensitive),
  ) as Record<string, ProfileField>;
}

export type IdentityProfile = Record<string, string>;

export const attributeTypes = [
  "text",
  "multiline",
  "number",
  "date",
  "boolean",
  "select",
  "multiselect",
] as const;
export type AttributeType = (typeof attributeTypes)[number];
export type AttributeValue = string | number | boolean | string[];
export type AttributeValues = Record<string, AttributeValue>;
export type AttributePatch = Record<string, AttributeValue | null>;
export type AttributeDefinition = {
  key: string;
  label: string;
  help: string;
  type: AttributeType;
  applicableCategories: IdentityCategory[];
  sensitive: boolean;
  required: boolean;
  archived: boolean;
  defaultValue: AttributeValue | null;
  options: string[];
  minimum: number | null;
  maximum: number | null;
  displayOrder: number;
  section: IdentityProfileSection;
  importable: boolean;
  exportable: boolean;
  filterable: boolean;
  revision: string;
};

export const directoryConditionFields = {
  fullName: { label: "Full name", type: "text" },
  status: { label: "Account status", type: "status" },
  organizationId: { label: "Affiliation", type: "organization" },
  reference: { label: "University ID", type: "text" },
  username: { label: "Username", type: "text" },
  designation: { label: "Designation", type: "text" },
  institutionalEmail: { label: "Institutional email", type: "text" },
  accessProfile: { label: "Current direct access profile", type: "profile" },
  competencies: { label: "Professional competencies", type: "text" },
  cohort: { label: "Batch or cohort", type: "text" },
  semesterReference: { label: "Semester or year reference", type: "text" },
  originalYear: {
    label: "Original enrollment or joining year",
    type: "number",
  },
  onboardingDate: { label: "Onboarding date", type: "date" },
  joiningDate: { label: "Joining date", type: "date" },
  mustChangePassword: { label: "Password change required", type: "boolean" },
} as const;
export const directoryConditionOperations = {
  text: ["is", "contains", "starts", "empty", "present"],
  status: ["is"],
  organization: ["is"],
  number: ["is", "gte", "lte", "empty", "present"],
  date: ["is", "gte", "lte", "empty", "present"],
  boolean: ["is"],
  profile: ["is"],
} as const;
export type DirectoryCondition = {
  field: keyof typeof directoryConditionFields;
  operator: string;
  value: string;
};
export type DirectoryConditionGroup = {
  match: "all" | "any";
  conditions: DirectoryCondition[];
};

export const bulkInputColumns = {
  create: [
    "Full Name",
    "Row Reference",
    "Username",
    "Temporary Password",
    "Affiliation Code",
    "Original Year",
  ],
  update: ["Institutional ID", "Full Name"],
  grant: [
    "Institutional ID",
    "Profile ID",
    "Access Scope",
    "Starts At",
    "Ends At",
  ],
  revoke: ["Institutional ID", "Assignment ID"],
  reset: ["Institutional ID", "Temporary Password"],
  suspend: ["Institutional ID"],
  reactivate: ["Institutional ID"],
  deactivate: ["Institutional ID"],
} as const satisfies Record<
  import("./bulk.js").BulkOperation,
  readonly string[]
>;

export const bulkIdentitySources = [
  { id: "excel", label: "Excel workbook", available: true },
  { id: "csv", label: "CSV file", available: true },
  { id: "grid", label: "Manual grid or clipboard", available: true },
  { id: "directory", label: "Central Directory selection", available: true },
  { id: "draft", label: "Saved draft", available: true },
  {
    id: "previous-operation",
    label: "Eligible previous operation records",
    available: true,
  },
  {
    id: "configuration",
    label: "Reusable operation configuration",
    available: true,
  },
  { id: "admissions-crm", label: "Admissions CRM", available: false },
  { id: "asr-portal", label: "ASR Portal", available: false },
] as const;

export type FutureIdentitySource = "admissions-crm" | "asr-portal";

export type IdentitySourceReference = {
  source: FutureIdentitySource;
  recordId: string;
  revision: string;
};

export type IdentitySourceRecord = IdentitySourceReference & {
  category: IdentityCategory;
  eligibility: "approved" | "ineligible" | "stale" | "already-provisioned";
  attributes: Readonly<Record<string, AttributeValue>>;
};

export type IdentityProvisioningResult = {
  reference: IdentitySourceReference;
  idempotencyKey: string;
} & (
  | { status: "succeeded"; accountId: string; universityId: string }
  | { status: "failed"; code: string; retryable: boolean }
);

export const bulkTextTransforms = [
  "preserve",
  "trim",
  "uppercase",
  "lowercase",
] as const;
export type BulkTextTransform = (typeof bulkTextTransforms)[number];

export function applyBulkTextTransform(
  value: string,
  transform: BulkTextTransform,
) {
  if (transform === "trim") return value.trim();
  if (transform === "uppercase") return value.trim().toUpperCase();
  if (transform === "lowercase") return value.trim().toLowerCase();
  return value;
}
