import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
} from "@nestjs/common";
import {
  identity,
  identityRelationship,
  type DatabaseTransaction,
} from "@great/database";
import type { BulkWard } from "@great/shared";
import { and, eq, sql } from "drizzle-orm";
import {
  protectedAccountColumns,
  type AdministrativeAuthority,
} from "./authority.js";
import type { ResolvedWard } from "./bulk-input.js";

function hasWardAuthority(authority: AdministrativeAuthority) {
  const { actor } = authority;
  return (
    actor
      .iamCategories("iam.identity-relationships.manage")
      .includes("parent") &&
    actor
      .iamCategories("iam.identity-relationships.manage")
      .includes("student") &&
    actor.iamCategories("iam.identity-sensitive.edit").includes("parent") &&
    actor.iamCategories("iam.identity-sensitive.view").includes("student") &&
    actor.iamCategories("iam.directory.view").includes("student")
  );
}

export async function parentWardResolver(
  tx: DatabaseTransaction,
  authority: AdministrativeAuthority,
  references: string[],
): Promise<(wards?: BulkWard[]) => ResolvedWard[] | undefined> {
  if (!references.length || !hasWardAuthority(authority))
    return () => undefined;
  const records = await tx
    .select({
      accountId: identity.userId,
      reference: identity.institutionalReference,
      revision: identity.revision,
      ...protectedAccountColumns(sql`${identity.userId}`),
    })
    .from(identity)
    .where(
      and(
        eq(identity.category, "student"),
        eq(identity.state, "active"),
        eq(identity.synthetic, false),
        sql`${identity.institutionalReference} in (select jsonb_array_elements_text(${JSON.stringify([...new Set(references)])}::jsonb))`,
      ),
    );
  const byReference = new Map(
    records.map((record) => [record.reference, record]),
  );
  return (wards) => {
    if (!wards?.length) return;
    const result: ResolvedWard[] = [];
    for (const ward of wards) {
      const match = byReference.get(ward.reference);
      if (
        !match ||
        match.protected ||
        (match.privileged && !authority.actor.superuser)
      )
        return;
      result.push({
        ...ward,
        accountId: match.accountId,
        revision: match.revision,
      });
    }
    return result;
  };
}

export async function insertParentWards(
  tx: DatabaseTransaction,
  authority: AdministrativeAuthority,
  parentId: string,
  wards?: ResolvedWard[],
  existingParent = false,
) {
  if (!wards?.length)
    throw new BadRequestException(
      "Choose at least one eligible existing student.",
    );
  if (!hasWardAuthority(authority))
    throw new ForbiddenException("Access denied");
  const now = new Date();
  const rows = [];
  for (const ward of [...wards].sort((first, second) =>
    first.accountId.localeCompare(second.accountId),
  )) {
    const target = await authority.target(ward.accountId);
    const expiresAt = ward.expiresAt ? new Date(ward.expiresAt) : null;
    if (
      target.category !== "student" ||
      target.state !== "active" ||
      target.revision !== ward.revision ||
      (expiresAt && expiresAt <= now)
    )
      throw new ConflictException(
        "A reviewed student relationship is no longer eligible.",
      );
    if (target.privileged && !authority.actor.superuser)
      throw new ForbiddenException("Access denied");
    rows.push({
      accountId: parentId,
      relatedId: target.accountId,
      kind: ward.kind,
      startsAt: now,
      expiresAt,
    });
  }
  if (existingParent) {
    const {
      rows: [overlap],
    } = await tx.execute<{ conflict: boolean }>(sql`
      select exists (
        select 1 from ${identityRelationship} r
        where r.account_id = ${parentId} and r.ended_at is null and r.kind in ('parent', 'guardian')
          and r.related_id in (select jsonb_array_elements_text(${JSON.stringify(rows.map(({ relatedId }) => relatedId))}::jsonb))
          and (r.expires_at is null or r.expires_at > statement_timestamp())
      ) as conflict
    `);
    if (overlap?.conflict)
      throw new ConflictException(
        "One or more student relationships are already active or scheduled.",
      );
  }
  await tx.insert(identityRelationship).values(rows);
}
