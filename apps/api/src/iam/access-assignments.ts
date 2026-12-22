import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from "@nestjs/common";
import { randomUUID } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import {
  accessAssignment,
  accessProfile,
  assistantRelationship,
  defaultAccess,
  iamHistory,
  identity,
  profileEntitlement,
  responsibility,
  user,
  type createDatabase,
  type DatabaseTransaction,
} from "@great/database";
import type {
  DomainScopeType,
  IdentityCategory,
  ProfileDefinition,
  ResourceScope,
} from "@great/shared";
import type { FastifyRequest } from "fastify";
import { normalizeUsername, usernamePattern } from "../auth/routes.js";
import {
  AuthorizationService,
  protectedAccountColumns,
  type AdministrativeAuthority,
  type BulkMutation,
} from "./authority.js";
import {
  type EffectiveAccess,
  inspectAccountAccess,
  parseScope,
  scopeCovers,
  scopeResolver,
  scopeSupports,
} from "./access.js";
import { deny, searchLiteral } from "./access-profiles.js";
import { writeWorkbookReport } from "./bulk-workbook.js";
import { categories, validateProfile } from "./catalogue.js";

type DB = ReturnType<typeof createDatabase>["db"];
export type AssignmentInput = {
  userId: string;
  profileId: string;
  scope: ResourceScope;
  startsAt?: string;
  expiresAt?: string;
  confirmed?: boolean;
};
export type DelegationInput = {
  username: string;
  sourceId: string;
  profileId: string;
  startsAt?: string;
  expiresAt: string;
  reasonCode?: "operator_request" | "institutional_change" | "access_review";
};
const professional: IdentityCategory[] = ["staff", "faculty", "executive"];
const isUltra = (profileId: string) =>
  profileId === "iam.manager" || profileId === "iam.analyst";
export const uuid = (id: string) => {
  if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id))
    throw new NotFoundException("Access record not found.");
  return id;
};
const active = sql`a.revoked_at is null and (a.expires_at is null or a.expires_at > statement_timestamp())`;

export function windowFor(startsAt?: string, expiresAt?: string) {
  const now = Date.now();
  const starts = startsAt ? new Date(startsAt) : new Date(now);
  const expires = expiresAt ? new Date(expiresAt) : null;
  if (
    !Number.isFinite(starts.getTime()) ||
    starts.getTime() < now - 60_000 ||
    (expires &&
      (!Number.isFinite(expires.getTime()) ||
        expires <= starts ||
        expires.getTime() <= now))
  )
    throw new BadRequestException(
      "Use a current or future start and an end after the start.",
    );
  return { starts, expires };
}

function storedScope(scope: ResourceScope) {
  const raw = {
    scopeType: scope.type === "resource" ? scope.scopeType : scope.type,
    resourceId: scope.type === "resource" ? scope.resourceId : null,
    targetCategories:
      scope.type === "institution" && scope.targetCategories
        ? [...scope.targetCategories].sort()
        : null,
  };
  if (!parseScope(raw))
    throw new BadRequestException("Choose a supported access scope.");
  return raw;
}

function status(
  row: { revokedAt: Date | null; startsAt: Date; expiresAt: Date | null },
  effective: boolean,
) {
  const now = Date.now();
  if (row.revokedAt) return "Revoked";
  if (row.expiresAt && new Date(row.expiresAt).getTime() <= now)
    return "Expired";
  if (new Date(row.startsAt).getTime() > now) return "Upcoming";
  return effective ? "Active" : "Inactive";
}

export class AccessAssignmentsService {
  constructor(
    private readonly db: DB,
    private readonly auth: AuthorizationService,
  ) {}

  private accountScope(
    actor: EffectiveAccess,
    column = sql`${identity.category}`,
  ) {
    return sql`(${actor.whereIamAccounts("iam.directory.view", column)} and (
      ${actor.whereIamAccounts("iam.user-access.view", column)} or ${actor.whereIamAccounts("iam.assignment.grant", column)} or
      ${actor.whereIamAccounts("iam.assignment.revoke", column)} or ${actor.whereIamAccounts("iam.assistant.manage", column)}
    ))`;
  }

