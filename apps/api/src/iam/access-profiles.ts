import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from "@nestjs/common";
import { createHash, randomUUID } from "node:crypto";
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import {
  accessAssignment,
  accessProfile,
  defaultAccess,
  iamHistory,
  identity,
  profileEntitlement,
  type createDatabase,
  type DatabaseTransaction,
} from "@great/database";
import type {
  DomainScopeType,
  IdentityCategory,
  ProfileDefinition,
} from "@great/shared";
import type { FastifyRequest } from "fastify";
import { AuthorizationService } from "./authority.js";
import { reviewEffectiveDelta } from "./profile-impact.js";
import { type EffectiveAccess, scopeResolver } from "./access.js";
import { writeWorkbookReport } from "./bulk-workbook.js";
import {
  baselineId,
  categories,
  requiredBaselinePermissions,
  supportsDefaultAccess,
  validateProfile,
} from "./catalogue.js";

export type ProfileInput = {
  name: string;
  description: string;
  categories: IdentityCategory[];
  permissions: string[];
  analystAssignable: boolean;
  disabled: boolean;
};
type DB = ReturnType<typeof createDatabase>["db"];
function editableDefaultCategories(actor: EffectiveAccess) {
  const visible = actor.iamCategories("iam.default.view");
  return actor
    .iamCategories("iam.default.configure")
    .filter((category) => visible.includes(category));
}
type ProfileQuery = {
  search?: string;
  page?: number;
  kind?: "custom" | "system" | "baseline";
  status?: "active" | "disabled";
};
const pageSize = 20;
const current = sql`a.revoked_at is null and (a.expires_at is null or a.expires_at > statement_timestamp())`;
const hash = (value: unknown) =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex");
const memberSet = <T extends string>(values: readonly T[]) =>
  [...new Set(values)].sort();
export const deny = (): never => {
  throw new ForbiddenException("Access denied");
};
const changed = (): never => {
  throw new ConflictException(
    "Access changed. Review the updated impact before applying.",
  );
};
const categoryArray = (values: readonly IdentityCategory[]) =>
  sql`array[${sql.join(
    values.map((value) => sql`${value}`),
    sql`,`,
  )}]::identity_category[]`;
export const searchLiteral = (value: string) =>
  value.replace(/[\\%_]/g, (character) => "\\" + character);

export class AccessProfilesService {
  constructor(
    private readonly db: DB,
    private readonly auth: AuthorizationService,
  ) {}

  private visibility(actor: EffectiveAccess) {
    return sql`${accessProfile.eligibleCategories} && ${categoryArray(actor.iamCategories("iam.profile.view"))}`;
  }

  catalogue(actor: EffectiveAccess) {
    return [...this.auth.config.entitlements].map(([id, entry]) => ({
      id,
      ...entry,
      configurable:
        entry.assignment === "configurable" &&
        actor.has("iam.profile.manage") &&
        (actor.superuser ||
          actor.grants.some(
            (grant) => grant.entitlementId === id && !grant.delegated,
          )),
      baseline: supportsDefaultAccess(entry),
      required: (requiredBaselinePermissions as readonly string[]).includes(id),
    }));
  }

  async permissions(request: FastifyRequest) {
    const actor = await this.auth.authorize(request, "iam.profile.view");
    const [defaults, bound] = await Promise.all([
      this.db
        .select({
          category: defaultAccess.category,
          entitlementId: profileEntitlement.entitlementId,
        })
        .from(defaultAccess)
        .innerJoin(
          profileEntitlement,
          eq(defaultAccess.baselineProfileId, profileEntitlement.profileId),
        ),
      this.db
        .select({
          entitlementId: profileEntitlement.entitlementId,
          id: accessProfile.id,
          name: accessProfile.name,
          kind: accessProfile.kind,
          policy: accessProfile.policy,
          disabled: sql<boolean>`${accessProfile.retiredAt} is not null`,
        })
        .from(profileEntitlement)
        .innerJoin(
          accessProfile,
          eq(profileEntitlement.profileId, accessProfile.id),
        )
        .where(this.visibility(actor))
        .orderBy(asc(sql`lower(${accessProfile.name})`), asc(accessProfile.id)),
    ]);
    const boundByEntitlement = new Map<
      string,
      {
        id: string;
        name: string;
        kind: ProfileDefinition["kind"];
        policy: ProfileDefinition["policy"];
        disabled: boolean;
      }[]
    >();
    for (const row of bound) {
      const list = boundByEntitlement.get(row.entitlementId) ?? [];
      list.push({
        id: row.id,
        name: row.name,
        kind: row.kind,
        policy: row.policy,
        disabled: Boolean(row.disabled),
      });
      boundByEntitlement.set(row.entitlementId, list);
    }
    return this.catalogue(actor).map((entry) => ({
      ...entry,
      defaultCategories: defaults
        .filter((row) => row.entitlementId === entry.id)
        .map((row) => row.category),
      boundProfiles: boundByEntitlement.get(entry.id) ?? [],
    }));
  }

