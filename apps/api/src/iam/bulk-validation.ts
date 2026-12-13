import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
} from "@nestjs/common";
import { and, eq, inArray, notInArray, sql, type SQL } from "drizzle-orm";
import { createHash } from "node:crypto";
import {
  accessAssignment,
  accessProfile,
  assistantRelationship,
  identity,
  user,
  type DatabaseTransaction,
} from "@great/database";
import type {
  AccountStatus,
  BulkRowStatus,
  BulkSelection,
  BulkSettings,
  IdentityCategory,
} from "@great/shared";
import {
  normalizeUsername,
  usernamePattern,
  validPassword,
} from "../auth/routes.js";
import { AccessAssignmentsService } from "./access-assignments.js";
import {
  canManageAccount,
  protectedAccountColumns,
  type AccountMutation,
  type AdministrativeAuthority,
} from "./authority.js";
import type { EffectiveAccess } from "./access.js";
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
): Promise<DirectoryTarget[]> {
  const filter =
    selection?.mode === "filtered"
      ? directoryFilters(selection.filters)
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
    .limit(maxBulkRows + 1);
  if (targets.length > maxBulkRows)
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
  const collisions = new Set<string>();
  const direct = new Map<string, string[]>();
  const grantWindows = new Map<string, { starts: number; expires: number }[]>();
  let baselineRevision: string | undefined;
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
  if (operation === "create") {
    authority.assertCategory(bulk, settings.category!);
    authority.assertCategory(action, settings.category!);
    baselineRevision = await authority.assertProvisioningBaseline(
      settings.category!,
    );
    const references = records
      .map(({ cells }) => cells[1]?.trim())
      .filter((value): value is string => Boolean(value));
    const existing = await tx
      .select({ reference: identity.institutionalReference })
      .from(identity)
      .where(inArray(identity.institutionalReference, references));
    for (const row of existing) collisions.add(row.reference);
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
  const profileNames = new Map<string, string | undefined>();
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
    const [first = "", second = "", third = "", fourth = "", fifth = ""] =
      record.cells;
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
        input.fullName = cleanName(operation === "create" ? first : second);
      } catch {
        fail("invalid_name");
        continue;
      }
    }
    if (operation === "create") {
      input.category = settings.category;
      input.baselineRevision = baselineRevision;
      if (collisions.has(reference)) {
        fail("collision");
        continue;
      }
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
    if (credentialOperation(operation)) {
      const password = operation === "create" ? fourth : second;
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
      (operation === "update" && input.fullName === target?.fullName) ||
      (operation === "suspend" && target?.status === "suspended") ||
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
      if (!profileNames.has(profileReference)) {
        const profiles = await tx
          .select({ id: accessProfile.id, name: accessProfile.name })
          .from(accessProfile)
          .where(
            sql`${accessProfile.id} = ${profileReference} or lower(${accessProfile.name}) = lower(${profileReference})`,
          )
          .limit(3);
        profileNames.set(
          profileReference,
          profiles.find((profile) => profile.id === profileReference)?.id ??
            (profiles.length === 1 ? profiles[0]!.id : undefined),
        );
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
        const validated = await assignments.validateGrant(tx, authority, {
          userId: input.accountId!,
          profileId,
          scope,
          startsAt: input.startsAt,
          expiresAt: input.expiresAt,
          confirmed: true,
        });
        const key = JSON.stringify([input.accountId, profileId, scope]);
        const windows = grantWindows.get(key) ?? [];
        const starts = input.startsAt ? validated.starts.getTime() : 0;
        const expires = validated.expires?.getTime() ?? Infinity;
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
        input.profileName = validated.profile.name;
        input.profileRevision = validated.profile.revision;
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
        const { assignment, profile } = await bulkRevocation(tx, authority, id);
        if (assignment.accountId !== input.accountId) {
          fail("unavailable");
          continue;
        }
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