  async account(request: FastifyRequest, id: string) {
    const actor = await this.auth.authenticatedAccess(request);
    const [account] = await this.db
      .select({
        accountId: identity.userId,
        name: identity.displayName,
        reference: identity.institutionalReference,
        category: identity.category,
        state: identity.state,
        ...protectedAccountColumns(sql`${identity.userId}`),
      })
      .from(identity)
      .where(
        and(
          eq(identity.userId, id),
          this.accountScope(actor),
          this.auth.isDevelopment ? undefined : eq(identity.synthetic, false),
        ),
      );
    if (!account) throw new NotFoundException("User not found.");
    const [defaults, assignments, effective, roles, assistants, recent] =
      await Promise.all([
        this.db
          .select({ name: accessProfile.name })
          .from(defaultAccess)
          .innerJoin(
            accessProfile,
            eq(defaultAccess.baselineProfileId, accessProfile.id),
          )
          .where(eq(defaultAccess.category, account.category)),
        this.db
          .select({
            id: accessAssignment.id,
            profileId: accessAssignment.profileId,
            name: accessProfile.name,
            scopeType: accessAssignment.scopeType,
            resourceId: accessAssignment.resourceId,
            targetCategories: accessAssignment.targetCategories,
            startsAt: accessAssignment.startsAt,
            expiresAt: accessAssignment.expiresAt,
            revokedAt: accessAssignment.revokedAt,
            source: accessAssignment.sourceAssignmentId,
            grantedBy: accessAssignment.grantedBy,
            assistant: sql<boolean>`exists (select 1 from ${assistantRelationship} r where r.assignment_id=${accessAssignment.id})`,
            assistantBound: sql<boolean>`exists (select 1 from ${assistantRelationship} r where r.assignment_id=${accessAssignment.id} and r.ended_at is null)`,
          })
          .from(accessAssignment)
          .innerJoin(
            accessProfile,
            eq(accessAssignment.profileId, accessProfile.id),
          )
          .where(eq(accessAssignment.accountId, id))
          .orderBy(
            sql`(${accessAssignment.revokedAt} is null and (${accessAssignment.expiresAt} is null or ${accessAssignment.expiresAt} > statement_timestamp())) desc`,
            sql`${accessAssignment.startsAt} desc`,
            accessAssignment.id,
          )
          .limit(276),
        inspectAccountAccess(
          this.db,
          id,
          this.auth.isDevelopment,
          this.auth.config,
        ),
        this.db
          .select({
            id: responsibility.id,
            name: responsibility.name,
            endedAt: responsibility.endedAt,
            sourceModule: responsibility.sourceModule,
          })
          .from(responsibility)
          .where(eq(responsibility.accountId, id))
          .orderBy(
            sql`${responsibility.endedAt} nulls first`,
            responsibility.name,
          )
          .limit(100),
        this.db.execute<{
          id: string;
          name: string;
          profile: string;
          responsibility: string;
          accountId: string;
          responsibilityId: string;
          assistantName: string;
        }>(sql`
        select r.id, holder.display_name as name, p.name as profile, d.name as responsibility,
          assistant.user_id as "accountId", d.id as "responsibilityId", assistant.display_name as "assistantName"
        from ${assistantRelationship} r join ${responsibility} d on d.id=r.responsibility_id
          join ${identity} holder on holder.user_id=d.account_id join ${identity} assistant on assistant.user_id=r.assistant_account_id
          join ${accessAssignment} a on a.id=r.assignment_id join ${accessProfile} p on p.id=a.profile_id
        where (r.assistant_account_id=${id} or d.account_id=${id}) and r.ended_at is null
          and ${this.accountScope(actor, sql`holder.category`)} and ${this.accountScope(actor, sql`assistant.category`)}
          and (${this.auth.isDevelopment} or (not holder.synthetic and not assistant.synthetic))
        order by d.name, assistant.display_name, r.id limit 100
      `),
        actor.iamCategories("iam.history.view").includes(account.category)
          ? this.db.execute<{
              action: string;
              time: Date;
            }>(sql`select context::jsonb->'access'->>'action' as action,
          occurred_at as time from ${iamHistory} where target_account_id=${id} and context is not null
          and context::jsonb ? 'access' order by occurred_at desc,id desc limit 15`)
          : Promise.resolve({ rows: [] }),
      ]);
    const permissions = new Map<string | null, Set<string>>();
    for (const grant of effective?.grants ?? []) {
      const label = this.auth.config.entitlements.get(
        grant.entitlementId,
      )?.label;
      if (!label) continue;
      const values = permissions.get(grant.assignmentId) ?? new Set<string>();
      values.add(label);
      permissions.set(grant.assignmentId, values);
    }
    const allowed =
      account.accountId !== actor.accountId &&
      !account.protected &&
      (actor.superuser || !account.privileged);
    return {
      accountId: account.accountId,
      name: account.name,
      reference: account.reference,
      category: account.category,
      state: account.state,
      defaultAccess: defaults[0]?.name ?? null,
      roles,
      assistants: assistants.rows,
      history: recent.rows,
      defaultPermissions: [...(permissions.get(null) ?? [])],
      canAssign:
        allowed &&
        actor
          .iamCategories("iam.assignment.grant")
          .includes(account.category) &&
        account.state === "active",
      canAssist:
        allowed &&
        actor
          .iamCategories("iam.assistant.manage")
          .includes(account.category) &&
        professional.includes(account.category),
      superuser: effective?.superuser ?? false,
      assignments: assignments.map((assignment) => ({
        id: assignment.id,
        name: assignment.name,
        scope: parseScope(assignment),
        permissions: [...(permissions.get(assignment.id) ?? [])],
        status: status(assignment, permissions.has(assignment.id)),
        startsAt: assignment.startsAt,
        expiresAt: assignment.expiresAt,
        temporary: Boolean(assignment.source),
        assistant: assignment.assistant,
        ultra: isUltra(assignment.profileId),
        canRevoke:
          allowed &&
          !assignment.revokedAt &&
          !assignment.assistantBound &&
          (actor.superuser || !isUltra(assignment.profileId)) &&
          (actor
            .iamCategories(
              assignment.source
                ? "iam.delegation.manage"
                : "iam.assignment.revoke",
            )
            .includes(account.category) ||
            Boolean(
              assignment.source && assignment.grantedBy === actor.accountId,
            )),
      })),
    };
  }

  async options(request: FastifyRequest, id: string) {
    const actor = await this.auth.authorize(request, "iam.assignment.grant");
    const [target] = await this.db
      .select({ category: identity.category })
      .from(identity)
      .where(
        and(
          eq(identity.userId, id),
          eq(identity.state, "active"),
          this.accountScope(actor),
          this.auth.isDevelopment ? undefined : eq(identity.synthetic, false),
        ),
      );
    if (
      !target ||
      !actor.iamCategories("iam.assignment.grant").includes(target.category)
    )
      return deny();
    return this.eligibleOptions(actor, target.category);
  }

  provisioningOptions(actor: EffectiveAccess, category: IdentityCategory) {
    if (
      !actor.iamCategories("iam.account.create").includes(category) ||
      !actor.iamCategories("iam.assignment.grant").includes(category) ||
      !actor.iamCategories("iam.directory.view").includes(category)
    )
      return [];
    return this.eligibleOptions(actor, category, true);
  }

