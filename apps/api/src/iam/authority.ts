import {
  ForbiddenException,
  UnauthorizedException,
  ConflictException,
} from "@nestjs/common";
import { and, countDistinct, eq, sql } from "drizzle-orm";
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

type AccountMutation = Extract<
  BuiltinEntitlement,
  | "iam.account.update"
  | "iam.account.reset-password"
  | "iam.account.suspend"
  | "iam.account.reactivate"
  | "iam.account.deactivate"
>;
type IamMutation =
  | AccountMutation
  | Extract<
      BuiltinEntitlement,
      | "iam.account.create"
      | "iam.profile.manage"
      | "iam.assignment.grant"
      | "iam.assignment.revoke"
      | "iam.default.configure"
      | "iam.assistant.manage"
      | "iam.delegation.manage"
      | "iam.bulk.onboard"
      | "iam.bulk.manage"
    >;
type HistoryTarget = {
  targetAccountId?: string;
  targetProfileId?: string;
  reasonCode?:
    "operator_request" | "institutional_change" | "access_review" | "recovery";
  affectedAccounts?: number;
};

function requireAuthority(condition: unknown): asserts condition {
  if (!condition) throw new ForbiddenException("Access denied");
}

export class AuthorizationService {
  private authenticator?: Authenticate;
  private origins: readonly string[] = [];
  private development = false;

  constructor(
    private readonly db: Database,
    private readonly config: AuthorizationRegistry = builtinAuthorization,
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
    const principal = await this.principal(request);
    const access = await resolveAccess(this.db, principal, this.config);
    requireAuthority(access?.has(entitlement));
    return access!;
  }

  // Future IAM write workflows perform their target checks and data changes in this transaction.
  async mutate<T>(
    request: FastifyRequest,
    operation: IamMutation,
    apply: (
      authority: AdministrativeAuthority,
      tx: Transaction,
    ) => Promise<{ result: T; history: HistoryTarget }>,
  ) {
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
      requireAuthority(actor?.has(operation));
      const authority = new AdministrativeAuthority(tx, actor!, this.config);
      const { result, history } = await apply(authority, tx);
      await tx.insert(iamHistory).values({
        actorId: principal.accountId,
        operation,
        outcome: "succeeded",
        targetAccountId: history.targetAccountId,
        targetProfileId: history.targetProfileId,
        reasonCode: history.reasonCode,
        context:
          history.affectedAccounts === undefined
            ? undefined
            : JSON.stringify({ affectedAccounts: history.affectedAccounts }),
        correlationId: /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(
          request.id,
        )
          ? request.id
          : undefined,
      });
      return result;
    });
  }
}

export class AdministrativeAuthority {
  constructor(
    private readonly tx: Transaction,
    private readonly actor: EffectiveAccess,
    private readonly config: AuthorizationRegistry = builtinAuthorization,
  ) {}

  assertCategory(operation: BuiltinEntitlement, category: IdentityCategory) {
    requireAuthority(this.actor.iamCategories(operation).includes(category));
  }

  private async target(accountId: string) {
    const [target] = await this.tx
      .select({
        category: identity.category,
        state: identity.state,
        revision: identity.revision,
        protected: sql<boolean>`exists (select 1 from ${protectedAuthority} h where h.account_id = ${identity.userId})`,
        privileged: sql<boolean>`exists (
        select 1 from ${accessAssignment} a join ${accessProfile} p on p.id = a.profile_id
        where a.account_id = ${identity.userId} and a.revoked_at is null
          and (a.expires_at is null or a.expires_at > statement_timestamp()) and p.policy = 'protected'
      )`,
      })
      .from(identity)
      .where(eq(identity.userId, accountId))
      .for("update", { of: identity });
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
    this.assertCategory(operation, target.category);
    requireAuthority(
      newCategory === undefined || newCategory === target.category,
    );
    if (target.privileged)
      this.assertCategory("iam.account.suspend", target.category);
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

  private async verifyScope(profile: ProfileDefinition, scope: ResourceScope) {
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
    const [assignment] = await this.tx
      .select()
      .from(accessAssignment)
      .where(eq(accessAssignment.id, assignmentId))
      .for("update");
    const scope = parseScope(assignment ?? null);
    requireAuthority(assignment && scope);
    await this.checkAssignment(
      "iam.assignment.revoke",
      assignment.accountId,
      assignment.profileId,
      scope,
    );
    return assignment;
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
    if (target.privileged)
      this.assertCategory("iam.account.suspend", target.category);
    const profile = await this.loadProfile(profileId);
    this.validProfile(profile);
    requireAuthority(
      profile.kind !== "baseline" &&
        profile.eligibleCategories.includes(target.category),
    );
    requireAuthority(
      this.actor.superuser ||
        profile.policy === "analyst" ||
        (profile.policy === "manager" &&
          this.actor
            .iamCategories("iam.profile.manage")
            .includes(target.category)),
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
    requireAuthority(
      proposal.kind === "custom" && (!existing || existing.kind === "custom"),
    );
    if (!this.actor.superuser)
      requireAuthority(
        proposal.policy === "manager" &&
          (!existing || existing.policy === "manager"),
      );
    // Validate the underlying definition even when the requested change retires it.
    this.validProfile({ ...proposal, retiredAt: null });
    const eligible = new Set([
      ...(existing?.eligibleCategories ?? []),
      ...proposal.eligibleCategories,
    ]);
    for (const category of eligible)
      this.assertCategory("iam.profile.manage", category);
    requireAuthority(proposal.entitlementIds.every((id) => this.actor.has(id)));
    const [supplemental] = await this.tx
      .select({ category: defaultAccess.category })
      .from(defaultAccess)
      .where(eq(defaultAccess.supplementalProfileId, proposal.id))
      .limit(1);
    // Stage 02.3 can introduce a joint default/profile edit. Existing defaults keep their validated definition.
    requireAuthority(!supplemental);
    const [impact] = await this.tx
      .select({
        count: countDistinct(accessAssignment.accountId),
        outside: sql<boolean>`coalesce(bool_or(not (${this.actor.whereIamAccounts("iam.profile.manage", sql`${identity.category}`)})), false)`,
      })
      .from(accessAssignment)
      .innerJoin(identity, eq(identity.userId, accessAssignment.accountId))
      .where(
        and(
          eq(accessAssignment.profileId, proposal.id),
          sql`${accessAssignment.revokedAt} is null and
        (${accessAssignment.expiresAt} is null or ${accessAssignment.expiresAt} > statement_timestamp())`,
        ),
      );
    const added = proposal.retiredAt
      ? []
      : proposal.entitlementIds.filter(
          (id) => !existing?.entitlementIds.includes(id),
        );
    const removed =
      existing?.entitlementIds.filter(
        (id) => proposal.retiredAt || !proposal.entitlementIds.includes(id),
      ) ?? [];
    requireAuthority(impact && !impact.outside);
    // Effective grants cannot grow through editing a live profile. Assign a reviewed revision instead.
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
    requireAuthority(this.actor.superuser || !impact.count || !expands);
    return {
      revision: existing?.revision ?? null,
      affectedAccounts: impact.count,
      added,
      removed,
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
    this.assertCategory("iam.delegation.manage", recipient.category);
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
