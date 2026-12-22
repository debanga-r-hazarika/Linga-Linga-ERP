import { directoryConditions } from "./directory-conditions.js";
import {
  identityProfilePatch,
  profilePermissions,
  visibleIdentityProfile,
} from "./identity-profile.js";
import {
  attributeDefinitions,
  validAttributeValue,
  identityAttributePatch,
  readableAttributes,
  visibleAttributeValues,
} from "./identity-attributes.js";
import {
  scopeValue,
  selectionValue,
  asObject,
  uuidPattern,
} from "./bulk-input.js";
import { AccessAssignmentsService } from "./access-assignments.js";
import { insertParentWards } from "./parent-onboarding.js";
import type { ResolvedWard } from "./bulk-input.js";
import { allocateUniversityId } from "./university-id.js";
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  NotFoundException,
} from "@nestjs/common";
import { randomUUID, randomInt } from "node:crypto";
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import {
  accessAssignment,
  account,
  identity,
  identityAffiliation,
  identityRelationship,
  organizationalUnit,
  iamHistory,
  iamDirectoryView,
  person,
  user,
  type createDatabase,
  type DatabaseTransaction,
} from "@great/database";
import type {
  AccountStatus,
  AttributeValue,
  AttributeValues,
  AttributePatch,
  BulkFilters,
  CreateUserInput,
  DirectorySummary,
  DirectoryUser,
  IdentityCategory,
  IdentityProfile,
  IdentityRelationship,
  IdentityRelationshipKind,
  ResetUserPasswordInput,
  SavedDirectoryView,
  UserAccessSummary,
  UserAction,
  UserActivity,
  UserDetail,
  UserDirectory,
  UserSort,
} from "@great/shared";
import type { FastifyRequest } from "fastify";
import {
  hashTemporaryPassword,
  normalizeUsername,
  replacePasswordInTransaction,
  usernamePattern,
  validPassword,
} from "../auth/routes.js";
import { changeAccountLifecycleInTransaction } from "../auth/provision.js";
import { inspectAccountAccess, type EffectiveAccess } from "./access.js";
import {
  AuthorizationService,
  canAssociatePerson,
  canManageAccount,
  protectedAccountColumns,
  type AccountMutation,
  type BulkMutation,
} from "./authority.js";
import { baselineId, systemProfiles } from "./catalogue.js";

type Database = ReturnType<typeof createDatabase>["db"];
const rowColumns = {
  accountId: identity.userId,
  fullName: identity.displayName,
  institutionalReference: identity.institutionalReference,
  username: user.username,
  category: identity.category,
  status: identity.state,
};
const targetColumns = protectedAccountColumns(sql`${identity.userId}`);
const baseline = (category: IdentityCategory) =>
  systemProfiles.get(baselineId(category))!.name;

const operations = {
  edit: "iam.account.update",
  reset: "iam.account.reset-password",
  suspend: "iam.account.suspend",
  reactivate: "iam.account.reactivate",
  deactivate: "iam.account.deactivate",
  hide: "iam.account.update",
  unhide: "iam.account.update",
} as const satisfies Record<UserAction, AccountMutation>;
const transitions = {
  active: { suspend: "suspended", deactivate: "deactivated" },
  suspended: { reactivate: "active", deactivate: "deactivated" },
  deactivated: { reactivate: "active" },
} as const satisfies Record<
  AccountStatus,
  Partial<Record<LifecycleAction, AccountStatus>>
>;
export type LifecycleAction = Exclude<
  UserAction,
  "edit" | "reset" | "hide" | "unhide"
>;
type Reason = "operator_request" | "institutional_change" | "access_review";
type DirectoryFilter = BulkFilters & {
  sort?: UserSort;
  direction?: "asc" | "desc";
  page?: number;
  pageSize?: number;
  showHidden?: "true" | "false" | boolean;
};

function transition(
  state: AccountStatus,
  action: LifecycleAction,
): AccountStatus | undefined {
  const allowed: Partial<Record<LifecycleAction, AccountStatus>> =
    transitions[state];
  return allowed[action];
}

function rowWithoutAuthority(
  row: Omit<DirectoryUser, "actions" | "defaultAccess">,
) {
  return {
    accountId: row.accountId,
    fullName: row.fullName,
    institutionalReference: row.institutionalReference,
    username: row.username,
    category: row.category,
    status: row.status,
    defaultAccess: baseline(row.category),
  };
}

function actions(
  actor: EffectiveAccess,
  target: Omit<DirectoryUser, "actions" | "defaultAccess"> & {
    protected: boolean;
    privileged: boolean;
  },
) {
  return (Object.keys(operations) as UserAction[]).filter(
    (action) =>
      canManageAccount(actor, operations[action], target) &&
      (action === "edit" ||
        action === "reset" ||
        (action === "hide" && !target.hiddenFromDirectory) ||
        (action === "unhide" && Boolean(target.hiddenFromDirectory)) ||
        (action !== "hide" &&
          action !== "unhide" &&
          transition(target.status, action))),
  );
}

function checkRevision(actual: string, supplied: string) {
  if (actual !== supplied)
    throw new ConflictException(
      "This account changed. Refresh the details and try again.",
    );
}
function passwordValue(password: string, confirmation: string) {
  if (!validPassword(password))
    throw new BadRequestException(
      "Use a temporary password with 8–256 characters.",
    );
  if (password !== confirmation)
    throw new BadRequestException("Enter the same temporary password again.");
}
function escapeSearch(value: string) {
  return value
    .replaceAll("\\", "\\\\")
    .replaceAll("%", "\\%")
    .replaceAll("_", "\\_");
}
export async function directoryFilters(
  db: Database | DatabaseTransaction,
  actor: EffectiveAccess,
  filter: DirectoryFilter,
) {
  const organizationScope = actor.iamCategories("iam.organization.view");
  const profileScope = actor.iamCategories("iam.identity.view");
  let organization: ReturnType<typeof sql> | undefined;
  let attribute: ReturnType<typeof sql> | undefined;
  if (filter.organizationId) {
    const [unit] = await db
      .select({ categories: organizationalUnit.applicableCategories })
      .from(organizationalUnit)
      .where(eq(organizationalUnit.id, filter.organizationId));
    if (
      !unit ||
      !unit.categories.every((category) => organizationScope.includes(category))
    )
      throw new NotFoundException("Organizational unit not found.");
    organization = sql`(${identity.originalOrganizationId} = ${filter.organizationId} or exists (
      select 1 from ${identityAffiliation} association
      where association.account_id = ${identity.userId} and association.unit_id = ${filter.organizationId} and association.ended_at is null
    ))`;
  }
  if (
    filter.attributeKey !== undefined ||
    filter.attributeValue !== undefined
  ) {
    if (!filter.attributeKey || !filter.attributeValue)
      throw new BadRequestException("Choose a custom field and a value.");
    const definition = (await attributeDefinitions(db)).find(
      (field) => field.key === filter.attributeKey,
    );
    const allowed =
      definition?.applicableCategories.filter((category) =>
        profileScope.includes(category),
      ) ?? [];
    if (
      !definition ||
      definition.sensitive ||
      definition.archived ||
      !definition.filterable ||
      !allowed.length
    )
      throw new BadRequestException(
        "This custom field is unavailable for filtering.",
      );
    const raw = filter.attributeValue.trim();
    const value =
      definition.type === "boolean"
        ? raw === "true"
          ? true
          : raw === "false"
            ? false
            : null
        : definition.type === "number"
          ? raw
            ? Number(raw)
            : null
          : definition.type === "multiselect"
            ? [raw]
            : raw;
    if (!validAttributeValue(definition, value))
      throw new BadRequestException(
        "Enter a supported custom field filter value.",
      );
    attribute = and(
      inArray(identity.category, allowed),
      sql`${identity.attributes} @> ${JSON.stringify({ [definition.key]: value })}::jsonb`,
    );
  }
  const search = filter.search?.trim();
  const prefix = search ? escapeSearch(search) + "%" : undefined;
  const emailMatches = prefix
    ? [
        profileScope.length
          ? sql`(${actor.whereIamAccounts("iam.identity.view", sql`${identity.category}`)} and (${identity.profile} ->> 'institutionalEmail') ilike ${"%" + prefix})`
          : undefined,
        actor.iamCategories("iam.identity-sensitive.view").length
          ? sql`(${actor.whereIamAccounts("iam.identity-sensitive.view", sql`${identity.category}`)} and (${identity.profile} ->> 'personalEmail') ilike ${"%" + prefix})`
          : undefined,
      ].filter((part): part is ReturnType<typeof sql> => Boolean(part))
    : [];
  return and(
    filter.category ? eq(identity.category, filter.category) : undefined,
    filter.status ? eq(identity.state, filter.status) : undefined,
    filter.originalYear
      ? eq(identity.originalYear, filter.originalYear)
      : undefined,
    organization,
    attribute,
    directoryConditions(filter.criteria, actor),
    prefix
      ? sql`(${identity.displayName} ilike ${"%" + prefix}
        or lower(${identity.institutionalReference}) like ${prefix.toLowerCase()}
        or ${user.username} like ${prefix.toLowerCase()}
        ${emailMatches.length ? sql`or ${sql.join(emailMatches, sql` or `)}` : sql``})`
      : undefined,
  );
}
export function cleanName(value: string) {
  const name = value.trim().replace(/\s+/gu, " ");
  if (name.length < 2 || name.length > 120 || /\p{Cc}/u.test(name))
    throw new BadRequestException("Enter a full name with 2–120 characters.");
  return name;
}