  private async eligibleOptions(
    actor: EffectiveAccess,
    category: IdentityCategory,
    provisioning = false,
  ) {
    const { rows } = await this.db.execute<{
      id: string;
      name: string;
      policy: string;
      ids: string[];
    }>(sql`
      select p.id,p.name,p.policy, array(select entitlement_id from iam_profile_entitlement where profile_id=p.id order by entitlement_id limit 257) as ids
      from ${accessProfile} p where p.kind <> 'baseline' and p.retired_at is null and ${category}=any(p.eligible_categories)
      order by p.name,p.id limit 250
    `);
    return rows.flatMap((profile) => {
      if (
        provisioning &&
        (profile.policy === "protected" || isUltra(profile.id))
      )
        return [];
      if (
        !actor.superuser &&
        (profile.policy === "protected" ||
          isUltra(profile.id) ||
          (profile.policy === "manager" &&
            !actor.iamCategories("iam.profile.manage").includes(category)))
      )
        return [];
      if (!profile.ids.length || !profile.ids.every((id) => actor.has(id)))
        return [];
      const entries = profile.ids.map((id) =>
        this.auth.config.entitlements.get(id)!,
      );
      const self =
        entries.every((entry) => entry.scopeTypes.includes("self")) &&
        profile.ids.every((id) => actor.covers(id, { type: "self" }));
      const institutional = entries.every((entry) =>
        entry.scopeTypes.includes("institution"),
      );
      const iam = entries.some((entry) => entry.module === "iam");
      const targetCategories =
        institutional && iam
          ? categories.filter((category) =>
              profile.ids.every((id) =>
                actor.covers(id, {
                  type: "institution",
                  targetCategories: [category],
                }),
              ),
            )
          : [];
      const institutionalAvailable =
        institutional &&
        (iam
          ? Boolean(targetCategories.length)
          : profile.ids.every((id) =>
              actor.covers(id, { type: "institution" }),
            ));
      const domain = entries[0]!.scopeTypes.filter(
        (type) =>
          type !== "self" &&
          type !== "institution" &&
          entries.every(
            (entry) =>
              entry.scopeTypes.includes(type) &&
              scopeResolver(
                this.auth.config,
                entry.module,
                type as DomainScopeType,
              ),
          ),
      );
      if (!self && !institutionalAvailable && !domain.length) return [];
      return [
        {
          id: profile.id,
          name: profile.name,
          self,
          institutional: institutionalAvailable,
          targetCategories,
          domain,
          ultra: isUltra(profile.id),
        },
      ];
    });
  }

  async validateProvisioningGrant(
    authority: AdministrativeAuthority,
    category: IdentityCategory,
    input: Omit<AssignmentInput, "userId">,
  ) {
    windowFor(input.startsAt, input.expiresAt);
    return authority.assertProvisioningAssignment(
      category,
      input.profileId,
      input.scope,
    );
  }

  async validateGrant(
    tx: DatabaseTransaction,
    authority: AdministrativeAuthority,
    input: AssignmentInput,
    dedicated = false,
  ) {
    const profile = await authority.assertAssignment(
      input.userId,
      input.profileId,
      input.scope,
    );
    if (isUltra(input.profileId) && !input.confirmed)
      throw new BadRequestException(
        "Confirm the ultra-privileged access change.",
      );
    const scope = storedScope(input.scope);
    const { starts, expires } = windowFor(input.startsAt, input.expiresAt);
    if (!dedicated) {
      const targets = sql`array[${sql.join(
        (scope.targetCategories ?? []).map((category) => sql`${category}`),
        sql`,`,
      )}]::identity_category[]`;
      const {
        rows: [duplicate],
      } = await tx.execute<{ id: string }>(sql`
        select id from ${accessAssignment} where account_id=${input.userId} and profile_id=${input.profileId}
          and revoked_at is null and source_assignment_id is null and scope_type=${scope.scopeType}
          and resource_id is not distinct from ${scope.resourceId}
          and ${scope.targetCategories === null ? sql`target_categories is null` : sql`target_categories <@ ${targets} and target_categories @> ${targets}`}
          and tstzrange(starts_at, expires_at, '[)') && tstzrange(${starts.toISOString()}::timestamptz,${expires?.toISOString() ?? null}::timestamptz,'[)')
          and not exists (select 1 from ${assistantRelationship} r where r.assignment_id=${accessAssignment.id})
        limit 1
      `);
      if (duplicate)
        throw new ConflictException(
          "This profile already has an overlapping assignment with the same scope.",
        );
    }
    return { scope, starts, expires, profile };
  }

  async insertGrant(
    tx: DatabaseTransaction,
    authority: AdministrativeAuthority,
    input: AssignmentInput,
    dedicated = false,
  ) {
    const { scope, starts, expires } = await this.validateGrant(
      tx,
      authority,
      input,
      dedicated,
    );
    return (
      await tx
        .insert(accessAssignment)
        .values({
          ...scope,
          accountId: input.userId,
          profileId: input.profileId,
          grantedBy: authority.actor.accountId,
          startsAt: starts,
          expiresAt: expires,
        })
        .returning({ id: accessAssignment.id })
    )[0]!.id;
  }

  grant(request: FastifyRequest, input: AssignmentInput, bulk?: BulkMutation) {
    return this.auth.mutate(
      request,
      "iam.assignment.grant",
      async (authority, tx) => {
        const id = await this.insertGrant(tx, authority, input);
        return {
          result: { id },
          history: {
            targetAccountId: input.userId,
            targetProfileId: input.profileId,
            changes: {
              access: {
                action: "Access assigned",
                reference: id,
                scope: input.scope,
              },
            },
          },
        };
      },
      "administrative",
      bulk,
    );
  }

