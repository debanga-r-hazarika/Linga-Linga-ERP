import {
  ForbiddenException,
  UnauthorizedException,
  ConflictException,
} from "@nestjs/common";
import { and, eq, sql, type SQL } from "drizzle-orm";
import {
  accessAssignment,
  accessProfile,
  defaultAccess,
  iamHistory,
  identity,
  profileEntitlement,
  protectedAuthority,
  responsibility,
  session,
  type createDatabase,
  type DatabaseTransaction,
} from "@great/database";
import type {
  IdentityCategory,
  ProfileDefinition,
  ResourceScope,
} from "@great/shared";
import type { FastifyRequest } from "fastify";
import type { registerAuthentication } from "../auth/routes.js";
import {
  baselineId,
  supportsDefaultAccess,
  type BuiltinEntitlement,
  validateProfile,
} from "./catalogue.js";
import {
  builtinAuthorization,
  maxAssignments,
  maxEntitlements,
  parseScope,
  resolveAccess,
  scopeCovers,
  scopeResolver,
  scopeSupports,
  type AuthorizationRegistry,
  type EffectiveAccess,
} from "./access.js";

type Database = ReturnType<typeof createDatabase>["db"];
type Transaction = DatabaseTransaction;
type Authenticate = ReturnType<typeof registerAuthentication>["authenticate"];

export type AccountMutation = Extract<
  BuiltinEntitlement,
  | "iam.account.update"
  | "iam.account.reset-password"
  | "iam.account.suspend"
  | "iam.account.reactivate"
  | "iam.account.deactivate"
>;
export type IamMutation =
  | AccountMutation
  | Extract<
      BuiltinEntitlement,
      | "iam.university-id.manage"
      | "iam.organization.manage"
      | "iam.identity-attributes.manage"
      | "iam.account.create"
      | "iam.profile.manage"
      | "iam.assignment.grant"
      | "iam.assignment.revoke"
      | "iam.default.configure"
      | "iam.assistant.manage"
      | "iam.delegation.manage"
      | "iam.bulk.onboard"
      | "iam.bulk.manage"
      | "iam.export.run"
    >;
export type BulkMutation = {
  verify(authority: AdministrativeAuthority, tx: Transaction): Promise<void>;
  complete(
    tx: Transaction,
    result: unknown,
    history: HistoryTarget,
  ): Promise<void>;
};
type HistoryTarget = {
  targetAccountId?: string;
  targetProfileId?: string;
  reasonCode?:
    "operator_request" | "institutional_change" | "access_review" | "recovery";
  affectedAccounts?: number;
  changes?: {
    fields?: readonly (
      | "fullName"
      | "identityProfile"
      | "organizationalAffiliation"
      | "customAttributes"
      | "identityRelationship"
    )[];
    previousState?: "active" | "suspended" | "deactivated";
    currentState?: "active" | "suspended" | "deactivated";
    linkedToExistingPerson?: boolean;
    profileFieldsRecorded?: boolean;
    access?: {
      action: string;
      reference?: string;
      scope?: ResourceScope;
      added?: readonly string[];
      removed?: readonly string[];
      categories?: readonly IdentityCategory[];
      analystAssignable?: boolean;
    };
  };
};

export function protectedAccountColumns(accountId: SQL) {
  return {
    protected: sql<boolean>`exists (select 1 from ${protectedAuthority} h where h.account_id = ${accountId})`,
    privileged: sql<boolean>`exists (
      select 1 from ${accessAssignment} a join ${accessProfile} p on p.id = a.profile_id
      where a.account_id = ${accountId} and a.revoked_at is null
        and (a.expires_at is null or a.expires_at > statement_timestamp())
        and (p.policy = 'protected' or p.id in ('iam.manager', 'iam.analyst'))
    )`,
  };
}

