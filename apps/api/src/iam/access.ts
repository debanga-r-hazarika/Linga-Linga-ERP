import { sql, type SQL } from "drizzle-orm";
import {
  accessAssignment,
  accessProfile,
  defaultAccess,
  identity,
  profileEntitlement,
  protectedAuthority,
  session,
  type createDatabase,
} from "@great/database";
import type {
  DomainScopeType,
  IdentityCategory,
  ProfileDefinition,
  ResourceScope,
} from "@great/shared";
import {
  baselineId,
  categories,
  registry,
  supportsDefaultAccess,
  validateProfile,
  type Entitlement,
} from "./catalogue.js";

type Database = ReturnType<typeof createDatabase>["db"];
export type QueryExecutor = Pick<Database, "execute">;
export type Principal = {
  accountId: string;
  sessionId: string;
  development: boolean;
};

type StoredScope = {
  scopeType: string;
  resourceId: string | null;
  targetCategories: IdentityCategory[] | null;
};
type GrantRow = {
  accountId: string;
  category: IdentityCategory;
  isSuperuser: boolean;
  origin: "baseline" | "supplemental" | "assignment" | null;
  assignmentId: string | null;
  scope: StoredScope | null;
  profile: ProfileDefinition | null;
  source:
    | (StoredScope & {
        profile: ProfileDefinition | null;
        category: IdentityCategory;
      })
    | null;
  delegated: boolean;
};

export type ModuleScopeResolver = {
  exists: (resourceId: string) => SQL;
  where: (resourceId: string, recordId: SQL) => SQL;
};
export type AuthorizationRegistry = {
  entitlements: ReadonlyMap<string, Entitlement>;
  scopes: ReadonlyMap<`${string}:${DomainScopeType}`, ModuleScopeResolver>;
};

export const builtinAuthorization: AuthorizationRegistry = {
  entitlements: registry,
  scopes: new Map(),
};

export const maxAssignments = 256;
export const maxEntitlements = 256;
const noRecords = sql`false`;

export function scopeResolver(
  config: AuthorizationRegistry,
  module: string,
  type: DomainScopeType,
) {
  return config.scopes.get(`${module}:${type}`);
}

function profileJson(profileId: SQL) {
  return sql`(select jsonb_build_object(
    'id', p.id, 'kind', p.kind, 'name', p.name, 'description', p.description,
    'policy', p.policy, 'revision', p.revision, 'retiredAt', p.retired_at,
    'eligibleCategories', p.eligible_categories,
    'entitlementIds', coalesce((select jsonb_agg(entitlement_id) from (
      select entitlement_id from ${profileEntitlement} where profile_id = p.id limit ${maxEntitlements + 1}
    ) pe), '[]'::jsonb))
    from ${accessProfile} p where p.id = ${profileId})`;
}

export function effectiveAccessQuery(principal: Principal) {
  const environment = principal.development ? "development" : "production";
  const now = sql`statement_timestamp()`;
  return sql`
    with principal as (
      select i.user_id, i.category, exists (
        select 1 from ${protectedAuthority} h where h.account_id = i.user_id and h.environment = ${environment}
      ) as superuser
      from ${identity} i
      inner join ${session} s on s.id = ${principal.sessionId} and s.user_id = i.user_id
      where i.user_id = ${principal.accountId} and i.state = 'active' and not i.must_change_password
        and (not i.synthetic or ${principal.development})
        and s.expires_at > ${now} and s.created_at + interval '720 hours' > ${now}
    ),
    active_grants as (
      select a.* from principal
      join ${accessAssignment} a on a.account_id = principal.user_id and a.revoked_at is null
      where a.starts_at <= ${now} and (a.expires_at is null or a.expires_at > ${now})
      limit ${maxAssignments + 1}
    ),
    grants as (
      select 'assignment' as origin, a.id as assignment_id, a.profile_id,
        jsonb_build_object('scopeType', a.scope_type, 'resourceId', a.resource_id, 'targetCategories', a.target_categories) as scope,
        a.source_assignment_id is not null as delegated,
        case when src.id is not null and src_owner.user_id is not null and src.source_assignment_id is null
          and not exists (select 1 from ${protectedAuthority} h where h.account_id = src.account_id)
          and not exists (
            select 1 from ${accessAssignment} candidate where candidate.account_id = src.account_id
              and candidate.revoked_at is null and candidate.starts_at <= ${now}
              and (candidate.expires_at is null or candidate.expires_at > ${now})
            offset ${maxAssignments} limit 1
          )
          then jsonb_build_object(
            'scopeType', src.scope_type, 'resourceId', src.resource_id, 'targetCategories', src.target_categories,
            'profile', ${profileJson(sql`src.profile_id`)}, 'category', src_owner.category
          ) end as source
      from active_grants a
      left join ${accessAssignment} src on src.id = a.source_assignment_id and src.account_id = a.granted_by
        and src.revoked_at is null and src.starts_at <= ${now} and (src.expires_at is null or src.expires_at > ${now})
        and a.starts_at >= src.starts_at and (src.expires_at is null or a.expires_at <= src.expires_at)
      left join ${identity} src_owner on src_owner.user_id = src.account_id and src_owner.state = 'active'
        and not src_owner.must_change_password and (not src_owner.synthetic or ${principal.development})
      union all
      select 'baseline', null, d.baseline_profile_id, null, false, null
      from principal p join ${defaultAccess} d on d.category = p.category
      union all
      select 'supplemental', null, d.supplemental_profile_id, null, false, null
      from principal p join ${defaultAccess} d on d.category = p.category
      where d.supplemental_profile_id is not null
    )
    select p.user_id as "accountId", p.category, p.superuser as "isSuperuser",
      g.origin, g.assignment_id as "assignmentId", g.scope, g.source, g.delegated,
      ${profileJson(sql`g.profile_id`)} as profile
    from principal p left join grants g on true
  `;
}