  async list(request: FastifyRequest, query: ProfileQuery) {
    const actor = await this.auth.authorize(request, "iam.profile.view");
    const page = query.page ?? 1;
    const term = query.search?.trim();
    const visibility = this.visibility(actor);
    const where = and(
      visibility,
      term
        ? sql`${accessProfile.name} ilike ${"%" + searchLiteral(term) + "%"}`
        : undefined,
      query.kind === "system"
        ? eq(accessProfile.kind, "standard")
        : query.kind
          ? eq(accessProfile.kind, query.kind)
          : undefined,
      query.status
        ? query.status === "active"
          ? sql`${accessProfile.retiredAt} is null`
          : sql`${accessProfile.retiredAt} is not null`
        : undefined,
    );
    const {
      rows: [result],
    } = await this.db.execute<{
      count: number;
      profiles: Record<string, unknown>[];
    }>(sql`
      with visible as (select * from ${accessProfile} where ${where}),
      page as (select * from visible order by lower(name), id limit ${pageSize} offset ${(page - 1) * pageSize})
      select (select count(*)::int from visible) as count, coalesce((
        select jsonb_agg(jsonb_build_object('id',p.id,'name',p.name,'description',p.description,'kind',p.kind,
          'policy',p.policy,'disabled',p.retired_at is not null,'categories',p.eligible_categories,
          'permissionCount',(select count(*) from ${profileEntitlement} pe where pe.profile_id=p.id),
          'assignedCount',(select count(distinct a.account_id) from ${accessAssignment} a
            join ${identity} i on i.user_id=a.account_id where a.profile_id=p.id and ${current}
            and ${actor.whereIamAccounts("iam.directory.view", sql`i.category`)}
            and ${actor.whereIamAccounts("iam.profile.view", sql`i.category`)}
            and (not i.synthetic or ${this.auth.isDevelopment}))
        ) order by lower(p.name),p.id) from page p),'[]'::jsonb) as profiles
    `);
    return {
      ...result!,
      page,
      pageSize,
      canManage: actor.has("iam.profile.manage"),
      canManageStandard: actor.superuser,
      canViewDefaults: actor.has("iam.default.view"),
      editableDefaultCategories: editableDefaultCategories(actor),
      managedCategories: actor.iamCategories("iam.profile.manage"),
    };
  }