export function canManageAccount(
  actor: EffectiveAccess,
  operation: AccountMutation,
  target: {
    accountId: string;
    category: IdentityCategory;
    protected: boolean;
    privileged: boolean;
  },
) {
  return (
    target.accountId !== actor.accountId &&
    !target.protected &&
    (actor.superuser || !target.privileged) &&
    actor.iamCategories(operation).includes(target.category)
  );
}

export function canAssociatePerson(
  actor: EffectiveAccess,
  source: {
    category: IdentityCategory;
    protected: boolean;
    privileged: boolean;
  },
) {
  return (
    !source.protected &&
    (actor.superuser || !source.privileged) &&
    actor.iamCategories("iam.account.create").includes(source.category)
  );
}

function requireAuthority(condition: unknown): asserts condition {
  if (!condition) throw new ForbiddenException("Access denied");
}

export class AuthorizationService {
  private authenticator?: Authenticate;
  private origins: readonly string[] = [];
  private development = false;

  constructor(
    private readonly db: Database,
    readonly config: AuthorizationRegistry = builtinAuthorization,
  ) {}

  bindAuthentication(
    authenticate: Authenticate,
    settings: { trustedOrigins: readonly string[]; development: boolean },
  ) {
    if (this.authenticator)
      throw new Error("Authentication is already registered");
    this.authenticator = authenticate;
    this.origins = settings.trustedOrigins;
    this.development = settings.development;
  }

  private async principal(request: FastifyRequest) {
    const result = await this.authenticator?.(request);
    if (!result || result.failure?.statusCode === 401)
      throw new UnauthorizedException();
    if (result.failure) throw new ForbiddenException(result.failure.message);
    return {
      accountId: result.current.user.id,
      sessionId: result.current.session.id,
      development: this.development,
    };
  }

  async authorize(request: FastifyRequest, entitlement: string) {
    const access = await this.authenticatedAccess(request);
    requireAuthority(access.has(entitlement));
    return access;
  }

  async authenticatedAccess(request: FastifyRequest) {
    const principal = await this.principal(request);
    const access = await resolveAccess(this.db, principal, this.config);
    requireAuthority(access);
    return access!;
  }

  async review<T>(
    request: FastifyRequest,
    operation: IamMutation,
    read: (authority: AdministrativeAuthority, tx: Transaction) => Promise<T>,
  ) {
    const principal = await this.principal(request);
    return this.db.transaction(
      async (tx) => {
        const actor = await resolveAccess(tx, principal, this.config);
        requireAuthority(actor?.has(operation));
        return read(
          new AdministrativeAuthority(
            tx,
            actor!,
            this.config,
            this.development,
            true,
          ),
          tx,
        );
      },
      { isolationLevel: "repeatable read", accessMode: "read only" },
    );
  }

  async authorizeWrite(
    request: FastifyRequest,
    operation: IamMutation | "iam.directory.view",
  ) {
    requireAuthority(
      request.headers.origin && this.origins.includes(request.headers.origin),
    );
    return this.authorize(request, operation);
  }

  get isDevelopment() {
    return this.development;
  }