const domainTypes = [
  "organizational-unit",
  "department",
  "programme",
  "allocated-resource",
  "authorized-ward",
];
function isDomainScopeType(type: string): type is DomainScopeType {
  return (
    domainTypes.includes(type) ||
    /^[a-z][a-z0-9-]*\.[a-z][a-z0-9.-]*$/.test(type)
  );
}

export function parseScope(
  scope: StoredScope | null,
): ResourceScope | undefined {
  if (!scope) return;
  const { scopeType, resourceId, targetCategories } = scope;
  if (scopeType === "self" && resourceId === null && targetCategories === null)
    return { type: "self" };
  if (scopeType === "institution" && resourceId === null) {
    if (targetCategories === null) return { type: "institution" };
    if (
      targetCategories.length &&
      new Set(targetCategories).size === targetCategories.length &&
      targetCategories.every((category) => categories.includes(category))
    )
      return { type: "institution", targetCategories };
    return;
  }
  if (isDomainScopeType(scopeType) && resourceId && targetCategories === null)
    return { type: "resource", scopeType, resourceId };
}

export function scopeCovers(source: ResourceScope, target: ResourceScope) {
  if (source.type === "institution" && target.type === "institution") {
    return source.targetCategories
      ? Boolean(
          target.targetCategories?.length &&
          target.targetCategories.every((cat) =>
            source.targetCategories!.includes(cat),
          ),
        )
      : !target.targetCategories;
  }
  if (source.type === "resource" && target.type === "resource")
    return (
      source.scopeType === target.scopeType &&
      source.resourceId === target.resourceId
    );
  return source.type === "self" && target.type === "self";
}

export function scopeSupports(
  entry: Entitlement,
  scope: ResourceScope,
  config: AuthorizationRegistry,
) {
  if (scope.type === "resource")
    return (
      entry.scopeTypes.includes(scope.scopeType) &&
      scopeResolver(config, entry.module, scope.scopeType) !== undefined
    );
  if (!entry.scopeTypes.includes(scope.type)) return false;
  if (scope.type === "institution")
    return entry.module === "iam"
      ? Boolean(
          scope.targetCategories?.length &&
          new Set(scope.targetCategories).size ===
            scope.targetCategories.length &&
          scope.targetCategories.every((category) =>
            categories.includes(category),
          ),
        )
      : !scope.targetCategories;
  return true;
}

type Grant = {
  entitlementId: string;
  assignmentId: string | null;
  scope: ResourceScope;
  delegated: boolean;
};

export class EffectiveAccess {
  constructor(
    readonly accountId: string,
    readonly category: IdentityCategory,
    readonly superuser: boolean,
    readonly grants: readonly Grant[],
    private readonly config: AuthorizationRegistry,
  ) {}

  has(entitlementId: string) {
    return (
      this.config.entitlements.has(entitlementId) &&
      (this.superuser ||
        this.grants.some((grant) => grant.entitlementId === entitlementId))
    );
  }

  covers(entitlementId: string, scope: ResourceScope) {
    const entry = this.config.entitlements.get(entitlementId);
    return Boolean(
      entry &&
      scopeSupports(entry, scope, this.config) &&
      (this.superuser ||
        this.grants.some(
          (grant) =>
            !grant.delegated &&
            grant.entitlementId === entitlementId &&
            scopeCovers(grant.scope, scope),
        )),
    );
  }

  iamCategories(entitlementId: string) {
    if (this.config.entitlements.get(entitlementId)?.module !== "iam")
      return [];
    if (this.superuser) return [...categories];
    return [
      ...new Set(
        this.grants.flatMap((grant) =>
          grant.entitlementId === entitlementId &&
          grant.scope.type === "institution"
            ? (grant.scope.targetCategories ?? [])
            : [],
        ),
      ),
    ];
  }

  whereIamAccounts(entitlementId: string, categoryColumn: SQL): SQL {
    const allowed = this.iamCategories(entitlementId);
    return allowed.length
      ? sql`${categoryColumn} in (${sql.join(
          allowed.map((cat) => sql`${cat}`),
          sql`, `,
        )})`
      : noRecords;
  }