export class UserManagementService {
  private readonly requests = new Map<
    string,
    { count: number; until: number }
  >();
  private pendingHashes = 0;

  constructor(
    private readonly db: Database,
    private readonly authorization: AuthorizationService,
    private readonly assignments: AccessAssignmentsService,
  ) {}

  private limit(accountId: string, group: "username" | "credential") {
    const now = Date.now();
    for (const [key, bucket] of this.requests)
      if (bucket.until <= now) this.requests.delete(key);
    const key = group + ":" + accountId;
    const bucket = this.requests.get(key) ?? { count: 0, until: now + 60_000 };
    const limit = group === "username" ? 60 : 40;
    if (
      bucket.count >= limit ||
      (!this.requests.has(key) && this.requests.size >= 4096)
    )
      throw new HttpException("Too many requests. Try again in a minute.", 429);
    bucket.count++;
    this.requests.set(key, bucket);
  }

  private async hash(password: string) {
    if (this.pendingHashes >= 4)
      throw new HttpException(
        "Several password requests are running. Try again shortly.",
        429,
      );
    this.pendingHashes++;
    try {
      return await hashTemporaryPassword(password);
    } finally {
      this.pendingHashes--;
    }
  }

  private scope(
    actor: EffectiveAccess,
    operation:
      | "iam.directory.view"
      | "iam.user-access.view"
      | "iam.history.view"
      | "iam.account.reset-password",
  ) {
    return and(
      actor.whereIamAccounts(operation, sql`${identity.category}`),
      this.authorization.isDevelopment
        ? undefined
        : eq(identity.synthetic, false),
    );
  }