  async get(request: FastifyRequest, id: string, page = 1) {
    const actor = await this.auth.authorize(request, "iam.profile.view");
    const [profile] = await this.db
      .select()
      .from(accessProfile)
      .where(and(eq(accessProfile.id, id), this.visibility(actor)));
    if (!profile) throw new NotFoundException("Access profile not found.");
    const [permissions, people, recent] = await Promise.all([
      this.db
        .select({ id: profileEntitlement.entitlementId })
        .from(profileEntitlement)
        .where(eq(profileEntitlement.profileId, id))
        .orderBy(profileEntitlement.entitlementId)
        .limit(257),
      this.db.execute<{
        accountId: string;
        name: string;
        reference: string;
        category: IdentityCategory;
        total: number;
      }>(sql`
        select distinct i.user_id as "accountId", i.display_name as name, i.institutional_reference as reference, i.category,
          count(*) over()::int as total
        from ${identity} i where ${actor.whereIamAccounts("iam.directory.view", sql`i.category`)}
          and ${actor.whereIamAccounts("iam.profile.view", sql`i.category`)}
          and (not i.synthetic or ${this.auth.isDevelopment}) and exists (
            select 1 from ${accessAssignment} a where a.account_id=i.user_id and a.profile_id=${id} and ${current}
          )
        order by name,"accountId" limit ${pageSize} offset ${(page - 1) * pageSize}
      `),
      this.db.execute<{ action: string; time: Date }>(sql`
        select coalesce(h.context::jsonb->'access'->>'action',h.operation) as action, h.occurred_at as time
        from ${iamHistory} h left join ${identity} i on i.user_id = h.target_account_id
        where h.target_profile_id=${id} and (
          (i.user_id is not null and ${actor.whereIamAccounts("iam.history.view", sql`i.category`)}
            and ${actor.whereIamAccounts("iam.directory.view", sql`i.category`)}
            and ${actor.whereIamAccounts("iam.profile.view", sql`i.category`)}
            and (not i.synthetic or ${this.auth.isDevelopment})) or
          (i.user_id is null and ${categoryArray(profile.eligibleCategories)} <@ ${categoryArray(actor.iamCategories("iam.history.view"))})
        ) order by h.occurred_at desc, h.id desc limit 15
      `),
    ]);
    const labels = this.auth.config.entitlements;
    return {
      ...profile,
      disabled: Boolean(profile.retiredAt),
      categories: profile.eligibleCategories,
      permissions: permissions.map(({ id }) => ({
        id,
        label: labels.get(id)?.label ?? "Unrecognized permission",
        module: labels.get(id)?.module ?? "",
      })),
      users: people.rows.map(({ accountId, name, reference, category }) => ({
        accountId,
        name,
        reference,
        category,
      })),
      assignedCount: people.rows[0]?.total ?? 0,
      page,
      pageSize,
      history: recent.rows,
      editableDefaultCategories: editableDefaultCategories(actor),
      managedCategories: actor.iamCategories("iam.profile.manage"),
      canManage:
        (profile.kind === "custom" &&
          profile.policy !== "protected" &&
          profile.eligibleCategories.every((category) =>
            actor.iamCategories("iam.profile.manage").includes(category),
          )) ||
        (actor.superuser && profile.kind === "standard"),
    };
  }

  private proposal(
    id: string,
    revision: string | null,
    input: ProfileInput,
    existing?: ProfileDefinition,
    isSuperuser = false,
  ): ProfileDefinition {
    const isStandardEdit = Boolean(
      isSuperuser && existing?.kind === "standard",
    );
    const name = input.name.trim();
    if (!name) throw new BadRequestException("Enter a profile name.");
    const normalizedName = name.replace(/\s+/g, " ");
    const sameSystemName =
      isStandardEdit &&
      normalizedName.toLowerCase() === existing!.name.toLowerCase();
    if (
      !sameSystemName &&
      /^(iam (manager|analyst|viewer)|(staff|faculty|executive|student|parent) base access|superuser)$/i.test(
        normalizedName,
      )
    )
      throw new BadRequestException(
        "Use a name distinct from the protected system profiles.",
      );
    const categories = memberSet(input.categories);
    const permissions = memberSet(input.permissions);
    if (
      categories.length !== input.categories.length ||
      permissions.length !== input.permissions.length
    )
      throw new BadRequestException(
        "Select each category and permission once.",
      );
    const first = this.auth.config.entitlements.get(permissions[0] ?? "");
    if (
      !first ||
      !first.scopeTypes.some((type) =>
        permissions.every((id) => {
          const entry = this.auth.config.entitlements.get(id);
          return (
            entry?.scopeTypes.includes(type) &&
            (type === "self" ||
              (type === "institution" &&
                (entry.module === "iam") === (first.module === "iam")) ||
              scopeResolver(
                this.auth.config,
                entry.module,
                type as DomainScopeType,
              ))
          );
        }),
      )
    )
      throw new BadRequestException(
        "Choose permissions that can share one access scope.",
      );
    if (
      permissions.some((id) => {
        const entry = this.auth.config.entitlements.get(id);
        return (
          !entry ||
          (!isStandardEdit && entry.assignment !== "configurable") ||
          !categories.every((category) =>
            entry.eligibleCategories.includes(category),
          )
        );
      })
    )
      throw new BadRequestException(
        "Choose eligible permissions for every selected category.",
      );
    return {
      id,
      revision: revision ?? "",
      name,
      description: input.description.trim(),
      kind: isStandardEdit ? "standard" : "custom",
      policy:
        isStandardEdit && existing!.policy === "protected"
          ? "protected"
          : input.analystAssignable
            ? "analyst"
            : "manager",
      retiredAt: input.disabled ? new Date() : null,
      eligibleCategories: categories,
      entitlementIds: permissions,
    };
  }