  revoke(
    request: FastifyRequest,
    id: string,
    confirmed: boolean,
    bulk?: BulkMutation,
  ) {
    uuid(id);
    return this.auth.mutate(
      request,
      "iam.assignment.revoke",
      async (authority, tx) => {
        const row = await this.revokeInTransaction(
          tx,
          authority,
          id,
          confirmed,
        );
        return {
          result: { id },
          history: {
            targetAccountId: row.accountId,
            targetProfileId: row.profileId,
            changes: { access: { action: "Access removed", reference: id } },
          },
        };
      },
      "administrative",
      bulk,
    );
  }

  async revokeInTransaction(
    tx: DatabaseTransaction,
    authority: AdministrativeAuthority,
    id: string,
    confirmed: boolean,
    combinedAccount?: string,
  ) {
    const row = await authority.assertRevocation(id);
    if (
      combinedAccount &&
      (row.accountId !== combinedAccount ||
        isUltra(row.profileId) ||
        (await authority.loadProfile(row.profileId))?.policy === "protected")
    )
      throw new ForbiddenException(
        "Use a dedicated access operation for protected profiles.",
      );
    if (row.sourceAssignmentId)
      throw new BadRequestException(
        "Use Remove Temporary Access for this assignment.",
      );
    if (row.revokedAt)
      throw new ConflictException("This access has already been removed.");
    if (isUltra(row.profileId) && !confirmed)
      throw new BadRequestException(
        "Confirm removal of ultra-privileged access.",
      );
    const [assistant] = await tx
      .select({ id: assistantRelationship.id })
      .from(assistantRelationship)
      .where(
        and(
          eq(assistantRelationship.assignmentId, id),
          sql`${assistantRelationship.endedAt} is null`,
        ),
      );
    if (assistant)
      throw new ConflictException(
        "End the assistant relationship to remove its dedicated access.",
      );
    await tx
      .update(accessAssignment)
      .set({ revokedAt: new Date() })
      .where(eq(accessAssignment.id, id));
    return row;
  }

  private async manageResponsibility(
    authority: AdministrativeAuthority,
    accountId: string,
  ) {
    const target = await authority.target(accountId);
    authority.assertCategory("iam.assistant.manage", target.category);
    authority.assertCategory("iam.directory.view", target.category);
    if (
      !professional.includes(target.category) ||
      (!authority.actor.superuser && target.privileged)
    )
      return deny();
    return target;
  }

  changeResponsibility(
    request: FastifyRequest,
    accountId: string,
    name: string,
    id?: string,
  ) {
    const label = name.trim();
    if (!label) throw new BadRequestException("Enter a responsibility name.");
    return this.auth.mutate(
      request,
      "iam.assistant.manage",
      async (authority, tx) => {
        await this.manageResponsibility(authority, accountId);
        const reference = id
          ? (
              await tx
                .update(responsibility)
                .set({ name: label })
                .where(
                  and(
                    eq(responsibility.id, uuid(id)),
                    eq(responsibility.accountId, accountId),
                    eq(responsibility.sourceModule, "iam"),
                    sql`${responsibility.endedAt} is null`,
                  ),
                )
                .returning({ id: responsibility.id })
            )[0]?.id
          : (
              await tx
                .insert(responsibility)
                .values({
                  accountId,
                  name: label,
                  sourceModule: "iam",
                  sourceReference: randomUUID(),
                })
                .returning({ id: responsibility.id })
            )[0]!.id;
        if (!reference)
          throw new NotFoundException("Responsibility not found.");
        return {
          result: { id: reference },
          history: {
            targetAccountId: accountId,
            changes: {
              access: {
                action: id ? "Responsibility updated" : "Responsibility added",
                reference,
              },
            },
          },
        };
      },
    );
  }

  private async authorizeAssistantEnd(
    tx: DatabaseTransaction,
    authority: AdministrativeAuthority,
    id: string,
  ) {
    const [row] = await tx
      .select({
        relationship: assistantRelationship,
        holder: responsibility.accountId,
      })
      .from(assistantRelationship)
      .innerJoin(
        responsibility,
        eq(responsibility.id, assistantRelationship.responsibilityId),
      )
      .where(
        and(
          eq(assistantRelationship.id, uuid(id)),
          sql`${assistantRelationship.endedAt} is null`,
        ),
      );
    if (!row) throw new NotFoundException("Assistant relationship not found.");
    await this.manageResponsibility(authority, row.holder);
    const target = await authority.target(row.relationship.assistantAccountId);
    if (target.privileged && !authority.actor.superuser) return deny();
    authority.assertCategory("iam.assistant.manage", target.category);
    await authority.assertRevocation(row.relationship.assignmentId);
    return row.relationship;
  }

  private async endAssistant(
    tx: DatabaseTransaction,
    authority: AdministrativeAuthority,
    id: string,
  ) {
    const relationship = await this.authorizeAssistantEnd(tx, authority, id);
    const now = new Date();
    await tx
      .update(assistantRelationship)
      .set({ endedAt: now })
      .where(eq(assistantRelationship.id, id));
    await tx
      .update(accessAssignment)
      .set({ revokedAt: now })
      .where(
        and(
          eq(accessAssignment.id, relationship.assignmentId),
          sql`${accessAssignment.revokedAt} is null`,
        ),
      );
    return relationship;
  }

