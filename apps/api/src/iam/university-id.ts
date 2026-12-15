import { BadRequestException, ConflictException } from "@nestjs/common";
import { eq, sql } from "drizzle-orm";
import {
  identity,
  universityIdHistory,
  organizationalUnit,
  universityIdRule,
  universityIdSequence,
  type DatabaseTransaction,
} from "@great/database";
import type { IdentityCategory } from "@great/shared";

export type UniversityIdInput = {
  category: IdentityCategory;
  year?: number;
  organizationId?: string;
  visibleOrganizationCategories?: readonly IdentityCategory[];
};

/** Allocate within the same transaction that creates the identity. */
export async function allocateUniversityId(
  tx: DatabaseTransaction,
  input: UniversityIdInput,
) {
  // Serialize allocations with other IAM writes so an existing identity or a
  // historical identifier cannot be concurrently claimed by this workflow.
  await tx.execute(sql`select pg_advisory_xact_lock(16273504)`);
  const [rule] = await tx
    .select()
    .from(universityIdRule)
    .where(eq(universityIdRule.category, input.category))
    .for("share");
  if (!rule?.active)
    throw new ConflictException(
      "No active University ID rule exists for this category.",
    );
  if (
    rule.includeYear &&
    (!Number.isInteger(input.year) || input.year! < 1900 || input.year! > 9999)
  )
    throw new BadRequestException(
      "Provide the original enrollment or joining year.",
    );
  let organizationCode: string | undefined;
  if (rule.organizationType) {
    if (!input.organizationId)
      throw new BadRequestException("Choose an organizational affiliation.");
    const [unit] = await tx
      .select()
      .from(organizationalUnit)
      .where(eq(organizationalUnit.id, input.organizationId))
      .for("share");
    if (
      !unit ||
      unit.archivedAt ||
      unit.unitType !== rule.organizationType ||
      !unit.applicableCategories.includes(input.category) ||
      (input.visibleOrganizationCategories !== undefined &&
        !unit.applicableCategories.every((category) =>
          input.visibleOrganizationCategories!.includes(category),
        ))
    )
      throw new BadRequestException(
        "Choose an active organizational affiliation for this category.",
      );
    if (unit.code.includes(rule.separator))
      throw new ConflictException(
        "The affiliation code conflicts with the configured University ID separator.",
      );
    organizationCode = unit.code;
  }
  const parts: Record<string, string | undefined> = {
    prefix: rule.prefix,
    year: rule.includeYear ? String(input.year) : undefined,
    organization: organizationCode,
    serial: "{serial}",
  };
  const order = rule.segmentOrder;
  if (
    order.length !== 4 ||
    new Set(order).size !== 4 ||
    !["prefix", "year", "organization", "serial"].every((part) =>
      order.includes(part),
    )
  )
    throw new ConflictException("The University ID segment order is invalid.");
  const segments = order.flatMap((part) => (parts[part] ? [parts[part]!] : []));
  const serialIndex = segments.indexOf("{serial}");
  const before = segments.slice(0, serialIndex).join(rule.separator);
  const after = segments.slice(serialIndex + 1).join(rule.separator);
  const leading = before ? before + rule.separator : "";
  const trailing = after ? rule.separator + after : "";
  const partition = segments
    .filter((segment) => segment !== "{serial}")
    .join(rule.separator);
  const maximum = 10 ** rule.serialLength - 1;
  const {
    rows: [sequence],
  } = await tx.execute<{ value: number }>(sql`
    insert into ${universityIdSequence} (category, partition, last_serial)
    values (${input.category}, ${partition}, ${rule.startingSerial})
    on conflict (category, partition) do update
      set last_serial = ${universityIdSequence.lastSerial} + 1
      where ${universityIdSequence.lastSerial} < ${maximum}
    returning last_serial as value
  `);
  if (!sequence || sequence.value > maximum)
    throw new ConflictException("The University ID sequence is exhausted.");
  const {
    rows: [candidate],
  } = await tx.execute<{ value: number; identifier: string }>(sql`
    select n.value, ${leading} || lpad(n.value::text, ${rule.serialLength}, '0') || ${trailing} as identifier
    from generate_series(${sequence.value}::integer, least(${maximum}::integer, ${sequence.value}::integer + 9999)) n(value)
    where not exists (
      select 1 from ${identity} i
      where i.institutional_reference = ${leading} || lpad(n.value::text, ${rule.serialLength}, '0') || ${trailing}
    ) and not exists (
      select 1 from ${universityIdHistory} h
      where h.previous_id = ${leading} || lpad(n.value::text, ${rule.serialLength}, '0') || ${trailing}
         or h.university_id = ${leading} || lpad(n.value::text, ${rule.serialLength}, '0') || ${trailing}
    )
    order by n.value limit 1
  `);
  if (!candidate)
    throw new ConflictException(
      "Unable to allocate an unused University ID within the configured range.",
    );
  if (candidate.value !== sequence.value)
    await tx
      .update(universityIdSequence)
      .set({ lastSerial: candidate.value })
      .where(
        sql`${universityIdSequence.category} = ${input.category} and ${universityIdSequence.partition} = ${partition}`,
      );
  return { universityId: candidate.identifier, ruleRevision: rule.revision };
}