  private async setPermissions(
    tx: DatabaseTransaction,
    id: string,
    ids: readonly string[],
  ) {
    await tx
      .delete(profileEntitlement)
      .where(eq(profileEntitlement.profileId, id));
    await tx
      .insert(profileEntitlement)
      .values(ids.map((entitlementId) => ({ profileId: id, entitlementId })));
  }

  async create(request: FastifyRequest, input: ProfileInput) {
    if (input.disabled)
      throw new BadRequestException("Create the profile before disabling it.");
    const id = randomUUID();
    const proposal = this.proposal(id, null, input);
    return this.auth.mutate(
      request,
      "iam.profile.manage",
      async (authority, tx) => {
        await authority.previewProfileChange(proposal, null);
        await tx.insert(accessProfile).values({
          id,
          name: proposal.name,
          description: proposal.description,
          kind: "custom",
          policy: proposal.policy,
          eligibleCategories: [...proposal.eligibleCategories],
        });
        await this.setPermissions(tx, id, proposal.entitlementIds);
        return {
          result: { id },
          history: {
            targetProfileId: id,
            changes: {
              access: {
                action: "Profile created",
                added: proposal.entitlementIds,
                categories: proposal.eligibleCategories,
                analystAssignable: input.analystAssignable,
              },
            },
          },
        };
      },
    );
  }

  private async impact(
    tx: DatabaseTransaction,
    actor: EffectiveAccess,
    proposal: ProfileDefinition,
    existing: ProfileDefinition,
    added: readonly string[],
    includeSample = true,
  ) {
    const registry = this.auth.config.entitlements;
    // A scheduled assignment is included in the review even when it has not started yet.
    const invalid = (version: ProfileDefinition) => {
      const eligible = categoryArray(version.eligibleCategories);
      const definitions = version.entitlementIds.map((id) => registry.get(id));
      const common =
        definitions[0]?.scopeTypes.filter((type) =>
          definitions.every((definition) =>
            definition?.scopeTypes.includes(type),
          ),
        ) ?? [];
      const types = sql`array[${sql.join(
        common.map((type) => sql`${type}`),
        sql`,`,
      )}]::text[]`;
      const usable = sql`${validateProfile(version, registry)} and i.category=any(${eligible})
        and a.scope_type=any(${types})
        and (a.scope_type <> 'institution' or (a.target_categories is not null) = ${definitions.some((entry) => entry?.module === "iam")})`;
      const proposed = sql`array[${sql.join(
        version.entitlementIds.map((id) => sql`${id}`),
        sql`,`,
      )}]::text[]`;
      return sql`case when a.source_assignment_id is null then not (${usable})
        when a.profile_id=${proposal.id} then not (${usable}) or exists (
          select 1 from unnest(${proposed}) item where not exists (
            select 1 from ${profileEntitlement} pe where pe.profile_id=src.profile_id and pe.entitlement_id=item
          )
        ) or ${!definitions.every((entry) => entry?.delegable)}
        else not ${validateProfile(version, registry)} or not (owner.category=any(${eligible}))
          or not (src.scope_type=any(${types}))
          or exists (select 1 from ${profileEntitlement} pe where pe.profile_id=a.profile_id and not (pe.entitlement_id=any(${proposed})))
      end`;
    };
    const {
      rows: [impact],
    } = await tx.execute<{
      assignments: number;
      delegations: number;
      alreadyInDefaults: number;
      sample: { name: string; reference: string }[];
    }>(sql`
      with covered_categories as (
        select d.category from ${defaultAccess} d where ${added.length > 0} and not exists (
          select 1 from unnest(array[${sql.join(
            added.map((id) => sql`${id}`),
            sql`,`,
          )}]::text[]) permission
          where not exists (select 1 from ${profileEntitlement} pe
            where pe.profile_id=d.baseline_profile_id and entitlement_id=permission)
        )
      ), involved as (
        select a.id, a.account_id, a.source_assignment_id,
          ((${invalid(proposal)}) and not (${invalid(existing)})) as invalid,
          (a.profile_id=${proposal.id} and a.scope_type='self'
            and i.category in (select category from covered_categories)) as covered
        from ${accessAssignment} a join ${identity} i on i.user_id=a.account_id
          left join ${accessAssignment} src on src.id=a.source_assignment_id
          left join ${identity} owner on owner.user_id=src.account_id
        where ${current} and (a.profile_id=${proposal.id} or (src.profile_id=${proposal.id}
          and src.revoked_at is null and (src.expires_at is null or src.expires_at>statement_timestamp())))
      )
      select count(*) filter (where invalid and source_assignment_id is null)::int as assignments,
        count(*) filter (where invalid and source_assignment_id is not null)::int as delegations,
        count(distinct account_id) filter (where covered)::int as "alreadyInDefaults",
        ${
          includeSample
            ? sql`coalesce((select jsonb_agg(preview) from (
                select i.display_name as name, i.institutional_reference as reference from ${identity} i
                where exists (select 1 from involved x where x.account_id=i.user_id)
                  and ${actor.whereIamAccounts("iam.directory.view", sql`i.category`)}
                  and (not i.synthetic or ${this.auth.isDevelopment})
                order by i.display_name,i.user_id limit 8
              ) preview),'[]'::jsonb)`
            : sql`'[]'::jsonb`
        } as sample from involved
    `);
    return impact!;
  }