  endResponsibility(request: FastifyRequest, id: string) {
    uuid(id);
    return this.auth.mutate(
      request,
      "iam.assistant.manage",
      async (authority, tx) => {
        const [role] = await tx
          .select()
          .from(responsibility)
          .where(
            and(
              eq(responsibility.id, id),
              eq(responsibility.sourceModule, "iam"),
              sql`${responsibility.endedAt} is null`,
            ),
          );
        if (!role) throw new NotFoundException("Responsibility not found.");
        await this.manageResponsibility(authority, role.accountId);
        const { rows } = await tx.execute<{ outside: boolean }>(sql`
        select exists (select 1 from ${assistantRelationship} r join ${identity} i on i.user_id=r.assistant_account_id
          where r.responsibility_id=${id} and r.ended_at is null and
          (not (${authority.actor.whereIamAccounts("iam.assistant.manage", sql`i.category`)})
            or not (${authority.actor.whereIamAccounts("iam.assignment.revoke", sql`i.category`)})
            or not (${authority.actor.whereIamAccounts("iam.directory.view", sql`i.category`)})
            or i.user_id=${authority.actor.accountId} or (not ${this.auth.isDevelopment} and i.synthetic)
            or exists(select 1 from iam_protected_authority h where h.account_id=i.user_id)
            or (not ${authority.actor.superuser} and exists(
              select 1 from iam_access_assignment a join iam_access_profile p on p.id=a.profile_id
              where a.account_id=i.user_id and ${active} and (p.policy='protected' or p.id in ('iam.manager','iam.analyst'))
            )))) as outside
      `);
        if (rows[0]?.outside) return deny();
        if (!authority.actor.superuser) {
          const { rows: scopes } = await tx.execute<{
            id: string;
            policy: ProfileDefinition["policy"];
            entitlementIds: string[];
            scopeType: string;
            resourceId: string | null;
            targetCategories: IdentityCategory[] | null;
          }>(sql`
            select distinct p.id,p.policy,a.scope_type as "scopeType", a.resource_id as "resourceId",
              to_jsonb(a.target_categories) as "targetCategories",
              array(select entitlement_id from ${profileEntitlement} pe where pe.profile_id=p.id order by entitlement_id limit 257) as "entitlementIds"
            from ${assistantRelationship} r join ${accessAssignment} a on a.id=r.assignment_id
              join ${accessProfile} p on p.id=a.profile_id
            where r.responsibility_id=${id} and r.ended_at is null and a.revoked_at is null limit 257
          `);
          if (scopes.length > 256) return deny();
          for (const scope of scopes)
            authority.assertRevocableScope(scope, parseScope(scope));
        }
        const now = new Date();
        await tx.update(accessAssignment).set({ revokedAt: now }).where(sql`
        ${accessAssignment.revokedAt} is null and ${accessAssignment.id} in (
          select assignment_id from ${assistantRelationship} where responsibility_id=${id} and ended_at is null)
      `);
        await tx
          .update(assistantRelationship)
          .set({ endedAt: now })
          .where(
            and(
              eq(assistantRelationship.responsibilityId, id),
              sql`${assistantRelationship.endedAt} is null`,
            ),
          );
        await tx
          .update(responsibility)
          .set({ endedAt: now })
          .where(eq(responsibility.id, id));
        return {
          result: { id },
          history: {
            targetAccountId: role.accountId,
            changes: {
              access: { action: "Responsibility ended", reference: id },
            },
          },
        };
      },
    );
  }

  assistant(
    request: FastifyRequest,
    responsibilityId: string,
    input: AssignmentInput,
    replace?: string,
  ) {
    uuid(responsibilityId);
    if (isUltra(input.profileId) || input.expiresAt || input.startsAt)
      throw new BadRequestException(
        "Use an ordinary permanent access profile for assistants.",
      );
    return this.auth.mutate(
      request,
      "iam.assistant.manage",
      async (authority, tx) => {
        const [role] = await tx
          .select()
          .from(responsibility)
          .where(
            and(
              eq(responsibility.id, responsibilityId),
              sql`${responsibility.endedAt} is null`,
            ),
          );
        if (!role || role.accountId === input.userId)
          throw new BadRequestException(
            "Choose a different assistant and an active responsibility.",
          );
        const holder = await this.manageResponsibility(
          authority,
          role.accountId,
        );
        if (holder.state !== "active") return deny();
        if (replace) {
          const old = await this.endAssistant(tx, authority, replace);
          if (
            old.responsibilityId !== responsibilityId ||
            old.assistantAccountId !== input.userId
          )
            throw new ConflictException(
              "The relationship changed. Refresh and try again.",
            );
        }
        const [duplicate] = await tx
          .select({ id: assistantRelationship.id })
          .from(assistantRelationship)
          .where(
            and(
              eq(assistantRelationship.responsibilityId, responsibilityId),
              eq(assistantRelationship.assistantAccountId, input.userId),
              sql`${assistantRelationship.endedAt} is null`,
            ),
          );
        if (duplicate)
          throw new ConflictException(
            "This assistant already supports the selected responsibility.",
          );
        const assignmentId = await this.insertGrant(tx, authority, input, true);
        await authority.assertAssistantRelationship(
          responsibilityId,
          input.userId,
          assignmentId,
        );
        const id = (
          await tx
            .insert(assistantRelationship)
            .values({
              responsibilityId,
              assistantAccountId: input.userId,
              assignmentId,
            })
            .returning({ id: assistantRelationship.id })
        )[0]!.id;
        return {
          result: { id },
          history: {
            targetAccountId: input.userId,
            targetProfileId: input.profileId,
            changes: {
              access: {
                action: replace
                  ? "Assistant access replaced"
                  : "Assistant added",
                reference: id,
                scope: input.scope,
              },
            },
          },
        };
      },
    );
  }

  endAssistantRelationship(
    request: FastifyRequest,
    id: string,
    bulk?: BulkMutation,
  ) {
    return this.auth.mutate(
      request,
      "iam.assistant.manage",
      async (authority, tx) => {
        const row = await this.endAssistant(tx, authority, id);
        return {
          result: { id },
          history: {
            targetAccountId: row.assistantAccountId,
            changes: {
              access: { action: "Assistant relationship ended", reference: id },
            },
          },
        };
      },
      "administrative",
      bulk,
    );
  }