  async directory(
    request: FastifyRequest,
    filter: DirectoryFilter,
  ): Promise<UserDirectory> {
    const actor = await this.authorization.authorize(
      request,
      "iam.directory.view",
    );
    const page = filter.page ?? 1;
    const pageSize = filter.pageSize ?? 25;
    const canShowHidden =
      actor.iamCategories("iam.account.update").length > 0 || actor.superuser;
    const showHidden =
      canShowHidden &&
      (filter.showHidden === true || filter.showHidden === "true");
    const where = and(
      this.scope(actor, "iam.directory.view"),
      !showHidden ? eq(identity.hiddenFromDirectory, false) : undefined,
      await directoryFilters(this.db, actor, filter),
    );
    const sort = {
      name: sql`lower(${identity.displayName})`,
      reference: sql`lower(${identity.institutionalReference})`,
      username: sql`${user.username}`,
      category: sql`${identity.category}::text`,
      status: sql`${identity.state}::text`,
    }[filter.sort ?? "name"];
    const direction = filter.direction === "desc" ? sql`desc` : sql`asc`;
    const identityViewCategories = actor.iamCategories("iam.identity.view");
    const orgViewCategories = actor.iamCategories("iam.organization.view");
    const canCountWards =
      actor.iamCategories("iam.directory.view").includes("student") &&
      profilePermissions(actor, "parent").sensitive &&
      profilePermissions(actor, "student").sensitive;
    const orgSql = orgViewCategories.length
      ? sql`ARRAY[${sql.join(
          orgViewCategories.map((category) => sql`${category}`),
          sql`,`,
        )}]::identity_category[]`
      : null;
    // Reuse the scope and criteria for the exact count and bounded result set in one snapshot.
    const { rows } = await this.db.execute<{
      count: number;
      items: (Omit<DirectoryUser, "actions" | "defaultAccess"> & {
        protected: boolean;
        privileged: boolean;
      })[];
    }>(sql`
      with page_rows as (
        select ${identity.userId} as "accountId", ${identity.displayName} as "fullName",
          ${identity.institutionalReference} as "institutionalReference", ${user.username} as username,
          ${identity.category} as category, ${identity.state} as status,
          ${identity.hiddenFromDirectory} as "hiddenFromDirectory",
          ${identity.originalYear} as "originalYear",
          ${identity.originalOrganizationId} as "originalOrganizationId",
          ${identity.profile} as profile,
          ${sort} as sort_key
        from ${identity} inner join ${user} on ${user.id} = ${identity.userId}
        where ${where} order by sort_key ${direction}, ${identity.userId}
        limit ${pageSize} offset ${(page - 1) * pageSize}
      ), decorated as (
        select page_rows."accountId", page_rows."fullName", page_rows."institutionalReference",
          page_rows.username, page_rows.category, page_rows.status, page_rows."hiddenFromDirectory", page_rows.sort_key,
          ${protectedAccountColumns(sql`page_rows."accountId"`).protected} as protected,
          ${protectedAccountColumns(sql`page_rows."accountId"`).privileged} as privileged,
          ${
            orgSql
              ? sql`coalesce(
                  (select u.name from ${identityAffiliation} a
                    join ${organizationalUnit} u on u.id = a.unit_id
                    where a.account_id = page_rows."accountId" and a.ended_at is null
                      and u.applicable_categories <@ ${orgSql}
                    order by a.started_at desc, a.id limit 1),
                  (select u.name from ${organizationalUnit} u
                    where u.id = page_rows."originalOrganizationId"
                      and u.applicable_categories <@ ${orgSql})
                )`
              : sql`null`
          } as affiliation,
          page_rows."originalYear" as "originalYear",
          page_rows.profile ->> 'institutionalEmail' as "institutionalEmail",
          page_rows.profile ->> 'designation' as designation,
          page_rows.profile ->> 'semesterReference' as "semesterReference",
          page_rows.profile ->> 'joiningDate' as "joiningDate",
          coalesce(page_rows.profile ->> 'teachingSpecialization', page_rows.profile ->> 'specialization') as specialization,
          page_rows.profile ->> 'appointmentReference' as "appointmentReference",
          ${
            canCountWards
              ? sql`case when page_rows.category = 'parent' then (
                  select count(*)::int from ${identityRelationship} r
                  join ${identity} ward on ward.user_id = r.related_id
                  where r.account_id = page_rows."accountId"
                    and r.kind in ('parent', 'guardian')
                    and r.ended_at is null
                    and (r.expires_at is null or r.expires_at > statement_timestamp())
                    and ward.category = 'student'
                    and (${this.authorization.isDevelopment} or not ward.synthetic)
                ) else null end`
              : sql`null::int`
          } as "wardCount"
        from page_rows
      )
      select (select count(*)::int from ${identity}
        ${filter.search?.trim() ? sql`inner join ${user} on ${user.id} = ${identity.userId}` : sql``} where ${where}) as count,
        coalesce((select jsonb_agg(decorated order by sort_key ${direction}, "accountId") from decorated), '[]'::jsonb) as items
    `);
    const result = rows[0]!;
    return {
      users: result.items.map((row) => {
        const clean = rowWithoutAuthority(row);
        const canIdentity = identityViewCategories.includes(row.category);
        return {
          accountId: clean.accountId,
          fullName: clean.fullName,
          institutionalReference: clean.institutionalReference,
          username: clean.username,
          category: clean.category,
          status: clean.status,
          hiddenFromDirectory: Boolean(row.hiddenFromDirectory),
          defaultAccess: clean.defaultAccess,
          actions: actions(actor, row),
          ...(row.affiliation ? { affiliation: row.affiliation } : {}),
          ...(canIdentity && row.originalYear
            ? { originalYear: row.originalYear }
            : {}),
          ...(canIdentity && row.institutionalEmail
            ? { institutionalEmail: row.institutionalEmail }
            : {}),
          ...(canIdentity && row.designation
            ? { designation: row.designation }
            : {}),
          ...(canIdentity && row.semesterReference
            ? { semesterReference: row.semesterReference }
            : {}),
          ...(canIdentity && row.joiningDate
            ? { joiningDate: row.joiningDate }
            : {}),
          ...(canIdentity && row.specialization
            ? { specialization: row.specialization }
            : {}),
          ...(canIdentity && row.appointmentReference
            ? { appointmentReference: row.appointmentReference }
            : {}),
          ...(canCountWards &&
          row.wardCount !== null &&
          row.wardCount !== undefined
            ? { wardCount: row.wardCount }
            : {}),
        };
      }),
      count: result.count,
      page,
      pageSize,
      categories: actor.iamCategories("iam.directory.view"),
      createCategories: actor.iamCategories("iam.account.create"),
      canShowHidden,
      canFilterOrganization:
        actor.iamCategories("iam.organization.view").length > 0,
      filterableAttributes: (await attributeDefinitions(this.db))
        .filter(
          (definition) =>
            definition.filterable &&
            !definition.archived &&
            !definition.sensitive &&
            definition.applicableCategories.some((category) =>
              actor.iamCategories("iam.identity.view").includes(category),
            ),
        )
        .map(({ key, label, type, options, applicableCategories }) => ({
          key,
          label,
          type,
          options,
          applicableCategories: applicableCategories.filter((category) =>
            actor.iamCategories("iam.identity.view").includes(category),
          ),
        })),
      identityProfileCategories: actor.iamCategories("iam.identity.view"),
      sensitiveIdentityEditCategories: actor
        .iamCategories("iam.identity-sensitive.edit")
        .filter(
          (category) => profilePermissions(actor, category).editSensitive,
        ),
    };
  }

  async directorySummary(request: FastifyRequest): Promise<DirectorySummary> {
    const actor = await this.authorization.authorize(
      request,
      "iam.directory.view",
    );
    const scope = sql`${actor.whereIamAccounts("iam.directory.view", sql`${identity.category}`)} and (${this.authorization.isDevelopment} or not ${identity.synthetic})`;
    const orgCategories = actor.iamCategories("iam.organization.view");
    const [totals] = await this.db
      .select({
        totalAccounts: sql<number>`count(*)::int`,
        active: sql<number>`count(*) filter (where ${identity.state} = 'active')::int`,
        suspended: sql<number>`count(*) filter (where ${identity.state} = 'suspended')::int`,
        deactivated: sql<number>`count(*) filter (where ${identity.state} = 'deactivated')::int`,
        pendingPasswordChange: sql<number>`count(*) filter (where ${identity.mustChangePassword})::int`,
        withoutActiveAffiliation: sql<number>`count(*) filter (where ${identity.originalOrganizationId} is null and not exists (select 1 from ${identityAffiliation} a where a.account_id = ${identity.userId} and a.ended_at is null))::int`,
      })
      .from(identity)
      .where(scope);
    const categoryRows = await this.db
      .select({
        category: identity.category,
        count: sql<number>`count(*)::int`,
      })
      .from(identity)
      .where(scope)
      .groupBy(identity.category);
    const organizations = orgCategories.length
      ? (
          await this.db.execute<{
            unitId: string;
            name: string;
            code: string;
            count: number;
          }>(sql`
            select u.id as "unitId", u.name, u.code, count(distinct account.user_id)::int as count
            from ${organizationalUnit} u
            join ${identity} account on (
              account.original_organization_id = u.id
              or exists (
                select 1 from ${identityAffiliation} a
                where a.account_id = account.user_id and a.unit_id = u.id and a.ended_at is null
              )
            )
            where u.archived_at is null
              and u.applicable_categories <@ ARRAY[${sql.join(
                orgCategories.map((category) => sql`${category}`),
                sql`,`,
              )}]::identity_category[]
              and ${actor.whereIamAccounts("iam.directory.view", sql`account.category`)}
              and (${this.authorization.isDevelopment} or not account.synthetic)
            group by u.id, u.name, u.code
            order by count desc, lower(u.name)
            limit 6
          `)
        ).rows
      : [];
    return {
      totalAccounts: totals?.totalAccounts ?? 0,
      statuses: {
        active: totals?.active ?? 0,
        suspended: totals?.suspended ?? 0,
        deactivated: totals?.deactivated ?? 0,
      },
      categories: categoryRows,
      organizations,
      attention: {
        pendingPasswordChange: totals?.pendingPasswordChange ?? 0,
        suspended: totals?.suspended ?? 0,
        withoutActiveAffiliation: totals?.withoutActiveAffiliation ?? 0,
      },
    };
  }

  private viewFilter(fields: Record<string, string>): BulkFilters {
    const value = selectionValue({
      mode: "filtered",
      filters: {
        ...fields,
        originalYear: fields.originalYear
          ? Number(fields.originalYear)
          : undefined,
      },
    });
    if (value.mode !== "filtered")
      throw new BadRequestException("Invalid saved view.");
    return value.filters;
  }

  async listViews(request: FastifyRequest): Promise<SavedDirectoryView[]> {
    const actor = await this.authorization.authorize(
      request,
      "iam.directory.view",
    );
    const rows = await this.db
      .select()
      .from(iamDirectoryView)
      .where(eq(iamDirectoryView.ownerId, actor.accountId))
      .orderBy(desc(iamDirectoryView.updatedAt))
      .limit(30);
    return await Promise.all(
      rows.map(async ({ id, name, query, columns }) => {
        try {
          await directoryFilters(
            this.db,
            actor,
            this.viewFilter(Object.fromEntries(query)),
          );
          return { id, name, query, columns };
        } catch (error) {
          if (error instanceof HttpException && error.getStatus() < 500)
            return { id, name, query: [], columns };
          throw error;
        }
      }),
    );
  }

