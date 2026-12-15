import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
} from "@nestjs/common";
import { and, eq, inArray, notInArray, or, sql, type SQL } from "drizzle-orm";
import { createHash, randomBytes } from "node:crypto";
import {
  accessAssignment,
  accessProfile,
  assistantRelationship,
  identity,
  identityAffiliation,
  organizationalUnit,
  universityIdRule,
  user,
  type DatabaseTransaction,
} from "@great/database";
import { identityProfileFields } from "@great/shared";
import { identityProfilePatch } from "./identity-profile.js";
import type {
  AccountStatus,
  BulkRowStatus,
  BulkSelection,
  BulkSettings,
  IdentityCategory,
  ProfileDefinition,
  ResourceScope,
} from "@great/shared";
import {
  normalizeUsername,
  usernamePattern,
  validPassword,
} from "../auth/routes.js";
import { AccessAssignmentsService, windowFor } from "./access-assignments.js";
import {
  canManageAccount,
  protectedAccountColumns,
  type AccountMutation,
  type AdministrativeAuthority,
} from "./authority.js";
import { maxAssignments, parseScope, type EffectiveAccess } from "./access.js";
import {
  bulkOperations,
  credentialOperation,
  dateValue,
  scopeValue,
  ultraProfile,
  uuidPattern,
  type BulkInput,
  type RowCode,
} from "./bulk-input.js";
import {
  attributeDefinitions,
  attributeRevision,
  bulkAttributeValues,
  validateIdentityAttributes,
} from "./identity-attributes.js";
import { maxBulkRows, type WorkbookRow } from "./bulk-workbook.js";
import {
  cleanName,
  directoryFilters,
  suggestUsername,
} from "./user-management.js";

const columns = {
  accountId: identity.userId,
  reference: identity.institutionalReference,
  fullName: identity.displayName,
  username: user.username,
  category: identity.category,
  status: identity.state,
  revision: identity.revision,
};

export type DirectoryTarget = {
  accountId: string;
  reference: string;
  fullName: string;
  username: string;
  category: IdentityCategory;
  status: AccountStatus;
  revision: string;
  protected: boolean;
  privileged: boolean;
};
export type ValidatedRow = {
  number: number;
  status: BulkRowStatus;
  code?: RowCode;
  input?: BulkInput;
  password?: string;
  generatedCredential?: boolean;
};
export type ValidationWarning = {
  code: "shared_temporary_password";
  rows: number[];
};

export async function selectedTargets(
  tx: DatabaseTransaction,
  actor: EffectiveAccess,
  selection: BulkSelection | undefined,
  development: boolean,
  additionalScope?: string,
  references?: string[],
  limit = maxBulkRows,
): Promise<DirectoryTarget[]> {
  const filter =
    selection?.mode === "filtered"
      ? await directoryFilters(tx, actor, selection.filters)
      : undefined;
  const ids =
    selection?.mode === "selected"
      ? inArray(identity.userId, selection.ids)
      : undefined;
  const excluded =
    selection?.mode === "filtered" && selection.excluded?.length
      ? notInArray(identity.userId, selection.excluded)
      : undefined;
  const predicates: (SQL | undefined)[] = [
    actor.whereIamAccounts("iam.directory.view", sql`${identity.category}`),
    additionalScope
      ? actor.whereIamAccounts(additionalScope, sql`${identity.category}`)
      : undefined,
    development ? undefined : eq(identity.synthetic, false),
    filter,
    ids,
    excluded,
    references
      ? inArray(identity.institutionalReference, references)
      : undefined,
  ];
  const targets = await tx
    .select({ ...columns, ...protectedAccountColumns(sql`${identity.userId}`) })
    .from(identity)
    .innerJoin(user, eq(user.id, identity.userId))
    .where(and(...predicates))
    .orderBy(identity.userId)
    .limit(limit + 1);
  if (targets.length > limit)
    throw new BadRequestException(
      "Narrow the selection to 10,000 accounts or fewer.",
    );
  return targets;
}

export const selectionIds = (targets: DirectoryTarget[]) =>
  targets.map((target) => target.accountId);