  private async reviewChange(
    tx: DatabaseTransaction,
    authority: import("./authority.js").AdministrativeAuthority,
    id: string,
    revision: string,
    input: ProfileInput,
    includeSample = true,
  ) {
    const existing = await authority.loadProfile(id);
    if (!existing) throw new NotFoundException("Access profile not found.");
    const proposal = this.proposal(
      id,
      revision,
      input,
      existing,
      authority.actor.superuser,
    );
    const result = await authority.previewProfileChange(proposal, revision);
    const impact = await this.impact(
      tx,
      authority.actor,
      proposal,
      existing,
      result.added,
      includeSample,
    );
    const { fingerprint, ...effective } = await reviewEffectiveDelta(
      tx,
      sql`select a.account_id as id from ${accessAssignment} a where a.profile_id = ${id} and ${current}
        union
        select a.account_id as id from ${accessAssignment} a join ${accessAssignment} source on source.id = a.source_assignment_id
        where source.profile_id = ${id} and ${current}`,
      existing,
      proposal,
      this.auth.isDevelopment,
      this.auth.config,
    );
    const token = hash([
      authority.actor.accountId,
      id,
      revision,
      proposal.name,
      proposal.description,
      proposal.policy,
      proposal.eligibleCategories,
      proposal.entitlementIds,
      input.disabled,
      result.fingerprint,
      impact.assignments,
      impact.delegations,
      impact.alreadyInDefaults,
      fingerprint,
    ]);
    return {
      proposal,
      restored: Boolean(existing.retiredAt && !proposal.retiredAt),
      summary: {
        token,
        affectedAccounts: result.affectedAccounts,
        added: result.added,
        removed: result.removed,
        addedCategories: proposal.eligibleCategories.filter(
          (category) => !existing.eligibleCategories.includes(category),
        ),
        removedCategories: existing.eligibleCategories.filter(
          (category) => !proposal.eligibleCategories.includes(category),
        ),
        ...impact,
        effective,
      },
    };
  }

  preview(
    request: FastifyRequest,
    id: string,
    revision: string,
    input: ProfileInput,
  ) {
    return this.auth.review(
      request,
      "iam.profile.manage",
      async (authority, tx) =>
        (await this.reviewChange(tx, authority, id, revision, input)).summary,
    );
  }

