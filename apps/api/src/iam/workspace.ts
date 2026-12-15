import {
  ForbiddenException,
  NotFoundException,
  BadRequestException,
} from "@nestjs/common";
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
  identityAffiliation,
  organizationalUnit,
  profileEntitlement,
  protectedAuthority,
  responsibility,
  user,
  type createDatabase,
} from "@great/database";
import type {
  AccessComparison,
  AccessComparisonEntry,
  AccessGraph,
  AccessGraphEdge,
  AccessGraphNode,
  AccessInspection,
  AccessRecipient,
  AccessSimulationInput,
  AccessSimulationResult,
  AccessSource,
  AccessSourceType,
  AccessTimelineItem,
  AccountStatus,
  AuditSummary,
  EffectiveAccessMatrixRow,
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
  scopeResolver,
  type EffectiveAccess,
} from "./access.js";
import type { AuthorizationService } from "./authority.js";
import { categories } from "./catalogue.js";
import { scopeParts } from "./profile-impact.js";
import { bulkOperations } from "./bulk-input.js";
import { writeWorkbookReport } from "./bulk-workbook.js";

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

    const orgCategories = actor
      .iamCategories("iam.organization.view")
      .filter((cat) => actor.iamCategories("iam.overview.view").includes(cat));
    const profileCategories = actor
      .iamCategories("iam.profile.view")
      .filter((cat) => actor.iamCategories("iam.overview.view").includes(cat));
    const [
      accounts,
      access,
      attention,
      recent,
      organizations,
      topProfiles,
      bulkSummary,
      activityTrend,
    ] = await Promise.all([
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
          where b.actor_id = ${actor.accountId} and (
            b.settings->>'category' is null or b.settings->>'category' in (
              select unnest(ARRAY[${sql.join(
                actor
                  .iamCategories("iam.overview.view")
                  .map((value) => sql`${value}`),
                sql`, `,
              )}]::text[])
            )
          )
        )
        select (select count(*)::int from visible_batches where status='interrupted' or
          (status='processing' and lease_until <= statement_timestamp())) as interrupted,
          (select count(*)::int from ${iamBatchRow} r join visible_batches b on b.id=r.batch_id where r.status='failed') as failed
      `)
        : undefined,
      actor.has("iam.history.view")
        ? this.events(actor, { pageSize: 8 }, undefined, true)
        : undefined,
      orgCategories.length
        ? this.db.execute<
            NonNullable<IamOverview["organizations"]>[number]
          >(sql`
            select u.id as "unitId", u.name, u.code, u.unit_type as "unitType",
              count(distinct i.user_id)::int as count
            from ${organizationalUnit} u
            join ${identity} i on (
              i.original_organization_id = u.id
              or exists (
                select 1 from ${identityAffiliation} aff
                where aff.account_id = i.user_id and aff.unit_id = u.id and aff.ended_at is null
              )
            )
            where u.archived_at is null
              and u.applicable_categories <@ ARRAY[${sql.join(
                orgCategories.map((c) => sql`${c}`),
                sql`, `,
              )}]::identity_category[]
              and ${scoped}
            group by u.id, u.name, u.code, u.unit_type
            order by count desc, lower(u.name)
            limit 8
          `)
        : undefined,
      profileCategories.length
        ? this.db.execute<NonNullable<IamOverview["topProfiles"]>[number]>(sql`
            select p.id, p.name, p.kind, p.policy,
              count(distinct a.account_id)::int as "assignedCount"
            from ${accessProfile} p
            left join ${accessAssignment} a on a.profile_id = p.id
              and a.revoked_at is null
              and (a.expires_at is null or a.expires_at > statement_timestamp())
            left join ${identity} i on i.user_id = a.account_id and ${scoped}
            where p.retired_at is null
              and (${actor.superuser} or not (${protectedProfile(profileAlias)}))
              and p.eligible_categories && ARRAY[${sql.join(
                profileCategories.map((c) => sql`${c}`),
                sql`, `,
              )}]::identity_category[]
            group by p.id, p.name, p.kind, p.policy
            order by "assignedCount" desc, lower(p.name)
            limit 8
          `)
        : undefined,
      bulk
        ? this.db.execute<{
            id: string;
            operation: string;
            status: string;
            total: number;
            succeeded: number;
            failed: number;
            createdAt: Date;
            completedAt: Date | null;
          }>(sql`
            select b.id, b.operation,
              case when b.status = 'processing' and b.lease_until <= statement_timestamp()
                then 'interrupted' else b.status end as status,
              (select count(*)::int from ${iamBatchRow} r where r.batch_id = b.id) as total,
              (select count(*)::int from ${iamBatchRow} r where r.batch_id = b.id and r.status = 'succeeded') as succeeded,
              (select count(*)::int from ${iamBatchRow} r where r.batch_id = b.id and r.status = 'failed') as failed,
              b.created_at as "createdAt", b.completed_at as "completedAt"
            from ${iamBatch} b
            where ${actor.has("iam.bulk.monitor") ? sql`true` : sql`b.actor_id = ${actor.accountId}`}
              and (b.settings->>'category' is null or b.settings->>'category' in (
                select unnest(ARRAY[${sql.join(
                  actor
                    .iamCategories("iam.overview.view")
                    .map((value) => sql`${value}`),
                  sql`, `,
                )}]::text[])
              ))
            order by b.created_at desc limit 100
          `)
        : undefined,
      actor.has("iam.history.view")
        ? this.db.execute<{
            date: string;
            succeeded: number;
            failed: number;
          }>(sql`
            select to_char(date_trunc('day', h.occurred_at), 'YYYY-MM-DD') as date,
              count(*) filter (where h.outcome = 'succeeded')::int as succeeded,
              count(*) filter (where h.outcome <> 'succeeded')::int as failed
            from ${iamHistory} h
            left join ${identity} target on target.user_id = h.target_account_id
            where h.occurred_at >= statement_timestamp() - interval '14 days'
              and (target.user_id is null or ${this.visible(actor, "iam.history.view", sql`target`)})
            group by 1 order by 1 asc
          `)
        : undefined,
    ]);
    const bulkRows = bulkSummary?.rows ?? [];
    const countStatus = (s: string) =>
      bulkRows.filter((b) => b.status === s).length;
    return {
      accounts: accounts.rows,
      access,
      attention: attention?.rows[0],
      recent: recent?.items.map(activityRow) ?? [],
      actions,
      ...(organizations ? { organizations: organizations.rows } : {}),
      ...(topProfiles ? { topProfiles: topProfiles.rows } : {}),
      ...(bulk
        ? {
            bulk: {
              ready: countStatus("ready"),
              processing: countStatus("processing"),
              completed: countStatus("completed"),
              completedWithErrors: countStatus("completed_with_errors"),
              interrupted: countStatus("interrupted"),
              canceled: countStatus("canceled"),
              recent: bulkRows.slice(0, 6).map((row) => ({
                id: row.id,
                operation: row.operation,
                status: row.status,
                total: row.total,
                succeeded: row.succeeded,
                failed: row.failed,
                createdAt: new Date(row.createdAt).toISOString(),
                ...(row.completedAt
                  ? { completedAt: new Date(row.completedAt).toISOString() }
                  : {}),
              })),
            },
          }
        : {}),
      ...(activityTrend ? { activityTrend: activityTrend.rows } : {}),
    };
  }

  private scopeLabel(scope?: ResourceScope) {
    if (!scope) return "Unscoped";
    if (scope.type === "self") return "Self only";
    if (scope.type === "institution")
      return scope.targetCategories?.length
        ? "Institution (" + scope.targetCategories.join(", ") + ")"
        : "Entire institution";
    return scope.scopeType + " · " + scope.resourceId;
  }

  async accessGraph(
    request: FastifyRequest,
    id: string,
    filter: {
      module?: string;
      sourceId?: string;
      includeInactive?: boolean;
    } = {},
  ): Promise<AccessGraph> {
    const inspected = await this.inspection(request, id);
    const nodes: AccessGraphNode[] = [];
    const edges: AccessGraphEdge[] = [];
    const addedNodes = new Set<string>();
    const addNode = (node: AccessGraphNode) => {
      if (addedNodes.has(node.id)) return;
      addedNodes.add(node.id);
      nodes.push(node);
    };
    const rootId = "identity:" + inspected.account.accountId;
    addNode({
      id: rootId,
      kind: "identity",
      label: inspected.account.fullName,
      subtitle: `${inspected.account.institutionalReference} · ${inspected.account.category}`,
      status: inspected.account.status,
      meta: { superuser: inspected.superuser },
    });
    const modules = new Set<string>();
    const activeSources = inspected.sources.filter((src) => {
      if (filter.sourceId && src.id !== filter.sourceId) return false;
      if (!filter.includeInactive && src.status !== "Effective") return false;
      return true;
    });
    let truncated = false;
    for (const src of activeSources) {
      if (nodes.length >= 160) {
        truncated = true;
        break;
      }
      const sourceNodeId = "source:" + src.id;
      addNode({
        id: sourceNodeId,
        kind: "source",
        label: src.profile,
        subtitle: `${src.type} · ${src.status}`,
        status: src.status,
        sourceType: src.type,
      });
      edges.push({
        id: rootId + "->" + sourceNodeId,
        from: rootId,
        to: sourceNodeId,
        label: src.type,
        active: src.status === "Effective",
      });
      const scopeText = this.scopeLabel(src.scope);
      const scopeNodeId = "scope:" + scopeText;
      addNode({
        id: scopeNodeId,
        kind: "scope",
        label: scopeText,
        subtitle: src.scope?.type ?? "self",
      });
      if (src.relationship) {
        const respNodeId = "resp:" + src.relationship;
        addNode({
          id: respNodeId,
          kind: "responsibility",
          label: src.relationship,
          subtitle: "Institutional responsibility",
        });
        edges.push({
          id: sourceNodeId + "->" + respNodeId,
          from: sourceNodeId,
          to: respNodeId,
          active: src.status === "Effective",
        });
      }
      for (const perm of src.permissions) {
        modules.add(perm.module);
        if (filter.module && perm.module !== filter.module) continue;
        if (nodes.length >= 160) {
          truncated = true;
          break;
        }
        const modNodeId = "module:" + perm.module;
        addNode({
          id: modNodeId,
          kind: "module",
          label: perm.module,
          subtitle: "ERP module",
        });
        edges.push({
          id: sourceNodeId + "->" + modNodeId,
          from: sourceNodeId,
          to: modNodeId,
          active: src.status === "Effective",
        });
        const entNodeId = "ent:" + perm.id;
        const effectiveForPerm = src.effectivePermissionIds.includes(perm.id);
        addNode({
          id: entNodeId,
          kind: "entitlement",
          label: perm.label,
          subtitle: perm.id,
          status: effectiveForPerm ? "Effective" : src.status,
        });
        edges.push({
          id: modNodeId + "->" + entNodeId,
          from: modNodeId,
          to: entNodeId,
          active: effectiveForPerm,
        });
        edges.push({
          id: entNodeId + "->" + scopeNodeId,
          from: entNodeId,
          to: scopeNodeId,
          active: effectiveForPerm,
        });
      }
    }
    return {
      account: inspected.account,
      superuser: inspected.superuser,
      nodes,
      edges: edges.filter(
        (e, i, arr) =>
          arr.findIndex(
            (other) => other.from === e.from && other.to === e.to,
          ) === i,
      ),
      truncated,
      modules: [...modules].sort(),
    };
  }

  async accessMatrix(
    request: FastifyRequest,
    id: string,
  ): Promise<{
    account: InspectableAccount;
    superuser: boolean;
    rows: EffectiveAccessMatrixRow[];
  }> {
    const inspected = await this.inspection(request, id);
    const byEntitlement = new Map<string, EffectiveAccessMatrixRow>();
    for (const src of inspected.sources) {
      if (src.status !== "Effective" || !src.scope) continue;
      const scopeKey = JSON.stringify(src.scope);
      const scopeLabel = this.scopeLabel(src.scope);
      for (const perm of src.permissions) {
        if (!src.effectivePermissionIds.includes(perm.id)) continue;
        const existing = byEntitlement.get(perm.id) ?? {
          entitlementId: perm.id,
          label: perm.label,
          module: perm.module,
          scopes: [],
        };
        let scopeEntry = existing.scopes.find((s) => s.scopeKey === scopeKey);
        if (!scopeEntry) {
          scopeEntry = {
            scopeKey,
            scopeLabel,
            scope: src.scope,
            sources: [],
          };
          existing.scopes.push(scopeEntry);
        }
        scopeEntry.sources.push({
          id: src.id,
          type: src.type,
          profile: src.profile,
        });
        byEntitlement.set(perm.id, existing);
      }
    }
    return {
      account: inspected.account,
      superuser: inspected.superuser,
      rows: [...byEntitlement.values()].sort(
        (a, b) =>
          a.module.localeCompare(b.module) || a.label.localeCompare(b.label),
      ),
    };
  }

  async exportAccessMatrix(request: FastifyRequest, id: string) {
    const { account, superuser, rows } = await this.accessMatrix(request, id);
    return writeWorkbookReport([
      {
        name: "Effective Access Matrix",
        headings: [
          "Account ID",
          "Full Name",
          "University ID",
          "Category",
          "Module",
          "Permission",
          "Permission ID",
          "Resource Scope",
          "Sources",
        ],
        rows: rows.flatMap((row) =>
          row.scopes.map((sc) => [
            account.accountId,
            account.fullName,
            account.institutionalReference,
            account.category,
            row.module,
            row.label,
            row.entitlementId,
            sc.scopeLabel,
            sc.sources.map((s) => `${s.profile} (${s.type})`).join(", "),
          ]),
        ),
      },
      {
        name: "Metadata",
        headings: ["Key", "Value"],
        rows: [
          ["Account", account.fullName],
          ["Username", account.username],
          ["University ID", account.institutionalReference],
          ["Protected Superuser", superuser ? "Yes" : "No"],
          ["Exported at", new Date().toISOString()],
        ],
      },
    ]);
  }

  async accessTimeline(
    request: FastifyRequest,
    id: string,
  ): Promise<{ items: AccessTimelineItem[] }> {
    const actor = await this.auth.authorize(request, "iam.user-access.view");
    const {
      rows: [target],
    } = await this.db.execute<InspectableAccount>(sql`
      select ${accountFields} from ${identity} i join ${user} u on u.id = i.user_id
      where i.user_id = ${id} and ${this.inspectionScope(actor)}
    `);
    if (!target) throw new NotFoundException("User not found.");
    const [assignments, roles, historyRows] = await Promise.all([
      this.db.execute<{
        id: string;
        profileName: string;
        startsAt: Date;
        expiresAt: Date | null;
        revokedAt: Date | null;
        grantedBy: string | null;
      }>(sql`
        select a.id, p.name as "profileName", a.starts_at as "startsAt", a.expires_at as "expiresAt",
          a.revoked_at as "revokedAt", g.display_name as "grantedBy"
        from ${accessAssignment} a
        join ${accessProfile} p on p.id = a.profile_id
        left join ${identity} g on g.user_id = a.granted_by and ${this.inspectionScope(actor, sql`g`)}
        where a.account_id = ${id}
          and (${actor.superuser} or not (${protectedProfile(profileAlias)}))
        order by a.starts_at desc limit 50
      `),
      this.db.execute<{
        id: string;
        name: string;
        endedAt: Date | null;
      }>(sql`
        select id, name, ended_at as "endedAt"
        from ${responsibility} where account_id = ${id}
        limit 30
      `),
      actor.has("iam.history.view")
        ? this.events(actor, { target: id, pageSize: 30 })
        : undefined,
    ]);
    const timeline: AccessTimelineItem[] = [];
    for (const a of assignments.rows) {
      timeline.push({
        id: "grant:" + a.id,
        time: new Date(a.startsAt).toISOString(),
        kind: "assignment",
        title: "Assignment active window started",
        profile: a.profileName,
        actor: a.grantedBy ?? undefined,
        outcome: "succeeded",
      });
      if (a.revokedAt) {
        timeline.push({
          id: "revoke:" + a.id,
          time: new Date(a.revokedAt).toISOString(),
          kind: "revocation",
          title: "Assignment revoked",
          profile: a.profileName,
          outcome: "succeeded",
        });
      } else if (a.expiresAt && new Date(a.expiresAt).getTime() <= Date.now()) {
        timeline.push({
          id: "expire:" + a.id,
          time: new Date(a.expiresAt).toISOString(),
          kind: "expiration",
          title: "Assignment expired",
          profile: a.profileName,
          outcome: "succeeded",
        });
      }
    }
    for (const r of roles.rows) {
      if (r.endedAt) {
        timeline.push({
          id: "role-end:" + r.id,
          time: new Date(r.endedAt).toISOString(),
          kind: "responsibility",
          title: "Responsibility ended: " + r.name,
          outcome: "succeeded",
        });
      }
    }
    for (const ev of historyRows?.items ?? []) {
      const mapped = activityRow(ev);
      timeline.push({
        id: "history:" + mapped.id,
        time: new Date(mapped.time).toISOString(),
        kind: "history",
        title: mapped.description ?? mapped.operation,
        profile: mapped.profile ?? undefined,
        actor: mapped.actor ?? undefined,
        outcome: mapped.outcome,
      });
    }
    return {
      items: timeline
        .sort((a, b) => new Date(b.time).getTime() - new Date(a.time).getTime())
        .slice(0, 80),
    };
  }

  async compareAccounts(
    request: FastifyRequest,
    leftId: string,
    rightId: string,
  ): Promise<AccessComparison> {
    if (!leftId || !rightId || leftId === rightId)
      throw new BadRequestException("Select two distinct authorized accounts.");
    const [left, right] = await Promise.all([
      this.inspection(request, leftId),
      this.inspection(request, rightId),
    ]);
    const collect = (inspected: AccessInspection) => {
      const map = new Map<
        string,
        {
          label: string;
          module: string;
          scopes: Set<string>;
          sources: Set<string>;
        }
      >();
      for (const src of inspected.sources) {
        if (src.status !== "Effective") continue;
        const sc = this.scopeLabel(src.scope);
        for (const p of src.permissions) {
          if (!src.effectivePermissionIds.includes(p.id)) continue;
          const entry = map.get(p.id) ?? {
            label: p.label,
            module: p.module,
            scopes: new Set<string>(),
            sources: new Set<string>(),
          };
          entry.scopes.add(sc);
          entry.sources.add(`${src.profile} (${src.type})`);
          map.set(p.id, entry);
        }
      }
      return map;
    };
    const lMap = collect(left);
    const rMap = collect(right);
    const allIds = new Set([...lMap.keys(), ...rMap.keys()]);
    const entries: AccessComparisonEntry[] = [];
    const summary = { shared: 0, leftOnly: 0, rightOnly: 0, scopeDiff: 0 };
    for (const entitlementId of allIds) {
      const l = lMap.get(entitlementId);
      const r = rMap.get(entitlementId);
      const leftScopes = l ? [...l.scopes].sort() : [];
      const rightScopes = r ? [...r.scopes].sort() : [];
      let status: AccessComparisonEntry["status"];
      if (l && !r) {
        status = "left_only";
        summary.leftOnly++;
      } else if (!l && r) {
        status = "right_only";
        summary.rightOnly++;
      } else if (JSON.stringify(leftScopes) !== JSON.stringify(rightScopes)) {
        status = "scope_diff";
        summary.scopeDiff++;
      } else {
        status = "shared";
        summary.shared++;
      }
      entries.push({
        entitlementId,
        label: (l ?? r)!.label,
        module: (l ?? r)!.module,
        leftScopes,
        rightScopes,
        leftSources: l ? [...l.sources].sort() : [],
        rightSources: r ? [...r.sources].sort() : [],
        status,
      });
    }
    entries.sort(
      (a, b) =>
        a.module.localeCompare(b.module) || a.label.localeCompare(b.label),
    );
    return {
      left: { ...left.account, superuser: left.superuser },
      right: { ...right.account, superuser: right.superuser },
      summary,
      entries,
    };
  }

  async simulateAccess(
    request: FastifyRequest,
    input: AccessSimulationInput,
  ): Promise<AccessSimulationResult> {
    const actor = await this.auth.authorize(request, "iam.user-access.view");
    if (!iamWorkspaceCapabilities(actor).userAccess)
      throw new ForbiddenException("Access denied");
    return this.db.transaction(
      async (tx) => {
        const {
          rows: [account],
        } = await tx.execute<InspectableAccount>(sql`
          select ${accountFields} from ${identity} i join ${user} u on u.id = i.user_id
          where i.user_id = ${input.userId} and ${this.inspectionScope(actor)}
        `);
        if (!account) throw new NotFoundException("User not found.");
        const before = await inspectAccountAccess(
          tx,
          input.userId,
          this.auth.isDevelopment,
          this.auth.config,
        );
        const currentGrants = [...(before?.grants ?? [])];
        let simulated = [...currentGrants];
        if (input.mode === "revoke" || input.mode === "replace") {
          if (!input.assignmentId)
            throw new BadRequestException(
              "Select an assignment to simulate removal.",
            );
          const { rows: children } = await tx.execute<{ id: string }>(sql`
            select id::text as id from ${accessAssignment}
            where account_id = ${input.userId} and source_assignment_id = ${input.assignmentId}::uuid
          `);
          const removedIds = new Set([
            input.assignmentId,
            ...children.map((c) => c.id),
          ]);
          simulated = simulated.filter(
            (g) => !g.assignmentId || !removedIds.has(g.assignmentId),
          );
        }
        if (input.mode === "grant" || input.mode === "replace") {
          if (!input.profileId || !input.scope)
            throw new BadRequestException(
              "Choose a profile and scope for grant simulation.",
            );
          const {
            rows: [loaded],
          } = await tx.execute<{ profile: ProfileDefinition | null }>(
            sql`select ${profileJson(sql`${input.profileId}`)} as profile`,
          );
          const profile = loaded?.profile;
          if (!profile || (!actor.superuser && profile.policy === "protected"))
            throw new NotFoundException("Access profile not found.");
          const stored = {
            scopeType:
              input.scope.type === "resource"
                ? input.scope.scopeType
                : input.scope.type,
            resourceId:
              input.scope.type === "resource" ? input.scope.resourceId : null,
            targetCategories:
              input.scope.type === "institution" && input.scope.targetCategories
                ? [...input.scope.targetCategories]
                : null,
          };
          const validScope = directAssignmentScope(
            profile,
            account.category,
            stored,
            this.auth.config,
          );
          if (!validScope)
            throw new BadRequestException(
              "The selected profile cannot be granted with that scope for this category.",
            );
          if (validScope.type === "resource") {
            const firstMod = this.auth.config.entitlements.get(
              profile.entitlementIds[0] ?? "",
            )?.module;
            const resolver = firstMod
              ? scopeResolver(this.auth.config, firstMod, validScope.scopeType)
              : undefined;
            if (!resolver)
              throw new BadRequestException("Unsupported resource scope.");
            const check = await tx.execute<{ ok: number }>(
              sql`select 1 as ok where ${resolver.exists(validScope.resourceId)}`,
            );
            if (!check.rows.length)
              throw new BadRequestException("Target resource does not exist.");
          }
          for (const entitlementId of profile.entitlementIds) {
            simulated.push({
              profileId: profile.id,
              profileName: profile.name + " (Simulated)",
              entitlementId,
              assignmentId: "simulated-grant",
              scope: validScope,
              delegated: false,
            });
          }
        }
        const toKeys = (grants: typeof currentGrants) => {
          const map = new Map<string, Set<string>>();
          for (const g of grants) {
            for (const sp of scopeParts(g.scope)) {
              const key = JSON.stringify([g.entitlementId, sp]);
              const via = map.get(key) ?? new Set<string>();
              via.add(g.profileName);
              map.set(key, via);
            }
          }
          return map;
        };
        const beforeKeys = toKeys(currentGrants);
        const afterKeys = toKeys(simulated);
        const meta = (entitlementId: string) =>
          this.auth.config.entitlements.get(entitlementId) ?? {
            label: entitlementId,
            module: "iam",
          };
        const prettyScope = (sp: string) => {
          if (sp.startsWith("category:"))
            return "Institution (" + sp.slice("category:".length) + ")";
          if (sp === "institution") return "Institution";
          if (sp === "self") return "Self";
          if (sp.startsWith("[")) {
            try {
              const parsed = JSON.parse(sp) as string[];
              return parsed.join(" · ");
            } catch {
              return sp;
            }
          }
          return sp;
        };
        const gained: AccessSimulationResult["gained"] = [];
        const lost: AccessSimulationResult["lost"] = [];
        const retained: AccessSimulationResult["retained"] = [];
        for (const [k] of afterKeys) {
          if (!beforeKeys.has(k)) {
            const [entitlementId, sp] = JSON.parse(k) as [string, string];
            const entry = meta(entitlementId);
            gained.push({
              entitlementId,
              label: entry.label,
              module: entry.module,
              scope: prettyScope(sp),
            });
          }
        }
        for (const [k, oldVia] of beforeKeys) {
          const [entitlementId, sp] = JSON.parse(k) as [string, string];
          const entry = meta(entitlementId);
          const newVia = afterKeys.get(k);
          if (!newVia && !(actor.superuser && before?.superuser)) {
            lost.push({
              entitlementId,
              label: entry.label,
              module: entry.module,
              scope: prettyScope(sp),
            });
          } else {
            const via = newVia ? [...newVia] : [...oldVia];
            retained.push({
              entitlementId,
              label: entry.label,
              module: entry.module,
              scope: prettyScope(sp),
              via,
            });
          }
        }
        return {
          account,
          superuser: actor.superuser && Boolean(before?.superuser),
          gained,
          lost,
          retained: retained.slice(0, 120),
          summary: {
            gained: gained.length,
            lost: lost.length,
            retained: retained.length,
          },
        };
      },
      { isolationLevel: "repeatable read", accessMode: "read only" },
    );
  }

  async activitySummary(
    request: FastifyRequest,
    filter: ActivityFilter,
  ): Promise<AuditSummary> {
    const actor = await this.auth.authorize(request, "iam.history.view");
    const batch = sql`h.operation like 'iam.bulk.%'`;
    const category = sql`coalesce(target.category::text, case when ${batch} then h.context::jsonb->>'category' end)`;
    const whereClause = sql`
      (${actor.superuser} or not exists (select 1 from ${protectedAuthority} anchor where anchor.account_id = target.user_id))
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
          actor.iamCategories("iam.history.view").map((value) => sql`${value}`),
          sql`, `,
        )}]::identity_category[]
        else ${actor.superuser} or h.actor_id = ${actor.accountId} end
      and ${filter.start ? sql`h.occurred_at >= ${filter.start}::date` : sql`true`}
      and ${filter.end ? sql`h.occurred_at < ${filter.end}::date + interval '1 day'` : sql`true`}
      and ${filter.category ? sql`${category} = ${filter.category}` : sql`true`}
      and ${filter.operation ? sql`h.operation = ${filter.operation}` : sql`true`}
      and ${filter.outcome ? sql`h.outcome = ${filter.outcome}` : sql`true`}
    `;
    const [totals, outcomes, operations, categoryRows, daily] =
      await Promise.all([
        this.db.execute<{ total: number }>(sql`
        select count(*)::int as total from ${iamHistory} h
        left join ${identity} target on target.user_id = h.target_account_id and ${this.visible(actor, "iam.history.view", sql`target`)}
        left join ${accessProfile} p on p.id = h.target_profile_id and ${this.profileScope(actor)}
        where ${whereClause}
      `),
        this.db.execute<{ outcome: string; count: number }>(sql`
        select h.outcome, count(*)::int as count from ${iamHistory} h
        left join ${identity} target on target.user_id = h.target_account_id and ${this.visible(actor, "iam.history.view", sql`target`)}
        left join ${accessProfile} p on p.id = h.target_profile_id and ${this.profileScope(actor)}
        where ${whereClause}
        group by h.outcome order by count desc
      `),
        this.db.execute<{ operation: string; count: number }>(sql`
        select h.operation, count(*)::int as count from ${iamHistory} h
        left join ${identity} target on target.user_id = h.target_account_id and ${this.visible(actor, "iam.history.view", sql`target`)}
        left join ${accessProfile} p on p.id = h.target_profile_id and ${this.profileScope(actor)}
        where ${whereClause}
        group by h.operation order by count desc limit 8
      `),
        this.db.execute<{ category: IdentityCategory; count: number }>(sql`
        select ${category} as category, count(*)::int as count from ${iamHistory} h
        left join ${identity} target on target.user_id = h.target_account_id and ${this.visible(actor, "iam.history.view", sql`target`)}
        left join ${accessProfile} p on p.id = h.target_profile_id and ${this.profileScope(actor)}
        where ${whereClause} and ${category} is not null
        group by 1 order by count desc
      `),
        this.db.execute<{
          date: string;
          succeeded: number;
          failed: number;
        }>(sql`
        select to_char(date_trunc('day', h.occurred_at), 'YYYY-MM-DD') as date,
          count(*) filter (where h.outcome = 'succeeded')::int as succeeded,
          count(*) filter (where h.outcome <> 'succeeded')::int as failed
        from ${iamHistory} h
        left join ${identity} target on target.user_id = h.target_account_id and ${this.visible(actor, "iam.history.view", sql`target`)}
        left join ${accessProfile} p on p.id = h.target_profile_id and ${this.profileScope(actor)}
        where ${whereClause} and h.occurred_at >= statement_timestamp() - interval '14 days'
        group by 1 order by 1 asc
      `),
      ]);
    return {
      total: totals.rows[0]?.total ?? 0,
      outcomes: outcomes.rows,
      operations: operations.rows,
      categories: categoryRows.rows,
      daily: daily.rows,
    };
  }

  async exportActivity(request: FastifyRequest, filter: ActivityFilter) {
    const actor = await this.auth.authorize(request, "iam.history.view");
    if (!actor.has("iam.export.run"))
      throw new ForbiddenException("Access denied");
    const result = await this.events(actor, {
      ...filter,
      page: 1,
      pageSize: 2000,
    });
    const rows = result.items.map(activityRow);
    return writeWorkbookReport([
      {
        name: "Audit Logs",
        headings: [
          "Event ID",
          "Timestamp",
          "Actor",
          "Target",
          "Category",
          "Profile",
          "Operation",
          "Description",
          "Outcome",
        ],
        rows: rows.map((row) => [
          row.id,
          row.time,
          row.actor ?? "",
          row.target ?? "",
          row.category ?? "",
          row.profile ?? "",
          row.operation,
          row.description ?? "",
          row.outcome,
        ]),
      },
      {
        name: "Metadata",
        headings: ["Filter", "Value"],
        rows: [
          ["Total exported rows", String(rows.length)],
          ["Generated at", new Date().toISOString()],
          ["Start date", filter.start ?? ""],
          ["End date", filter.end ?? ""],
          ["Operation", filter.operation ?? ""],
          ["Outcome", filter.outcome ?? ""],
          ["Category", filter.category ?? ""],
        ],
      },
    ]);
  }
}
