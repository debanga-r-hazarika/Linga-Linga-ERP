import { ForbiddenException, NotFoundException } from "@nestjs/common";
import { sql, type SQL } from "drizzle-orm";
import {
  accessAssignment,
  accessProfile,
  assistantRelationship,
  defaultAccess,
  iamBatch,
  iamBatchRow,
  iamHistory,
  identity,
  profileEntitlement,
  protectedAuthority,
  responsibility,
  user,
  type createDatabase,
} from "@great/database";
import type {
  AccessInspection,
  AccessRecipient,
  AccessSource,
  AccessSourceType,
  AccountStatus,
  IamActivity,
  IamActivityDetail,
  IamOverview,
  IamPage,
  IdentityCategory,
  InspectableAccount,
  ProfileDefinition,
  ResourceScope,
} from "@great/shared";
import type { FastifyRequest } from "fastify";
import {
  accessCohortSize,
  directAssignmentScope,
  inspectAccountAccess,
  inspectAccountPage,
  maxAssignments,
  parseScope,
  profileJson,
  type EffectiveAccess,
} from "./access.js";
import type { AuthorizationService } from "./authority.js";
import { categories } from "./catalogue.js";
import { scopeParts } from "./profile-impact.js";
import { bulkOperations } from "./bulk-input.js";

type DB = ReturnType<typeof createDatabase>["db"];
type PageFilter = {
  search?: string;
  category?: IdentityCategory;
  page?: number;
  pageSize?: number;
};
export type RecipientFilter = PageFilter & {
  status?: AccountStatus;
  profile?: string;
  permission?: string;
};
export type ActivityFilter = PageFilter & {
  start?: string;
  end?: string;
  actor?: string;
  target?: string;
  operation?: string;
  outcome?: string;
};

const pattern = (value?: string) =>
  "%" + (value ?? "").trim().replace(/[\\%_]/g, "\\$&") + "%";
const accountFields = sql`i.user_id as "accountId", i.display_name as "fullName",
  u.username, i.institutional_reference as "institutionalReference", i.category,
  i.state as status, i.must_change_password as "mustChangePassword"`;
const protectedProfile = (profile: SQL) =>
  sql`${profile}.policy = 'protected' and ${profile}.kind <> 'baseline'`;
const accountAlias = sql`i`;
const profileAlias = sql`p`;
const recordedActions = [
  "Profile created",
  "Profile updated",
  "Profile disabled",
  "Profile restored",
  "Default Access updated",
  "Responsibility added",
  "Responsibility updated",
  "Responsibility ended",
  "Assistant added",
  "Assistant access replaced",
  "Assistant relationship ended",
  "Temporary access granted",
  "Temporary access removed",
  "Access assigned",
  "Access removed",
];

export function iamWorkspaceCapabilities(actor?: EffectiveAccess) {
  const overview = Boolean(actor?.has("iam.overview.view"));
  const inspection = Boolean(
    actor
      ?.iamCategories("iam.user-access.view")
      .some((category) =>
        actor.iamCategories("iam.directory.view").includes(category),
      ),
  );
  return {
    ...(overview ? { iamOverview: true } : {}),
    ...(inspection ? { userAccess: true } : {}),
    ...(actor?.has("iam.history.view") ? { activityHistory: true } : {}),
  };
}

type StoredSource = {
  id: string;
  profileId: string;
  profile: string;
  scopeType: string;
  resourceId: string | null;
  targetCategories: IdentityCategory[] | null;
  type: AccessSourceType;
  startsAt: string | Date | null;
  expiresAt: string | Date | null;
  revoked: boolean;
  expired: boolean;
  scheduled: boolean;
  disabled: boolean;
  ended: boolean;
  grantedBy: string | null;
  relationship: string | null;
  originalProfile: string | null;
  permissions: string[];
};

type StoredEvent = Omit<IamActivity, "time"> & {
  time: Date | string;
  reason?: string;
  batchId?: string;
  context?: {
    operation?: unknown;
    previousState?: unknown;
    currentState?: unknown;
    access?: { added?: unknown; removed?: unknown; scope?: unknown };
  };
};