  async saveView(
    request: FastifyRequest,
    payload: unknown,
  ): Promise<SavedDirectoryView> {
    const actor = await this.authorization.authorizeWrite(
      request,
      "iam.directory.view",
    );
    const input = asObject(payload);
    const fields = [
      "search",
      "category",
      "status",
      "sort",
      "direction",
      "pageSize",
      "organizationId",
      "originalYear",
      "attributeKey",
      "attributeValue",
      "criteria",
    ];
    const sortable = ["name", "reference", "username", "category", "status"];
    const allowedColumns = [
      "Institutional ID",
      "Username",
      "Category",
      "Affiliation",
      "Institutional details",
      "Status",
      "Default access",
    ];
    if (
      typeof input.name !== "string" ||
      !input.name.trim() ||
      input.name.length > 60 ||
      /\p{Cc}/u.test(input.name) ||
      !Array.isArray(input.query) ||
      input.query.length > fields.length ||
      !Array.isArray(input.columns) ||
      input.columns.length > allowedColumns.length ||
      input.columns.some(
        (column: unknown) =>
          typeof column !== "string" || !allowedColumns.includes(column),
      ) ||
      input.query.some(
        (entry: unknown) =>
          !Array.isArray(entry) ||
          entry.length !== 2 ||
          !fields.includes(entry[0]) ||
          typeof entry[1] !== "string" ||
          entry[1].length > 4096 ||
          /\p{Cc}/u.test(entry[1]),
      )
    )
      throw new BadRequestException(
        "Review the saved view name, filters and columns.",
      );
    const query = new Map<string, string>(input.query);
    if (
      (query.has("sort") && !sortable.includes(query.get("sort")!)) ||
      (query.has("direction") &&
        !["asc", "desc"].includes(query.get("direction")!)) ||
      (query.has("pageSize") &&
        !["25", "50", "100"].includes(query.get("pageSize")!))
    )
      throw new BadRequestException(
        "Choose supported sort and paging options.",
      );
    const name = input.name.trim();
    const viewQuery = Array.from(query);
    const columns: string[] = [...new Set<string>(input.columns)];
    await directoryFilters(
      this.db,
      actor,
      this.viewFilter(Object.fromEntries(viewQuery)),
    );
    const [stored] = await this.db
      .insert(iamDirectoryView)
      .values({ ownerId: actor.accountId, name, query: viewQuery, columns })
      .onConflictDoUpdate({
        target: [iamDirectoryView.ownerId, iamDirectoryView.name],
        set: { query: viewQuery, columns, updatedAt: new Date() },
      })
      .returning({ id: iamDirectoryView.id });
    return { id: stored!.id, name, query: viewQuery, columns };
  }

  async deleteView(request: FastifyRequest, id: string) {
    const actor = await this.authorization.authorizeWrite(
      request,
      "iam.directory.view",
    );
    if (!uuidPattern.test(id))
      throw new NotFoundException("Saved view not found.");
    await this.db
      .delete(iamDirectoryView)
      .where(
        and(
          eq(iamDirectoryView.id, id),
          eq(iamDirectoryView.ownerId, actor.accountId),
        ),
      );
  }

  private async find(
    actor: EffectiveAccess,
    id: string,
    operation: Parameters<UserManagementService["scope"]>[1],
  ) {
    const [row] = await this.db
      .select({
        ...rowColumns,
        ...targetColumns,
        hiddenFromDirectory: identity.hiddenFromDirectory,
        revision: identity.revision,
        mustChangePassword: identity.mustChangePassword,
        passwordConfigured: sql<boolean>`exists (
          select 1 from ${account} credentials where credentials.user_id = ${identity.userId}
            and credentials.provider_id = 'credential' and credentials.credential_ready
        )`,
      })
      .from(identity)
      .innerJoin(user, eq(identity.userId, user.id))
      .where(
        and(
          eq(identity.userId, id),
          this.scope(actor, "iam.directory.view"),
          this.scope(actor, operation),
        ),
      );
    if (!row) throw new NotFoundException("User not found.");
    return row;
  }

  async detail(request: FastifyRequest, id: string): Promise<UserDetail> {
    const actor = await this.authorization.authorize(
      request,
      "iam.directory.view",
    );
    const row = await this.find(actor, id, "iam.directory.view");
    const visibleCategories = actor.iamCategories("iam.organization.view");
    const permissions = profilePermissions(actor, row.category);
    const [origin] = await this.db
      .select({
        year: identity.originalYear,
        profile: permissions.view
          ? identity.profile
          : sql<IdentityProfile>`'{}'::jsonb`,
        attributes: permissions.view
          ? identity.attributes
          : sql<AttributeValues>`'{}'::jsonb`,
        onboardingDate: user.createdAt,
        affiliation: sql<{
          name: string;
          code: string;
          archived: boolean;
        } | null>`case when
        "iam_organizational_unit".id is not null and "iam_organizational_unit".applicable_categories <@ ARRAY[${sql.join(
          visibleCategories.map((category) => sql`${category}`),
          sql`, `,
        )}]::identity_category[]
        then jsonb_build_object('name', "iam_organizational_unit".name, 'code', "iam_organizational_unit".code, 'archived', "iam_organizational_unit".archived_at is not null) end`,
      })
      .from(identity)
      .innerJoin(user, eq(user.id, identity.userId))
      .leftJoin(
        organizationalUnit,
        eq(identity.originalOrganizationId, organizationalUnit.id),
      )
      .where(eq(identity.userId, id));
    const attributeRows = permissions.view
      ? readableAttributes(
          await attributeDefinitions(this.db),
          actor,
          row.category,
        )
      : [];
    const affiliations = await this.db
      .select({
        id: identityAffiliation.id,
        unitId: organizationalUnit.id,
        name: organizationalUnit.name,
        code: organizationalUnit.code,
        startedAt: identityAffiliation.startedAt,
        endedAt: identityAffiliation.endedAt,
        archived: sql<boolean>`${organizationalUnit.archivedAt} is not null`,
      })
      .from(identityAffiliation)
      .innerJoin(
        organizationalUnit,
        eq(organizationalUnit.id, identityAffiliation.unitId),
      )
      .where(
        and(
          eq(identityAffiliation.accountId, id),
          sql`${organizationalUnit.applicableCategories} <@ ARRAY[${sql.join(
            visibleCategories.map((category) => sql`${category}`),
            sql`,`,
          )}]::identity_category[]`,
        ),
      )
      .orderBy(desc(identityAffiliation.startedAt), identityAffiliation.id)
      .limit(100);
    const relationshipView = actor
      .iamCategories("iam.identity-sensitive.view")
      .filter(
        (category) =>
          profilePermissions(actor, category).sensitive &&
          actor.iamCategories("iam.directory.view").includes(category),
      );
    const relationships =
      permissions.sensitive && relationshipView.length
        ? (
            await this.db.execute<IdentityRelationship>(sql`
      select r.id, target.user_id as "relatedId", target.display_name as "fullName",
        target.institutional_reference as "universityId", target.category, r.kind,
        r.account_id = ${id} as outgoing, to_jsonb(r.starts_at) #>> '{}' as "startsAt",
        to_jsonb(r.expires_at) #>> '{}' as "expiresAt", to_jsonb(r.ended_at) #>> '{}' as "endedAt"
      from ${identityRelationship} r join ${identity} target on target.user_id =
        case when r.account_id = ${id} then r.related_id else r.account_id end
      where (r.account_id = ${id} or r.related_id = ${id})
        and target.category = any(ARRAY[${sql.join(
          relationshipView.map((category) => sql`${category}`),
          sql`,`,
        )}]::identity_category[])
        and (${this.authorization.isDevelopment} or not target.synthetic)
      order by r.starts_at desc, r.id limit 100
    `)
          ).rows
        : [];
    return {
      ...rowWithoutAuthority(row),
      hiddenFromDirectory: row.hiddenFromDirectory,
      relationships,
      canManageRelationships:
        permissions.sensitive &&
        canManageAccount(actor, "iam.account.update", row) &&
        actor
          .iamCategories("iam.identity-relationships.manage")
          .includes(row.category),
      affiliations: affiliations.map((row) => ({
        ...row,
        startedAt: row.startedAt.toISOString(),
        endedAt: row.endedAt?.toISOString() ?? null,
      })),
      canManageAffiliations:
        visibleCategories.length > 0 &&
        canManageAccount(actor, "iam.account.update", row) &&
        actor.iamCategories("iam.affiliation.manage").includes(row.category),
      actions: actions(actor, row).filter(
        (action) => action !== "reset" || row.passwordConfigured,
      ),
      revision: row.revision,
      mustChangePassword: row.mustChangePassword,
      passwordConfigured: row.passwordConfigured,
      ...(permissions.view && origin
        ? {
            profile: visibleIdentityProfile(
              origin.profile,
              row.category,
              permissions.sensitive,
            ),
            onboardingDate: origin.onboardingDate.toISOString(),
            customAttributes: {
              definitions: attributeRows.filter(
                (definition) =>
                  !definition.archived ||
                  Object.hasOwn(origin.attributes, definition.key),
              ),
              values: visibleAttributeValues(attributeRows, origin.attributes),
            },
            canViewSensitiveProfile: permissions.sensitive,
            canEditSensitiveProfile: permissions.editSensitive,
          }
        : {}),
      ...(origin?.year ? { originalYear: origin.year } : {}),
      ...(origin?.affiliation
        ? { originalAffiliation: origin.affiliation }
        : {}),
      canLinkPerson: canAssociatePerson(actor, row),
      canViewAccess: actor
        .iamCategories("iam.user-access.view")
        .includes(row.category),
      canViewActivity: actor
        .iamCategories("iam.history.view")
        .includes(row.category),
    };
  }