  whereResource(
    entitlementId: string,
    columns: { recordId: SQL; ownerAccountId?: SQL },
  ): SQL {
    const entry = this.config.entitlements.get(entitlementId);
    if (!entry || entry.module === "iam") return noRecords;
    const ownRecords = columns.ownerAccountId
      ? sql`${columns.ownerAccountId} = ${this.accountId}`
      : noRecords;
    if (this.superuser) {
      if (
        entry.scopeTypes.some(
          (type) =>
            type === "institution" ||
            (isDomainScopeType(type) &&
              scopeResolver(this.config, entry.module, type) !== undefined),
        )
      )
        return sql`true`;
      return entry.scopeTypes.includes("self") ? ownRecords : noRecords;
    }
    const conditions = this.grants.flatMap((grant) => {
      if (grant.entitlementId !== entitlementId) return [];
      if (grant.scope.type === "self") return [ownRecords];
      if (grant.scope.type === "institution") return [sql`true`];
      const resolver = scopeResolver(
        this.config,
        entry.module,
        grant.scope.scopeType,
      )!;
      return [
        sql`(${resolver.exists(grant.scope.resourceId)} and ${resolver.where(grant.scope.resourceId, columns.recordId)})`,
      ];
    });
    return conditions.length
      ? sql`(${sql.join(conditions, sql` or `)})`
      : noRecords;
  }
}

export async function resolveAccess(
  database: QueryExecutor,
  principal: Principal,
  config = builtinAuthorization,
): Promise<EffectiveAccess | undefined> {
  const { rows } = await database.execute<GrantRow>(
    effectiveAccessQuery(principal),
  );
  const account = rows[0];
  if (!account) return;
  const grants: Grant[] = [];
  const resourceChecks = new Map<string, SQL>();
  const scopedChecks = new Map<Grant, string>();
  const assignmentsOverflow =
    rows.filter((row) => row.origin === "assignment").length > maxAssignments;
  for (const row of rows) {
    const profile = row.profile;
    if (
      !profile ||
      profile.entitlementIds.length > maxEntitlements ||
      !profile.eligibleCategories.includes(account.category) ||
      !validateProfile(profile, config.entitlements)
    )
      continue;
    let scope: ResourceScope | undefined;
    if (
      row.origin === "baseline" &&
      profile.id === baselineId(account.category)
    )
      scope = { type: "self" };
    if (
      row.origin === "supplemental" &&
      profile.kind === "custom" &&
      profile.policy !== "protected" &&
      profile.entitlementIds.every((id) =>
        supportsDefaultAccess(config.entitlements.get(id)),
      )
    )
      scope = { type: "self" };
    if (
      row.origin === "assignment" &&
      !assignmentsOverflow &&
      profile.kind !== "baseline"
    )
      scope = parseScope(row.scope);
    if (
      !scope ||
      !profile.entitlementIds.every((id) =>
        scopeSupports(config.entitlements.get(id)!, scope, config),
      )
    )
      continue;
    if (row.delegated) {
      const source = row.source;
      const sourceScope = parseScope(source ?? null);
      if (
        !source?.profile ||
        source.profile.kind === "baseline" ||
        source.profile.policy === "protected" ||
        profile.kind !== "custom" ||
        profile.policy === "protected" ||
        !sourceScope ||
        scope.type === "self" ||
        !source.profile.eligibleCategories.includes(source.category) ||
        source.profile.entitlementIds.length > maxEntitlements ||
        !validateProfile(source.profile, config.entitlements) ||
        !scopeCovers(sourceScope, scope) ||
        !source.profile.entitlementIds.every((id) =>
          scopeSupports(config.entitlements.get(id)!, sourceScope, config),
        ) ||
        !profile.entitlementIds.every(
          (id) =>
            config.entitlements.get(id)?.delegable &&
            source.profile!.entitlementIds.includes(id),
        )
      )
        continue;
    }
    for (const entitlementId of profile.entitlementIds) {
      const grant = {
        entitlementId,
        assignmentId: row.assignmentId,
        scope,
        delegated: row.delegated,
      };
      grants.push(grant);
      if (scope.type !== "resource") continue;
      const module = config.entitlements.get(entitlementId)!.module;
      const key = JSON.stringify([module, scope.scopeType, scope.resourceId]);
      if (!resourceChecks.has(key) && resourceChecks.size <= maxAssignments)
        resourceChecks.set(
          key,
          scopeResolver(config, module, scope.scopeType)!.exists(
            scope.resourceId,
          ),
        );
      scopedChecks.set(grant, key);
    }
  }

  const verifiedKeys = new Set<string>();
  if (resourceChecks.size && resourceChecks.size <= maxAssignments) {
    const checks = [...resourceChecks].map(
      ([key, exists]) => sql`select ${key}::text as key where ${exists}`,
    );
    const verified = await database.execute<{ key: string }>(
      sql.join(checks, sql` union all `),
    );
    for (const { key } of verified.rows) verifiedKeys.add(key);
  }
  const validGrants = grants.filter(
    (grant) =>
      grant.scope.type !== "resource" ||
      verifiedKeys.has(scopedChecks.get(grant)!),
  );
  return new EffectiveAccess(
    account.accountId,
    account.category,
    account.isSuperuser,
    validGrants,
    config,
  );
}