function activityRow(row: StoredEvent): IamActivity {
  return {
    id: row.id,
    time: new Date(row.time).toISOString(),
    operation: row.operation,
    outcome: row.outcome,
    actor: row.actor ?? undefined,
    target: row.target ?? undefined,
    profile: row.profile ?? undefined,
    category: row.category ?? undefined,
    description:
      row.description && recordedActions.includes(row.description)
        ? row.description
        : undefined,
  };
}

function sourceState(
  source: StoredSource,
  account: InspectableAccount,
  effective: boolean,
): Pick<AccessSource, "status" | "reason"> {
  if (source.revoked)
    return {
      status: "Revoked",
      reason: source.ended
        ? "The assistant relationship or responsibility ended."
        : "The assignment was revoked.",
    };
  if (source.expired)
    return {
      status: "Expired",
      reason: "The assignment reached its end date.",
    };
  if (source.scheduled)
    return {
      status: "Scheduled",
      reason: "The assignment has a future start date.",
    };
  if (effective)
    return {
      status: "Effective",
      reason: "The authorization service currently accepts this source.",
    };
  const reason =
    account.status !== "active"
      ? "The account is " + account.status + "."
      : account.mustChangePassword
        ? "The account must change its initial password."
        : source.disabled
          ? "The profile is disabled."
          : source.ended
            ? "The assistant relationship or responsibility ended."
            : source.type === "temporary"
              ? "The grant or its original authority is no longer valid for this scope."
              : "The profile, assignment or resource scope did not pass current authorization checks.";
  return { status: "Inactive", reason };
}

export class IamWorkspaceService {
  constructor(
    private readonly db: DB,
    private readonly auth: AuthorizationService,
  ) {}

  private visible(
    actor: EffectiveAccess,
    capability:
      "iam.overview.view" | "iam.user-access.view" | "iam.history.view",
    alias: SQL,
  ) {
    return sql`(${actor.whereIamAccounts(capability, sql`${alias}.category`)}
      and (${this.auth.isDevelopment} or not ${alias}.synthetic))`;
  }

  private inspectionScope(actor: EffectiveAccess, alias = accountAlias) {
    return sql`(${this.visible(actor, "iam.user-access.view", alias)}
      and ${actor.whereIamAccounts("iam.directory.view", sql`${alias}.category`)})`;
  }

  private profileScope(actor: EffectiveAccess, alias = profileAlias) {
    return sql`(${actor.superuser} or (not (${protectedProfile(alias)})
      and ${alias}.eligible_categories && ARRAY[${sql.join(
        actor.iamCategories("iam.profile.view").map((value) => sql`${value}`),
        sql`, `,
      )}]::identity_category[]))`;
  }

  async filters(request: FastifyRequest, search?: string) {
    const actor = await this.auth.authorize(request, "iam.user-access.view");
    if (!iamWorkspaceCapabilities(actor).userAccess)
      throw new ForbiddenException("Access denied");
    const { rows: profiles } = await this.db.execute<{
      id: string;
      name: string;
    }>(sql`
      select p.id, p.name from ${accessProfile} p where ${this.profileScope(actor)}
        and p.name ilike ${pattern(search)}
      order by lower(p.name), p.id limit 25
    `);
    return {
      profiles,
      permissions: [...this.auth.config.entitlements]
        .map(([id, { label, module }]) => ({ id, label, module }))
        .sort(
          (a, b) =>
            a.module.localeCompare(b.module) || a.label.localeCompare(b.label),
        ),
    };
  }