  async userAccess(
    request: FastifyRequest,
    id: string,
  ): Promise<UserAccessSummary> {
    const actor = await this.authorization.authorize(
      request,
      "iam.user-access.view",
    );
    const row = await this.find(actor, id, "iam.user-access.view");
    const access = await inspectAccountAccess(
      this.db,
      id,
      this.authorization.isDevelopment,
    );
    return {
      defaultAccess: baseline(row.category),
      active: Boolean(access),
      superuser: access?.superuser ?? false,
      profiles: [
        ...new Set(
          access?.grants
            .map((grant) => grant.profileName)
            .filter((name) => name !== baseline(row.category)),
        ),
      ],
    };
  }

  async history(request: FastifyRequest, id: string): Promise<UserActivity[]> {
    const actor = await this.authorization.authorize(
      request,
      "iam.history.view",
    );
    const history = await this.db
      .select({
        id: iamHistory.id,
        operation: iamHistory.operation,
        occurredAt: iamHistory.occurredAt,
        reasonCode: iamHistory.reasonCode,
      })
      .from(iamHistory)
      .innerJoin(identity, eq(identity.userId, iamHistory.targetAccountId))
      .where(
        and(
          eq(iamHistory.targetAccountId, id),
          this.scope(actor, "iam.directory.view"),
          this.scope(actor, "iam.history.view"),
        ),
      )
      .orderBy(desc(iamHistory.occurredAt), desc(iamHistory.id))
      .limit(15);
    if (!history.length) await this.find(actor, id, "iam.history.view");
    return history.map((entry) => ({
      ...entry,
      occurredAt: entry.occurredAt.toISOString(),
    }));
  }

  async username(
    request: FastifyRequest,
    category: IdentityCategory,
    name?: string,
    requested?: string,
  ) {
    const actor = await this.authorization.authorize(
      request,
      "iam.account.create",
    );
    if (!actor.iamCategories("iam.account.create").includes(category))
      throw new ForbiddenException("Access denied");
    this.limit(actor.accountId, "username");
    const proposed =
      requested === undefined
        ? suggestUsername(name ?? "", category)
        : normalizeUsername(requested);
    if (!usernamePattern.test(proposed))
      throw new BadRequestException(
        "Use 3–32 letters, numbers, periods, underscores or hyphens for the username.",
      );
    const candidates = [
      proposed,
      ...Array.from({ length: 4 }, (_, n) => proposed.slice(0, 29) + (n + 2)),
      ...Array.from(
        { length: 3 },
        () => proposed.slice(0, 25) + "-" + randomInt(100000, 999999),
      ),
    ];
    const existing = await this.db
      .select({ username: user.username })
      .from(user)
      .where(inArray(user.username, candidates));
    const unavailable = new Set(existing.map((row) => row.username));
    return {
      username: proposed,
      available: !unavailable.has(proposed),
      suggestion:
        candidates.find((candidate) => !unavailable.has(candidate)) ?? null,
    };
  }

