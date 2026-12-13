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
  iamHistory,
  person,
  user,
  type createDatabase,
} from "@great/database";
import type {
  AccountStatus,
  CreateUserInput,
  DirectoryUser,
  IdentityCategory,
  ResetUserPasswordInput,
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
} as const satisfies Record<UserAction, AccountMutation>;
const transitions = {
  active: { suspend: "suspended", deactivate: "deactivated" },
  suspended: { reactivate: "active", deactivate: "deactivated" },
  deactivated: { reactivate: "active" },
} as const satisfies Record<
  AccountStatus,
  Partial<Record<LifecycleAction, AccountStatus>>
>;
export type LifecycleAction = Exclude<UserAction, "edit" | "reset">;
type Reason = "operator_request" | "institutional_change" | "access_review";
type DirectoryFilter = {
  search?: string;
  category?: IdentityCategory;
  status?: AccountStatus;
  sort?: UserSort;
  direction?: "asc" | "desc";
  page?: number;
  pageSize?: number;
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
        transition(target.status, action)),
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
export function directoryFilters(filter: DirectoryFilter) {
  const search = filter.search?.trim();
  const prefix = search ? escapeSearch(search) + "%" : undefined;
  return and(
    filter.category ? eq(identity.category, filter.category) : undefined,
    filter.status ? eq(identity.state, filter.status) : undefined,
    prefix
      ? sql`(${identity.displayName} ilike ${"%" + prefix}
        or lower(${identity.institutionalReference}) like ${prefix.toLowerCase()}
        or ${user.username} like ${prefix.toLowerCase()})`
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
    const where = and(
      this.scope(actor, "iam.directory.view"),
      directoryFilters(filter),
    );
    const sort = {
      name: sql`lower(${identity.displayName})`,
      reference: sql`lower(${identity.institutionalReference})`,
      username: sql`${user.username}`,
      category: sql`${identity.category}::text`,
      status: sql`${identity.state}::text`,
    }[filter.sort ?? "name"];
    const direction = filter.direction === "desc" ? sql`desc` : sql`asc`;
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
          ${sort} as sort_key
        from ${identity} inner join ${user} on ${user.id} = ${identity.userId}
        where ${where} order by sort_key ${direction}, ${identity.userId}
        limit ${pageSize} offset ${(page - 1) * pageSize}
      ), decorated as (
        select page_rows.*, ${protectedAccountColumns(sql`page_rows."accountId"`).protected} as protected,
          ${protectedAccountColumns(sql`page_rows."accountId"`).privileged} as privileged
        from page_rows
      )
      select (select count(*)::int from ${identity}
        ${filter.search?.trim() ? sql`inner join ${user} on ${user.id} = ${identity.userId}` : sql``} where ${where}) as count,
        coalesce((select jsonb_agg(decorated order by sort_key ${direction}, "accountId") from decorated), '[]'::jsonb) as items
    `);
    const result = rows[0]!;
    return {
      users: result.items.map((row) => ({
        ...rowWithoutAuthority(row),
        actions: actions(actor, row),
      })),
      count: result.count,
      page,
      pageSize,
      categories: actor.iamCategories("iam.directory.view"),
      createCategories: actor.iamCategories("iam.account.create"),
    };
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
    return {
      ...rowWithoutAuthority(row),
      actions: actions(actor, row).filter(
        (action) => action !== "reset" || row.passwordConfigured,
      ),
      revision: row.revision,
      mustChangePassword: row.mustChangePassword,
      passwordConfigured: row.passwordConfigured,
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
    input: CreateUserInput,
    bulk?: BulkMutation,
  ) {
    const actor = await this.authorization.authorizeWrite(
      request,
      "iam.account.create",
    );
    if (!actor.iamCategories("iam.account.create").includes(input.category))
      throw new ForbiddenException("Access denied");
    const fullName = cleanName(input.fullName);
    const reference = input.institutionalReference.trim();
    const username = normalizeUsername(input.username);
    if (!reference || /\p{C}/u.test(reference))
      throw new BadRequestException("Enter an institutional ID.");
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
        const personId = input.linkAccountId
          ? await authority.assertPersonLink(input.linkAccountId)
          : (
              await tx.insert(person).values({}).returning({ id: person.id })
            )[0]!.id;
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
            displayName: fullName,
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
        await tx.insert(account).values({
          id: randomUUID(),
          userId: id,
          providerId: "credential",
          accountId: id,
          password,
        });
        return {
          result: { accountId: id },
          history: {
            targetAccountId: id,
            changes: {
              linkedToExistingPerson: Boolean(input.linkAccountId),
              currentState: "active",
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
    input: { fullName: string; revision: string },
    bulk?: BulkMutation,
  ) {
    const fullName = cleanName(input.fullName);
    return this.authorization.mutate(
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
          .set({ displayName: fullName, revision: randomUUID() })
          .where(eq(identity.userId, id));
        await tx
          .update(user)
          .set({ name: fullName, updatedAt: new Date() })
          .where(eq(user.id, id));
        return {
          result: undefined,
          history: { targetAccountId: id, changes: { fields: ["fullName"] } },
        };
      },
      "administrative",
      bulk,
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
        const state = transition(target.state, input.action);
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