  async recipients(
    request: FastifyRequest,
    filter: RecipientFilter,
  ): Promise<IamPage<AccessRecipient>> {
    const actor = await this.auth.authorize(request, "iam.user-access.view");
    if (!iamWorkspaceCapabilities(actor).userAccess)
      throw new ForbiddenException("Access denied");
    if (
      filter.permission &&
      !this.auth.config.entitlements.has(filter.permission)
    )
      throw new NotFoundException("Permission not found.");
    if (filter.profile) {
      const { rows } = await this.db
        .execute(sql`select 1 from ${accessProfile} p
        where p.id = ${filter.profile} and ${this.profileScope(actor)}`);
      if (!rows.length) throw new NotFoundException("Profile not found.");
    }

    const page = filter.page ?? 1;
    const pageSize = filter.pageSize ?? 25;
    const reverse = Boolean(filter.profile || filter.permission);
    const matches = sql`(
      ${filter.profile ? sql`p.id = ${filter.profile}` : sql`true`}
      and ${filter.permission ? sql`exists (select 1 from ${profileEntitlement} pe where pe.profile_id = p.id and pe.entitlement_id = ${filter.permission})` : sql`true`}
      and (${actor.superuser} or not (${protectedProfile(profileAlias)}))
    )`;
    const candidateProfiles = reverse
      ? sql`
      matching_profiles as materialized (select p.id from ${accessProfile} p where ${matches}),
      assigned as (
        select distinct a.account_id from ${accessAssignment} a join matching_profiles p on p.id = a.profile_id
        where a.revoked_at is null
      ),
      baseline_categories as (
        select d.category from ${defaultAccess} d where
          d.baseline_profile_id in (select id from matching_profiles)
          or d.supplemental_profile_id in (select id from matching_profiles)
      ),
    `
      : sql``;
    const {
      rows: [result],
    } = await this.db.execute<{
      items: InspectableAccount[];
      count: number;
    }>(sql`
      with ${candidateProfiles} matches as materialized (
        select ${accountFields} from ${identity} i join ${user} u on u.id = i.user_id
        where ${this.inspectionScope(actor)}
          and ${filter.search?.trim() ? sql`(i.display_name ilike ${pattern(filter.search)} or i.institutional_reference ilike ${pattern(filter.search)} or u.username ilike ${pattern(filter.search)})` : sql`true`}
          and ${filter.category ? sql`i.category = ${filter.category}` : sql`true`}
          and ${filter.status ? sql`i.state = ${filter.status}` : sql`true`}
          and ${
            reverse
              ? sql`(
            i.category in (select category from baseline_categories)
            or i.user_id in (select account_id from assigned)
            ${
              actor.superuser && filter.permission && !filter.profile
                ? sql`or i.user_id in (
              select h.account_id from ${protectedAuthority} h where h.environment = ${this.auth.isDevelopment ? "development" : "production"}
            )`
                : sql``
            }
          )`
              : sql`true`
          }
      ), page as (
        select * from matches order by lower("fullName"), "accountId" limit ${pageSize} offset ${(page - 1) * pageSize}
      )
      select (select count(*)::int from matches) as count,
        coalesce((select jsonb_agg(page order by lower("fullName"), "accountId") from page), '[]'::jsonb) as items
    `);
    const items: AccessRecipient[] = result!.items;
    if (reverse && items.length) {
      const access = await inspectAccountPage(
        this.db,
        sql`select unnest(ARRAY[${sql.join(
          items.map((item) => sql`${item.accountId}::text`),
          sql`, `,
        )}]) as id`,
        this.auth.isDevelopment,
        this.auth.config,
      );
      const { rows } = await this.db.execute<{
        id: string;
        type: AccessSourceType;
      }>(sql`
        select a.id, case when a.source_assignment_id is not null then 'temporary'
          when ar.id is not null then 'assistant' else 'direct' end as type
        from ${accessAssignment} a join ${accessProfile} p on p.id = a.profile_id
        left join ${assistantRelationship} ar on ar.assignment_id = a.id
        where a.account_id = any(ARRAY[${sql.join(
          items.map((item) => sql`${item.accountId}`),
          sql`, `,
        )}]::text[])
          and a.revoked_at is null and ${matches}
      `);
      const types = new Map(rows.map((row) => [row.id, row.type]));
      for (const item of items) {
        const current = access.get(item.accountId);
        item.superuser = Boolean(
          actor.superuser &&
          filter.permission &&
          !filter.profile &&
          current?.superuser,
        );
        const unique = new Map<
          string,
          NonNullable<AccessRecipient["grants"]>[number]
        >();
        for (const grant of current?.grants ?? []) {
          if (filter.permission && grant.entitlementId !== filter.permission)
            continue;
          if (filter.profile && grant.profileId !== filter.profile) continue;
          const type = grant.assignmentId
            ? types.get(grant.assignmentId)
            : "default";
          if (!type) continue;
          const key = JSON.stringify([grant.profileId, type, grant.scope]);
          unique.set(key, {
            profile: grant.profileName,
            scope: grant.scope,
            type,
          });
        }
        item.grants = [...unique.values()];
      }
    }
    return { items, page, pageSize, count: result!.count };
  }

