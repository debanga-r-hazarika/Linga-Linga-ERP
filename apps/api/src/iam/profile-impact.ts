import { createHash } from "node:crypto";
import { sql, type SQL } from "drizzle-orm";
import type { ProfileDefinition, ResourceScope } from "@great/shared";
import {
  accessCohortSize,
  compareAccountPage,
  type AuthorizationRegistry,
  type EffectiveAccess,
  type QueryExecutor,
} from "./access.js";

type Grant = EffectiveAccess["grants"][number];

export function scopeParts(scope: ResourceScope): string[] {
  if (scope.type === "institution")
    return scope.targetCategories?.length
      ? scope.targetCategories.map((category) => "category:" + category)
      : ["institution"];
  if (scope.type === "resource")
    return [JSON.stringify([scope.scopeType, scope.resourceId])];
  return ["self"];
}

function coverage(grants: readonly Grant[]) {
  const byPermission = new Map<string, Set<string>>();
  for (const grant of grants) {
    const scopes = byPermission.get(grant.entitlementId) ?? new Set<string>();
    for (const scope of scopeParts(grant.scope)) scopes.add(scope);
    byPermission.set(grant.entitlementId, scopes);
  }
  return byPermission;
}

function hasGap(scopes: Set<string>, other?: Set<string>) {
  return (
    !other?.has("institution") &&
    [...scopes].some((scope) => !other?.has(scope))
  );
}

function sourceCoverage(grants: readonly Grant[]) {
  return grants
    .flatMap((grant) =>
      scopeParts(grant.scope).map((scope) =>
        JSON.stringify([
          grant.assignmentId,
          grant.profileId,
          grant.entitlementId,
          scope,
        ]),
      ),
    )
    .sort();
}

function overlapUnresolved(scopes: Set<string>, other?: Set<string>) {
  if (!other?.size || !hasGap(scopes, other)) return false;
  const kinds = new Set(
    [...scopes, ...other]
      .filter((scope) => !scope.startsWith("category:"))
      .map((scope) =>
        scope.startsWith("[")
          ? (JSON.parse(scope) as [string, string])[0]
          : scope,
      ),
  );
  // Exact resource identities are known. Cross-kind membership belongs to the domain.
  return kinds.size > 1 && !kinds.has("institution");
}

export async function reviewEffectiveDelta(
  tx: QueryExecutor,
  candidates: SQL,
  existing: ProfileDefinition,
  proposal: ProfileDefinition,
  development: boolean,
  config: AuthorizationRegistry,
) {
  const counts = {
    gained: 0,
    lost: 0,
    retained: 0,
    scopeChanged: 0,
    unresolved: 0,
    effectiveAssignmentsInvalid: 0,
    effectiveDelegationsInvalid: 0,
  };
  const fingerprint = createHash("sha256");
  const noChanges =
    Boolean(existing.retiredAt) === Boolean(proposal.retiredAt) &&
    [...existing.entitlementIds].sort().join(",") ===
      [...proposal.entitlementIds].sort().join(",") &&
    [...existing.eligibleCategories].sort().join(",") ===
      [...proposal.eligibleCategories].sort().join(",") &&
    existing.policy === proposal.policy;
  if (noChanges) return { ...counts, fingerprint: fingerprint.digest("hex") };

  const relevant = new Set([
    ...existing.entitlementIds,
    ...proposal.entitlementIds,
  ]);
  if (existing.kind === "baseline") {
    for (const permission of existing.entitlementIds) {
      if (proposal.entitlementIds.includes(permission))
        relevant.delete(permission);
    }
  }
  const {
    rows: [clock],
  } = await tx.execute<{ at: string }>(
    sql`select statement_timestamp()::text as at`,
  );
  const at = sql`${clock!.at}::timestamptz`;
  let cursor: string | undefined;
  for (;;) {
    const { rows } = await tx.execute<{ id: string }>(sql`
      select candidate.id from (${candidates}) candidate
      ${cursor === undefined ? sql`` : sql`where candidate.id > ${cursor}`}
      order by candidate.id limit ${accessCohortSize}
    `);
    if (!rows.length) break;
    const ids = rows.map((row) => row.id);
    cursor = ids.at(-1)!;
    const page = sql`select jsonb_array_elements_text(${JSON.stringify(ids)}::jsonb) as id`;
    const { before, after } = await compareAccountPage(
      tx,
      page,
      development,
      config,
      at,
      proposal,
    );
    for (const id of ids) {
      const original = before.get(id)?.grants ?? [];
      const proposed = after.get(id)?.grants ?? [];
      const relevantOriginal = original.filter((grant) =>
        relevant.has(grant.entitlementId),
      );
      const relevantProposed = proposed.filter((grant) =>
        relevant.has(grant.entitlementId),
      );
      const beforeSources = sourceCoverage(relevantOriginal);
      const afterSources = sourceCoverage(relevantProposed);
      if (JSON.stringify(beforeSources) === JSON.stringify(afterSources))
        continue;
      fingerprint.update(JSON.stringify([id, beforeSources, afterSources]));
      const beforeCoverage = coverage(relevantOriginal);
      const afterCoverage = coverage(relevantProposed);
      const newSourceIds = new Set(proposed.map((grant) => grant.assignmentId));
      const invalid = new Map(
        original.flatMap((grant) =>
          grant.assignmentId && !newSourceIds.has(grant.assignmentId)
            ? [[grant.assignmentId, grant.delegated] as const]
            : [],
        ),
      );
      for (const delegated of invalid.values()) {
        if (delegated) counts.effectiveDelegationsInvalid++;
        else counts.effectiveAssignmentsInvalid++;
      }
      if (before.get(id)?.superuser) {
        counts.retained++;
        continue;
      }
      let gained = false;
      let lost = false;
      let changedScope = false;
      let unresolved = false;
      for (const [permission, scopes] of afterCoverage) {
        const other = beforeCoverage.get(permission);
        if (!hasGap(scopes, other)) continue;
        if (overlapUnresolved(scopes, other)) unresolved = true;
        else {
          gained = true;
          changedScope ||= Boolean(other);
        }
      }
      for (const [permission, scopes] of beforeCoverage) {
        const other = afterCoverage.get(permission);
        if (!hasGap(scopes, other)) continue;
        if (overlapUnresolved(scopes, other)) unresolved = true;
        else {
          lost = true;
          changedScope ||= Boolean(other);
        }
      }
      if (gained) counts.gained++;
      if (lost) counts.lost++;
      if (changedScope) counts.scopeChanged++;
      if (unresolved) counts.unresolved++;
      if (!gained && !lost && !unresolved) counts.retained++;
    }
    if (rows.length < accessCohortSize) break;
  }
  return { ...counts, fingerprint: fingerprint.digest("hex") };
}