  async create(
    request: FastifyRequest,
    input: CreateUserInput & {
      wards?: ResolvedWard[];
      additionalUnits?: { id: string; revision: string }[];
      reportingAccount?: { id: string; revision: string };
    },
    bulk?: BulkMutation,
  ) {
    const actor = await this.authorization.authorizeWrite(
      request,
      "iam.account.create",
    );
    if (!actor.iamCategories("iam.account.create").includes(input.category))
      throw new ForbiddenException("Access denied");
    const fullName = cleanName(input.fullName);
    if (input.institutionalReference !== undefined)
      throw new BadRequestException(
        "University IDs are allocated automatically.",
      );
    const username = normalizeUsername(input.username);
    if (!usernamePattern.test(username))
      throw new BadRequestException(
        "Use 3–32 letters, numbers, periods, underscores or hyphens for the username.",
      );
    passwordValue(input.password, input.confirmPassword);
    if (!bulk) this.limit(actor.accountId, "credential");
    const password = await this.hash(input.password);
    return this.authorization.mutate(
      request,
      "iam.account.create",
      async (authority, tx) => {
        authority.assertCategory("iam.account.create", input.category);
        await authority.assertProvisioningBaseline(input.category);
        const accessScope = input.accessProfileId
          ? scopeValue(input.accessScope ?? "")
          : undefined;
        if (input.accessProfileId && !accessScope)
          throw new BadRequestException("Choose a valid access scope.");
        const accessProfile =
          input.accessProfileId && accessScope
            ? await authority.assertProvisioningAssignment(
                input.category,
                input.accessProfileId,
                accessScope,
              )
            : undefined;
        const profile = input.profile
          ? identityProfilePatch(input.profile, authority.actor, input.category)
          : {};
        const storedProfile = Object.fromEntries(
          Object.entries(profile).filter(
            (entry): entry is [string, string] => entry[1] !== null,
          ),
        );
        const attributePatch = await identityAttributePatch(
          tx,
          input.attributes,
          authority.actor,
          input.category,
          true,
        );
        const attributes = Object.fromEntries(
          Object.entries(attributePatch).filter(
            (entry): entry is [string, AttributeValue] => entry[1] !== null,
          ),
        );
        const generated = await allocateUniversityId(tx, {
          category: input.category,
          year: input.originalYear,
          organizationId: input.organizationId,
          visibleOrganizationCategories: authority.actor.iamCategories(
            "iam.organization.view",
          ),
        });
        const reference = generated.universityId;
        const personId = input.linkAccountId
          ? await authority.assertPersonLink(input.linkAccountId)
          : (
              await tx.insert(person).values({}).returning({ id: person.id })
            )[0]!.id;
        if (bulk && input.category === "parent" && input.linkAccountId) {
          const linked = await authority.target(input.linkAccountId);
          const [parent] = await tx
            .select({ id: identity.id })
            .from(identity)
            .where(
              and(
                eq(identity.personId, personId),
                eq(identity.category, "parent"),
              ),
            )
            .limit(1);
          if (
            linked.category !== "staff" ||
            linked.state !== "active" ||
            parent
          )
            throw new ConflictException(
              "The linked person already has a Parent account or is no longer eligible.",
            );
        }
        const id = randomUUID();
        const users = await tx
          .insert(user)
          .values({
            id,
            name: fullName,
            username,
            displayUsername: username,
            email: id + "@identity.invalid",
          })
          .onConflictDoNothing({ target: user.username })
          .returning({ id: user.id });
        if (!users.length)
          throw new ConflictException({
            field: "username",
            message: "That username is already in use. Choose another.",
          });
        const identities = await tx
          .insert(identity)
          .values({
            id: randomUUID(),
            userId: id,
            personId,
            institutionalReference: reference,
            originalOrganizationId: input.organizationId,
            originalYear: input.originalYear,
            universityIdRuleRevision: generated.ruleRevision,
            displayName: fullName,
            profile: storedProfile,
            attributes,
            category: input.category,
            state: "active",
            revision: randomUUID(),
            mustChangePassword: true,
          })
          .onConflictDoNothing({ target: identity.institutionalReference })
          .returning({ id: identity.id });
        if (!identities.length)
          throw new ConflictException({
            field: "institutionalReference",
            message: "That institutional ID is already in use.",
          });
        if (bulk && input.category === "parent")
          await insertParentWards(tx, authority, id, input.wards);
        if (bulk && input.additionalUnits?.length) {
          authority.assertCategory("iam.affiliation.manage", input.category);
          const expected = new Map(
            input.additionalUnits.map(({ id, revision }) => [id, revision]),
          );
          const visible = authority.actor.iamCategories(
            "iam.organization.view",
          );
          const units = await tx
            .select()
            .from(organizationalUnit)
            .where(inArray(organizationalUnit.id, [...expected.keys()]))
            .for("share");
          if (
            units.length !== expected.size ||
            units.some(
              (unit) =>
                unit.archivedAt ||
                unit.revision !== expected.get(unit.id) ||
                !unit.applicableCategories.includes(input.category) ||
                !unit.applicableCategories.every((category) =>
                  visible.includes(category),
                ),
            )
          )
            throw new ConflictException("A reviewed affiliation has changed.");
          await tx
            .insert(identityAffiliation)
            .values(units.map((unit) => ({ accountId: id, unitId: unit.id })));
        }
        if (bulk && input.reportingAccount) {
          const manager = await authority.target(input.reportingAccount.id);
          authority.assertCategory(
            "iam.identity-relationships.manage",
            input.category,
          );
          authority.assertCategory(
            "iam.identity-sensitive.edit",
            input.category,
          );
          authority.assertCategory(
            "iam.identity-relationships.manage",
            manager.category,
          );
          authority.assertCategory(
            "iam.identity-sensitive.view",
            manager.category,
          );
          authority.assertCategory("iam.directory.view", manager.category);
          if (
            !["staff", "faculty", "executive"].includes(input.category) ||
            !["staff", "faculty", "executive"].includes(manager.category) ||
            manager.state !== "active" ||
            manager.revision !== input.reportingAccount.revision ||
            (manager.privileged && !authority.actor.superuser)
          )
            throw new ConflictException(
              "The reviewed reporting account has changed.",
            );
          await tx.insert(identityRelationship).values({
            accountId: id,
            relatedId: manager.accountId,
            kind: "reports_to",
            startsAt: new Date(),
          });
        }
        await tx.insert(account).values({
          id: randomUUID(),
          userId: id,
          providerId: "credential",
          accountId: id,
          password,
        });
        if (accessProfile && accessScope) {
          const assignmentId = await this.assignments.insertGrant(
            tx,
            authority,
            {
              userId: id,
              profileId: accessProfile.id,
              scope: accessScope,
              startsAt: input.accessStartsAt,
              expiresAt: input.accessExpiresAt,
            },
          );
          await tx.insert(iamHistory).values({
            actorId: authority.actor.accountId,
            targetAccountId: id,
            targetProfileId: accessProfile.id,
            operation: "iam.assignment.grant",
            outcome: "succeeded",
            context: JSON.stringify({
              access: {
                action: "Access assigned at onboarding",
                reference: assignmentId,
                scope: accessScope,
              },
            }),
          });
        }
        return {
          result: { accountId: id },
          history: {
            targetAccountId: id,
            changes: {
              linkedToExistingPerson: Boolean(input.linkAccountId),
              currentState: "active",
              ...(Object.keys(storedProfile).length
                ? { profileFieldsRecorded: true }
                : {}),
            },
          },
        };
      },
      "administrative",
      bulk,
    );
  }