  async inspection(
    request: FastifyRequest,
    id: string,
  ): Promise<AccessInspection> {
    const actor = await this.auth.authorize(request, "iam.user-access.view");
    return this.db.transaction(
      async (tx) => {
        const {
          rows: [account],
        } = await tx.execute<InspectableAccount>(sql`
        select ${accountFields} from ${identity} i join ${user} u on u.id = i.user_id
        where i.user_id = ${id} and ${this.inspectionScope(actor)}
      `);
        if (!account) throw new NotFoundException("User not found.");
        const effective = await inspectAccountAccess(
          tx,
          id,
          this.auth.isDevelopment,
          this.auth.config,
        );
        const { rows } = await tx.execute<StoredSource>(sql`
        with sources as (
          select a.id::text, a.profile_id, a.scope_type, a.resource_id, a.target_categories,
            a.starts_at, a.expires_at, a.revoked_at is not null as revoked,
            a.expires_at <= statement_timestamp() as expired, a.starts_at > statement_timestamp() as scheduled,
            coalesce(ar.ended_at, role.ended_at) is not null as ended,
            case when a.source_assignment_id is not null then 'temporary'
              when ar.id is not null then 'assistant' else 'direct' end as type,
            grantor.display_name as "grantedBy",
            case when holder.user_id is not null then role.name end as relationship,
            originating_profile.name as "originalProfile"
          from ${accessAssignment} a
          left join ${assistantRelationship} ar on ar.assignment_id = a.id
          left join ${responsibility} role on role.id = ar.responsibility_id
          left join ${identity} holder on holder.user_id = role.account_id and ${this.inspectionScope(actor, sql`holder`)}
            and (${actor.superuser} or not exists (select 1 from ${protectedAuthority} anchor where anchor.account_id = holder.user_id))
          left join ${identity} grantor on grantor.user_id = a.granted_by and ${this.inspectionScope(actor, sql`grantor`)}
            and (${actor.superuser} or not exists (select 1 from ${protectedAuthority} anchor where anchor.account_id = grantor.user_id))
          left join ${accessAssignment} originating_assignment on originating_assignment.id = a.source_assignment_id
            and originating_assignment.account_id = grantor.user_id
          left join ${accessProfile} originating_profile on originating_profile.id = originating_assignment.profile_id
            and (${actor.superuser} or not (${protectedProfile(sql`originating_profile`)}))
          where a.account_id = ${id}
          union all
          select 'default:' || p.id, p.id, 'self', null, null, null, null, false, false, false, false, 'default', null, null, null
          from ${defaultAccess} d join ${accessProfile} p on p.id in (d.baseline_profile_id, d.supplemental_profile_id)
          where d.category = ${account.category}
        )
        select s.id, p.id as "profileId", p.name as profile, s.type,
          s.scope_type as "scopeType", s.resource_id as "resourceId", to_jsonb(s.target_categories) as "targetCategories",
          s.starts_at as "startsAt", s.expires_at as "expiresAt", s.revoked, s.expired, s.scheduled,
          p.retired_at is not null as disabled, s.ended, s."grantedBy", s.relationship, s."originalProfile",
          array(select entitlement_id from ${profileEntitlement} where profile_id = p.id order by entitlement_id limit 256) as permissions
        from sources s join ${accessProfile} p on p.id = s.profile_id
        where ${actor.superuser} or not (${protectedProfile(profileAlias)})
        order by (s.type = 'default') desc, (not s.revoked and not coalesce(s.expired,false) and not s.scheduled) desc,
          s.starts_at desc nulls last, s.id limit 279
      `);
        const { rows: roles } = await tx.execute<
          AccessInspection["responsibilities"][number]
        >(sql`
        select id, name, ended_at is not null as ended from ${responsibility}
        where account_id = ${id} order by ended_at nulls first, name, id limit 50
      `);
        const grants = new Map<string, string[]>();
        for (const grant of effective?.grants ?? []) {
          const key = grant.assignmentId ?? "default:" + grant.profileId;
          const group = grants.get(key) ?? [];
          group.push(grant.entitlementId);
          grants.set(key, group);
        }
        const visibleSources = new Set(rows.map(({ id }) => id));
        const visibleGrants = (effective?.grants ?? []).filter((grant) =>
          visibleSources.has(
            grant.assignmentId ?? "default:" + grant.profileId,
          ),
        );
        const alternatives = new Map<string, number>();
        const token = (permission: string, scope: string) =>
          JSON.stringify([permission, scope]);
        for (const grant of visibleGrants) {
          for (const scope of scopeParts(grant.scope)) {
            const key = token(grant.entitlementId, scope);
            alternatives.set(key, (alternatives.get(key) ?? 0) + 1);
          }
        }
        const removal = new Map<string, NonNullable<AccessSource["removal"]>>();
        for (const grant of visibleGrants) {
          if (!grant.assignmentId) continue;
          const change = removal.get(grant.assignmentId) ?? {
            lose: 0,
            retain: 0,
          };
          const hasInstitution =
            grant.scope.type !== "institution" &&
            alternatives.has(token(grant.entitlementId, "institution"));
          const covered =
            hasInstitution ||
            scopeParts(grant.scope).every(
              (scope) =>
                (alternatives.get(token(grant.entitlementId, scope)) ?? 0) > 1,
            );
          if (covered || (actor.superuser && effective?.superuser))
            change.retain++;
          else change.lose++;
          removal.set(grant.assignmentId, change);
        }
        return {
          account,
          superuser: actor.superuser && Boolean(effective?.superuser),
          responsibilities: roles,
          hasMoreSources: rows.length > 278,
          sources: rows.slice(0, 278).map((source) => ({
            id: source.id,
            type: source.type,
            profile: source.profile,
            scope: parseScope(source),
            startsAt: source.startsAt
              ? new Date(source.startsAt).toISOString()
              : undefined,
            expiresAt: source.expiresAt
              ? new Date(source.expiresAt).toISOString()
              : undefined,
            grantedBy: source.grantedBy ?? undefined,
            relationship: source.relationship ?? undefined,
            originalProfile: source.originalProfile ?? undefined,
            permissions: source.permissions.flatMap((id) => {
              const entry = this.auth.config.entitlements.get(id);
              return entry
                ? [{ id, label: entry.label, module: entry.module }]
                : [];
            }),
            effectivePermissionIds: grants.get(source.id) ?? [],
            removal: removal.get(source.id),
            ...sourceState(source, account, grants.has(source.id)),
          })),
        };
      },
      { isolationLevel: "repeatable read", accessMode: "read only" },
    );
  }