  // Future IAM write workflows perform their target checks and data changes in this transaction.
  async mutate<T>(
    request: FastifyRequest,
    operation: IamMutation,
    apply: (
      authority: AdministrativeAuthority,
      tx: Transaction,
    ) => Promise<{ result: T; history: HistoryTarget }>,
    mode: "administrative" | "own-delegation" = "administrative",
    bulk?: BulkMutation,
  ) {
    requireAuthority(
      mode === "administrative" || operation === "iam.delegation.manage",
    );
    requireAuthority(
      request.headers.origin && this.origins.includes(request.headers.origin),
    );
    const principal = await this.principal(request);
    return this.db.transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(16273504)`);
      await tx
        .select({ id: identity.userId })
        .from(identity)
        .where(eq(identity.userId, principal.accountId))
        .for("update");
      await tx
        .select({ id: session.id })
        .from(session)
        .where(
          and(
            eq(session.id, principal.sessionId),
            eq(session.userId, principal.accountId),
          ),
        )
        .for("update");
      const actor = await resolveAccess(tx, principal, this.config);
      requireAuthority(
        actor && (mode === "own-delegation" || actor.has(operation)),
      );
      const authority = new AdministrativeAuthority(
        tx,
        actor!,
        this.config,
        this.development,
      );
      await bulk?.verify(authority, tx);
      const { result, history } = await apply(authority, tx);
      await tx.insert(iamHistory).values({
        actorId: principal.accountId,
        operation,
        outcome: "succeeded",
        targetAccountId: history.targetAccountId,
        targetProfileId: history.targetProfileId,
        reasonCode: history.reasonCode,
        context:
          history.affectedAccounts === undefined &&
          history.changes === undefined
            ? undefined
            : JSON.stringify({
                affectedAccounts: history.affectedAccounts,
                ...history.changes,
              }),
        correlationId: /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(
          request.id,
        )
          ? request.id
          : undefined,
      });
      await bulk?.complete(tx, result, history);
      return result;
    });
  }
}

export class AdministrativeAuthority {
  constructor(
    private readonly tx: Transaction,
    readonly actor: EffectiveAccess,
    private readonly config: AuthorizationRegistry = builtinAuthorization,
    private readonly development = false,
    private readonly readOnly = false,
  ) {}

  assertCategory(operation: BuiltinEntitlement, category: IdentityCategory) {
    requireAuthority(this.actor.iamCategories(operation).includes(category));
  }

  async assertPersonLink(sourceAccountId: string) {
    const [source] = await this.tx
      .select({
        personId: identity.personId,
        category: identity.category,
        ...protectedAccountColumns(sql`${identity.userId}`),
      })
      .from(identity)
      .where(
        and(
          eq(identity.userId, sourceAccountId),
          this.development ? undefined : eq(identity.synthetic, false),
          this.actor.whereIamAccounts(
            "iam.directory.view",
            sql`${identity.category}`,
          ),
        ),
      );
    requireAuthority(source && canAssociatePerson(this.actor, source));
    return source.personId;
  }

  async assertProvisioningBaseline(category: IdentityCategory) {
    const [entry] = await this.tx
      .select()
      .from(defaultAccess)
      .where(eq(defaultAccess.category, category));
    const profile = entry && (await this.loadProfile(entry.baselineProfileId));
    if (
      !entry ||
      !profile ||
      profile.id !== baselineId(category) ||
      !validateProfile(profile, this.config.entitlements)
    )
      throw new ConflictException(
        "Default Access is unavailable for this category. Contact your administrator.",
      );
    return entry.revision;
  }

  async target(accountId: string) {
    const query = this.tx
      .select({
        accountId: identity.userId,
        category: identity.category,
        state: identity.state,
        revision: identity.revision,
        ...protectedAccountColumns(sql`${identity.userId}`),
      })
      .from(identity)
      .where(
        and(
          eq(identity.userId, accountId),
          this.development ? undefined : eq(identity.synthetic, false),
        ),
      );
    const [target] = await (this.readOnly
      ? query
      : query.for("update", { of: identity }));
    requireAuthority(
      target && !target.protected && accountId !== this.actor.accountId,
    );
    return target;
  }

  async assertAccountOperation(
    operation: AccountMutation,
    accountId: string,
    newCategory?: IdentityCategory,
  ) {
    const target = await this.target(accountId);
    requireAuthority(canManageAccount(this.actor, operation, target));
    this.assertCategory("iam.directory.view", target.category);
    requireAuthority(
      newCategory === undefined || newCategory === target.category,
    );
    return target;
  }

  async loadProfile(profileId: string): Promise<ProfileDefinition | undefined> {
    const [profile] = await this.tx
      .select({
        id: accessProfile.id,
        name: accessProfile.name,
        description: accessProfile.description,
        kind: accessProfile.kind,
        policy: accessProfile.policy,
        revision: accessProfile.revision,
        retiredAt: accessProfile.retiredAt,
        eligibleCategories: accessProfile.eligibleCategories,
        entitlementIds: sql<
          string[]
        >`coalesce((select jsonb_agg(entitlement_id) from (
        select entitlement_id from ${profileEntitlement} where profile_id = ${accessProfile.id} limit ${maxEntitlements + 1}
      ) entitlements), '[]'::jsonb)`,
      })
      .from(accessProfile)
      .where(eq(accessProfile.id, profileId));
    return profile;
  }

  private validProfile(
    profile: ProfileDefinition | undefined,
  ): asserts profile is ProfileDefinition {
    requireAuthority(
      profile &&
        profile.entitlementIds.length <= maxEntitlements &&
        validateProfile(profile, this.config.entitlements),
    );
  }

  async verifyScope(profile: ProfileDefinition, scope: ResourceScope) {
    requireAuthority(
      profile.entitlementIds.every((id) =>
        scopeSupports(this.config.entitlements.get(id)!, scope, this.config),
      ),
    );
    if (scope.type === "resource") {
      const modules = new Set(
        profile.entitlementIds.map(
          (id) => this.config.entitlements.get(id)!.module,
        ),
      );
      const checks = [...modules].map((module) =>
        scopeResolver(this.config, module, scope.scopeType)!.exists(
          scope.resourceId,
        ),
      );
      const { rows } = await this.tx.execute<{ valid: boolean }>(
        sql`select (${sql.join(
          checks.map((check) => sql`(${check})`),
          sql` and `,
        )}) as valid`,
      );
      requireAuthority(rows[0]?.valid === true);
    }
  }

  private async checkAssignmentCapacity(accountId: string) {
    const { rows } = await this.tx.execute<{ atCapacity: boolean }>(sql`
      select exists (
        select 1 from ${accessAssignment} where account_id = ${accountId} and revoked_at is null
          and (expires_at is null or expires_at > statement_timestamp())
        offset ${maxAssignments - 1} limit 1
      ) as "atCapacity"
    `);
    if (rows[0]?.atCapacity)
      throw new ConflictException(
        "Account has reached its access assignment limit",
      );
  }

  async assertAssignment(
    accountId: string,
    profileId: string,
    scope: ResourceScope,
  ) {
    const profile = await this.checkAssignment(
      "iam.assignment.grant",
      accountId,
      profileId,
      scope,
    );
    await this.checkAssignmentCapacity(accountId);
    return profile;
  }

  async assertRevocation(assignmentId: string) {
    const query = this.tx
      .select()
      .from(accessAssignment)
      .where(eq(accessAssignment.id, assignmentId));
    const [assignment] = await (this.readOnly ? query : query.for("update"));
    requireAuthority(assignment);
    const target = await this.target(assignment.accountId);
    this.assertCategory("iam.assignment.revoke", target.category);
    this.assertCategory("iam.directory.view", target.category);
    requireAuthority(this.actor.superuser || !target.privileged);
    if (!this.actor.superuser) {
      const profile = await this.loadProfile(assignment.profileId);
      requireAuthority(profile);
      this.assertRevocableScope(profile, parseScope(assignment));
    }
    return assignment;
  }

  assertRevocableScope(
    profile: Pick<ProfileDefinition, "id" | "policy" | "entitlementIds">,
    scope?: ResourceScope,
  ) {
    requireAuthority(
      this.actor.superuser ||
        (scope &&
          profile.policy !== "protected" &&
          profile.id !== "iam.manager" &&
          profile.id !== "iam.analyst" &&
          profile.entitlementIds.length &&
          profile.entitlementIds.every((id) => this.actor.covers(id, scope))),
    );
  }

  async assertAssistantRelationship(
    responsibilityId: string,
    assistantAccountId: string,
    assignmentId: string,
  ) {
    const [holder] = await this.tx
      .select()
      .from(responsibility)
      .where(
        and(
          eq(responsibility.id, responsibilityId),
          sql`${responsibility.endedAt} is null`,
        ),
      );
    const [assignment] = await this.tx
      .select()
      .from(accessAssignment)
      .where(
        and(
          eq(accessAssignment.id, assignmentId),
          eq(accessAssignment.accountId, assistantAccountId),
          sql`${accessAssignment.revokedAt} is null and ${accessAssignment.sourceAssignmentId} is null
        and (${accessAssignment.expiresAt} is null or ${accessAssignment.expiresAt} > statement_timestamp())`,
        ),
      );
    const scope = parseScope(assignment ?? null);
    requireAuthority(
      holder && assignment && scope && holder.accountId !== assistantAccountId,
    );
    const [principalAccount] = await this.tx
      .select({ category: identity.category })
      .from(identity)
      .where(eq(identity.userId, holder.accountId));
    const assistant = await this.target(assistantAccountId);
    requireAuthority(principalAccount);
    this.assertCategory("iam.assistant.manage", principalAccount.category);
    this.assertCategory("iam.assistant.manage", assistant.category);
    await this.checkAssignment(
      "iam.assignment.grant",
      assistantAccountId,
      assignment.profileId,
      scope,
    );
    return assignment;
  }

  private async checkAssignment(
    operation: "iam.assignment.grant" | "iam.assignment.revoke",
    accountId: string,
    profileId: string,
    scope: ResourceScope,
  ) {
    const target = await this.target(accountId);
    this.assertCategory(operation, target.category);
    this.assertCategory("iam.directory.view", target.category);
    requireAuthority(this.actor.superuser || !target.privileged);
    if (operation === "iam.assignment.grant")
      requireAuthority(target.state === "active");
    return this.checkAssignmentProfile(target.category, profileId, scope);
  }

  async assertProvisioningAssignment(
    category: IdentityCategory,
    profileId: string,
    scope: ResourceScope,
  ) {
    this.assertCategory("iam.account.create", category);
    this.assertCategory("iam.assignment.grant", category);
    this.assertCategory("iam.directory.view", category);
    const profile = await this.checkAssignmentProfile(
      category,
      profileId,
      scope,
    );
    requireAuthority(
      profile.policy !== "protected" &&
        !["iam.manager", "iam.analyst"].includes(profile.id),
    );
    return profile;
  }

  async checkAssignmentProfile(
    category: IdentityCategory,
    profileId: string,
    scope: ResourceScope,
  ) {
    const profile = await this.loadProfile(profileId);
    this.validProfile(profile);
    requireAuthority(
      profile.kind !== "baseline" &&
        profile.eligibleCategories.includes(category),
    );
    requireAuthority(
      this.actor.superuser ||
        (profile.policy !== "protected" &&
          profile.id !== "iam.manager" &&
          profile.id !== "iam.analyst" &&
          (profile.policy === "analyst" ||
            (profile.policy === "manager" &&
              this.actor
                .iamCategories("iam.profile.manage")
                .includes(category)))),
    );
    await this.verifyScope(profile, scope);
    requireAuthority(
      profile.entitlementIds.every((id) => this.actor.covers(id, scope)),
    );
    return profile;
  }

  async assertDefaultChange(
    category: IdentityCategory,
    profileId: string | null,
    expectedRevision: string,
  ) {
    this.assertCategory("iam.default.configure", category);
    const [current] = await this.tx
      .select()
      .from(defaultAccess)
      .where(eq(defaultAccess.category, category))
      .for("update");
    if (current?.revision !== expectedRevision)
      throw new ConflictException("Default Access changed");
    if (profileId === null) return current;
    const profile = await this.loadProfile(profileId);
    this.validProfile(profile);
    requireAuthority(
      profile.kind === "custom" &&
        profile.policy !== "protected" &&
        profile.eligibleCategories.includes(category),
    );
    requireAuthority(
      profile.entitlementIds.every(
        (id) =>
          supportsDefaultAccess(this.config.entitlements.get(id)) &&
          this.actor.covers(id, { type: "self" }),
      ),
    );
    await this.verifyScope(profile, { type: "self" });
    return current;
  }

  async previewProfileChange(
    proposal: ProfileDefinition,
    expectedRevision: string | null,
  ) {
    const existing = await this.loadProfile(proposal.id);
    if ((existing?.revision ?? null) !== expectedRevision)
      throw new ConflictException("Access profile changed");
    if (existing?.kind === "standard") {
      requireAuthority(this.actor.superuser && proposal.kind === "standard");
      requireAuthority(
        existing.policy === "protected"
          ? proposal.policy === "protected"
          : ["manager", "analyst"].includes(proposal.policy),
      );
    } else {
      requireAuthority(
        proposal.kind === "custom" && (!existing || existing.kind === "custom"),
      );
      requireAuthority(
        ["manager", "analyst"].includes(proposal.policy) &&
          (!existing || existing.policy !== "protected"),
      );
    }
    // Validate the underlying definition even when the requested change retires it.
    this.validProfile({ ...proposal, retiredAt: null });
    const eligible = new Set([
      ...(existing?.eligibleCategories ?? []),
      ...proposal.eligibleCategories,
    ]);
    for (const category of eligible)
      this.assertCategory("iam.profile.manage", category);
    requireAuthority(
      this.actor.superuser ||
        proposal.entitlementIds.every((id) =>
          this.actor.grants.some(
            (grant) => grant.entitlementId === id && !grant.delegated,
          ),
        ),
    );
    const [supplemental] = await this.tx
      .select({ category: defaultAccess.category })
      .from(defaultAccess)
      .where(eq(defaultAccess.supplementalProfileId, proposal.id))
      .limit(1);
    // Stage 02.3 can introduce a joint default/profile edit. Existing defaults keep their validated definition.
    requireAuthority(!supplemental);
    const added = proposal.retiredAt
      ? []
      : proposal.entitlementIds.filter(
          (id) => !existing?.entitlementIds.includes(id),
        );
    const removed =
      existing?.entitlementIds.filter(
        (id) => proposal.retiredAt || !proposal.entitlementIds.includes(id),
      ) ?? [];
    const eligibilityExpanded = Boolean(
      existing &&
      proposal.eligibleCategories.some(
        (category) => !existing.eligibleCategories.includes(category),
      ),
    );
    const expands =
      added.length > 0 ||
      eligibilityExpanded ||
      Boolean(
        existing &&
        !proposal.retiredAt &&
        !validateProfile(existing, this.config.entitlements),
      );
    const {
      rows: [impact],
    } = await this.tx.execute<{
      count: number;
      outside: boolean;
      self: boolean;
      fingerprint: string;
    }>(sql`
      select count(distinct a.account_id)::int as count,
        coalesce(bool_or(not (${this.actor.whereIamAccounts("iam.profile.manage", sql`i.category`)} )
          or (${!this.actor.superuser} and (
            exists (select 1 from ${protectedAuthority} h where h.account_id = a.account_id)
            or (a.account_id <> ${this.actor.accountId} and exists (
              select 1 from ${accessAssignment} privileged join ${accessProfile} privileged_profile on privileged_profile.id=privileged.profile_id
              where privileged.account_id=a.account_id and privileged.revoked_at is null
                and (privileged.expires_at is null or privileged.expires_at>statement_timestamp())
                and (privileged_profile.policy='protected' or privileged_profile.id in ('iam.manager','iam.analyst'))
            ))
          )) or (${!this.development} and i.synthetic)), false) as outside,
        coalesce(bool_or(a.account_id = ${this.actor.accountId}), false) as self,
        md5(coalesce(string_agg(jsonb_build_array(
          a.id, a.account_id, a.profile_id, a.scope_type, a.resource_id, a.target_categories, a.starts_at,
          a.expires_at, a.source_assignment_id, i.category, i.state, i.must_change_password, p.revision,
          src.revoked_at, src.starts_at, src.expires_at, source_profile.revision, source_owner.category,
          source_owner.state, source_owner.must_change_password
        )::text, ',' order by a.id), '')) as fingerprint
      from ${accessAssignment} a join ${identity} i on i.user_id = a.account_id
        join ${accessProfile} p on p.id = a.profile_id
        left join ${accessAssignment} src on src.id=a.source_assignment_id
        left join ${accessProfile} source_profile on source_profile.id=src.profile_id
        left join ${identity} source_owner on source_owner.user_id=src.account_id
      where (a.profile_id = ${proposal.id} or a.source_assignment_id in (
        select source.id from ${accessAssignment} source where source.profile_id = ${proposal.id}
          and source.revoked_at is null and (source.expires_at is null or source.expires_at > statement_timestamp())
      )) and a.revoked_at is null and (a.expires_at is null or a.expires_at > statement_timestamp())
    `);
    requireAuthority(
      impact &&
        !impact.outside &&
        (this.actor.superuser || !impact.self || !expands),
    );
    if (impact.count && !proposal.retiredAt) {
      const { rows: scopes } = await this.tx.execute<
        Parameters<typeof parseScope>[0] & Record<string, unknown>
      >(sql`
        select distinct scope_type as "scopeType", resource_id as "resourceId", to_jsonb(target_categories) as "targetCategories"
        from ${accessAssignment} where profile_id = ${proposal.id} and revoked_at is null
          and (expires_at is null or expires_at > statement_timestamp()) limit ${maxAssignments + 1}
      `);
      requireAuthority(scopes.length <= maxAssignments);
      for (const row of scopes) {
        const scope = parseScope(row);
        requireAuthority(scope);
        const supported = proposal.entitlementIds.filter((id) =>
          scopeSupports(this.config.entitlements.get(id)!, scope, this.config),
        );
        if (supported.length !== proposal.entitlementIds.length) continue;
        requireAuthority(
          proposal.entitlementIds.every((id) => this.actor.covers(id, scope)),
        );
        await this.verifyScope(proposal, scope);
      }
    }
    return {
      revision: existing?.revision ?? null,
      affectedAccounts: impact.count,
      added,
      removed,
      fingerprint: impact.fingerprint,
    };
  }

  async assertDelegation(
    recipientId: string,
    profileId: string,
    sourceAssignmentId: string,
    scope: ResourceScope,
    starts: Date,
    expires: Date,
  ) {
    const recipient = await this.target(recipientId);
    requireAuthority(
      !this.actor.superuser &&
        !recipient.privileged &&
        recipient.state === "active" &&
        scope.type !== "self" &&
        expires.getTime() > starts.getTime() &&
        expires.getTime() > Date.now(),
    );
    const [source] = await this.tx
      .select()
      .from(accessAssignment)
      .where(
        and(
          eq(accessAssignment.id, sourceAssignmentId),
          eq(accessAssignment.accountId, this.actor.accountId),
        ),
      );
    requireAuthority(
      source &&
        !source.sourceAssignmentId &&
        !source.revokedAt &&
        starts >= source.startsAt &&
        (!source.expiresAt || expires <= source.expiresAt),
    );
    const sourceProfile = await this.loadProfile(source.profileId);
    const profile = await this.loadProfile(profileId);
    this.validProfile(sourceProfile);
    this.validProfile(profile);
    requireAuthority(
      sourceProfile.policy !== "protected" &&
        profile.kind === "custom" &&
        profile.policy !== "protected" &&
        profile.eligibleCategories.includes(recipient.category),
    );
    await this.verifyScope(profile, scope);
    requireAuthority(
      profile.entitlementIds.every(
        (id) =>
          this.config.entitlements.get(id)?.delegable &&
          this.actor.grants.some(
            (grant) =>
              grant.assignmentId === sourceAssignmentId &&
              grant.entitlementId === id &&
              !grant.delegated &&
              scopeCovers(grant.scope, scope),
          ),
      ),
    );
    await this.checkAssignmentCapacity(recipientId);
    return source;
  }
}
