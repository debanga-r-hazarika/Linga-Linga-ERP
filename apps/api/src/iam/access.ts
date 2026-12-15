import { sql, type SQL } from "drizzle-orm";
import {
  accessAssignment,
  accessProfile,
  assistantRelationship,
  responsibility,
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
  profileId?: string | null;
  profile: ProfileDefinition | null;
  source:
    | (StoredScope & {
        profileId?: string | null;
        profile: ProfileDefinition | null;
        category: IdentityCategory;
      })
    | null;
  delegated: boolean;
  assignmentsOverflow: boolean;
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

export function profileJson(profileId: SQL) {
  return sql`(select jsonb_build_object(
    'id', p.id, 'kind', p.kind, 'name', p.name, 'description', p.description,
    'policy', p.policy, 'revision', p.revision, 'retiredAt', p.retired_at,
    'eligibleCategories', p.eligible_categories,
    'entitlementIds', coalesce((select jsonb_agg(entitlement_id) from (
      select entitlement_id from ${profileEntitlement} where profile_id = p.id limit ${maxEntitlements + 1}
    ) pe), '[]'::jsonb))
    from ${accessProfile} p where p.id = ${profileId})`;
}

export function effectiveAccessQuery(
  principal: Omit<Principal, "sessionId" | "accountId"> & {
    accountId?: string;
    sessionId?: string;
    accounts?: SQL;
  },
  at = sql`statement_timestamp()`,
  inlineProfiles = true,
) {
  const environment = principal.development ? "development" : "production";
  const now = at;
  return sql`
    with principal as (
      select i.user_id, i.category, exists (
        select 1 from ${protectedAuthority} h where h.account_id = i.user_id and h.environment = ${environment}
      ) as superuser
      from ${identity} i
      ${principal.sessionId ? sql`inner join ${session} s on s.id = ${principal.sessionId} and s.user_id = i.user_id` : sql``}
      where ${principal.accounts ? sql`i.user_id in (${principal.accounts})` : sql`i.user_id = ${principal.accountId}`}
        and i.state = 'active' and not i.must_change_password
        and (not i.synthetic or ${principal.development})
        ${principal.sessionId ? sql`and s.expires_at > ${now} and s.created_at + interval '720 hours' > ${now}` : sql``}
    ),
    active_grants as (
      ${
        principal.accounts
          ? sql`select a.*, count(*) over (partition by a.account_id) as grant_count
              from ${accessAssignment} a
              inner join principal on principal.user_id = a.account_id
              where a.revoked_at is null
                and a.starts_at <= ${now} and (a.expires_at is null or a.expires_at > ${now})`
          : sql`select a.*, 0::bigint as grant_count from principal cross join lateral (
              select * from ${accessAssignment} a where a.account_id = principal.user_id and a.revoked_at is null
                and a.starts_at <= ${now} and (a.expires_at is null or a.expires_at > ${now})
              limit ${maxAssignments + 1}
            ) a`
      }
    ),
    overflow as (
      ${
        principal.accounts
          ? sql`select distinct account_id from active_grants where grant_count > ${maxAssignments}`
          : sql`select account_id from active_grants group by account_id having count(*) > ${maxAssignments}`
      }
    ),
    ended_assistants as materialized (
      select ar.assignment_id
      from ${assistantRelationship} ar
      join ${responsibility} role on role.id = ar.responsibility_id
      where ar.ended_at is not null or role.ended_at is not null
    ),
    grants as (
      select a.account_id, 'assignment' as origin, a.id as assignment_id, a.profile_id,
        jsonb_build_object('scopeType', a.scope_type, 'resourceId', a.resource_id, 'targetCategories', a.target_categories) as scope,
        a.source_assignment_id is not null as delegated,
        case when src.id is not null and src_owner.user_id is not null and src.source_assignment_id is null
          and not exists (select 1 from ended_assistants ea where ea.assignment_id = src.id)
          and not exists (select 1 from ${protectedAuthority} h where h.account_id = src.account_id)
          and not exists (
            select 1 from ${accessAssignment} candidate where candidate.account_id = src.account_id
              and candidate.revoked_at is null and candidate.starts_at <= ${now}
              and (candidate.expires_at is null or candidate.expires_at > ${now})
            offset ${maxAssignments} limit 1
          )
          then jsonb_build_object(
            'scopeType', src.scope_type, 'resourceId', src.resource_id, 'targetCategories', src.target_categories,
            ${
              inlineProfiles
                ? sql`'profile', ${profileJson(sql`src.profile_id`)},`
                : sql`'profileId', src.profile_id,`
            }
            'category', src_owner.category
          ) end as source
      from active_grants a
      left join ${accessAssignment} src on src.id = a.source_assignment_id and src.account_id = a.granted_by
        and src.revoked_at is null and src.starts_at <= ${now} and (src.expires_at is null or src.expires_at > ${now})
        and a.starts_at >= src.starts_at and (src.expires_at is null or a.expires_at <= src.expires_at)
      left join ${identity} src_owner on src_owner.user_id = src.account_id and src_owner.state = 'active'
        and not src_owner.must_change_password and (not src_owner.synthetic or ${principal.development})
      where not exists (select 1 from ended_assistants ea where ea.assignment_id = a.id)
      union all
      select p.user_id, 'baseline', null, d.baseline_profile_id, null, false, null
      from principal p join ${defaultAccess} d on d.category = p.category
      union all
      select p.user_id, 'supplemental', null, d.supplemental_profile_id, null, false, null
      from principal p join ${defaultAccess} d on d.category = p.category
      where d.supplemental_profile_id is not null
    )
    select p.user_id as "accountId", p.category, p.superuser as "isSuperuser",
      g.origin, g.assignment_id as "assignmentId", g.scope, g.source, g.delegated,
      overflow.account_id is not null as "assignmentsOverflow",
      ${
        inlineProfiles
          ? sql`definition.profile`
          : sql`g.profile_id as "profileId"`
      }
    from principal p left join grants g on g.account_id = p.user_id
    left join overflow on overflow.account_id = p.user_id
    ${
      inlineProfiles
        ? sql`left join (
            select reference.profile_id, ${profileJson(sql`reference.profile_id`)} as profile
            from (select distinct profile_id from grants) reference
          ) definition on definition.profile_id = g.profile_id`
        : sql``
    }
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
      Array.isArray(targetCategories) &&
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

export function directAssignmentScope(
  profile: ProfileDefinition,
  category: IdentityCategory,
  stored: StoredScope | null,
  config: AuthorizationRegistry,
  validProfileCache?: Map<ProfileDefinition, boolean>,
) {
  let valid = validProfileCache?.get(profile);
  if (valid === undefined) {
    valid = validateProfile(profile, config.entitlements);
    validProfileCache?.set(profile, valid);
  }
  if (
    profile.kind === "baseline" ||
    profile.entitlementIds.length > maxEntitlements ||
    !profile.eligibleCategories.includes(category) ||
    !valid
  )
    return;
  const scope = parseScope(stored);
  if (
    scope &&
    profile.entitlementIds.every((id) =>
      scopeSupports(config.entitlements.get(id)!, scope, config),
    )
  )
    return scope;
}

type Grant = {
  profileId: string;
  profileName: string;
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
  if (!principal.sessionId) return;
  return resolveStoredAccess(database, principal, config);
}

// Only call after authorizing an administrator to inspect this specific account.
export function inspectAccountAccess(
  database: QueryExecutor,
  accountId: string,
  development: boolean,
  config = builtinAuthorization,
) {
  return resolveStoredAccess(database, { accountId, development }, config);
}

async function resolveStoredAccess(
  database: QueryExecutor,
  principal: Omit<Principal, "sessionId"> & { sessionId?: string },
  config: AuthorizationRegistry,
): Promise<EffectiveAccess | undefined> {
  const { rows } = await database.execute<GrantRow>(
    effectiveAccessQuery(principal),
  );
  const draft = interpretAccess(rows, config);
  if (!draft) return;
  const verified =
    draft.resourceChecks.size <= maxAssignments
      ? await verifyResources(database, draft.resourceChecks)
      : new Set<string>();
  return draft.finish(verified);
}

// Resolve bounded cohorts with the same authorization rules and deduplicate resource checks.
export const accessCohortSize = 4000;
export async function inspectAccountPage(
  database: QueryExecutor,
  accounts: SQL,
  development: boolean,
  config: AuthorizationRegistry,
  consistency?: { at: SQL },
) {
  const [result] = await resolveCohort(
    database,
    accounts,
    development,
    config,
    consistency?.at,
  );
  return result!;
}

export async function compareAccountPage(
  database: QueryExecutor,
  accounts: SQL,
  development: boolean,
  config: AuthorizationRegistry,
  at: SQL,
  replacement: ProfileDefinition,
) {
  const [before, after] = await resolveCohort(
    database,
    accounts,
    development,
    config,
    at,
    replacement,
  );
  return { before: before!, after: after! };
}

async function resolveCohort(
  database: QueryExecutor,
  accounts: SQL,
  development: boolean,
  config: AuthorizationRegistry,
  at?: SQL,
  replacement?: ProfileDefinition,
) {
  const { rows } = await database.execute<GrantRow>(
    effectiveAccessQuery({ accounts, development }, at, false),
  );
  const profileIds = new Set<string>();
  for (const row of rows) {
    if (row.profileId) profileIds.add(row.profileId);
    if (row.source?.profileId) profileIds.add(row.source.profileId);
  }
  const profiles = new Map<string, ProfileDefinition>();
  if (profileIds.size) {
    const { rows: defs } = await database.execute<{
      id: string;
      profile: ProfileDefinition | null;
    }>(sql`
      select reference.id, ${profileJson(sql`reference.id`)} as profile
      from jsonb_array_elements_text(${JSON.stringify([...profileIds])}::jsonb) as reference(id)
    `);
    for (const def of defs) {
      if (def.profile) profiles.set(def.id, def.profile);
    }
  }
  const groups = new Map<string, GrantRow[]>();
  for (const row of rows) {
    const hydrated: GrantRow = {
      ...row,
      profile: row.profileId ? (profiles.get(row.profileId) ?? null) : null,
      source: row.source
        ? {
            ...row.source,
            profile: row.source.profileId
              ? (profiles.get(row.source.profileId) ?? null)
              : null,
          }
        : null,
    };
    const group = groups.get(row.accountId) ?? [];
    group.push(hydrated);
    groups.set(row.accountId, group);
  }
  const validProfileCache = new Map<ProfileDefinition, boolean>();
  const scenarios = replacement ? [undefined, replacement] : [undefined];
  const drafts = scenarios.map((profile) =>
    [...groups].flatMap(([id, grants]) => {
      const draft = interpretAccess(grants, config, profile, validProfileCache);
      return draft ? [{ id, draft }] : [];
    }),
  );
  const checks = new Map<string, SQL>();
  for (const { draft } of drafts.flat()) {
    if (draft.resourceChecks.size > maxAssignments) continue;
    for (const [key, check] of draft.resourceChecks) checks.set(key, check);
  }
  const verified = await verifyResources(database, checks);
  return drafts.map(
    (scenario) =>
      new Map(scenario.map(({ id, draft }) => [id, draft.finish(verified)])),
  );
}

async function verifyResources(
  database: QueryExecutor,
  resourceChecks: Map<string, SQL>,
) {
  const verified = new Set<string>();
  const entries = [...resourceChecks];
  for (let offset = 0; offset < entries.length; offset += maxAssignments) {
    const checks = entries
      .slice(offset, offset + maxAssignments)
      .map(([key, exists]) => sql`select ${key}::text as key where ${exists}`);
    const result = await database.execute<{ key: string }>(
      sql.join(checks, sql` union all `),
    );
    for (const { key } of result.rows) verified.add(key);
  }
  return verified;
}

function interpretAccess(
  rows: GrantRow[],
  config: AuthorizationRegistry,
  replacement?: ProfileDefinition,
  validProfileCache?: Map<ProfileDefinition, boolean>,
) {
  const account = rows[0];
  if (!account) return;
  const grants: Grant[] = [];
  const resourceChecks = new Map<string, SQL>();
  const scopedChecks = new Map<Grant, string>();
  const assignmentsOverflow = account.assignmentsOverflow;
  const isValidProfile = (profile: ProfileDefinition) => {
    const cached = validProfileCache?.get(profile);
    if (cached !== undefined) return cached;
    const ok = validateProfile(profile, config.entitlements);
    validProfileCache?.set(profile, ok);
    return ok;
  };
  for (const row of rows) {
    const profile =
      replacement && row.profile?.id === replacement.id
        ? replacement
        : row.profile;
    if (
      !profile ||
      profile.entitlementIds.length > maxEntitlements ||
      !profile.eligibleCategories.includes(account.category) ||
      !isValidProfile(profile)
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
      scope = directAssignmentScope(
        profile,
        account.category,
        row.scope,
        config,
        validProfileCache,
      );
    if (
      !scope ||
      !profile.entitlementIds.every((id) =>
        scopeSupports(config.entitlements.get(id)!, scope, config),
      )
    )
      continue;
    if (row.delegated) {
      const source =
        row.source?.profile &&
        replacement &&
        row.source.profile.id === replacement.id
          ? { ...row.source, profile: replacement }
          : row.source;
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
        !isValidProfile(source.profile) ||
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
        profileId: profile.id,
        profileName: profile.name,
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

  return {
    resourceChecks,
    finish(verifiedKeys: ReadonlySet<string>) {
      const validGrants = grants.filter(
        (grant) =>
          grant.scope.type !== "resource" ||
          (resourceChecks.size <= maxAssignments &&
            resourceChecks.has(scopedChecks.get(grant)!) &&
            verifiedKeys.has(scopedChecks.get(grant)!)),
      );
      return new EffectiveAccess(
        account.accountId,
        account.category,
        account.isSuperuser,
        validGrants,
        config,
      );
    },
  };
}