  private async events(
    actor: EffectiveAccess,
    filter: ActivityFilter,
    id?: string,
    recentOnly = false,
  ) {
    const page = filter.page ?? 1;
    const pageSize = filter.pageSize ?? 25;
    const batch = sql`h.operation like 'iam.bulk.%'`;
    const category = sql`coalesce(target.category::text, case when ${batch} then h.context::jsonb->>'category' end)`;
    const {
      rows: [result],
    } = await this.db.execute<{ count: number; items: StoredEvent[] }>(sql`
      with visible as (
        select h.id, h.occurred_at as time, h.operation, h.outcome,
          author.display_name as actor, target.display_name as target, p.name as profile, ${category} as category,
          case when h.operation in ('iam.assignment.grant', 'iam.assignment.revoke', 'iam.profile.manage',
            'iam.default.configure', 'iam.assistant.manage', 'iam.delegation.manage')
            then h.context::jsonb->'access'->>'action' end as description
          ${
            id
              ? sql`, h.reason_code as reason, case when ${batch} then h.correlation_id end as "batchId",
            case when h.context is not null then h.context::jsonb end as context`
              : sql``
          }
        from ${iamHistory} h
        left join ${identity} target on target.user_id = h.target_account_id and ${this.visible(actor, "iam.history.view", sql`target`)}
        left join ${identity} author on author.user_id = h.actor_id and
          (${this.visible(actor, "iam.history.view", sql`author`)} or author.user_id = ${actor.accountId})
          and (${actor.superuser} or not exists (select 1 from ${protectedAuthority} anchor where anchor.account_id = author.user_id))
        left join ${accessProfile} p on p.id = h.target_profile_id and ${this.profileScope(actor)}
        where (${actor.superuser} or not exists (select 1 from ${protectedAuthority} anchor where anchor.account_id = target.user_id))
          and (h.target_profile_id is null or p.id is not null)
          and case when h.target_account_id is not null then target.user_id is not null
            when ${batch} then (${actor.superuser} or (h.actor_id = ${actor.accountId} and
              (${category} is null or ${category} in (select unnest(ARRAY[${sql.join(
                actor
                  .iamCategories("iam.history.view")
                  .map((value) => sql`${value}`),
                sql`, `,
              )}]::text[])))))
            when p.id is not null then ${actor.superuser} or p.eligible_categories <@ ARRAY[${sql.join(
              actor
                .iamCategories("iam.history.view")
                .map((value) => sql`${value}`),
              sql`, `,
            )}]::identity_category[]
            else ${actor.superuser} or h.actor_id = ${actor.accountId} end
          and ${id ? sql`h.id = ${id}::uuid` : sql`true`}
          and ${filter.target ? sql`target.user_id = ${filter.target}` : sql`true`}
          and ${filter.actor ? sql`author.display_name ilike ${pattern(filter.actor)}` : sql`true`}
          and ${filter.category ? sql`${category} = ${filter.category}` : sql`true`}
          and ${filter.operation ? sql`h.operation = ${filter.operation}` : sql`true`}
          and ${filter.outcome ? sql`h.outcome = ${filter.outcome}` : sql`true`}
          and ${filter.start ? sql`h.occurred_at >= ${filter.start}::date` : sql`true`}
          and ${filter.end ? sql`h.occurred_at < ${filter.end}::date + interval '1 day'` : sql`true`}
          and ${filter.search ? sql`concat_ws(' ', author.display_name, target.display_name, p.name, replace(h.operation, '.', ' ')) ilike ${pattern(filter.search)}` : sql`true`}
      ), page as (select * from visible order by time desc, id desc limit ${pageSize} offset ${(page - 1) * pageSize})
      select ${recentOnly ? sql`0` : sql`(select count(*)::int from visible)`} as count,
        coalesce((select jsonb_agg(page order by time desc, id desc) from page), '[]'::jsonb) as items
    `);
    return { items: result!.items, count: result!.count, page, pageSize };
  }