  async update(
    request: FastifyRequest,
    id: string,
    input: {
      fullName: string;
      revision: string;
      profile?: IdentityProfile;
      attributes?: AttributePatch;
      affiliationUnitId?: string;
      removeAssignmentId?: string;
      temporaryPassword?: string;
      lifecycle?: { action: LifecycleAction; reasonCode: Reason };
      wards?: ResolvedWard[];
      access?: {
        profileId: string;
        scope: import("@great/shared").ResourceScope;
        startsAt?: string;
        expiresAt?: string;
      };
    },
    bulk?: BulkMutation,
  ) {
    if (
      input.lifecycle &&
      (!bulk ||
        input.access ||
        input.removeAssignmentId ||
        input.temporaryPassword !== undefined)
    )
      throw new BadRequestException(
        "Separate the lifecycle change from access and credential changes.",
      );
    const fullName = cleanName(input.fullName);
    let credentialHash: string | undefined;
    if (input.temporaryPassword !== undefined) {
      if (!bulk)
        throw new ForbiddenException("Use the password reset workflow.");
      const operator = await this.authorization.authorizeWrite(
        request,
        "iam.account.reset-password",
      );
      const preview = await this.find(
        operator,
        id,
        "iam.account.reset-password",
      );
      if (!canManageAccount(operator, operations.reset, preview))
        throw new ForbiddenException("Access denied");
      checkRevision(preview.revision, input.revision);
      passwordValue(input.temporaryPassword, input.temporaryPassword);
      credentialHash = await this.hash(input.temporaryPassword);
    }
    return this.authorization.mutate(
      request,
      "iam.account.update",
      async (authority, tx) => {
        const target = await authority.assertAccountOperation(
          "iam.account.update",
          id,
        );
        checkRevision(target.revision, input.revision);
        const attributePatch = input.attributes
          ? await identityAttributePatch(
              tx,
              input.attributes,
              authority.actor,
              target.category,
              false,
            )
          : undefined;
        const patch = input.profile
          ? identityProfilePatch(
              input.profile,
              authority.actor,
              target.category,
            )
          : undefined;
        if (input.affiliationUnitId) {
          authority.assertCategory("iam.affiliation.manage", target.category);
          const [unit] = await tx
            .select()
            .from(organizationalUnit)
            .where(eq(organizationalUnit.id, input.affiliationUnitId))
            .for("share");
          const visible = authority.actor.iamCategories(
            "iam.organization.view",
          );
          if (
            !unit ||
            unit.archivedAt ||
            !unit.applicableCategories.includes(target.category) ||
            !unit.applicableCategories.every((category) =>
              visible.includes(category),
            )
          )
            throw new ForbiddenException("The affiliation is unavailable.");
          await tx
            .insert(identityAffiliation)
            .values({ accountId: id, unitId: unit.id })
            .onConflictDoNothing();
        }
        if (credentialHash) {
          await authority.assertAccountOperation(
            "iam.account.reset-password",
            id,
          );
          if (
            !(await replacePasswordInTransaction(
              tx,
              { userId: id, revision: target.revision },
              credentialHash,
              true,
            ))
          )
            throw new ConflictException(
              "Password could not be reset for this account.",
            );
          await tx.insert(iamHistory).values({
            actorId: authority.actor.accountId,
            targetAccountId: id,
            operation: "iam.account.reset-password",
            outcome: "succeeded",
            context: JSON.stringify({ combined: true }),
          });
        }
        if (input.removeAssignmentId) {
          const removed = await this.assignments.revokeInTransaction(
            tx,
            authority,
            input.removeAssignmentId,
            false,
            id,
          );
          await tx.insert(iamHistory).values({
            actorId: authority.actor.accountId,
            targetAccountId: id,
            targetProfileId: removed.profileId,
            operation: "iam.assignment.revoke",
            outcome: "succeeded",
            context: JSON.stringify({
              access: {
                action: "Access removed in combined update",
                reference: removed.id,
              },
            }),
          });
        }
        if (input.access) {
          const profile = await authority.loadProfile(input.access.profileId);
          if (!profile || profile.policy === "protected")
            throw new ForbiddenException(
              "Use a dedicated access operation for protected profiles.",
            );
          const assignmentId = await this.assignments.insertGrant(
            tx,
            authority,
            { ...input.access, userId: id },
          );
          await tx.insert(iamHistory).values({
            actorId: authority.actor.accountId,
            targetAccountId: id,
            targetProfileId: profile.id,
            operation: "iam.assignment.grant",
            outcome: "succeeded",
            context: JSON.stringify({
              access: {
                action: "Access assigned in combined update",
                reference: assignmentId,
                scope: input.access.scope,
              },
            }),
          });
        }
        if (input.wards?.length) {
          if (
            !bulk ||
            target.category !== "parent" ||
            target.state !== "active"
          )
            throw new ForbiddenException(
              "An eligible active Parent account is required.",
            );
          await insertParentWards(tx, authority, id, input.wards, true);
        }
        if (input.lifecycle) {
          const operation = operations[input.lifecycle.action];
          await authority.assertAccountOperation(operation, id);
          const state = await this.applyLifecycle(
            tx,
            id,
            target.state,
            input.lifecycle.action,
          );
          await tx.insert(iamHistory).values({
            actorId: authority.actor.accountId,
            targetAccountId: id,
            operation,
            outcome: "succeeded",
            reasonCode: input.lifecycle.reasonCode,
            context: JSON.stringify({
              combined: true,
              previousState: target.state,
              currentState: state,
            }),
          });
        }
        await tx
          .update(identity)
          .set({
            displayName: fullName,
            revision: randomUUID(),
            ...(attributePatch
              ? {
                  attributes: sql`jsonb_strip_nulls(${identity.attributes} || ${JSON.stringify(attributePatch)}::jsonb)`,
                }
              : {}),
            ...(patch
              ? {
                  profile: sql`jsonb_strip_nulls(${identity.profile} || ${JSON.stringify(patch)}::jsonb)`,
                }
              : {}),
          })
          .where(eq(identity.userId, id));
        await tx
          .update(user)
          .set({ name: fullName, updatedAt: new Date() })
          .where(eq(user.id, id));
        return {
          result: undefined,
          history: {
            targetAccountId: id,
            changes: {
              fields: [
                "fullName",
                ...(input.profile ? ["identityProfile" as const] : []),
                ...(input.wards?.length
                  ? ["identityRelationship" as const]
                  : []),
                ...(input.attributes ? ["customAttributes" as const] : []),
                ...(input.affiliationUnitId
                  ? ["organizationalAffiliation" as const]
                  : []),
              ],
            },
          },
        };
      },
      "administrative",
      bulk,
    );
  }

  async changeRelationship(
    request: FastifyRequest,
    id: string,
    input: {
      revision: string;
      action: "add" | "end";
      relationshipId?: string;
      relatedId?: string;
      kind?: IdentityRelationshipKind;
      startsAt?: string;
      expiresAt?: string;
    },
  ) {
    return this.authorization.mutate(
      request,
      "iam.account.update",
      async (authority, tx) => {
        const account = await authority.assertAccountOperation(
          "iam.account.update",
          id,
        );
        authority.assertCategory(
          "iam.identity-relationships.manage",
          account.category,
        );
        authority.assertCategory(
          "iam.identity-sensitive.edit",
          account.category,
        );
        checkRevision(account.revision, input.revision);
        const [existing] =
          input.action === "end" && input.relationshipId
            ? await tx
                .select()
                .from(identityRelationship)
                .where(
                  and(
                    eq(identityRelationship.id, input.relationshipId),
                    eq(identityRelationship.accountId, id),
                  ),
                )
                .for("update")
            : [];
        const relatedId =
          input.action === "end" ? existing?.relatedId : input.relatedId;
        if (!relatedId || relatedId === id)
          throw new BadRequestException("Choose an eligible related account.");
        const related = await authority.target(relatedId);
        authority.assertCategory("iam.directory.view", related.category);
        authority.assertCategory(
          "iam.identity-relationships.manage",
          related.category,
        );
        authority.assertCategory(
          "iam.identity-sensitive.view",
          related.category,
        );
        if (related.privileged && !authority.actor.superuser)
          throw new ForbiddenException("Access denied");
        if (input.action === "end") {
          if (!existing || existing.endedAt)
            throw new ConflictException("The relationship is already ended.");
          await tx
            .update(identityRelationship)
            .set({ endedAt: new Date() })
            .where(eq(identityRelationship.id, existing.id));
        } else {
          const kind = input.kind;
          const professional = (category: IdentityCategory) =>
            ["staff", "faculty", "executive"].includes(category);
          if (
            !kind ||
            account.state !== "active" ||
            related.state !== "active" ||
            (kind === "reports_to"
              ? !professional(account.category) ||
                !professional(related.category)
              : account.category !== "parent" || related.category !== "student")
          )
            throw new BadRequestException(
              "These accounts are ineligible for this relationship.",
            );
          const startsAt = input.startsAt
            ? new Date(input.startsAt)
            : new Date();
          const expiresAt = input.expiresAt ? new Date(input.expiresAt) : null;
          if (
            !Number.isFinite(startsAt.valueOf()) ||
            (expiresAt &&
              (!Number.isFinite(expiresAt.valueOf()) ||
                expiresAt <= startsAt ||
                expiresAt <= new Date()))
          )
            throw new BadRequestException("Enter a valid relationship period.");
          const {
            rows: [dependency],
          } = await tx.execute<{ conflict: boolean }>(sql`
          with recursive chain(account_id) as (
            select ${relatedId}::text
            union
            select r.related_id from ${identityRelationship} r join chain on r.account_id = chain.account_id
              where ${kind} = 'reports_to' and r.kind = 'reports_to' and r.ended_at is null
                and (r.expires_at is null or r.expires_at > statement_timestamp())
          )
          select (exists (select 1 from chain where account_id = ${id}) or exists (
            select 1 from ${identityRelationship} r where r.account_id = ${id} and r.ended_at is null
              and (case when ${kind} = 'reports_to' then r.kind = 'reports_to'
                else r.kind in ('parent','guardian') and r.related_id = ${relatedId} end)
              and tstzrange(r.starts_at, r.expires_at, '[)') && tstzrange(${startsAt.toISOString()}::timestamptz, ${expiresAt?.toISOString() ?? null}::timestamptz, '[)')
          )) as conflict
        `);
          if (dependency?.conflict)
            throw new ConflictException(
              "The relationship overlaps an existing record or creates a reporting cycle.",
            );
          await tx
            .insert(identityRelationship)
            .values({ accountId: id, relatedId, kind, startsAt, expiresAt });
        }
        await tx
          .update(identity)
          .set({ revision: randomUUID() })
          .where(inArray(identity.userId, [id, relatedId]));
        return {
          result: undefined,
          history: {
            targetAccountId: id,
            changes: { fields: ["identityRelationship"] },
          },
        };
      },
      "administrative",
    );
  }

