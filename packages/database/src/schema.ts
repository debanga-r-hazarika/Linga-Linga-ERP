import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  foreignKey,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uuid,
  type AnyPgColumn,
} from "drizzle-orm/pg-core";

const time = (name: string) =>
  timestamp(name, { withTimezone: true, mode: "date" });
export const user = pgTable(
  "auth_user",
  {
    id: text().primaryKey(),
    name: text().notNull(),
    email: text().notNull().unique(),
    emailVerified: boolean("email_verified").notNull().default(false),
    image: text(),
    username: text().notNull().unique(),
    displayUsername: text("display_username"),
    createdAt: time("created_at").notNull().defaultNow(),
    updatedAt: time("updated_at").notNull().defaultNow(),
  },
  (t) => [
    check(
      "auth_username_canonical",
      sql`${t.username} ~ '^[a-z0-9][a-z0-9._-]{2,31}$'`,
    ),
  ],
);
export const session = pgTable(
  "auth_session",
  {
    id: text().primaryKey(),
    token: text().notNull().unique(),
    expiresAt: time("expires_at").notNull(),
    createdAt: time("created_at").notNull().defaultNow(),
    updatedAt: time("updated_at").notNull().defaultNow(),
    ipAddress: text("ip_address"),
    userAgent: text("user_agent"),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
  },
  (t) => [index("auth_session_owner").on(t.userId, t.expiresAt)],
);
export const account = pgTable(
  "auth_account",
  {
    id: text().primaryKey(),
    accountId: text("account_id").notNull(),
    providerId: text("provider_id").notNull(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    accessToken: text("access_token"),
    refreshToken: text("refresh_token"),
    idToken: text("id_token"),
    accessTokenExpiresAt: time("access_token_expires_at"),
    refreshTokenExpiresAt: time("refresh_token_expires_at"),
    scope: text(),
    password: text(),
    credentialReady: boolean("credential_ready").generatedAlwaysAs(
      sql`"password" is not null and length("password") > 0`,
    ),
    createdAt: time("created_at").notNull().defaultNow(),
    updatedAt: time("updated_at").notNull().defaultNow(),
  },
  (t) => [
    unique().on(t.providerId, t.accountId),
    unique().on(t.userId, t.providerId),
    unique().on(t.userId, t.providerId, t.credentialReady),
  ],
);
export const verification = pgTable(
  "auth_verification",
  {
    id: text().primaryKey(),
    identifier: text().notNull(),
    value: text().notNull(),
    expiresAt: time("expires_at").notNull(),
    createdAt: time("created_at").notNull().defaultNow(),
    updatedAt: time("updated_at").notNull().defaultNow(),
  },
  (t) => [index("auth_verification_identifier").on(t.identifier)],
);
export const category = pgEnum("identity_category", [
  "staff",
  "faculty",
  "executive",
  "student",
  "parent",
]);
export const lifecycle = pgEnum("account_lifecycle", [
  "active",
  "suspended",
  "deactivated",
]);
export const person = pgTable("iam_person", {
  id: text()
    .primaryKey()
    .default(sql`gen_random_uuid()::text`),
});

export const identity = pgTable(
  "institutional_identity",
  {
    id: text().primaryKey(),
    userId: text("user_id")
      .notNull()
      .unique()
      .references(() => user.id, { onDelete: "restrict" }),
    institutionalReference: text("institutional_reference").notNull().unique(),
    personId: text("person_id")
      .notNull()
      .references(() => person.id),
    displayName: text("display_name").notNull(),
    category: category().notNull(),
    state: lifecycle().notNull().default("active"),
    mustChangePassword: boolean("must_change_password").notNull().default(true),
    revision: text().notNull(),
    initialAdministrator: boolean("initial_administrator")
      .notNull()
      .default(false),
    synthetic: boolean().notNull().default(false),
  },
  (t) => [
    index("identity_person").on(t.personId),
    index("identity_category_user").on(t.category, t.userId),
    index("identity_category_state_user").on(t.category, t.state, t.userId),
    index("identity_name_order").on(sql`lower(${t.displayName})`, t.userId),
    unique().on(t.userId, t.state, t.synthetic),
  ],
);

export const profileKind = pgEnum("iam_profile_kind", [
  "baseline",
  "standard",
  "custom",
]);
export const assignmentPolicy = pgEnum("iam_assignment_policy", [
  "default_only",
  "protected",
  "manager",
  "analyst",
]);
export const accessProfile = pgTable(
  "iam_access_profile",
  {
    id: text().primaryKey(),
    name: text().notNull(),
    description: text().notNull(),
    kind: profileKind().notNull(),
    eligibleCategories: category("eligible_categories").array().notNull(),
    policy: assignmentPolicy().notNull(),
    retiredAt: time("retired_at"),
    revision: uuid().notNull().defaultRandom(),
  },
  (t) => [
    check(
      "iam_profile_eligibility",
      sql`cardinality(${t.eligibleCategories}) between 1 and 5 and array_position(${t.eligibleCategories}, null) is null`,
    ),
    check(
      "iam_profile_policy",
      sql`(${t.kind} = 'baseline') = (${t.policy} = 'default_only')`,
    ),
  ],
);

export const profileEntitlement = pgTable(
  "iam_profile_entitlement",
  {
    profileId: text("profile_id")
      .notNull()
      .references(() => accessProfile.id),
    entitlementId: text("entitlement_id").notNull(),
  },
  (t) => [unique().on(t.profileId, t.entitlementId)],
);

export const defaultAccess = pgTable(
  "iam_default_access",
  {
    category: category().primaryKey(),
    baselineProfileId: text("baseline_profile_id")
      .notNull()
      .references(() => accessProfile.id),
    supplementalProfileId: text("supplemental_profile_id").references(
      () => accessProfile.id,
    ),
    revision: uuid().notNull().defaultRandom(),
  },
  (t) => [
    index("iam_default_supplemental_profile").on(t.supplementalProfileId),
    check(
      "iam_default_distinct_profiles",
      sql`${t.supplementalProfileId} is distinct from ${t.baselineProfileId}`,
    ),
  ],
);

export const accessAssignment = pgTable(
  "iam_access_assignment",
  {
    id: uuid().primaryKey().defaultRandom(),
    accountId: text("account_id")
      .notNull()
      .references(() => identity.userId),
    profileId: text("profile_id")
      .notNull()
      .references(() => accessProfile.id),
    scopeType: text("scope_type").notNull(),
    resourceId: text("resource_id"),
    targetCategories: category("target_categories").array(),
    grantedBy: text("granted_by")
      .notNull()
      .references(() => identity.userId),
    sourceAssignmentId: uuid("source_assignment_id").references(
      (): AnyPgColumn => accessAssignment.id,
    ),
    startsAt: time("starts_at").notNull().defaultNow(),
    expiresAt: time("expires_at"),
    revokedAt: time("revoked_at"),
  },
  (t) => [
    unique().on(t.id, t.accountId),
    index("iam_assignment_account")
      .on(t.accountId, t.startsAt)
      .where(sql`${t.revokedAt} is null`),
    index("iam_assignment_profile").on(t.profileId),
    index("iam_assignment_source").on(t.sourceAssignmentId),
    index("iam_temporary_grantor")
      .on(t.grantedBy, t.startsAt)
      .where(sql`${t.sourceAssignmentId} is not null`),
    check(
      "iam_assignment_period",
      sql`${t.expiresAt} is null or ${t.expiresAt} > ${t.startsAt}`,
    ),
    check(
      "iam_delegation_period",
      sql`${t.sourceAssignmentId} is null or (${t.expiresAt} is not null and ${t.grantedBy} <> ${t.accountId} and ${t.sourceAssignmentId} <> ${t.id})`,
    ),
    check(
      "iam_scope_shape",
      sql`(
    (${t.scopeType} in ('institution', 'self') and ${t.resourceId} is null)
    or (${t.scopeType} ~ '^[a-z][a-z0-9.-]{0,63}$' and ${t.scopeType} not in ('institution', 'self') and length(${t.resourceId}) between 1 and 128 and ${t.resourceId} is not null)
  ) and (${t.targetCategories} is null or (${t.scopeType} = 'institution' and cardinality(${t.targetCategories}) between 1 and 5 and array_position(${t.targetCategories}, null) is null))`,
    ),
  ],
);

export const responsibility = pgTable(
  "iam_responsibility",
  {
    id: uuid().primaryKey().defaultRandom(),
    accountId: text("account_id")
      .notNull()
      .references(() => identity.userId),
    name: text().notNull(),
    sourceModule: text("source_module").notNull(),
    sourceReference: text("source_reference").notNull(),
    endedAt: time("ended_at"),
  },
  (t) => [unique().on(t.accountId, t.sourceModule, t.sourceReference)],
);

export const assistantRelationship = pgTable(
  "iam_assistant_relationship",
  {
    id: uuid().primaryKey().defaultRandom(),
    responsibilityId: uuid("responsibility_id")
      .notNull()
      .references(() => responsibility.id),
    assistantAccountId: text("assistant_account_id")
      .notNull()
      .references(() => identity.userId),
    assignmentId: uuid("assignment_id").notNull().unique(),
    endedAt: time("ended_at"),
  },
  (t) => [
    foreignKey({
      columns: [t.assignmentId, t.assistantAccountId],
      foreignColumns: [accessAssignment.id, accessAssignment.accountId],
    }),
    index("iam_assistant_responsibility").on(t.responsibilityId),
    index("iam_assistant_account").on(t.assistantAccountId),
  ],
);

export const superuserEnvironment = pgEnum("iam_superuser_environment", [
  "production",
  "development",
]);
export const protectedAuthority = pgTable(
  "iam_protected_authority",
  {
    environment: superuserEnvironment().primaryKey(),
    accountId: text("account_id").notNull().unique(),
    state: lifecycle().notNull().default("active"),
    synthetic: boolean().notNull(),
    provider: text().notNull().default("credential"),
    credentialReady: boolean("credential_ready").notNull().default(true),
  },
  (t) => [
    foreignKey({
      columns: [t.accountId, t.state, t.synthetic],
      foreignColumns: [identity.userId, identity.state, identity.synthetic],
    }),
    foreignKey({
      columns: [t.accountId, t.provider, t.credentialReady],
      foreignColumns: [
        account.userId,
        account.providerId,
        account.credentialReady,
      ],
    }),
    check(
      "iam_protected_anchor",
      sql`${t.state} = 'active' and ${t.synthetic} = (${t.environment} = 'development') and ${t.provider} = 'credential' and ${t.credentialReady}`,
    ),
  ],
);

export const iamHistory = pgTable(
  "iam_history",
  {
    id: uuid().primaryKey().defaultRandom(),
    actorId: text("actor_id")
      .notNull()
      .references(() => identity.userId),
    targetAccountId: text("target_account_id").references(
      () => identity.userId,
    ),
    targetProfileId: text("target_profile_id").references(
      () => accessProfile.id,
    ),
    operation: text().notNull(),
    occurredAt: time("occurred_at").notNull().defaultNow(),
    outcome: text().notNull(),
    reasonCode: text("reason_code"),
    correlationId: uuid("correlation_id"),
    context: text(),
  },
  (t) => [
    index("iam_history_time").on(t.occurredAt, t.id),
    index("iam_history_account").on(t.targetAccountId, t.occurredAt),
    index("iam_history_profile").on(t.targetProfileId, t.occurredAt),
  ],
);

export const iamBatch = pgTable(
  "iam_batch",
  {
    id: uuid().primaryKey().defaultRandom(),
    actorId: text("actor_id")
      .notNull()
      .references(() => identity.userId),
    operation: text().notNull(),
    status: text().notNull().default("ready"),
    settings: jsonb().notNull(),
    selection: jsonb(),
    source: text().notNull(),
    createdAt: time("created_at").notNull().defaultNow(),
    expiresAt: time("expires_at").notNull(),
    completedAt: time("completed_at"),
    leaseUntil: time("lease_until"),
    lease: uuid(),
    retryOf: uuid("retry_of").references((): AnyPgColumn => iamBatch.id),
    protectedChange: boolean("protected_change").notNull().default(false),
  },
  (t) => [
    index("iam_batch_actor_created").on(t.actorId, t.createdAt, t.id),
    check(
      "iam_batch_status",
      sql`${t.status} in ('ready','processing','completed','completed_with_errors','interrupted')`,
    ),
    check(
      "iam_batch_operation",
      sql`${t.operation} in ('create','update','grant','revoke','reset','suspend','deactivate')`,
    ),
  ],
);

export const iamBatchRow = pgTable(
  "iam_batch_row",
  {
    batchId: uuid("batch_id")
      .notNull()
      .references(() => iamBatch.id),
    number: integer().notNull(),
    input: jsonb(),
    status: text().notNull(),
    code: text(),
    targetAccountId: text("target_account_id").references(
      () => identity.userId,
    ),
    resultReference: text("result_reference"),
  },
  (t) => [
    primaryKey({ columns: [t.batchId, t.number] }),
    index("iam_batch_row_status").on(t.batchId, t.status, t.number),
    check(
      "iam_batch_row_status",
      sql`${t.status} in ('ready','invalid','skipped','succeeded','failed')`,
    ),
  ],
);