  async activity(
    request: FastifyRequest,
    filter: ActivityFilter,
  ): Promise<IamPage<IamActivity>> {
    const actor = await this.auth.authorize(request, "iam.history.view");
    const result = await this.events(actor, filter);
    return { ...result, items: result.items.map(activityRow) };
  }

  async event(request: FastifyRequest, id: string): Promise<IamActivityDetail> {
    const actor = await this.auth.authorize(request, "iam.history.view");
    const {
      items: [event],
    } = await this.events(actor, { pageSize: 1 }, id);
    if (!event) throw new NotFoundException("Activity not found.");
    const labels = (value: unknown) =>
      Array.isArray(value)
        ? value.slice(0, 256).flatMap((id: unknown) => {
            const entry =
              typeof id === "string"
                ? this.auth.config.entitlements.get(id)
                : undefined;
            return entry ? [entry.label] : [];
          })
        : [];
    const state = (value: unknown) =>
      value === "active" || value === "suspended" || value === "deactivated"
        ? value
        : undefined;
    const stored = event.context?.access?.scope as ResourceScope | undefined;
    const scope =
      stored?.type === "resource" && actor.superuser
        ? parseScope({
            scopeType: stored.scopeType,
            resourceId: stored.resourceId,
            targetCategories: null,
          })
        : stored?.type === "self"
          ? { type: "self" as const }
          : stored?.type === "institution" &&
              Array.isArray(stored.targetCategories) &&
              stored.targetCategories.every(
                (category) =>
                  categories.includes(category) &&
                  actor.iamCategories("iam.history.view").includes(category),
              )
            ? {
                type: "institution" as const,
                targetCategories: stored.targetCategories,
              }
            : undefined;
    return {
      ...activityRow(event),
      batchId: event.batchId ?? undefined,
      batchOperation:
        event.batchId &&
        typeof event.context?.operation === "string" &&
        Object.hasOwn(bulkOperations, event.context.operation)
          ? event.context.operation
          : undefined,
      scope,
      reason: [
        "operator_request",
        "institutional_change",
        "access_review",
        "recovery",
      ].includes(event.reason ?? "")
        ? event.reason
        : undefined,
      previous: state(event.context?.previousState),
      updated: state(event.context?.currentState),
      added: event.profile ? labels(event.context?.access?.added) : [],
      removed: event.profile ? labels(event.context?.access?.removed) : [],
    };
  }