const directWithoutAssistant = and(
  sql`${accessAssignment.revokedAt} is null and ${accessAssignment.sourceAssignmentId} is null
    and (${accessAssignment.expiresAt} is null or ${accessAssignment.expiresAt} > statement_timestamp())`,
  sql`not exists (select 1 from ${assistantRelationship} r where r.assignment_id = ${accessAssignment.id})`,
);

export function assignmentState(
  assignment: typeof accessAssignment.$inferSelect,
) {
  return JSON.stringify([
    assignment.profileId,
    assignment.scopeType,
    assignment.resourceId,
    assignment.targetCategories,
    assignment.startsAt.toISOString(),
    assignment.expiresAt?.toISOString() ?? null,
    assignment.revokedAt?.toISOString() ?? null,
  ]);
}

export async function bulkRevocation(
  tx: DatabaseTransaction,
  authority: AdministrativeAuthority,
  id: string,
) {
  const assignment = await authority.assertRevocation(id);
  const [direct] = await tx
    .select({ id: accessAssignment.id })
    .from(accessAssignment)
    .where(and(eq(accessAssignment.id, id), directWithoutAssistant));
  if (!direct)
    throw new ConflictException(
      "Choose a current or scheduled direct assignment.",
    );
  const profile = await authority.loadProfile(assignment.profileId);
  if (!profile || profile.kind === "baseline")
    throw new ForbiddenException("Access denied");
  return { assignment, profile };
}