  apply(
    request: FastifyRequest,
    id: string,
    revision: string,
    input: ProfileInput,
    token: string,
  ) {
    return this.auth.mutate(
      request,
      "iam.profile.manage",
      async (authority, tx) => {
        const { proposal, summary, restored } = await this.reviewChange(
          tx,
          authority,
          id,
          revision,
          input,
          false,
        );
        if (summary.token !== token) changed();
        const updated = await tx
          .update(accessProfile)
          .set({
            name: proposal.name,
            description: proposal.description,
            policy: proposal.policy,
            revision: randomUUID(),
            eligibleCategories: [...proposal.eligibleCategories],
            retiredAt: proposal.retiredAt,
          })
          .where(
            and(eq(accessProfile.id, id), eq(accessProfile.revision, revision)),
          )
          .returning({ id: accessProfile.id });
        if (!updated.length) changed();
        await this.setPermissions(tx, id, proposal.entitlementIds);
        return {
          result: { id },
          history: {
            targetProfileId: id,
            affectedAccounts: summary.affectedAccounts,
            changes: {
              access: {
                action: input.disabled
                  ? "Profile disabled"
                  : restored
                    ? "Profile restored"
                    : "Profile updated",
                added: summary.added,
                removed: summary.removed,
                categories: proposal.eligibleCategories,
                analystAssignable: input.analystAssignable,
              },
            },
          },
        };
      },
    );
  }

  async defaults(request: FastifyRequest) {
    const actor = await this.auth.authorize(request, "iam.default.view");
    const visible = actor.iamCategories("iam.default.view");
    if (!visible.length) return [];
    const rows = await this.db
      .select({
        category: defaultAccess.category,
        id: defaultAccess.baselineProfileId,
        revision: defaultAccess.revision,
        name: accessProfile.name,
        permissions: sql<
          string[]
        >`coalesce((select jsonb_agg(entitlement_id order by entitlement_id)
        from ${profileEntitlement} where profile_id=${accessProfile.id}), '[]'::jsonb)`,
      })
      .from(defaultAccess)
      .innerJoin(
        accessProfile,
        eq(defaultAccess.baselineProfileId, accessProfile.id),
      )
      .where(inArray(defaultAccess.category, visible));
    return rows
      .map((row) => ({
        ...row,
        canEdit: actor
          .iamCategories("iam.default.configure")
          .includes(row.category),
        options: this.catalogue(actor).filter(
          (entry) =>
            entry.baseline &&
            entry.eligibleCategories.includes(row.category) &&
            actor.has(entry.id),
        ),
      }))
      .sort(
        (a, b) =>
          categories.indexOf(a.category) - categories.indexOf(b.category),
      );
  }

  private async reviewDefault(
    tx: DatabaseTransaction,
    authority: import("./authority.js").AdministrativeAuthority,
    category: IdentityCategory,
    revision: string,
    ids: string[],
  ) {
    authority.assertCategory("iam.default.configure", category);
    const [row] = await tx
      .select()
      .from(defaultAccess)
      .where(eq(defaultAccess.category, category));
    if (!row || row.revision !== revision) return changed();
    const existing = await authority.loadProfile(row.baselineProfileId);
    if (!existing || existing.id !== baselineId(category)) return deny();
    const permissions = memberSet(ids);
    if (
      permissions.length !== ids.length ||
      !validateProfile(
        { ...existing, entitlementIds: permissions },
        this.auth.config.entitlements,
      ) ||
      !permissions.every(
        (id) =>
          supportsDefaultAccess(this.auth.config.entitlements.get(id)) &&
          authority.actor.covers(id, { type: "self" }),
      )
    )
      throw new BadRequestException(
        "Keep the required account permissions and choose only eligible Default Access permissions.",
      );
    const {
      rows: [population],
    } = await tx.execute<{ count: number; scope: string }>(sql`
      select count(*)::int as count, md5(coalesce(string_agg(user_id, ',' order by user_id),''))
        as scope from ${identity} where category=${category} and (not synthetic or ${this.auth.isDevelopment})
    `);
    const added = permissions.filter(
      (item) => !existing.entitlementIds.includes(item),
    );
    const removed = existing.entitlementIds.filter(
      (item) => !permissions.includes(item),
    );
    const { fingerprint, ...effective } = await reviewEffectiveDelta(
      tx,
      sql`select user_id as id from ${identity} where category = ${category}
        and state = 'active' and not must_change_password and (not synthetic or ${this.auth.isDevelopment})`,
      existing,
      { ...existing, entitlementIds: permissions },
      this.auth.isDevelopment,
      this.auth.config,
    );
    return {
      id: existing.id,
      permissions,
      added,
      removed,
      affectedAccounts: population!.count,
      effective,
      token: hash([
        authority.actor.accountId,
        category,
        revision,
        existing.revision,
        permissions,
        population!.scope,
        fingerprint,
      ]),
    };
  }