  private async overviewAssignments(
    actor: EffectiveAccess,
  ): Promise<IamOverview["access"]> {
    return this.db.transaction(
      async (tx) => {
        const visible = this.visible(actor, "iam.overview.view", accountAlias);
        const profile = sql`(${actor.superuser} or not (${protectedProfile(profileAlias)}))`;
        const {
          rows: [inventory],
        } = await tx.execute<{
          profiles: number;
          recordedAssignments: number;
        }>(sql`
        select (select count(*)::int from ${accessProfile} p
          where p.retired_at is null and ${this.profileScope(actor)}) as profiles,
          (select count(*)::int from ${accessAssignment} a join ${identity} i on i.user_id = a.account_id
            join ${accessProfile} p on p.id = a.profile_id where ${visible} and ${profile}) as "recordedAssignments"
      `);
        const result: IamOverview["access"] = {
          ...inventory!,
          effectiveAssignments: 0,
          temporary: 0,
          expiring: 0,
          assistants: 0,
          ...(actor.superuser ? { protected: 0 } : {}),
        };
        // Ordinary self and institution scopes can be validated once per distinct profile/category/scope.
        // Resource and delegated cohorts use full resolution, including source and authoritative resource checks.
        const active = sql`a.revoked_at is null and a.starts_at <= transaction_timestamp()
        and (a.expires_at is null or a.expires_at > transaction_timestamp())`;
        const detailed = sql`a.source_assignment_id is not null or a.scope_type not in ('self', 'institution')`;
        const { rows: simple } = await tx.execute<{
          category: IdentityCategory;
          profile: ProfileDefinition;
          scopeType: string;
          resourceId: string | null;
          targetCategories: IdentityCategory[] | null;
          count: number;
          assistants: number;
          protected: number;
        }>(sql`
        with grants as materialized (
          select a.* from ${accessAssignment} a join ${identity} i on i.user_id = a.account_id
          where ${visible} and i.state = 'active' and not i.must_change_password and ${active}
        ), eligible as (
          select a.account_id from grants a group by a.account_id
          having count(*) <= ${maxAssignments} and not bool_or(${detailed})
        ), grouped as (
          select i.category, a.profile_id, a.scope_type, a.resource_id, a.target_categories,
            count(*)::int as count, count(*) filter (where ar.id is not null)::int as assistants,
            count(*) filter (where ${protectedProfile(profileAlias)})::int as protected
          from grants a join eligible e on e.account_id = a.account_id
          join ${identity} i on i.user_id = a.account_id join ${accessProfile} p on p.id = a.profile_id
          left join ${assistantRelationship} ar on ar.assignment_id = a.id
          left join ${responsibility} role on role.id = ar.responsibility_id
          where ${profile} and ar.ended_at is null and role.ended_at is null
          group by i.category, a.profile_id, a.scope_type, a.resource_id, a.target_categories
        )
        select category, scope_type as "scopeType", resource_id as "resourceId",
          to_jsonb(target_categories) as "targetCategories", count, assistants, protected,
          ${profileJson(sql`grouped.profile_id`)} as profile from grouped
      `);
        for (const row of simple) {
          if (
            !directAssignmentScope(
              row.profile,
              row.category,
              row,
              this.auth.config,
            )
          )
            continue;
          result.effectiveAssignments += row.count;
          result.assistants += row.assistants;
          if (actor.superuser) result.protected! += row.protected;
        }
        let after: string | undefined;
        for (;;) {
          const { rows } = await tx.execute<{ id: string }>(sql`
          select distinct i.user_id as id from ${identity} i join ${accessAssignment} a on a.account_id = i.user_id
          join ${accessProfile} p on p.id = a.profile_id
          where ${visible} and i.state = 'active' and not i.must_change_password
            and ${active} and (${detailed})
            ${after === undefined ? sql`` : sql`and i.user_id > ${after}`}
          order by i.user_id limit ${accessCohortSize}
        `);
          if (!rows.length) break;
          after = rows.at(-1)!.id;
          const cohort = sql`select jsonb_array_elements_text(${JSON.stringify(rows.map(({ id }) => id))}::jsonb) as id`;
          const resolved = await inspectAccountPage(
            tx,
            cohort,
            this.auth.isDevelopment,
            this.auth.config,
            { at: sql`transaction_timestamp()` },
          );
          const effective = [
            ...new Set(
              [...resolved.values()].flatMap((access) =>
                access.grants.flatMap((grant) =>
                  grant.assignmentId ? [grant.assignmentId] : [],
                ),
              ),
            ),
          ];
          if (effective.length) {
            const {
              rows: [counts],
            } = await tx.execute<
              Pick<
                IamOverview["access"],
                | "effectiveAssignments"
                | "temporary"
                | "expiring"
                | "assistants"
                | "protected"
              >
            >(sql`
            select count(*)::int as "effectiveAssignments",
              count(*) filter (where a.source_assignment_id is not null)::int as temporary,
              count(*) filter (where a.source_assignment_id is not null and a.expires_at <= transaction_timestamp() + interval '7 days')::int as expiring,
              count(*) filter (where ar.id is not null)::int as assistants,
              count(*) filter (where ${protectedProfile(profileAlias)})::int as protected
            from jsonb_array_elements_text(${JSON.stringify(effective)}::jsonb) keys(id)
            join ${accessAssignment} a on a.id = keys.id::uuid
            join ${accessProfile} p on p.id = a.profile_id
            left join ${assistantRelationship} ar on ar.assignment_id = a.id
            where ${profile}
          `);
            result.effectiveAssignments += counts!.effectiveAssignments;
            result.temporary += counts!.temporary;
            result.expiring += counts!.expiring;
            result.assistants += counts!.assistants;
            if (actor.superuser) result.protected! += counts!.protected!;
          }
          if (rows.length < accessCohortSize) break;
        }
        return result;
      },
      { isolationLevel: "repeatable read", accessMode: "read only" },
    );
  }