  async temporary(request: FastifyRequest) {
    const actor = await this.auth.authenticatedAccess(request);
    const sources = actor.superuser
      ? []
      : [
          ...new Set(
            actor.grants
              .filter(
                (grant) =>
                  grant.assignmentId &&
                  !grant.delegated &&
                  grant.scope.type !== "self" &&
                  this.auth.config.entitlements.get(grant.entitlementId)
                    ?.delegable,
              )
              .map((grant) => grant.assignmentId!),
          ),
        ];
    const { rows } = await this.db.execute<{
      id: string;
      profileId: string;
      title: string;
      source: string | null;
      name: string;
      scopeType: string;
      resourceId: string | null;
      targetCategories: IdentityCategory[] | null;
      startsAt: Date;
      expiresAt: Date | null;
      revokedAt: Date | null;
      outgoing: boolean;
      recipientCategory: IdentityCategory;
      recipientActive: boolean;
      profile: ProfileDefinition;
    }>(sql`
      select a.id, a.profile_id as "profileId", p.name as title, a.source_assignment_id as source, u.name,
        a.scope_type as "scopeType", a.resource_id as "resourceId", to_jsonb(a.target_categories) as "targetCategories",
        a.starts_at as "startsAt",a.expires_at as "expiresAt",a.revoked_at as "revokedAt",
        a.granted_by=${actor.accountId} as outgoing, recipient.category as "recipientCategory",
        (recipient.state='active' and not recipient.must_change_password) as "recipientActive",
        jsonb_build_object('id',p.id,'name',p.name,'description',p.description,'kind',p.kind,
          'policy',p.policy,'retiredAt',p.retired_at,'revision',p.revision,'eligibleCategories',p.eligible_categories,
          'entitlementIds',array(select entitlement_id from ${profileEntitlement} pe where pe.profile_id=p.id limit 257)
        ) as profile
      from ${accessAssignment} a join ${accessProfile} p on p.id=a.profile_id
        join ${user} u on u.id=case when a.granted_by=${actor.accountId} then a.account_id else a.granted_by end
        join ${identity} recipient on recipient.user_id=a.account_id
      where (a.source_assignment_id is not null and (a.account_id=${actor.accountId} or a.granted_by=${actor.accountId}))
        or a.id=any(array[${sql.join(
          sources.map((id) => sql`${id}`),
          sql`,`,
        )}]::uuid[])
      order by (a.source_assignment_id is null) desc, (${active}) desc, a.starts_at desc,a.id limit 300
    `);
    const ownSources = rows.filter(
      (row) => !row.source && !isUltra(row.profileId),
    );
    const candidateProfiles = ownSources.length
      ? await this.db.execute<{
          id: string;
          name: string;
          permissions: string[];
        }>(sql`
      select p.id,p.name,array(select entitlement_id from iam_profile_entitlement where profile_id=p.id limit 257) as permissions
      from ${accessProfile} p where p.kind='custom' and p.policy<>'protected' and p.retired_at is null
      order by p.name,p.id limit 250
    `)
      : { rows: [] };
    const live = new Set(actor.grants.map((grant) => grant.assignmentId));
    const outgoingActive = (row: (typeof rows)[number]) => {
      const scope = parseScope(row);
      const profile = row.profile;
      if (
        !scope ||
        scope.type === "self" ||
        !row.recipientActive ||
        profile.kind !== "custom" ||
        profile.policy === "protected" ||
        profile.entitlementIds.length > 256 ||
        !profile.eligibleCategories.includes(row.recipientCategory) ||
        !validateProfile(profile, this.auth.config.entitlements)
      )
        return false;
      return profile.entitlementIds.every((id) => {
        const entry = this.auth.config.entitlements.get(id)!;
        return (
          entry.delegable &&
          scopeSupports(entry, scope, this.auth.config) &&
          actor.grants.some(
            (grant) =>
              !grant.delegated &&
              grant.assignmentId === row.source &&
              grant.entitlementId === id &&
              scopeCovers(grant.scope, scope),
          )
        );
      });
    };
    return {
      sources: ownSources
        .map((row) => ({
          id: row.id,
          title: row.title,
          scope: parseScope(row),
          expiresAt: row.expiresAt,
          profiles: candidateProfiles.rows
            .filter(
              (profile) =>
                profile.permissions.length > 0 &&
                profile.permissions.every(
                  (id) =>
                    this.auth.config.entitlements.get(id)?.delegable &&
                    actor.grants.some(
                      (grant) =>
                        grant.assignmentId === row.id &&
                        grant.entitlementId === id,
                    ),
                ),
            )
            .map(({ id, name }) => ({ id, name })),
        }))
        .filter((row) => row.profiles.length > 0),
      entries: rows
        .filter((row) => row.source)
        .map((row) => ({
          id: row.id,
          title: row.title,
          name: row.name,
          scope: parseScope(row),
          startsAt: row.startsAt,
          expiresAt: row.expiresAt,
          outgoing: row.outgoing,
          status: status(
            row,
            row.outgoing ? outgoingActive(row) : live.has(row.id),
          ),
          canRevoke:
            row.outgoing &&
            !row.revokedAt &&
            Boolean(
              row.expiresAt && new Date(row.expiresAt).getTime() > Date.now(),
            ),
        })),
    };
  }