  previewDefault(
    request: FastifyRequest,
    category: IdentityCategory,
    revision: string,
    ids: string[],
  ) {
    return this.auth.review(request, "iam.default.configure", (authority, tx) =>
      this.reviewDefault(tx, authority, category, revision, ids),
    );
  }

  applyDefault(
    request: FastifyRequest,
    category: IdentityCategory,
    revision: string,
    ids: string[],
    token: string,
  ) {
    return this.auth.mutate(
      request,
      "iam.default.configure",
      async (authority, tx) => {
        const review = await this.reviewDefault(
          tx,
          authority,
          category,
          revision,
          ids,
        );
        if (review.token !== token) changed();
        if (review.added.length || review.removed.length) {
          await this.setPermissions(tx, review.id, review.permissions);
          await tx
            .update(accessProfile)
            .set({ revision: randomUUID() })
            .where(eq(accessProfile.id, review.id));
        }
        const updated = await tx
          .update(defaultAccess)
          .set({ revision: randomUUID() })
          .where(
            and(
              eq(defaultAccess.category, category),
              eq(defaultAccess.revision, revision),
            ),
          )
          .returning({ category: defaultAccess.category });
        if (!updated.length) changed();
        return {
          result: { category },
          history: {
            targetProfileId: review.id,
            affectedAccounts: review.affectedAccounts,
            changes: {
              access: {
                action: "Default Access updated",
                added: review.added,
                removed: review.removed,
                categories: [category],
              },
            },
          },
        };
      },
    );
  }

  async compare(request: FastifyRequest, leftId: string, rightId: string) {
    await this.auth.authorize(request, "iam.profile.view");
    if (!leftId || !rightId || leftId === rightId)
      throw new BadRequestException("Select two distinct profiles to compare.");
    const [left, right] = await Promise.all([
      this.get(request, leftId, 1),
      this.get(request, rightId, 1),
    ]);
    const leftSet = new Map(left.permissions.map((p) => [p.id, p]));
    const rightSet = new Map(right.permissions.map((p) => [p.id, p]));
    const sharedPermissions = left.permissions.filter((p) =>
      rightSet.has(p.id),
    );
    const leftOnlyPermissions = left.permissions.filter(
      (p) => !rightSet.has(p.id),
    );
    const rightOnlyPermissions = right.permissions.filter(
      (p) => !leftSet.has(p.id),
    );
    return {
      left: {
        id: left.id,
        name: left.name,
        description: left.description,
        kind: left.kind,
        policy: left.policy,
        disabled: left.disabled,
        categories: left.categories,
        assignedCount: left.assignedCount,
      },
      right: {
        id: right.id,
        name: right.name,
        description: right.description,
        kind: right.kind,
        policy: right.policy,
        disabled: right.disabled,
        categories: right.categories,
        assignedCount: right.assignedCount,
      },
      sharedPermissions,
      leftOnlyPermissions,
      rightOnlyPermissions,
    };
  }