  async overview(request: FastifyRequest): Promise<IamOverview> {
    const actor = await this.auth.authorize(request, "iam.overview.view");
    const scoped = this.visible(actor, "iam.overview.view", accountAlias);
    const actions: IamOverview["actions"] = [];
    if (actor.has("iam.account.create")) actions.push("create-user");
    if (
      actor
        .iamCategories("iam.assignment.grant")
        .some((category) =>
          actor.iamCategories("iam.directory.view").includes(category),
        )
    )
      actions.push("assign");
    if (actor.has("iam.profile.view") && actor.has("iam.profile.manage"))
      actions.push("create-profile");
    const bulk = Object.values(bulkOperations).some((requirements) =>
      requirements.every((permission) => actor.has(permission)),
    );
    if (bulk) actions.push("bulk");
    if (iamWorkspaceCapabilities(actor).userAccess) actions.push("inspect");
    if (actor.has("iam.history.view")) actions.push("history");

    const [accounts, access, attention, recent] = await Promise.all([
      this.db.execute<IamOverview["accounts"][number]>(sql`
        select category, count(*) filter (where state='active')::int as active,
          count(*) filter (where state='suspended')::int as suspended,
          count(*) filter (where state='deactivated')::int as deactivated,
          count(*) filter (where state='active' and must_change_password)::int as "pendingPassword"
        from ${identity} i where ${scoped} group by category order by category
      `),
      this.overviewAssignments(actor),
      bulk
        ? this.db.execute<NonNullable<IamOverview["attention"]>>(sql`
        with visible_batches as (
          select b.id, b.status, b.lease_until from ${iamBatch} b
          where b.actor_id = ${actor.accountId} and b.settings->>'category' in (
            select unnest(ARRAY[${sql.join(
              actor
                .iamCategories("iam.overview.view")
                .map((value) => sql`${value}`),
              sql`, `,
            )}]::text[])
          )
        )
        select (select count(*)::int from visible_batches where status='interrupted' or
          (status='processing' and lease_until <= statement_timestamp())) as interrupted,
          (select count(*)::int from ${iamBatchRow} r join visible_batches b on b.id=r.batch_id where r.status='failed') as failed
      `)
        : undefined,
      actor.has("iam.history.view")
        ? this.events(actor, { pageSize: 6 }, undefined, true)
        : undefined,
    ]);
    return {
      accounts: accounts.rows,
      access,
      attention: attention?.rows[0],
      recent: recent?.items.map(activityRow) ?? [],
      actions,
    };
  }
}