  delegate(request: FastifyRequest, input: DelegationInput) {
    uuid(input.sourceId);
    const username = normalizeUsername(input.username);
    if (!usernamePattern.test(username))
      throw new BadRequestException("Enter the recipient’s username.");
    return this.auth.mutate(
      request,
      "iam.delegation.manage",
      async (authority, tx) => {
        const [recipient] = await tx
          .select({ id: user.id })
          .from(user)
          .where(eq(user.username, username));
        const [source] = await tx
          .select()
          .from(accessAssignment)
          .where(
            and(
              eq(accessAssignment.id, input.sourceId),
              eq(accessAssignment.accountId, authority.actor.accountId),
            ),
          );
        const scope = parseScope(source ?? null);
        if (!recipient || !scope) return deny();
        const { starts, expires } = windowFor(input.startsAt, input.expiresAt);
        if (!expires)
          throw new BadRequestException("Temporary Access needs an end time.");
        await authority.assertDelegation(
          recipient.id,
          input.profileId,
          input.sourceId,
          scope,
          starts,
          expires,
        );
        const {
          rows: [duplicate],
        } = await tx.execute<{ id: string }>(sql`
        select id from ${accessAssignment} where account_id=${recipient.id} and profile_id=${input.profileId}
          and source_assignment_id=${input.sourceId} and revoked_at is null
          and tstzrange(starts_at,expires_at,'[)') && tstzrange(${starts.toISOString()}::timestamptz,${expires.toISOString()}::timestamptz,'[)') limit 1
      `);
        if (duplicate)
          throw new ConflictException(
            "This user already has overlapping temporary access from this assignment.",
          );
        const id = (
          await tx
            .insert(accessAssignment)
            .values({
              ...storedScope(scope),
              accountId: recipient.id,
              profileId: input.profileId,
              grantedBy: authority.actor.accountId,
              sourceAssignmentId: input.sourceId,
              startsAt: starts,
              expiresAt: expires,
            })
            .returning({ id: accessAssignment.id })
        )[0]!.id;
        return {
          result: { id },
          history: {
            targetAccountId: recipient.id,
            targetProfileId: input.profileId,
            reasonCode: input.reasonCode,
            changes: {
              access: {
                action: "Temporary access granted",
                reference: id,
                scope,
              },
            },
          },
        };
      },
      "own-delegation",
    );
  }

  revokeTemporary(request: FastifyRequest, id: string, bulk?: BulkMutation) {
    uuid(id);
    return this.auth.mutate(
      request,
      "iam.delegation.manage",
      async (authority, tx) => {
        const [row] = await tx
          .select({ assignment: accessAssignment, category: identity.category })
          .from(accessAssignment)
          .innerJoin(identity, eq(identity.userId, accessAssignment.accountId))
          .where(eq(accessAssignment.id, id));
        if (!row?.assignment.sourceAssignmentId) return deny();
        if (row.assignment.grantedBy !== authority.actor.accountId) {
          if (
            !authority.actor.superuser &&
            !authority.actor
              .iamCategories("iam.delegation.manage")
              .includes(row.category)
          )
            return deny();
          await authority.assertRevocation(id);
        }
        if (row.assignment.revokedAt)
          throw new ConflictException(
            "Temporary access has already been removed.",
          );
        await tx
          .update(accessAssignment)
          .set({ revokedAt: new Date() })
          .where(eq(accessAssignment.id, id));
        return {
          result: { id },
          history: {
            targetAccountId: row.assignment.accountId,
            targetProfileId: row.assignment.profileId,
            changes: {
              access: { action: "Temporary access removed", reference: id },
            },
          },
        };
      },
      "own-delegation",
      bulk,
    );
  }

  async reviewBulkRevocation(
    tx: DatabaseTransaction,
    authority: AdministrativeAuthority,
    assignmentId: string,
  ) {
    const assignment = await authority.assertRevocation(assignmentId);
    if (
      assignment.revokedAt ||
      (assignment.expiresAt && assignment.expiresAt <= new Date())
    )
      throw new ConflictException("Choose a current or scheduled assignment.");
    if (assignment.sourceAssignmentId) {
      const target = await authority.target(assignment.accountId);
      authority.assertCategory("iam.delegation.manage", target.category);
      return { kind: "temporary" as const, assignment };
    }
    const [assistant] = await tx
      .select({ id: assistantRelationship.id })
      .from(assistantRelationship)
      .where(
        and(
          eq(assistantRelationship.assignmentId, assignmentId),
          sql`${assistantRelationship.endedAt} is null`,
        ),
      );
    if (assistant) {
      await this.authorizeAssistantEnd(tx, authority, assistant.id);
      return {
        kind: "assistant" as const,
        assistantId: assistant.id,
        assignment,
      };
    }
    return { kind: "direct" as const, assignment };
  }