export async function validateRows(
  tx: DatabaseTransaction,
  authority: AdministrativeAuthority,
  assignments: AccessAssignmentsService,
  settings: BulkSettings,
  records: WorkbookRow[],
  targets: DirectoryTarget[],
  selected: boolean,
  generateCredentials = false,
): Promise<{ rows: ValidatedRow[]; warnings: ValidationWarning[] }> {
  const { operation } = settings;
  const [bulk, action] = bulkOperations[operation];
  const byReference = new Map(
    targets.map((target) => [target.reference, target]),
  );
  const result: ValidatedRow[] = [];
  const seen = new Set<string>();
  const passwordRows = new Map<string, number[]>();
  const usernames = new Set<string>();
  const reserved = new Set<string>();
  const suggestions = new Map<number, string[]>();
  const direct = new Map<string, string[]>();
  const grantWindows = new Map<string, { starts: number; expires: number }[]>();
  const definitions =
    operation === "create" || operation === "update"
      ? await attributeDefinitions(tx)
      : [];
  const definitionVersions = new Map<IdentityCategory, string>();
  const codes = new Set(
    records.flatMap((row) => {
      const value = row.operation?.affiliationCode.trim();
      return value && value !== "#KEEP" ? [value.toUpperCase()] : [];
    }),
  );
  const units =
    operation === "update" && (settings.affiliationUnitId || codes.size)
      ? await tx
          .select()
          .from(organizationalUnit)
          .where(
            or(
              settings.affiliationUnitId
                ? eq(organizationalUnit.id, settings.affiliationUnitId)
                : undefined,
              codes.size
                ? inArray(organizationalUnit.code, [...codes])
                : undefined,
            ),
          )
      : [];
  const visibleUnits = units.filter(
    (unit) =>
      !unit.archivedAt &&
      unit.applicableCategories.every((category) =>
        authority.actor
          .iamCategories("iam.organization.view")
          .includes(category),
      ),
  );
  const byCode = new Map(visibleUnits.map((unit) => [unit.code, unit]));
  const defaultUnit = visibleUnits.find(
    (unit) => unit.id === settings.affiliationUnitId,
  );
  if (settings.affiliationUnitId && !defaultUnit)
    throw new BadRequestException(
      "Choose an authorized active organizational affiliation.",
    );
  const alreadyAffiliated = new Set(
    visibleUnits.length && targets.length
      ? (
          await tx
            .select({
              id: identityAffiliation.accountId,
              unit: identityAffiliation.unitId,
            })
            .from(identityAffiliation)
            .where(
              and(
                inArray(
                  identityAffiliation.unitId,
                  visibleUnits.map((unit) => unit.id),
                ),
                inArray(identityAffiliation.accountId, selectionIds(targets)),
                sql`${identityAffiliation.endedAt} is null`,
              ),
            )
        ).map(({ id, unit }) => JSON.stringify([id, unit]))
      : [],
  );
  let baselineRevision: string | undefined;
  let onboardingGrant:
    | Pick<
        BulkInput,
        | "profileId"
        | "profileName"
        | "profileRevision"
        | "scope"
        | "startsAt"
        | "expiresAt"
      >
    | undefined;
  let idRule: typeof universityIdRule.$inferSelect | undefined;
  const organizations = new Map<
    string,
    typeof organizationalUnit.$inferSelect
  >();
  if (
    selected &&
    operation === "revoke" &&
    settings.profileId &&
    targets.length
  ) {
    const [profile, ...ambiguous] = await tx
      .select({ id: accessProfile.id })
      .from(accessProfile)
      .where(
        sql`${accessProfile.id} = ${settings.profileId} or lower(${accessProfile.name}) = lower(${settings.profileId})`,
      )
      .orderBy(sql`(${accessProfile.id} = ${settings.profileId}) desc`)
      .limit(2);
    const profileId =
      profile?.id === settings.profileId || !ambiguous.length
        ? profile?.id
        : undefined;
    const rows = !profileId
      ? []
      : await tx
          .select({
            id: accessAssignment.id,
            accountId: accessAssignment.accountId,
          })
          .from(accessAssignment)
          .where(
            and(
              inArray(accessAssignment.accountId, selectionIds(targets)),
              eq(accessAssignment.profileId, profileId),
              directWithoutAssistant,
            ),
          );
    for (const row of rows)
      direct.set(row.accountId, [...(direct.get(row.accountId) ?? []), row.id]);
  }
  const combinedRevocations = new Map<string, string[]>();
  if (operation === "update" && targets.length) {
    const profileIds = [
      ...new Set(
        [
          settings.removeProfileId,
          ...records.map((row) => row.operation?.removeProfile.trim()),
        ].filter((profileId): profileId is string =>
          Boolean(profileId && profileId !== "#KEEP"),
        ),
      ),
    ];
    if (profileIds.length) {
      const rows = await tx
        .select({
          id: accessAssignment.id,
          accountId: accessAssignment.accountId,
          profileId: accessAssignment.profileId,
        })
        .from(accessAssignment)
        .where(
          and(
            inArray(accessAssignment.accountId, selectionIds(targets)),
            inArray(accessAssignment.profileId, profileIds),
            directWithoutAssistant,
          ),
        );
      for (const { id, accountId, profileId } of rows) {
        const key = JSON.stringify([accountId, profileId]);
        combinedRevocations.set(key, [
          ...(combinedRevocations.get(key) ?? []),
          id,
        ]);
      }
    }
  }
  if (operation === "create") {
    authority.assertCategory(bulk, settings.category!);
    authority.assertCategory(action, settings.category!);
    if (settings.profileId) {
      const scope = scopeValue(settings.scope ?? "");
      if (!scope)
        throw new BadRequestException(
          "Choose a valid access scope for the onboarding grant.",
        );
      const startsAt = settings.startsAt
        ? dateValue(settings.startsAt)
        : undefined;
      const expiresAt = settings.expiresAt
        ? dateValue(settings.expiresAt)
        : undefined;
      const profile = await assignments.validateProvisioningGrant(
        authority,
        settings.category!,
        {
          profileId: settings.profileId,
          scope,
          startsAt,
          expiresAt,
        },
      );
      onboardingGrant = {
        profileId: profile.id,
        profileName: profile.name,
        profileRevision: profile.revision,
        scope,
        startsAt,
        expiresAt,
      };
    }
    baselineRevision = await authority.assertProvisioningBaseline(
      settings.category!,
    );
    [idRule] = await tx
      .select()
      .from(universityIdRule)
      .where(eq(universityIdRule.category, settings.category!));
    if (!idRule?.active)
      throw new ConflictException(
        "No active University ID rule exists for this category.",
      );
    const codes = [
      ...new Set(
        records
          .map(({ cells }) =>
            (
              (cells[4] ?? "").trim() ||
              settings.organizationCode ||
              ""
            ).toUpperCase(),
          )
          .filter(Boolean),
      ),
    ];
    if (codes.length) {
      const units = await tx
        .select()
        .from(organizationalUnit)
        .where(inArray(organizationalUnit.code, codes));
      for (const unit of units) organizations.set(unit.code, unit);
    }
    const candidates = new Set<string>();
    for (const { number, cells } of records) {
      const explicit = normalizeUsername(cells[2] ?? "");
      if (explicit) {
        if (usernamePattern.test(explicit)) {
          reserved.add(explicit);
          candidates.add(explicit);
        }
        continue;
      }
      const base = suggestUsername(cells[0] ?? "", settings.category!);
      const digest = createHash("sha256")
        .update(cells[1]?.trim() ?? "")
        .digest("hex");
      const choices = [
        base,
        base + "." + digest.slice(0, 7),
        base + "." + digest.slice(7, 14),
      ];
      suggestions.set(number, choices);
      for (const choice of choices) candidates.add(choice);
    }
    const taken = await tx
      .select({ username: user.username })
      .from(user)
      .where(inArray(user.username, [...candidates]));
    for (const row of taken) usernames.add(row.username);
  }
  const profileNames = new Map<string, string>();
  const availableWindows = new Map<
    string,
    { starts: number; expires: number }[]
  >();
  const assignmentCounts = new Map<string, number>();
  const checkedProfiles = new Map<string, Promise<ProfileDefinition>>();
  const grantKey = (
    accountId: string,
    profileId: string,
    scope: ResourceScope,
  ) =>
    JSON.stringify([
      accountId,
      profileId,
      scope.type === "institution" && scope.targetCategories
        ? { ...scope, targetCategories: [...scope.targetCategories].sort() }
        : scope,
    ]);
  const revocationProfiles = new Map<
    string,
    Promise<ProfileDefinition | undefined>
  >();
  const expectedRevocations = new Map<
    string,
    typeof accessAssignment.$inferSelect
  >();
  if (operation === "revoke") {
    const ids = [
      ...new Set(
        [
          ...records.map(({ cells }) => cells[1]?.trim() ?? ""),
          ...Array.from(direct.values()).flat(),
        ].filter((value) => uuidPattern.test(value)),
      ),
    ];
    if (ids.length) {
      const assignments = await tx
        .select()
        .from(accessAssignment)
        .where(and(inArray(accessAssignment.id, ids), directWithoutAssistant));
      for (const assignment of assignments)
        expectedRevocations.set(assignment.id, assignment);
    }
  }
  if (operation === "grant" && targets.length) {
    const references = [
      ...new Set(
        records
          .map(({ cells }) => cells[1]?.trim() || settings.profileId)
          .filter((value): value is string => Boolean(value)),
      ),
    ];
    const ids = selectionIds(targets);
    const profiles = references.length
      ? await tx
          .select({ id: accessProfile.id, name: accessProfile.name })
          .from(accessProfile)
          .where(sql`(${accessProfile.id} = any(ARRAY[${sql.join(
          references.map((value) => sql`${value}`),
          sql`,`,
        )}]::text[])
        or lower(${accessProfile.name}) = any(ARRAY[${sql.join(
          [...new Set(references.map((name) => name.toLowerCase()))].map(
            (value) => sql`${value}`,
          ),
          sql`,`,
        )}]::text[]))`)
      : [];
    const byId = new Set(profiles.map(({ id }) => id));
    const byName = new Map<string, string[]>();
    for (const profile of profiles) {
      const name = profile.name.toLowerCase();
      byName.set(name, [...(byName.get(name) ?? []), profile.id]);
    }
    for (const reference of references) {
      const matches = byName.get(reference.toLowerCase());
      if (byId.has(reference)) profileNames.set(reference, reference);
      else if (matches?.length === 1) profileNames.set(reference, matches[0]!);
    }
    const profileIds = [...new Set(profileNames.values())];
    const counts = await tx
      .select({
        id: accessAssignment.accountId,
        count: sql<number>`count(*)::int`,
      })
      .from(accessAssignment)
      .where(
        and(
          inArray(accessAssignment.accountId, ids),
          sql`${accessAssignment.revokedAt} is null and (${accessAssignment.expiresAt} is null or ${accessAssignment.expiresAt} > statement_timestamp())`,
        ),
      )
      .groupBy(accessAssignment.accountId);
    for (const { id, count } of counts) assignmentCounts.set(id, count);
    const windows = profileIds.length
      ? await tx
          .select()
          .from(accessAssignment)
          .where(
            and(
              inArray(accessAssignment.accountId, ids),
              inArray(accessAssignment.profileId, profileIds),
              sql`${accessAssignment.revokedAt} is null and ${accessAssignment.sourceAssignmentId} is null
          and (${accessAssignment.expiresAt} is null or ${accessAssignment.expiresAt} > statement_timestamp() - interval '60 seconds')
          and not exists (select 1 from ${assistantRelationship} r where r.assignment_id = ${accessAssignment.id})`,
            ),
          )
      : [];
    for (const assignment of windows) {
      const scope = parseScope(assignment);
      if (!scope) continue;
      const key = grantKey(assignment.accountId, assignment.profileId, scope);
      const items = availableWindows.get(key) ?? [];
      items.push({
        starts: assignment.startsAt.getTime(),
        expires: assignment.expiresAt?.getTime() ?? Infinity,
      });
      availableWindows.set(key, items);
    }
  }
  for (const record of records) {
    const row: ValidatedRow = { number: record.number, status: "invalid" };
    result.push(row);
    const fail = (code: RowCode, status: BulkRowStatus = "invalid") => {
      row.code = code;
      row.status = status;
    };
    if (record.invalidCell) {
      fail("cell_type");
      continue;
    }
    const [
      first = "",
      second = "",
      third = "",
      fourth = "",
      fifth = "",
      sixth = "",
    ] = record.cells;
    const reference = (operation === "create" ? second : first).trim();
    if (
      !reference ||
      reference.length > (operation === "create" ? 80 : 128) ||
      /\p{C}/u.test(reference)
    ) {
      fail("invalid_reference");
      continue;
    }
    const target = byReference.get(reference);
    const input: BulkInput = { reference };
    if (operation !== "create") {
      if (
        !target ||
        target.protected ||
        target.accountId === authority.actor.accountId ||
        (target.privileged && !authority.actor.superuser) ||
        !authority.actor.iamCategories(bulk).includes(target.category) ||
        !authority.actor.iamCategories(action).includes(target.category) ||
        (settings.category && settings.category !== target.category)
      ) {
        fail("unavailable");
        continue;
      }
      Object.assign(input, {
        accountId: target.accountId,
        revision: target.revision,
        category: target.category,
      });
      if (
        operation !== "grant" &&
        operation !== "revoke" &&
        !canManageAccount(authority.actor, action as AccountMutation, target)
      ) {
        fail("unavailable");
        continue;
      }
    }
    if (operation === "create" || operation === "update") {
      try {
        const name =
          operation === "create"
            ? first
            : second.trim() || target?.fullName || "";
        input.fullName = cleanName(name);
        if (
          operation === "update" &&
          target &&
          target.fullName !== input.fullName
        )
          input.previousFullName = target.fullName;
      } catch {
        fail("invalid_name");
        continue;
      }
    }
    if (operation === "create") {
      input.category = settings.category;
      input.baselineRevision = baselineRevision;
      input.idRuleRevision = idRule!.revision;
      if (onboardingGrant) Object.assign(input, onboardingGrant);
      if (idRule!.includeYear) {
        const rawYear = sixth.trim() || settings.originalYear?.toString() || "";
        const year = Number(rawYear);
        if (!/^\d{4}$/.test(rawYear) || year < 1900 || year > 9999) {
          fail("invalid_affiliation");
          continue;
        }
        input.originalYear = year;
      }
      if (idRule!.organizationType) {
        const unit = organizations.get(
          (fifth.trim() || settings.organizationCode || "").toUpperCase(),
        );
        const visible = authority.actor.iamCategories("iam.organization.view");
        if (
          !unit ||
          unit.archivedAt ||
          unit.unitType !== idRule!.organizationType ||
          unit.code.includes(idRule!.separator) ||
          !unit.applicableCategories.includes(settings.category!) ||
          !unit.applicableCategories.every((category) =>
            visible.includes(category),
          )
        ) {
          fail("invalid_affiliation");
          continue;
        }
        input.organizationId = unit.id;
        input.organizationCode = unit.code;
      }
      const rule = idRule!;
      const parts: Record<string, string | undefined> = {
        prefix: rule.prefix,
        year: input.originalYear?.toString(),
        organization: input.organizationCode,
        serial: "#".repeat(rule.serialLength),
      };
      input.idPattern = rule.segmentOrder
        .map((key) => parts[key])
        .filter(Boolean)
        .join(rule.separator);
      let username = normalizeUsername(third);
      if (username && !usernamePattern.test(username)) {
        fail("invalid_username");
        continue;
      }
      if (username && usernames.has(username)) {
        fail("collision");
        continue;
      }
      if (!username) {
        username =
          suggestions
            .get(row.number)
            ?.find((name) => !usernames.has(name) && !reserved.has(name)) ?? "";
        if (!username) {
          fail("collision");
          continue;
        }
      }
      input.username = username;
    }
    const overrides = record.operation;
    const choice = (value: string | undefined, fallback?: string) => {
      const trimmed = value?.trim();
      return trimmed === "#KEEP" ? undefined : trimmed || fallback;
    };
    const overriddenCode = overrides?.affiliationCode.trim();
    const updateUnit =
      overriddenCode === "#KEEP"
        ? undefined
        : overriddenCode
          ? byCode.get(overriddenCode.toUpperCase())
          : defaultUnit;
    if (overriddenCode && overriddenCode !== "#KEEP" && !updateUnit) {
      fail("invalid_affiliation");
      continue;
    }
    const removeProfileId = choice(
      overrides?.removeProfile,
      settings.removeProfileId,
    );
    const grantProfileId = choice(overrides?.grantProfile, settings.profileId);
    if (overrides) input.operationOverrides = overrides;
    if (removeProfileId && removeProfileId === grantProfileId) {
      fail("assignment_conflict");
      continue;
    }
    if (
      operation === "update" &&
      target &&
      updateUnit &&
      !alreadyAffiliated.has(JSON.stringify([target.accountId, updateUnit.id]))
    ) {
      if (
        !updateUnit.applicableCategories.includes(target.category) ||
        !authority.actor
          .iamCategories("iam.affiliation.manage")
          .includes(target.category)
      ) {
        fail("invalid_affiliation");
        continue;
      }
      input.affiliationUnitId = updateUnit.id;
      input.affiliationUnitRevision = updateUnit.revision;
      input.affiliationLabel = updateUnit.name + " · " + updateUnit.code;
    }
    if (operation === "update" && target && removeProfileId) {
      const ids = combinedRevocations.get(
        JSON.stringify([target.accountId, removeProfileId]),
      );
      if (!ids || ids.length !== 1) {
        fail("invalid_assignment");
        continue;
      }
      try {
        const { assignment, profile } = await bulkRevocation(
          tx,
          authority,
          ids[0]!,
        );
        if (profile.policy === "protected" || ultraProfile(profile.id))
          throw new ForbiddenException();
        input.assignmentId = assignment.id;
        input.assignmentState = assignmentState(assignment);
        input.removalProfileName = profile.name;
      } catch (error) {
        fail(
          error instanceof ForbiddenException
            ? "unavailable"
            : "invalid_assignment",
        );
        continue;
      }
    }
    if (operation === "update" && target && grantProfileId) {
      const scope = scopeValue(
        choice(overrides?.grantScope, settings.scope) ?? "",
      );
      if (!scope)
        throw new BadRequestException(
          "Choose a valid access scope for the combined update.",
        );
      try {
        const startsAt = settings.startsAt
          ? dateValue(settings.startsAt)
          : undefined;
        const expiresAt = settings.expiresAt
          ? dateValue(settings.expiresAt)
          : undefined;
        const { profile } = await assignments.validateGrant(tx, authority, {
          userId: target.accountId,
          profileId: grantProfileId,
          scope,
          startsAt,
          expiresAt,
        });
        if (profile.policy === "protected") throw new ForbiddenException();
        Object.assign(input, {
          profileId: profile.id,
          profileName: profile.name,
          profileRevision: profile.revision,
          scope,
          startsAt,
          expiresAt,
        });
      } catch (error) {
        fail(
          error instanceof ForbiddenException
            ? "unavailable"
            : error instanceof ConflictException
              ? "assignment_conflict"
              : "invalid_scope",
        );
        continue;
      }
    }
    if ((record.profile || settings.commonProfile) && input.category) {
      try {
        const standard = Object.values(identityProfileFields(input.category));
        const supplied = Object.entries({
          ...settings.commonProfile,
          ...Object.fromEntries(
            Object.entries(record.profile ?? {}).filter(([, value]) =>
              value.trim(),
            ),
          ),
        });
        if (
          supplied.some(
            ([key]) =>
              !standard.some(
                (fields) => Object.hasOwn(fields, key) && !fields[key]?.[2],
              ),
          )
        )
          throw new ForbiddenException();
        const normalized = Object.fromEntries(
          supplied.map(([key, value]) => [
            key,
            value.trim() === "#CLEAR" ? "" : value,
          ]),
        );
        if (Object.keys(normalized).length) {
          identityProfilePatch(normalized, authority.actor, input.category);
          input.profile = normalized;
        }
      } catch {
        fail("invalid_attributes");
        continue;
      }
    }
    if (
      operation === "create" ||
      (operation === "update" && record.attributes)
    ) {
      try {
        const category = input.category!;
        const provided = bulkAttributeValues(
          definitions,
          record.attributes ?? {},
          authority.actor,
          category,
        );
        validateIdentityAttributes(
          definitions,
          provided,
          authority.actor,
          category,
          operation === "create",
        );
        if (Object.keys(provided).length) {
          input.attributes = provided;
          input.attributeCells = Object.fromEntries(
            Object.entries(record.attributes ?? {}).filter(([, value]) =>
              value.trim(),
            ),
          );
        }
        if (!definitionVersions.has(category))
          definitionVersions.set(
            category,
            attributeRevision(definitions, category),
          );
        input.attributeRevision = definitionVersions.get(category);
      } catch {
        fail("invalid_attributes");
        continue;
      }
    }
    if (
      operation === "update" &&
      (record.resetInput || record.resetRequested)
    ) {
      if (
        !target ||
        !canManageAccount(authority.actor, "iam.account.reset-password", target)
      ) {
        fail("unavailable");
        continue;
      }
      const generated = record.resetInput === "GENERATE";
      const supplied = generated
        ? "Erp." + randomBytes(24).toString("base64url")
        : (record.resetInput ?? "");
      if (!validPassword(supplied)) {
        fail("invalid_password");
        continue;
      }
      input.resetPassword = true;
      input.username = target.username;
      row.generatedCredential = generated;
      row.password = supplied;
      passwordRows.set(supplied, [
        ...(passwordRows.get(supplied) ?? []),
        record.number,
      ]);
    }
    if (credentialOperation(operation)) {
      const supplied = operation === "create" ? fourth : second;
      const generated = generateCredentials && !supplied;
      const password = generated
        ? "Erp." + randomBytes(24).toString("base64url")
        : supplied;
      row.generatedCredential = generated;
      if (operation === "reset") input.username = target?.username;
      if (!validPassword(password)) {
        fail("invalid_password");
        continue;
      }
      passwordRows.set(password, [
        ...(passwordRows.get(password) ?? []),
        record.number,
      ]);
      row.password = password;
    }
    if (
      (operation === "update" &&
        !input.attributes &&
        !input.profile &&
        !input.affiliationUnitId &&
        !input.profileId &&
        !input.assignmentId &&
        !input.resetPassword &&
        input.fullName === target?.fullName) ||
      (operation === "suspend" && target?.status === "suspended") ||
      (operation === "reactivate" && target?.status === "active") ||
      (operation === "deactivate" && target?.status === "deactivated")
    ) {
      row.input = input;
      fail("no_change", "skipped");
      continue;
    }
    if (operation === "suspend" && target?.status !== "active") {
      fail("unavailable");
      continue;
    }
    if (operation === "grant") {
      const profileReference = second.trim() || settings.profileId;
      const scope = scopeValue(third.trim() || settings.scope || "institution");
      if (!profileReference || !scope) {
        fail("invalid_scope");
        continue;
      }
      const profileId = profileNames.get(profileReference);
      if (!profileId) {
        fail("unavailable");
        continue;
      }
      try {
        const startsAt = fourth.trim() || settings.startsAt;
        const expiresAt = fifth.trim() || settings.expiresAt;
        input.startsAt = startsAt ? dateValue(startsAt) : undefined;
        input.expiresAt = expiresAt ? dateValue(expiresAt) : undefined;
      } catch {
        fail("invalid_scope");
        continue;
      }
      input.profileId = profileId;
      input.scope = scope;
      try {
        if (target?.status !== "active") throw new ForbiddenException();
        const count = assignmentCounts.get(input.accountId!) ?? 0;
        if (count >= maxAssignments)
          throw new ConflictException(
            "Account has reached its assignment limit.",
          );
        const profileKey = JSON.stringify([input.category, profileId, scope]);
        let profileResult = checkedProfiles.get(profileKey);
        if (!profileResult) {
          profileResult = authority.checkAssignmentProfile(
            input.category!,
            profileId,
            scope,
          );
          checkedProfiles.set(profileKey, profileResult);
        }
        const profile = await profileResult;
        const validity = windowFor(input.startsAt, input.expiresAt);
        const key = grantKey(input.accountId!, profileId, scope);
        const windows = grantWindows.get(key) ?? [];
        const stored = availableWindows.get(key) ?? [];
        const start = validity.starts.getTime();
        const starts = input.startsAt ? start : 0;
        const expires = validity.expires?.getTime() ?? Infinity;
        if (
          stored.some(
            (prior) => start < prior.expires && expires > prior.starts,
          )
        )
          throw new ConflictException(
            "An existing direct assignment overlaps this scope and period.",
          );
        if (
          windows.some(
            (prior) => starts < prior.expires && expires > prior.starts,
          )
        ) {
          fail("assignment_conflict");
          continue;
        }
        windows.push({ starts, expires });
        grantWindows.set(key, windows);
        assignmentCounts.set(input.accountId!, count + 1);
        input.profileName = profile.name;
        input.profileRevision = profile.revision;
      } catch (error) {
        if (error instanceof ForbiddenException) fail("unavailable");
        else if (error instanceof ConflictException)
          fail("assignment_conflict");
        else if (error instanceof BadRequestException) fail("invalid_scope");
        else throw error;
        continue;
      }
    }
    if (operation === "revoke") {
      const options = direct.get(input.accountId!);
      const id =
        second.trim() || (options?.length === 1 ? options[0] : undefined);
      if (!id || !uuidPattern.test(id)) {
        fail("invalid_assignment");
        continue;
      }
      try {
        const assignment = expectedRevocations.get(id);
        if (!assignment) {
          fail("invalid_assignment");
          continue;
        }
        if (assignment.accountId !== input.accountId) {
          fail("unavailable");
          continue;
        }
        let profileResult = revocationProfiles.get(assignment.profileId);
        if (!profileResult) {
          profileResult = authority.loadProfile(assignment.profileId);
          revocationProfiles.set(assignment.profileId, profileResult);
        }
        const profile = await profileResult;
        if (!profile || profile.kind === "baseline")
          throw new ForbiddenException();
        authority.assertRevocableScope(profile, parseScope(assignment));
        input.assignmentId = id;
        input.profileId = profile.id;
        input.profileName = profile.name;
        input.profileRevision = profile.revision;
        input.assignmentState = assignmentState(assignment);
      } catch (error) {
        if (error instanceof ForbiddenException) fail("unavailable");
        else if (error instanceof ConflictException) fail("invalid_assignment");
        else throw error;
        continue;
      }
    }
    const key =
      operation === "grant"
        ? JSON.stringify([
            reference,
            input.profileId,
            input.scope,
            input.startsAt,
            input.expiresAt,
          ])
        : operation === "revoke"
          ? input.assignmentId!
          : reference;
    if (seen.has(key)) {
      fail("duplicate");
      continue;
    }
    seen.add(key);
    if (input.username) usernames.add(input.username);
    row.input = input;
    row.status = "ready";
  }
  return {
    rows: result,
    warnings: [...passwordRows.values()]
      .filter((numbers) => numbers.length > 1)
      .map((numbers) => ({
        code: "shared_temporary_password" as const,
        rows: numbers.filter(
          (number) =>
            result.find((row) => row.number === number)?.status === "ready",
        ),
      }))
      .filter((warning) => warning.rows.length > 1),
  };
}

export function containsProtectedChanges(rows: ValidatedRow[]) {
  return rows.some(
    (row) => row.status === "ready" && ultraProfile(row.input?.profileId),
  );
}