  async changeAffiliation(
    request: FastifyRequest,
    id: string,
    input: { unitId: string; action: "add" | "end"; revision: string },
  ) {
    return this.authorization.mutate(
      request,
      "iam.account.update",
      async (authority, tx) => {
        const target = await authority.assertAccountOperation(
          "iam.account.update",
          id,
        );
        authority.assertCategory("iam.affiliation.manage", target.category);
        checkRevision(target.revision, input.revision);
        const [unit] = await tx
          .select()
          .from(organizationalUnit)
          .where(eq(organizationalUnit.id, input.unitId))
          .for("share");
        const scope = authority.actor.iamCategories("iam.organization.view");
        if (
          !unit ||
          !unit.applicableCategories.every((category) =>
            scope.includes(category),
          )
        )
          throw new NotFoundException("Organizational unit not found.");
        if (input.action === "add") {
          if (
            unit.archivedAt ||
            !unit.applicableCategories.includes(target.category)
          )
            throw new BadRequestException(
              "Choose an active unit applicable to this category.",
            );
          const added = await tx
            .insert(identityAffiliation)
            .values({ accountId: id, unitId: unit.id })
            .onConflictDoNothing()
            .returning({ id: identityAffiliation.id });
          if (!added.length)
            throw new ConflictException("This affiliation is already active.");
        } else {
          const ended = await tx
            .update(identityAffiliation)
            .set({ endedAt: new Date() })
            .where(
              and(
                eq(identityAffiliation.accountId, id),
                eq(identityAffiliation.unitId, unit.id),
                sql`${identityAffiliation.endedAt} is null`,
              ),
            )
            .returning({ id: identityAffiliation.id });
          if (!ended.length)
            throw new ConflictException("No active affiliation to end.");
        }
        await tx
          .update(identity)
          .set({ revision: randomUUID() })
          .where(eq(identity.userId, id));
        return {
          result: undefined,
          history: {
            targetAccountId: id,
            changes: { fields: ["organizationalAffiliation"] },
          },
        };
      },
      "administrative",
    );
  }

  async reset(
    request: FastifyRequest,
    id: string,
    input: ResetUserPasswordInput,
    bulk?: BulkMutation,
  ) {
    const actor = await this.authorization.authorizeWrite(
      request,
      "iam.account.reset-password",
    );
    const preview = await this.find(actor, id, "iam.account.reset-password");
    if (!canManageAccount(actor, operations.reset, preview))
      throw new ForbiddenException("Access denied");
    checkRevision(preview.revision, input.revision);
    passwordValue(input.password, input.confirmPassword);
    if (!bulk) this.limit(actor.accountId, "credential");
    const hash = await this.hash(input.password);
    return this.authorization.mutate(
      request,
      "iam.account.reset-password",
      async (authority, tx) => {
        const target = await authority.assertAccountOperation(
          "iam.account.reset-password",
          id,
        );
        checkRevision(target.revision, input.revision);
        if (
          !(await replacePasswordInTransaction(
            tx,
            { userId: id, revision: target.revision },
            hash,
            true,
          ))
        )
          throw new ConflictException(
            "Password could not be reset for this account.",
          );
        return { result: undefined, history: { targetAccountId: id } };
      },
      "administrative",
      bulk,
    );
  }

  async setDirectoryVisibility(
    request: FastifyRequest,
    id: string,
    input: { revision: string; hidden: boolean },
  ) {
    await this.authorization.mutate(
      request,
      "iam.account.update",
      async (authority, tx) => {
        const target = await authority.assertAccountOperation(
          "iam.account.update",
          id,
        );
        checkRevision(target.revision, input.revision);
        await tx
          .update(identity)
          .set({
            hiddenFromDirectory: input.hidden,
            revision: randomUUID(),
          })
          .where(eq(identity.userId, id));
        return {
          result: undefined,
          history: {
            targetAccountId: id,
            changes: {
              access: {
                action: input.hidden
                  ? "Hidden from directory"
                  : "Shown in directory",
              },
            },
          },
        };
      },
    );
  }

  private async applyLifecycle(
    tx: DatabaseTransaction,
    id: string,
    current: AccountStatus,
    action: LifecycleAction,
  ) {
    const state = transition(current, action);
    if (!state)
      throw new ConflictException(
        "This account status does not support that action.",
      );
    if (!(await changeAccountLifecycleInTransaction(tx, id, state)))
      throw new ConflictException("The account could not be updated.");
    if (state === "deactivated")
      await tx
        .update(accessAssignment)
        .set({ revokedAt: new Date() })
        .where(
          and(
            eq(accessAssignment.accountId, id),
            sql`${accessAssignment.revokedAt} is null`,
          ),
        );
    return state;
  }

  async lifecycle(
    request: FastifyRequest,
    id: string,
    input: { action: LifecycleAction; revision: string; reasonCode: Reason },
    bulk?: BulkMutation,
  ) {
    const operation = operations[input.action];
    return this.authorization.mutate(
      request,
      operation,
      async (authority, tx) => {
        const target = await authority.assertAccountOperation(operation, id);
        checkRevision(target.revision, input.revision);
        const state = await this.applyLifecycle(
          tx,
          id,
          target.state,
          input.action,
        );
        return {
          result: undefined,
          history: {
            targetAccountId: id,
            reasonCode: input.reasonCode,
            changes: { previousState: target.state, currentState: state },
          },
        };
      },
      "administrative",
      bulk,
    );
  }
}

export function suggestUsername(fullName: string, category: IdentityCategory) {
  const base = fullName
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .split(/[^a-z0-9]+/u)
    .filter(Boolean)
    .join(".")
    .slice(0, 24)
    .replace(/\.$/u, "");
  return base.length >= 3 ? base : category;
}