  async affected(
    request: FastifyRequest,
    id: string,
    query: { page?: number; category?: IdentityCategory; search?: string },
  ) {
    const actor = await this.auth.authorize(request, "iam.profile.view");
    const [profile] = await this.db
      .select()
      .from(accessProfile)
      .where(and(eq(accessProfile.id, id), this.visibility(actor)));
    if (!profile) throw new NotFoundException("Access profile not found.");
    const page = query.page ?? 1;
    const term = query.search?.trim();
    const { rows } = await this.db.execute<{
      accountId: string;
      fullName: string;
      username: string;
      reference: string;
      category: IdentityCategory;
      scopeType: string;
      resourceId: string | null;
      startsAt: Date;
      expiresAt: Date | null;
      total: number;
    }>(sql`
      select i.user_id as "accountId", i.display_name as "fullName", u.username,
        i.institutional_reference as reference, i.category,
        a.scope_type as "scopeType", a.resource_id as "resourceId",
        a.starts_at as "startsAt", a.expires_at as "expiresAt",
        count(*) over()::int as total
      from ${accessAssignment} a
      join ${identity} i on i.user_id = a.account_id
      join auth_user u on u.id = i.user_id
      where a.profile_id = ${id} and ${current}
        and ${actor.whereIamAccounts("iam.directory.view", sql`i.category`)}
        and ${actor.whereIamAccounts("iam.profile.view", sql`i.category`)}
        and (not i.synthetic or ${this.auth.isDevelopment})
        and ${query.category ? sql`i.category = ${query.category}` : sql`true`}
        and ${term ? sql`(i.display_name ilike ${"%" + searchLiteral(term) + "%"} or i.institutional_reference ilike ${"%" + searchLiteral(term) + "%"})` : sql`true`}
      order by lower(i.display_name), i.user_id, a.id
      limit 25 offset ${(page - 1) * 25}
    `);
    return {
      items: rows.map((row) => ({
        accountId: row.accountId,
        fullName: row.fullName,
        username: row.username,
        reference: row.reference,
        category: row.category,
        scopeType: row.scopeType,
        resourceId: row.resourceId,
        startsAt: new Date(row.startsAt).toISOString(),
        expiresAt: row.expiresAt ? new Date(row.expiresAt).toISOString() : null,
      })),
      count: rows[0]?.total ?? 0,
      page,
      pageSize: 25,
    };
  }

  async exportAffected(request: FastifyRequest, id: string) {
    const actor = await this.auth.authorize(request, "iam.profile.view");
    if (!actor.has("iam.export.run")) throw deny();
    const profile = await this.get(request, id, 1);
    const { rows } = await this.db.execute<{
      accountId: string;
      fullName: string;
      username: string;
      reference: string;
      category: IdentityCategory;
      scopeType: string;
      resourceId: string | null;
      startsAt: Date;
      expiresAt: Date | null;
    }>(sql`
      select i.user_id as "accountId", i.display_name as "fullName", u.username,
        i.institutional_reference as reference, i.category,
        a.scope_type as "scopeType", a.resource_id as "resourceId",
        a.starts_at as "startsAt", a.expires_at as "expiresAt"
      from ${accessAssignment} a
      join ${identity} i on i.user_id = a.account_id
      join auth_user u on u.id = i.user_id
      where a.profile_id = ${id} and ${current}
        and ${actor.whereIamAccounts("iam.directory.view", sql`i.category`)}
        and ${actor.whereIamAccounts("iam.profile.view", sql`i.category`)}
        and (not i.synthetic or ${this.auth.isDevelopment})
      order by lower(i.display_name), i.user_id
      limit 5000
    `);
    return writeWorkbookReport([
      {
        name: "Profile Assignees",
        headings: [
          "Profile",
          "Full Name",
          "University ID",
          "Username",
          "Category",
          "Scope Type",
          "Resource ID",
          "Starts At",
          "Expires At",
        ],
        rows: rows.map((row) => [
          profile.name,
          row.fullName,
          row.reference,
          row.username,
          row.category,
          row.scopeType,
          row.resourceId ?? "",
          new Date(row.startsAt).toISOString(),
          row.expiresAt ? new Date(row.expiresAt).toISOString() : "",
        ]),
      },
      {
        name: "Profile Permissions",
        headings: ["Module", "Permission ID", "Permission Label"],
        rows: profile.permissions.map((p) => [p.module, p.id, p.label]),
      },
    ]);
  }
}