  async landscape(
    request: FastifyRequest,
    filter: {
      search?: string;
      profileId?: string;
      category?: IdentityCategory;
      sourceType?: "direct" | "assistant" | "temporary";
      status?: "active" | "scheduled" | "expired" | "revoked";
      scopeType?: string;
      page?: number;
      pageSize?: number;
    },
  ) {
    const actor = await this.auth.authorize(request, "iam.user-access.view");
    const page = filter.page ?? 1;
    const pageSize = filter.pageSize ?? 25;
    const term = filter.search?.trim();
    const {
      rows: [result],
    } = await this.db.execute<{
      count: number;
      items: Record<string, unknown>[];
    }>(sql`
      with scoped as (
        select a.id::text, a.account_id as "accountId", i.display_name as "fullName", u.username,
          i.institutional_reference as "institutionalReference", i.category, i.state as "accountStatus",
          p.id as "profileId", p.name as "profileName", p.policy as "profilePolicy",
          case when a.source_assignment_id is not null then 'temporary'
            when ar.id is not null then 'assistant' else 'direct' end as "sourceType",
          a.scope_type as "scopeType", a.resource_id as "resourceId",
          to_jsonb(a.target_categories) as "targetCategories",
          case
            when a.revoked_at is not null then 'Revoked'
            when a.expires_at is not null and a.expires_at <= statement_timestamp() then 'Expired'
            when a.starts_at > statement_timestamp() then 'Scheduled'
            when p.retired_at is not null or i.state <> 'active' or i.must_change_password
              or coalesce(ar.ended_at, r.ended_at) is not null then 'Inactive'
            else 'Active'
          end as status,
          a.starts_at as "startsAt", a.expires_at as "expiresAt", a.revoked_at as "revokedAt",
          grantor.display_name as "grantedByName", r.name as "responsibilityName"
        from ${accessAssignment} a
        join ${identity} i on i.user_id = a.account_id
        join ${user} u on u.id = i.user_id
        join ${accessProfile} p on p.id = a.profile_id
        left join ${assistantRelationship} ar on ar.assignment_id = a.id
        left join ${responsibility} r on r.id = ar.responsibility_id
        left join ${identity} grantor on grantor.user_id = a.granted_by and ${this.accountScope(actor, sql`grantor.category`)}
        where ${this.accountScope(actor, sql`i.category`)}
          and (not i.synthetic or ${this.auth.isDevelopment})
          and (${actor.superuser} or p.policy <> 'protected')
          and ${filter.category ? sql`i.category = ${filter.category}` : sql`true`}
          and ${filter.profileId ? sql`p.id = ${filter.profileId}` : sql`true`}
          and ${filter.scopeType ? sql`a.scope_type = ${filter.scopeType}` : sql`true`}
          and ${
            filter.sourceType === "temporary"
              ? sql`a.source_assignment_id is not null`
              : filter.sourceType === "assistant"
                ? sql`ar.id is not null`
                : filter.sourceType === "direct"
                  ? sql`a.source_assignment_id is null and ar.id is null`
                  : sql`true`
          }
          and ${
            filter.status === "revoked"
              ? sql`a.revoked_at is not null`
              : filter.status === "expired"
                ? sql`a.revoked_at is null and a.expires_at is not null and a.expires_at <= statement_timestamp()`
                : filter.status === "scheduled"
                  ? sql`a.revoked_at is null and a.starts_at > statement_timestamp()`
                  : filter.status === "active"
                    ? sql`a.revoked_at is null and a.starts_at <= statement_timestamp() and (a.expires_at is null or a.expires_at > statement_timestamp())`
                    : sql`true`
          }
          and ${
            term
              ? (() => {
                  const pattern = "%" + searchLiteral(term) + "%";
                  const emailMatches = [
                    actor.iamCategories("iam.identity.view").length
                      ? sql`(${actor.whereIamAccounts("iam.identity.view", sql`i.category`)} and (i.profile ->> 'institutionalEmail') ilike ${pattern})`
                      : undefined,
                    actor.iamCategories("iam.identity-sensitive.view").length
                      ? sql`(${actor.whereIamAccounts("iam.identity-sensitive.view", sql`i.category`)} and (i.profile ->> 'personalEmail') ilike ${pattern})`
                      : undefined,
                  ].filter((part): part is ReturnType<typeof sql> =>
                    Boolean(part),
                  );
                  return sql`(i.display_name ilike ${pattern}
                    or u.username ilike ${pattern}
                    or i.institutional_reference ilike ${pattern}
                    or p.name ilike ${pattern}
                    ${emailMatches.length ? sql`or ${sql.join(emailMatches, sql` or `)}` : sql``})`;
                })()
              : sql`true`
          }
      ), page_rows as (
        select * from scoped order by "startsAt" desc, id desc limit ${pageSize} offset ${(page - 1) * pageSize}
      )
      select (select count(*)::int from scoped) as count,
        coalesce((select jsonb_agg(page_rows order by "startsAt" desc, id desc) from page_rows), '[]'::jsonb) as items
    `);
    const revocableCats = new Set(actor.iamCategories("iam.assignment.revoke"));
    return {
      items: result!.items.map((item) => {
        const scope = parseScope({
          scopeType: item.scopeType as string,
          resourceId: (item.resourceId as string | null) ?? null,
          targetCategories:
            (item.targetCategories as IdentityCategory[] | null) ?? null,
        });
        const cat = item.category as IdentityCategory;
        const policy = item.profilePolicy as string;
        const sourceType = item.sourceType as
          "direct" | "assistant" | "temporary";
        const rowStatus = item.status as string;
        return {
          ...item,
          scope: scope ?? { type: "self" },
          startsAt: new Date(item.startsAt as string).toISOString(),
          expiresAt: item.expiresAt
            ? new Date(item.expiresAt as string).toISOString()
            : null,
          revokedAt: item.revokedAt
            ? new Date(item.revokedAt as string).toISOString()
            : null,
          canRevoke:
            sourceType === "direct" &&
            (rowStatus === "Active" ||
              rowStatus === "Scheduled" ||
              rowStatus === "Inactive") &&
            revocableCats.has(cat) &&
            (actor.superuser || policy !== "protected"),
        };
      }),
      count: result!.count,
      page,
      pageSize,
    };
  }

  async exportLandscape(
    request: FastifyRequest,
    filter: Parameters<AccessAssignmentsService["landscape"]>[1],
  ) {
    const actor = await this.auth.authorize(request, "iam.user-access.view");
    if (!actor.has("iam.export.run")) throw deny();
    const page = await this.landscape(request, {
      ...filter,
      page: 1,
      pageSize: 2000,
    });
    return writeWorkbookReport([
      {
        name: "Access Assignments",
        headings: [
          "Assignment ID",
          "Full Name",
          "University ID",
          "Username",
          "Category",
          "Profile",
          "Source Type",
          "Scope",
          "Status",
          "Starts At",
          "Expires At",
          "Granted By",
        ],
        rows: page.items.map((item: Record<string, unknown>) => [
          String(item.id),
          String(item.fullName),
          String(item.institutionalReference),
          String(item.username),
          String(item.category),
          String(item.profileName),
          String(item.sourceType),
          JSON.stringify(item.scope),
          String(item.status),
          String(item.startsAt),
          item.expiresAt ? String(item.expiresAt) : "",
          item.grantedByName ? String(item.grantedByName) : "",
        ]),
      },
    ]);
  }
}
