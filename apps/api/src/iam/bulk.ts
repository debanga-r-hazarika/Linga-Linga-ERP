import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  NotFoundException,
} from "@nestjs/common";
import { randomUUID } from "node:crypto";
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import {
  accessProfile,
  accessAssignment,
  assistantRelationship,
  defaultAccess,
  iamBatch,
  iamBatchRow,
  iamBulkPreset,
  identityAffiliation,
  iamHistory,
  identity,
  universityIdRule,
  organizationalUnit,
  type createDatabase,
  type DatabaseTransaction,
} from "@great/database";
import type {
  BulkAccessImpact,
  BulkBatch,
  BulkCapabilities,
  BulkOperation,
  BulkPage,
  BulkPreset,
  BulkRow,
  BulkRowStatus,
  BulkSelection,
  BulkSettings,
  BulkStatus,
} from "@great/shared";
import { bulkInputColumns, identityProfileFields } from "@great/shared";
import {
  profilePermissions,
  visibleIdentityProfile,
} from "./identity-profile.js";
import {
  attributeDefinitions,
  attributeRevision,
  readableAttributes,
  visibleAttributeValues,
} from "./identity-attributes.js";
import type { FastifyRequest } from "fastify";
import { AccessAssignmentsService } from "./access-assignments.js";
import {
  AuthorizationService,
  canManageAccount,
  type BulkMutation,
} from "./authority.js";
import {
  inspectAccountAccess,
  parseScope,
  type EffectiveAccess,
} from "./access.js";
import { scopeParts } from "./profile-impact.js";
import {
  asObject,
  bulkOperations,
  bulkSettings,
  credentialOperation,
  rowMessages,
  scopeValue,
  selectionValue,
  uuidPattern,
  type BulkInput,
  type RowCode,
} from "./bulk-input.js";
import {
  assignmentState,
  bulkRevocation,
  containsProtectedChanges,
  selectedTargets,
  selectionIds,
  validateRows,
  type ValidationWarning,
  type ValidatedRow,
} from "./bulk-validation.js";
import {
  readWorkbook,
  readMappedWorkbook,
  inspectWorkbookColumns,
  readGrid,
  maxBulkRows,
  template,
  writeWorkbook,
  writeWorkbookReport,
  type WorkbookRow,
} from "./bulk-workbook.js";
import { UserManagementService } from "./user-management.js";

type Database = ReturnType<typeof createDatabase>["db"];
type StoredBatch = typeof iamBatch.$inferSelect;
type StoredRow = typeof iamBatchRow.$inferSelect;
type Counts = Record<BulkRowStatus, number>;
const reviewMs = 15 * 60_000;
const leaseMs = 60_000;
const emptyCounts = (): Counts => ({
  ready: 0,
  invalid: 0,
  skipped: 0,
  succeeded: 0,
  failed: 0,
});
const unavailable = () => new NotFoundException("Batch not found.");
class StaleBatch extends ConflictException {
  constructor() {
    super(
      "The reviewed data changed. Review current records before processing.",
    );
  }
}
const stale = () => new StaleBatch();
const safeCredentialError = () =>
  new ConflictException(
    "The temporary password input expired. Upload the workbook again to review and process these records.",
  );
const rowInput = (row: StoredRow) => row.input as BulkInput | null;
const configuration = (row: StoredBatch) =>
  row.settings as BulkSettings & { combinedCredentials?: boolean };
const usesCredentials = (batch: StoredBatch) =>
  credentialOperation(batch.operation as BulkOperation) ||
  Boolean(configuration(batch).combinedCredentials);
const positive = (value: string | undefined) =>
  Math.min(10_000, Math.max(1, Math.trunc(Number(value)) || 1));

function allowed(actor: EffectiveAccess, operation: BulkOperation) {
  return bulkOperations[operation].every((entitlement) =>
    actor.has(entitlement),
  );
}

function selectionSnapshot(
  selection: BulkSelection | undefined,
  ids: string[],
) {
  return selection ? { selection, ids } : undefined;
}

function safeSource(value: unknown) {
  return typeof value === "string" &&
    /^[\p{L}\p{N} ._()-]{1,96}\.xlsx$/iu.test(value)
    ? value
    : "Excel workbook";
}

function statusOf(batch: StoredBatch): BulkStatus {
  return batch.status === "processing" &&
    (!batch.leaseUntil || batch.leaseUntil <= new Date())
    ? "interrupted"
    : (batch.status as BulkStatus);
}

class CredentialInputs {
  private readonly entries = new Map<
    string,
    {
      values: Map<number, string>;
      generated: Set<number>;
      timer: NodeJS.Timeout;
    }
  >();

  save(id: string, rows: ValidatedRow[]) {
    if (this.entries.size >= 4)
      throw new HttpException(
        "Several credential reviews are open. Try again shortly.",
        429,
      );
    const values = new Map(
      rows
        .filter((row) => row.status === "ready" && row.password)
        .map((row) => [row.number, row.password!]),
    );
    const timer = setTimeout(() => this.remove(id), reviewMs);
    timer.unref();
    const generated = new Set(
      rows
        .filter((row) => row.status === "ready" && row.generatedCredential)
        .map(({ number }) => number),
    );
    this.entries.set(id, { values, generated, timer });
  }

  has(id: string) {
    return this.entries.has(id);
  }

  hasGenerated(id: string) {
    return Boolean(this.entries.get(id)?.generated.size);
  }

  take(id: string) {
    const entry = this.entries.get(id);
    this.remove(id);
    return entry;
  }

  remove(id: string) {
    const entry = this.entries.get(id);
    if (entry) clearTimeout(entry.timer);
    this.entries.delete(id);
  }
}

export class BulkService {
  private readonly credentials = new CredentialInputs();
  private readonly deliveries = new Map<
    string,
    { values: [string, string][]; expiry: NodeJS.Timeout }
  >();
  private active = false;
  private validating = 0;

  constructor(
    private readonly db: Database,
    private readonly auth: AuthorizationService,
    private readonly users: UserManagementService,
    private readonly assignments: AccessAssignmentsService,
  ) {}

  private async operator(
    request: FastifyRequest,
    operation: BulkOperation,
    write: boolean,
  ) {
    const [entitlement, individual] = bulkOperations[operation];
    const actor = write
      ? await this.auth.authorizeWrite(request, entitlement)
      : await this.auth.authorize(request, entitlement);
    if (!actor.has(individual)) throw new ForbiddenException("Access denied");
    return actor;
  }

  async capabilities(request: FastifyRequest): Promise<BulkCapabilities> {
    const actor = await this.auth.authenticatedAccess(request);
    return {
      operations: (Object.keys(bulkOperations) as BulkOperation[]).filter(
        (operation) => allowed(actor, operation),
      ),
      institutionMonitoring: actor.has("iam.bulk.monitor"),
      exportDirectory:
        actor.has("iam.directory.view") && actor.has("iam.export.run"),
    };
  }

  async dashboardSummary(request: FastifyRequest, scope?: string) {
    const actor = await this.auth.authenticatedAccess(request);
    if (
      !Object.values(bulkOperations).some(
        ([entitlement, individual]) =>
          actor.has(entitlement) && actor.has(individual),
      ) &&
      !actor.has("iam.bulk.monitor")
    )
      throw new ForbiddenException("Access denied");
    const monitor = scope === "institution" && actor.has("iam.bulk.monitor");
    if (scope === "institution" && !actor.has("iam.bulk.monitor"))
      throw new ForbiddenException("Access denied");
    const { rows } = await this.db.execute<{
      status: string;
      operation: string;
      total: number;
      succeeded: number;
      failed: number;
      skipped: number;
      createdAt: Date;
      completedAt: Date | null;
    }>(sql`
      select
        case when b.status = 'processing' and b.lease_until <= statement_timestamp()
          then 'interrupted' else b.status end as status,
        b.operation,
        (select count(*)::int from ${iamBatchRow} r where r.batch_id = b.id) as total,
        (select count(*)::int from ${iamBatchRow} r where r.batch_id = b.id and r.status = 'succeeded') as succeeded,
        (select count(*)::int from ${iamBatchRow} r where r.batch_id = b.id and r.status = 'failed') as failed,
        (select count(*)::int from ${iamBatchRow} r where r.batch_id = b.id and r.status = 'skipped') as skipped,
        b.created_at as "createdAt", b.completed_at as "completedAt"
      from ${iamBatch} b
      where ${monitor ? sql`true` : sql`b.actor_id = ${actor.accountId}`}
      order by b.created_at desc
      limit 250
    `);
    const byStatus: Record<string, number> = {
      ready: 0,
      processing: 0,
      completed: 0,
      completed_with_errors: 0,
      interrupted: 0,
      canceled: 0,
    };
    const byOperation = new Map<string, number>();
    let totalRows = 0;
    let succeededRows = 0;
    let failedRows = 0;
    let totalDurationMs = 0;
    let completedCount = 0;
    for (const row of rows) {
      byStatus[row.status] = (byStatus[row.status] ?? 0) + 1;
      byOperation.set(row.operation, (byOperation.get(row.operation) ?? 0) + 1);
      totalRows += row.total;
      succeededRows += row.succeeded;
      failedRows += row.failed;
      if (row.completedAt) {
        totalDurationMs += Math.max(
          1,
          new Date(row.completedAt).getTime() -
            new Date(row.createdAt).getTime(),
        );
        completedCount++;
      }
    }
    return {
      batchesTotal: rows.length,
      byStatus,
      byOperation: [...byOperation.entries()].map(([operation, count]) => ({
        operation,
        count,
      })),
      rows: {
        total: totalRows,
        succeeded: succeededRows,
        failed: failedRows,
      },
      avgDurationMs: completedCount
        ? Math.round(totalDurationMs / completedCount)
        : 0,
    };
  }

  async presets(request: FastifyRequest): Promise<BulkPreset[]> {
    const actor = await this.auth.authenticatedAccess(request);
    if (
      !(Object.keys(bulkOperations) as BulkOperation[]).some((operation) =>
        allowed(actor, operation),
      )
    )
      throw new ForbiddenException("Access denied");
    return (
      await this.db
        .select()
        .from(iamBulkPreset)
        .where(eq(iamBulkPreset.ownerId, actor.accountId))
        .orderBy(desc(iamBulkPreset.updatedAt))
        .limit(50)
    ).flatMap((row) => {
      const settings = row.settings as BulkSettings;
      return allowed(actor, settings.operation)
        ? [{ id: row.id, name: row.name, settings }]
        : [];
    });
  }

  async savePreset(
    request: FastifyRequest,
    payload: unknown,
  ): Promise<BulkPreset> {
    const body = asObject(payload);
    if (
      typeof body.name !== "string" ||
      !body.name.trim() ||
      body.name.length > 80 ||
      /\p{Cc}/u.test(body.name)
    )
      throw new BadRequestException(
        "Enter a configuration name up to 80 characters.",
      );
    const name = body.name.trim();
    const settings = bulkSettings(body.settings);
    if (settings.startsAt || settings.expiresAt)
      throw new BadRequestException(
        "Set operation dates when you reuse the configuration.",
      );
    const actor = await this.operator(request, settings.operation, true);
    if (
      settings.category &&
      !bulkOperations[settings.operation].every((entitlement) =>
        actor.iamCategories(entitlement).includes(settings.category!),
      )
    )
      throw new ForbiddenException("Access denied");
    if (settings.operation === "create" && settings.profileId) {
      const scope = scopeValue(settings.scope ?? "");
      if (!scope)
        throw new BadRequestException(
          "Choose a valid onboarding access scope.",
        );
      await this.auth.review(request, "iam.bulk.onboard", (authority) =>
        authority.assertProvisioningAssignment(
          settings.category!,
          settings.profileId!,
          scope,
        ),
      );
    }
    const [record] = await this.db
      .insert(iamBulkPreset)
      .values({ ownerId: actor.accountId, name, settings })
      .onConflictDoUpdate({
        target: [iamBulkPreset.ownerId, iamBulkPreset.name],
        set: { settings, updatedAt: new Date() },
      })
      .returning({ id: iamBulkPreset.id });
    return { id: record!.id, name, settings };
  }

  async deletePreset(request: FastifyRequest, id: string) {
    if (!uuidPattern.test(id)) throw unavailable();
    const actor = await this.auth.authenticatedAccess(request);
    const [record] = await this.db
      .select({ settings: iamBulkPreset.settings })
      .from(iamBulkPreset)
      .where(
        and(
          eq(iamBulkPreset.id, id),
          eq(iamBulkPreset.ownerId, actor.accountId),
        ),
      );
    if (!record) throw unavailable();
    await this.operator(
      request,
      (record.settings as BulkSettings).operation,
      true,
    );
    await this.db
      .delete(iamBulkPreset)
      .where(
        and(
          eq(iamBulkPreset.id, id),
          eq(iamBulkPreset.ownerId, actor.accountId),
        ),
      );
  }

  async downloadTemplate(
    request: FastifyRequest,
    settings: BulkSettings,
    requestedFields?: string,
    includeReset = false,
    includeOverrides = false,
  ) {
    const actor = await this.operator(request, settings.operation, false);
    if (
      settings.category &&
      !bulkOperations[settings.operation].every((permission) =>
        actor.iamCategories(permission).includes(settings.category!),
      )
    )
      throw new ForbiddenException("Access denied");
    const definitions =
      settings.category &&
      (settings.operation === "create" || settings.operation === "update")
        ? readableAttributes(
            await attributeDefinitions(this.db),
            actor,
            settings.category,
          )
            .filter(
              (item) => item.importable && !item.archived && !item.sensitive,
            )
            .slice(0, 20)
        : [];
    const fields: { key: string; label: string; input: string }[] = [];
    if (requestedFields) {
      if (
        !settings.category ||
        !["create", "update"].includes(settings.operation) ||
        !actor.iamCategories("iam.identity.view").includes(settings.category)
      )
        throw new ForbiddenException("Access denied");
      const eligible = Object.values(
        identityProfileFields(settings.category),
      ).flatMap((section) =>
        Object.entries(section).flatMap(([key, [label, input, sensitive]]) =>
          sensitive ? [] : [{ key, label, input }],
        ),
      );
      const keys = new Set(requestedFields.split(","));
      if (
        keys.size > 12 ||
        [...keys].some((key) => !eligible.some((field) => field.key === key))
      )
        throw new BadRequestException(
          "Choose supported identity template fields.",
        );
      fields.push(...eligible.filter(({ key }) => keys.has(key)));
    }
    const [rule] =
      settings.operation === "create" && settings.category
        ? await this.db
            .select({ unitType: universityIdRule.organizationType })
            .from(universityIdRule)
            .where(eq(universityIdRule.category, settings.category))
        : [];
    const orgScope = actor.iamCategories("iam.organization.view");
    const affiliations =
      rule?.unitType && orgScope.length
        ? await this.db
            .select({
              code: organizationalUnit.code,
              name: organizationalUnit.name,
            })
            .from(organizationalUnit)
            .where(
              and(
                eq(organizationalUnit.unitType, rule.unitType),
                sql`${organizationalUnit.archivedAt} is null and ${settings.category}::identity_category = any(${organizationalUnit.applicableCategories})
        and ${organizationalUnit.applicableCategories} <@ ARRAY[${sql.join(
          orgScope.map((category) => sql`${category}`),
          sql`,`,
        )}]::identity_category[]`,
              ),
            )
            .orderBy(organizationalUnit.name)
            .limit(50)
        : [];
    if (
      includeReset &&
      (settings.operation !== "update" ||
        !actor.iamCategories("iam.account.reset-password").length ||
        (settings.category &&
          !actor
            .iamCategories("iam.account.reset-password")
            .includes(settings.category)))
    )
      throw new ForbiddenException("Access denied");
    return template(
      settings.operation,
      settings.category,
      [],
      definitions.slice(
        0,
        26 -
          bulkInputColumns[settings.operation].length -
          fields.length -
          Number(includeReset) -
          (includeOverrides ? 4 : 0),
      ),
      fields,
      affiliations,
      includeReset,
      includeOverrides && settings.operation === "update",
    );
  }

  async selectedResetTemplate(request: FastifyRequest, payload: unknown) {
    const selection = selectionValue(asObject(payload).selection);
    if (selection.mode === "all")
      throw new BadRequestException(
        "Choose users in the directory before downloading a reset template.",
      );
    await this.operator(request, "reset", true);
    return this.auth.review(
      request,
      "iam.bulk.manage",
      async ({ actor }, tx) => {
        if (!actor.has("iam.account.reset-password"))
          throw new ForbiddenException("Access denied");
        const targets = await selectedTargets(
          tx,
          actor,
          selection,
          this.auth.isDevelopment,
          "iam.account.reset-password",
        );
        const categories = actor.iamCategories("iam.bulk.manage");
        const rows = targets.filter(
          (target) =>
            categories.includes(target.category) &&
            canManageAccount(actor, "iam.account.reset-password", target),
        );
        if (!rows.length)
          throw new BadRequestException(
            "The selection does not contain accounts you can reset.",
          );
        return template(
          "reset",
          undefined,
          rows.map((target) => [target.reference, ""]),
        );
      },
    );
  }

  async inspectWorkbook(request: FastifyRequest, payload: unknown) {
    const body = asObject(payload);
    const settings = bulkSettings(body);
    await this.operator(request, settings.operation, true);
    if (typeof body.workbook !== "string")
      throw new BadRequestException("Choose an Excel workbook.");
    if (this.validating >= 2)
      throw new HttpException(
        "Other workbooks are being reviewed. Try again shortly.",
        429,
      );
    this.validating++;
    try {
      return await inspectWorkbookColumns(body.workbook);
    } finally {
      this.validating--;
    }
  }

  async correct(request: FastifyRequest, id: string, payload: unknown) {
    const { batch } = await this.find(request, id, true);
    if (batch.status === "processing")
      throw new ConflictException("Wait for the current batch to stop.");
    const counts = await this.counts(id);
    if (
      !counts.invalid &&
      !counts.failed &&
      batch.status !== "interrupted" &&
      batch.status !== "canceled"
    )
      throw new ConflictException("This batch has no records to correct.");
    const body = asObject(payload);
    return this.preview(
      request,
      {
        ...configuration(batch),
        grid: body.grid,
        workbook: body.workbook,
        filename: body.filename,
        generateCredentials: body.generateCredentials === true,
      },
      id,
    );
  }

  async preview(
    request: FastifyRequest,
    payload: unknown,
    correctionOf?: string,
  ) {
    const body = asObject(payload);
    const settings = bulkSettings(body);
    const actor = await this.operator(request, settings.operation, true);
    const selection =
      body.selection === undefined ? undefined : selectionValue(body.selection);
    if (
      selection &&
      (settings.operation === "create" || selection.mode === "all")
    )
      throw new BadRequestException(
        "Choose a supported action for the selected accounts.",
      );
    if (this.validating >= 2)
      throw new HttpException(
        "Other workbooks are being reviewed. Try again shortly.",
        429,
      );
    this.validating++;
    try {
      if (body.grid !== undefined && body.workbook !== undefined)
        throw new BadRequestException("Choose one input source.");
      const grid =
        body.grid === undefined
          ? undefined
          : readGrid(body.grid, settings.operation);
      const generateCredentials = body.generateCredentials === true;
      const file =
        grid ??
        (typeof body.workbook === "string"
          ? body.columnMapping === undefined
            ? await readWorkbook(
                body.workbook,
                settings.operation,
                settings.category,
              )
            : await readMappedWorkbook(
                body.workbook,
                settings.operation,
                body.columnMapping,
              )
          : undefined);
      if (
        !file &&
        settings.operation === "update" &&
        !settings.affiliationUnitId &&
        !settings.profileId &&
        !settings.removeProfileId
      )
        throw new BadRequestException(
          "Choose an affiliation or access profile, or upload the records to update.",
        );
      if (
        !file &&
        (!selection ||
          (credentialOperation(settings.operation) && !generateCredentials))
      )
        throw new BadRequestException("Upload the completed Excel template.");
      const [permission, individual] = bulkOperations[settings.operation];
      const reviewed = await this.auth.review(
        request,
        permission,
        async (authority, tx) => {
          if (!authority.actor.has(individual))
            throw new ForbiddenException("Access denied");
          const targets =
            settings.operation === "create"
              ? []
              : await selectedTargets(
                  tx,
                  authority.actor,
                  selection,
                  this.auth.isDevelopment,
                  undefined,
                  !selection && file
                    ? file.map(({ cells }) => cells[0]?.trim() ?? "")
                    : undefined,
                );
          const records: WorkbookRow[] =
            file ??
            targets.map((target, index) => ({
              number: index + 1,
              cells: [target.reference],
            }));
          if (!records.length)
            throw new BadRequestException(
              "Select at least one authorized account.",
            );
          const validation = await validateRows(
            tx,
            authority,
            this.assignments,
            settings,
            records,
            targets,
            Boolean(selection),
            generateCredentials,
          );
          return { ...validation, ids: selectionIds(targets) };
        },
      );
      return await this.store(
        actor.accountId,
        settings,
        grid
          ? "Editable grid"
          : file
            ? safeSource(body.filename)
            : "User Management selection",
        reviewed.rows,
        selectionSnapshot(selection, reviewed.ids),
        correctionOf,
        reviewed.warnings,
      );
    } finally {
      this.validating--;
    }
  }

  private async store(
    actorId: string,
    settings: BulkSettings,
    source: string,
    rows: ValidatedRow[],
    selection?: ReturnType<typeof selectionSnapshot>,
    retryOf?: string,
    warnings: ValidationWarning[] = [],
  ) {
    const id = randomUUID();
    const requiresCredentials = rows.some(
      (row) => row.status === "ready" && row.password !== undefined,
    );
    const combinedCredentials =
      settings.operation === "update" && requiresCredentials;
    if (requiresCredentials) this.credentials.save(id, rows);
    try {
      const batch = await this.db.transaction(async (tx) => {
        const [stored] = await tx
          .insert(iamBatch)
          .values({
            id,
            actorId,
            operation: settings.operation,
            settings: {
              ...settings,
              warnings,
              ...(combinedCredentials ? { combinedCredentials: true } : {}),
            },
            selection,
            source,
            retryOf,
            expiresAt: new Date(Date.now() + reviewMs),
            protectedChange: containsProtectedChanges(rows),
          })
          .returning();
        for (let start = 0; start < rows.length; start += 500)
          await tx.insert(iamBatchRow).values(
            rows.slice(start, start + 500).map((row) => ({
              batchId: id,
              number: row.number,
              input: row.input,
              targetAccountId: row.input?.accountId,
              status: row.status,
              code: row.code,
            })),
          );
        await this.history(tx, stored!, retryOf ? "retried" : "reviewed", {
          count: rows.length,
          retryOf,
        });
        return stored!;
      });
      return this.summary(batch, await this.counts(id));
    } catch (error) {
      this.credentials.remove(id);
      throw error;
    }
  }

  private async history(
    tx: DatabaseTransaction,
    batch: StoredBatch,
    event: string,
    context: object = {},
  ) {
    await tx.insert(iamHistory).values({
      actorId: batch.actorId,
      operation: "iam.bulk." + event,
      outcome: event,
      correlationId: batch.id,
      context: JSON.stringify({
        operation: batch.operation,
        category: configuration(batch).category,
        ...context,
      }),
    });
  }

  private async counts(
    id: string,
    db: Database | DatabaseTransaction = this.db,
  ): Promise<Counts> {
    const rows = await db
      .select({ status: iamBatchRow.status, count: sql<number>`count(*)::int` })
      .from(iamBatchRow)
      .where(eq(iamBatchRow.batchId, id))
      .groupBy(iamBatchRow.status);
    const counts = emptyCounts();
    for (const row of rows) counts[row.status as BulkRowStatus] = row.count;
    return counts;
  }

  private async find(request: FastifyRequest, id: string, write = false) {
    if (!uuidPattern.test(id)) throw unavailable();
    const actor = await this.auth.authenticatedAccess(request);
    const [batch] = await this.db
      .select()
      .from(iamBatch)
      .where(
        and(
          eq(iamBatch.id, id),
          write || !actor.has("iam.bulk.monitor")
            ? eq(iamBatch.actorId, actor.accountId)
            : undefined,
        ),
      );
    if (!batch) throw unavailable();
    const observer = batch.actorId !== actor.accountId;
    if (observer) {
      const monitored = actor.iamCategories("iam.bulk.monitor");
      const category = configuration(batch).category;
      if (category && !monitored.includes(category)) throw unavailable();
      const [outside] = await this.db
        .select({ id: identity.userId })
        .from(iamBatchRow)
        .innerJoin(identity, eq(identity.userId, iamBatchRow.targetAccountId))
        .where(
          and(
            eq(iamBatchRow.batchId, id),
            sql`not (${actor.whereIamAccounts("iam.bulk.monitor", sql`${identity.category}`)})`,
          ),
        )
        .limit(1);
      if (outside) throw unavailable();
    }
    const operation = batch.operation as BulkOperation;
    await this.operator(request, operation, write);
    if (batch.protectedChange && !actor.superuser) throw unavailable();
    const settings = configuration(batch);
    if (operation === "create" && settings.profileId) {
      const scope = scopeValue(settings.scope ?? "");
      try {
        if (!scope || !settings.category) throw unavailable();
        await this.auth.review(request, "iam.bulk.onboard", (authority) =>
          authority.assertProvisioningAssignment(
            settings.category!,
            settings.profileId!,
            scope,
          ),
        );
      } catch {
        throw unavailable();
      }
    }
    if (settings.affiliationUnitId) {
      const visible = actor.iamCategories("iam.organization.view");
      const [unit] = await this.db
        .select({ categories: organizationalUnit.applicableCategories })
        .from(organizationalUnit)
        .where(eq(organizationalUnit.id, settings.affiliationUnitId));
      if (
        !unit ||
        !unit.categories.every((category) => visible.includes(category))
      )
        throw unavailable();
    }
    const scopes = bulkOperations[operation];
    if (
      settings.category &&
      !scopes.every((permission) =>
        actor.iamCategories(permission).includes(settings.category!),
      )
    )
      throw unavailable();
    if (operation === "create") {
      const [hidden] = await this.db
        .select({ number: iamBatchRow.number })
        .from(iamBatchRow)
        .innerJoin(
          organizationalUnit,
          sql`${organizationalUnit.id}::text = ${iamBatchRow.input}->>'organizationId'`,
        )
        .where(
          and(
            eq(iamBatchRow.batchId, id),
            sql`not (${organizationalUnit.applicableCategories} <@
          ARRAY[${sql.join(
            actor
              .iamCategories("iam.organization.view")
              .map((category) => sql`${category}`),
            sql`,`,
          )}]::identity_category[])`,
          ),
        )
        .limit(1);
      if (hidden) throw unavailable();
    }
    if (operation !== "create") {
      const [outside] = await this.db
        .select({ accountId: identity.userId })
        .from(iamBatchRow)
        .innerJoin(identity, eq(identity.userId, iamBatchRow.targetAccountId))
        .where(
          and(
            eq(iamBatchRow.batchId, id),
            sql`not (${actor.whereIamAccounts("iam.directory.view", sql`${identity.category}`)}
            and ${actor.whereIamAccounts(scopes[0], sql`${identity.category}`)}
            and ${actor.whereIamAccounts(scopes[1], sql`${identity.category}`)}
            and (${iamBatchRow.input}->>'affiliationUnitId' is null or (
              ${actor.whereIamAccounts("iam.affiliation.manage", sql`${identity.category}`)} and exists (
                select 1 from ${organizationalUnit} unit where unit.id::text = ${iamBatchRow.input}->>'affiliationUnitId'
                  and unit.applicable_categories <@ ARRAY[${sql.join(
                    actor
                      .iamCategories("iam.organization.view")
                      .map((category) => sql`${category}`),
                    sql`,`,
                  )}]::identity_category[]
              )
            ))
            and (${iamBatchRow.input}->>'assignmentId' is null or ${operation === "update" ? actor.whereIamAccounts("iam.assignment.revoke", sql`${identity.category}`) : sql`true`})
            and (${iamBatchRow.input}->>'resetPassword' is distinct from 'true' or ${actor.whereIamAccounts("iam.account.reset-password", sql`${identity.category}`)})
            and (${iamBatchRow.input}->>'profileId' is null or ${operation === "update" ? actor.whereIamAccounts("iam.assignment.grant", sql`${identity.category}`) : sql`true`}))`,
          ),
        )
        .limit(1);
      if (outside) throw unavailable();
    }
    if (batch.status === "processing" && statusOf(batch) === "interrupted") {
      const recovered = await this.db.transaction(async (tx) => {
        const [interrupted] = await tx
          .update(iamBatch)
          .set({
            status: "interrupted",
            lease: null,
            leaseUntil: null,
            completedAt: new Date(),
          })
          .where(
            and(
              eq(iamBatch.id, id),
              eq(iamBatch.status, "processing"),
              sql`${iamBatch.leaseUntil} <= now()`,
            ),
          )
          .returning();
        if (interrupted)
          await this.history(tx, interrupted, "interrupted", {
            reason: "lease_expired",
          });
        return interrupted;
      });
      if (recovered) return { batch: recovered, actor };
    }
    return { batch, actor };
  }

  private summary(
    batch: StoredBatch,
    counts: Counts,
    initiator?: string,
    hasRetry = false,
    canControl = true,
  ): BulkBatch {
    const status = statusOf(batch);
    return {
      id: batch.id,
      operation: batch.operation as BulkOperation,
      category: configuration(batch).category,
      status,
      source: batch.source,
      initiator: initiator ?? "",
      createdAt: batch.createdAt.toISOString(),
      completedAt: batch.completedAt?.toISOString(),
      expiresAt: batch.expiresAt.toISOString(),
      total: Object.values(counts).reduce((sum, value) => sum + value, 0),
      ...counts,
      protectedChange: batch.protectedChange,
      usesCredentials: usesCredentials(batch),
      credentialInputRequired:
        usesCredentials(batch) && !this.credentials.has(batch.id),
      retryOf: batch.retryOf ?? undefined,
      canControl,
      generatedCredentialsAvailable:
        canControl && this.deliveries.has(batch.id),
      canDelete:
        canControl &&
        (status === "ready" || status === "interrupted") &&
        counts.succeeded === 0 &&
        !hasRetry,
      warnings:
        (
          configuration(batch) as BulkSettings & {
            warnings?: ValidationWarning[];
          }
        ).warnings ?? [],
    };
  }

  async details(request: FastifyRequest, id: string) {
    const { batch, actor } = await this.find(request, id);
    const [initiator] = await this.db
      .select({ name: identity.displayName })
      .from(identity)
      .where(
        and(
          eq(identity.userId, batch.actorId),
          sql`(${identity.userId} = ${actor.accountId} or ${actor.whereIamAccounts("iam.directory.view", sql`${identity.category}`)})`,
        ),
      );
    const [counts, retries] = await Promise.all([
      this.counts(id),
      this.db
        .select({ id: iamBatch.id })
        .from(iamBatch)
        .where(eq(iamBatch.retryOf, id))
        .limit(1),
    ]);
    return this.summary(
      batch,
      counts,
      initiator?.name,
      Boolean(retries.length),
      batch.actorId === actor.accountId,
    );
  }

  async deleteIncomplete(request: FastifyRequest, id: string) {
    const { batch } = await this.find(request, id, true);
    await this.db.transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(16273504)`);
      const actor = await this.operator(
        request,
        batch.operation as BulkOperation,
        true,
      );
      const [current] = await tx
        .select()
        .from(iamBatch)
        .where(and(eq(iamBatch.id, id), eq(iamBatch.actorId, actor.accountId)))
        .for("update");
      if (!current) throw unavailable();
      const status = statusOf(current);
      if (status !== "ready" && status !== "interrupted")
        throw new ConflictException(
          "Only batches that have not completed can be deleted.",
        );
      const counts = await this.counts(id, tx);
      const [retry] = await tx
        .select({ id: iamBatch.id })
        .from(iamBatch)
        .where(eq(iamBatch.retryOf, id))
        .limit(1);
      if (counts.succeeded || retry)
        throw new ConflictException(
          "Keep this batch because it has successful records or a linked retry.",
        );
      await this.history(tx, current, "deleted", {
        previousStatus: status,
        count: Object.values(counts).reduce((sum, value) => sum + value, 0),
      });
      await tx.delete(iamBatchRow).where(eq(iamBatchRow.batchId, id));
      await tx.delete(iamBatch).where(eq(iamBatch.id, id));
    });
    this.credentials.remove(id);
    return { id, deleted: true as const };
  }

  async list(
    request: FastifyRequest,
    query: {
      page?: string;
      search?: string;
      status?: string;
      operation?: string;
      scope?: string;
      category?: string;
      since?: string;
      completedSince?: string;
      operator?: string;
      attention?: string;
    },
  ): Promise<BulkPage<BulkBatch>> {
    const actor = await this.auth.authenticatedAccess(request);
    const operations = (Object.keys(bulkOperations) as BulkOperation[]).filter(
      (operation) => allowed(actor, operation),
    );
    if (!operations.length) throw new ForbiddenException("Access denied");
    const search = (query.search ?? "").trim().slice(0, 96);
    const operation = query.operation;
    const monitoring = query.scope === "institution";
    if (monitoring && !actor.has("iam.bulk.monitor"))
      throw new ForbiddenException("Access denied");
    const since = query.since ? new Date(query.since) : undefined;
    if (since && !Number.isFinite(since.valueOf()))
      throw new BadRequestException("Enter a valid date.");
    const completedSince = query.completedSince
      ? new Date(query.completedSince)
      : undefined;
    if (completedSince && !Number.isFinite(completedSince.valueOf()))
      throw new BadRequestException("Enter a valid completion date.");
    const operatorSearch = query.operator?.trim().slice(0, 96);
    const page = positive(query.page);
    const where = and(
      monitoring
        ? sql`(${iamBatch.actorId} = ${actor.accountId} or (
        (${iamBatch.settings}->>'category' is null or ${iamBatch.settings}->>'category' = any(ARRAY[${sql.join(
          actor
            .iamCategories("iam.bulk.monitor")
            .map((category) => sql`${category}`),
          sql`,`,
        )}]::text[]))
        and not exists (select 1 from ${iamBatchRow} join ${identity} on ${identity.userId} = ${iamBatchRow.targetAccountId}
          where ${iamBatchRow.batchId} = ${iamBatch.id} and not (${actor.whereIamAccounts("iam.bulk.monitor", sql`${identity.category}`)}))
      ))`
        : eq(iamBatch.actorId, actor.accountId),
      query.category
        ? sql`${iamBatch.settings}->>'category' = ${query.category}`
        : undefined,
      since
        ? sql`${iamBatch.createdAt} >= ${since.toISOString()}::timestamptz`
        : undefined,
      completedSince
        ? sql`${iamBatch.completedAt} >= ${completedSince.toISOString()}::timestamptz`
        : undefined,
      operatorSearch
        ? sql`exists(select 1 from ${identity} operator_account
        where operator_account.user_id = ${iamBatch.actorId}
          and (operator_account.user_id = ${actor.accountId} or ${actor.whereIamAccounts("iam.directory.view", sql`operator_account.category`)})
          and strpos(lower(operator_account.display_name),lower(${operatorSearch})) > 0)`
        : undefined,
      query.attention === "true"
        ? sql`exists (select 1 from ${iamBatchRow} where ${iamBatchRow.batchId} = ${iamBatch.id}
        and ${iamBatchRow.status} in ('invalid','failed'))`
        : undefined,
      inArray(iamBatch.operation, operations),
      actor.superuser ? undefined : eq(iamBatch.protectedChange, false),
      operation ? eq(iamBatch.operation, operation) : undefined,
      sql`(${iamBatch.operation} <> 'create' or ${iamBatch.settings}->>'profileId' is null or (
        ${iamBatch.settings}->>'category' = any(ARRAY[${sql.join(
          actor
            .iamCategories("iam.assignment.grant")
            .map((category) => sql`${category}`),
          sql`,`,
        )}]::text[])
        and ${iamBatch.settings}->>'category' = any(ARRAY[${sql.join(
          actor
            .iamCategories("iam.directory.view")
            .map((category) => sql`${category}`),
          sql`,`,
        )}]::text[])
      ))`,
      query.status === "interrupted"
        ? sql`(${iamBatch.status} = 'interrupted' or (${iamBatch.status} = 'processing' and ${iamBatch.leaseUntil} <= now()))`
        : query.status === "processing"
          ? sql`${iamBatch.status} = 'processing' and ${iamBatch.leaseUntil} > now()`
          : query.status
            ? eq(iamBatch.status, query.status)
            : undefined,
      search
        ? sql`strpos(lower(${iamBatch.source}), lower(${search})) > 0 or strpos(${iamBatch.id}::text, ${search}) > 0`
        : undefined,
      ...operations.map((item) => {
        const scopes = bulkOperations[item];
        return sql`(${iamBatch.operation} <> ${item} or (
          (${iamBatch.settings}->>'category' is null or ${iamBatch.settings}->>'category' in (
            select unnest(array[${sql.join(
              actor
                .iamCategories(scopes[0])
                .filter((category) =>
                  actor.iamCategories(scopes[1]).includes(category),
                )
                .map((category) => sql`${category}`),
              sql`,`,
            )}]::text[])
          )) and not exists (
            select 1 from ${iamBatchRow} join ${identity} on ${identity.userId} = ${iamBatchRow.targetAccountId}
            where ${iamBatchRow.batchId} = ${iamBatch.id} and not (
              ${actor.whereIamAccounts("iam.directory.view", sql`${identity.category}`)}
              and ${actor.whereIamAccounts(scopes[0], sql`${identity.category}`)}
              and ${actor.whereIamAccounts(scopes[1], sql`${identity.category}`)}
            )
          )
        ))`;
      }),
    );
    const [batches, total] = await Promise.all([
      this.db
        .select()
        .from(iamBatch)
        .where(where)
        .orderBy(desc(iamBatch.createdAt), desc(iamBatch.id))
        .limit(20)
        .offset((page - 1) * 20),
      this.db
        .select({ count: sql<number>`count(*)::int` })
        .from(iamBatch)
        .where(where),
    ]);
    const ids = batches.map((batch) => batch.id);
    const [initiators, grouped, linkedRetries] = await Promise.all([
      this.db
        .select({ id: identity.userId, name: identity.displayName })
        .from(identity)
        .where(
          and(
            inArray(identity.userId, [
              ...new Set(batches.map((row) => row.actorId)),
            ]),
            sql`(${identity.userId} = ${actor.accountId} or ${actor.whereIamAccounts("iam.directory.view", sql`${identity.category}`)})`,
          ),
        ),
      this.db
        .select({
          id: iamBatchRow.batchId,
          status: iamBatchRow.status,
          count: sql<number>`count(*)::int`,
        })
        .from(iamBatchRow)
        .where(inArray(iamBatchRow.batchId, ids))
        .groupBy(iamBatchRow.batchId, iamBatchRow.status),
      this.db
        .selectDistinct({ id: iamBatch.retryOf })
        .from(iamBatch)
        .where(inArray(iamBatch.retryOf, ids)),
    ]);
    const retained = new Set(linkedRetries.map(({ id }) => id));
    const names = new Map(initiators.map(({ id, name }) => [id, name]));
    const counts = new Map(batches.map((batch) => [batch.id, emptyCounts()]));
    for (const row of grouped)
      counts.get(row.id)![row.status as BulkRowStatus] = row.count;
    return {
      items: batches.map((batch) =>
        this.summary(
          batch,
          counts.get(batch.id)!,
          names.get(batch.actorId),
          retained.has(batch.id),
          batch.actorId === actor.accountId,
        ),
      ),
      total: total[0]!.count,
      page,
    };
  }

  private rowView(row: StoredRow): BulkRow {
    const input = rowInput(row);
    const code = (row.code ?? undefined) as RowCode | undefined;
    const result = row.resultReference ? " · " + row.resultReference : "";
    const scope = input?.scope;
    const scopeLabel =
      scope?.type === "institution"
        ? scope.targetCategories?.length
          ? "Institution (" + scope.targetCategories.join(", ") + ")"
          : "Institution"
        : scope?.type === "resource"
          ? scope.scopeType + " · " + scope.resourceId
          : scope?.type === "self"
            ? "Self"
            : undefined;
    const profileEntries =
      input?.profile && input.category
        ? (() => {
            const defs = Object.assign(
              {},
              ...Object.values(identityProfileFields(input.category)),
            ) as Record<string, [string, string, true?]>;
            return Object.entries(input.profile).map(([key, value]) => {
              const field = defs[key];
              return field && !field[2]
                ? `${field[0]}: ${value}`
                : `${field?.[0] ?? key} updated`;
            });
          })()
        : [];
    const attrSummary =
      input?.attributes && Object.keys(input.attributes).length
        ? "Attributes: " + Object.keys(input.attributes).join(", ")
        : undefined;
    return {
      number: row.number,
      reference: input?.reference,
      detail: input
        ? [
            input.previousFullName
              ? input.previousFullName + " → " + input.fullName
              : input.fullName,
            ...profileEntries,
            attrSummary,
            input.affiliationLabel
              ? "Add affiliation " + input.affiliationLabel
              : undefined,
            input.username,
            input.idPattern && !row.resultReference
              ? "University ID format " + input.idPattern
              : undefined,
            input.resetPassword
              ? "Reset password and revoke sessions"
              : undefined,
            input.profileName,
            input.removalProfileName
              ? "Remove " + input.removalProfileName
              : undefined,
            input.assignmentId,
            scopeLabel,
            input.startsAt,
            input.expiresAt,
          ]
            .filter(Boolean)
            .join(" · ") + result || undefined
        : undefined,
      status: row.status as BulkRowStatus,
      code: code ?? undefined,
      message: code ? rowMessages[code] : undefined,
    };
  }

  async rows(
    request: FastifyRequest,
    id: string,
    query: { page?: string; status?: string; code?: string },
  ): Promise<BulkPage<BulkRow>> {
    const { actor } = await this.find(request, id);
    const allowed = actor.iamCategories("iam.user-access.view");
    const page = positive(query.page);
    const where = and(
      eq(iamBatchRow.batchId, id),
      query.status ? eq(iamBatchRow.status, query.status) : undefined,
      query.code ? eq(iamBatchRow.code, query.code) : undefined,
    );
    const [rows, total] = await Promise.all([
      this.db
        .select()
        .from(iamBatchRow)
        .where(where)
        .orderBy(iamBatchRow.number)
        .limit(50)
        .offset((page - 1) * 50),
      this.db
        .select({ count: sql<number>`count(*)::int` })
        .from(iamBatchRow)
        .where(where),
    ]);
    return {
      items: rows.map((row) => {
        const input = rowInput(row);
        return {
          ...this.rowView(row),
          canInspectImpact: Boolean(
            row.status === "ready" &&
            input?.accountId &&
            input.profileId &&
            input.category &&
            allowed.includes(input.category),
          ),
        };
      }),
      total: total[0]!.count,
      page,
    };
  }

  async rowImpact(
    request: FastifyRequest,
    id: string,
    rowNumber: number,
  ): Promise<BulkAccessImpact> {
    const { batch, actor } = await this.find(request, id);
    if (
      !Number.isInteger(rowNumber) ||
      rowNumber < 1 ||
      rowNumber > maxBulkRows + 1 ||
      !actor.has("iam.user-access.view")
    )
      throw unavailable();
    return this.db.transaction(
      async (tx) => {
        const [row] = await tx
          .select()
          .from(iamBatchRow)
          .where(
            and(eq(iamBatchRow.batchId, id), eq(iamBatchRow.number, rowNumber)),
          );
        const input = row && rowInput(row);
        if (
          !input?.accountId ||
          !input.category ||
          !input.profileId ||
          !actor.iamCategories("iam.user-access.view").includes(input.category)
        )
          throw unavailable();
        const removal = batch.operation === "revoke";
        if (
          row.status !== "ready" ||
          (!removal &&
            batch.operation !== "grant" &&
            batch.operation !== "update")
        )
          throw unavailable();
        const [assignment] = input.assignmentId
          ? await tx
              .select()
              .from(accessAssignment)
              .where(eq(accessAssignment.id, input.assignmentId))
          : [];
        const scope = removal ? parseScope(assignment ?? null) : input.scope;
        if (!scope || (removal && !assignment)) throw unavailable();
        const current = await inspectAccountAccess(
          tx,
          input.accountId,
          this.auth.isDevelopment,
          this.auth.config,
        );
        if (current?.superuser) throw unavailable();
        const [profile] = await tx
          .select({
            name: accessProfile.name,
            revision: accessProfile.revision,
            policy: accessProfile.policy,
            entitlements: sql<
              string[]
            >`ARRAY(select entitlement_id from iam_profile_entitlement where profile_id = ${accessProfile.id} order by entitlement_id)`,
          })
          .from(accessProfile)
          .where(eq(accessProfile.id, input.profileId));
        if (!profile || (!actor.superuser && profile.policy === "protected"))
          throw unavailable();
        if (
          profile.revision !== input.profileRevision ||
          (assignment && assignmentState(assignment) !== input.assignmentState)
        )
          throw stale();
        const retained = (current?.grants ?? []).filter(
          (grant) => !assignment || grant.assignmentId !== assignment.id,
        );
        const protectedProfiles = actor.superuser
          ? []
          : await tx
              .select({ id: accessProfile.id })
              .from(accessProfile)
              .where(
                and(
                  eq(accessProfile.policy, "protected"),
                  inArray(accessProfile.id, [
                    ...new Set(retained.map((grant) => grant.profileId)),
                  ]),
                ),
              );
        if (protectedProfiles.length) throw unavailable();
        const visibleRetained = retained;
        const permissionsChanged: string[] = [];
        const equivalentCoverage: string[] = [];
        const unresolvedOverlap: string[] = [];
        const coverage = scopeParts(scope);
        for (const entitlement of profile.entitlements) {
          const grants = visibleRetained.filter(
            (grant) => grant.entitlementId === entitlement,
          );
          const existing = new Set(
            grants.flatMap((grant) => scopeParts(grant.scope)),
          );
          const label =
            this.auth.config.entitlements.get(entitlement)?.label ??
            entitlement;
          if (
            existing.has("institution") ||
            coverage.every((key) => existing.has(key))
          )
            equivalentCoverage.push(label);
          else if (
            scope.type === "resource" &&
            grants.some(
              ({ scope: other }) =>
                other.type !== "resource" ||
                other.scopeType !== scope.scopeType,
            )
          )
            unresolvedOverlap.push(label);
          else permissionsChanged.push(label);
        }
        const [{ count } = { count: 0 }] = assignment
          ? await tx
              .select({ count: sql<number>`count(*)::int` })
              .from(accessAssignment)
              .innerJoin(
                identity,
                eq(identity.userId, accessAssignment.accountId),
              )
              .where(
                and(
                  eq(accessAssignment.sourceAssignmentId, assignment.id),
                  sql`${accessAssignment.revokedAt} is null and (${accessAssignment.expiresAt} is null or ${accessAssignment.expiresAt} > now())`,
                  actor.whereIamAccounts(
                    "iam.user-access.view",
                    sql`${identity.category}`,
                  ),
                  this.auth.isDevelopment
                    ? undefined
                    : eq(identity.synthetic, false),
                ),
              )
          : [];
        const startsAt = assignment?.startsAt.toISOString() ?? input.startsAt;
        return {
          profile: profile.name,
          action: removal ? "remove" : "add",
          startsAt,
          expiresAt: assignment?.expiresAt?.toISOString() ?? input.expiresAt,
          planned: Boolean(startsAt && Date.parse(startsAt) > Date.now()),
          permissionsChanged,
          equivalentCoverage,
          unresolvedOverlap,
          visibleDependentGrants: count,
          currentAccessRestricted: !current,
          retainedProfiles: [
            ...new Set(visibleRetained.map(({ profileName }) => profileName)),
          ].sort(),
        };
      },
      { isolationLevel: "repeatable read", accessMode: "read only" },
    );
  }

  async batchImpact(request: FastifyRequest, id: string, pageNumber?: string) {
    const { batch, actor } = await this.find(request, id);
    const page = positive(pageNumber);
    const pageSize = 25;
    const where = and(
      eq(iamBatchRow.batchId, id),
      inArray(iamBatchRow.status, ["ready", "skipped"]),
    );
    const [rows, totalRows] = await Promise.all([
      this.db
        .select()
        .from(iamBatchRow)
        .where(where)
        .orderBy(iamBatchRow.number)
        .limit(pageSize)
        .offset((page - 1) * pageSize),
      this.db
        .select({ count: sql<number>`count(*)::int` })
        .from(iamBatchRow)
        .where(where),
    ]);
    const allowedAccess = new Set(actor.iamCategories("iam.user-access.view"));
    const items = rows.map((row) => {
      const input = rowInput(row);
      const changes: string[] = [];
      if (
        input?.previousFullName &&
        input.fullName &&
        input.previousFullName !== input.fullName
      )
        changes.push(`Name: ${input.previousFullName} -> ${input.fullName}`);
      else if (input?.fullName && batch.operation === "create")
        changes.push(`Create: ${input.fullName}`);
      if (input?.affiliationLabel)
        changes.push(`Affiliation: ${input.affiliationLabel}`);
      if (input?.profile && Object.keys(input.profile).length)
        changes.push(`Identity fields (${Object.keys(input.profile).length})`);
      if (input?.attributes && Object.keys(input.attributes).length)
        changes.push(`Custom fields (${Object.keys(input.attributes).length})`);
      if (input?.resetPassword)
        changes.push("Reset password & revoke sessions");
      if (input?.profileName) changes.push(`Grant: ${input.profileName}`);
      if (input?.removalProfileName)
        changes.push(`Revoke: ${input.removalProfileName}`);
      return {
        number: row.number,
        reference: input?.reference,
        fullName: input?.fullName ?? input?.previousFullName,
        category: input?.category,
        status: row.status,
        changes,
        canInspectAccess: Boolean(
          row.status === "ready" &&
          input?.accountId &&
          input.profileId &&
          input.category &&
          allowedAccess.has(input.category),
        ),
      };
    });
    return {
      items,
      page,
      pageSize,
      total: totalRows[0]?.count ?? 0,
    };
  }

  async toggleRowExclusion(
    request: FastifyRequest,
    id: string,
    rowNumber: number,
    excluded: boolean,
  ) {
    if (!Number.isInteger(rowNumber) || rowNumber < 1)
      throw new BadRequestException("Specify a valid record number.");
    const { batch, actor } = await this.find(request, id, true);
    const [permission] = bulkOperations[batch.operation as BulkOperation];
    await this.auth.authorizeWrite(request, permission);
    if (batch.actorId !== actor.accountId) throw unavailable();
    if (batch.status !== "ready" || batch.expiresAt <= new Date())
      throw new ConflictException(
        "Rows can only be excluded or restored while the review is still active.",
      );
    const fromStatus = excluded ? "ready" : "skipped";
    const toStatus = excluded ? "skipped" : "ready";
    const updated = await this.db
      .update(iamBatchRow)
      .set({ status: toStatus })
      .where(
        and(
          eq(iamBatchRow.batchId, id),
          eq(iamBatchRow.number, rowNumber),
          eq(iamBatchRow.status, fromStatus),
        ),
      )
      .returning({ number: iamBatchRow.number, status: iamBatchRow.status });
    if (!updated.length)
      throw new ConflictException(
        "This row cannot change state in its current status.",
      );
    return this.details(request, id);
  }

  async errorReport(request: FastifyRequest, id: string) {
    const { batch, actor } = await this.find(request, id);
    if (batch.actorId !== actor.accountId && !actor.has("iam.export.run"))
      throw unavailable();
    const rows = await this.db
      .select()
      .from(iamBatchRow)
      .where(
        and(
          eq(iamBatchRow.batchId, id),
          inArray(iamBatchRow.status, ["invalid", "failed", "skipped"]),
        ),
      )
      .orderBy(iamBatchRow.number);
    return writeWorkbook(
      "Record errors",
      ["Row", "Institutional ID", "Operation", "Code", "Correction"],
      rows.map((row) => {
        const view = this.rowView(row);
        return [
          String(view.number),
          view.reference ?? "",
          batch.operation,
          view.code ?? "",
          view.message ?? "",
        ];
      }),
    );
  }

  async exportBatch(request: FastifyRequest, id: string) {
    const actor = await this.auth.authorizeWrite(request, "iam.export.run");
    const { batch } = await this.find(request, id);
    const scope = actor.iamCategories("iam.export.run");
    const settings = configuration(batch);
    if (settings.category && !scope.includes(settings.category))
      throw unavailable();
    return this.db.transaction(
      async (tx) => {
        const records = await tx
          .select({ row: iamBatchRow, category: identity.category })
          .from(iamBatchRow)
          .leftJoin(identity, eq(identity.userId, iamBatchRow.targetAccountId))
          .where(eq(iamBatchRow.batchId, id))
          .orderBy(iamBatchRow.number);
        if (
          records.some(({ row, category }) => {
            const target =
              category ?? rowInput(row)?.category ?? settings.category;
            return target ? !scope.includes(target) : !scope.length;
          })
        )
          throw unavailable();
        const counts = emptyCounts();
        for (const { row } of records) counts[row.status as BulkRowStatus]++;
        const workbook = await writeWorkbookReport([
          {
            name: "Operation",
            headings: ["Property", "Value"],
            rows: [
              ["Batch reference", batch.id],
              ["Operation", batch.operation],
              ["Status", statusOf(batch)],
              ["Source", batch.source],
              ["Category", settings.category ?? ""],
              ["Created", batch.createdAt.toISOString()],
              ["Completed", batch.completedAt?.toISOString() ?? ""],
              ["Retry of", batch.retryOf ?? ""],
              ...Object.entries(counts).map(([label, count]) => [
                label,
                String(count),
              ]),
            ],
          },
          ...[
            { name: "Successful records", statuses: ["succeeded"] },
            { name: "Invalid and failed", statuses: ["invalid", "failed"] },
            { name: "Skipped and remaining", statuses: ["skipped", "ready"] },
          ].map(({ name, statuses }) => ({
            name,
            headings: [
              "Row",
              "Input reference",
              "Result reference",
              "Status",
              "Reason",
            ],
            rows: records
              .filter(({ row }) => statuses.includes(row.status))
              .map(({ row }) => [
                String(row.number),
                rowInput(row)?.reference ?? "",
                row.resultReference ?? "",
                row.status,
                row.code ? (rowMessages[row.code as RowCode] ?? "") : "",
              ]),
          })),
        ]);
        await tx.insert(iamHistory).values({
          actorId: actor.accountId,
          operation: "iam.export.run",
          outcome: "succeeded",
          correlationId: id,
          context: JSON.stringify({
            action: "Batch report exported",
            count: records.length,
          }),
        });
        return workbook;
      },
      { isolationLevel: "repeatable read" },
    );
  }

  async exportDirectory(request: FastifyRequest, payload: unknown) {
    const body = asObject(payload);
    const selection = selectionValue(body.selection);
    const extended = body.includeIdentityFields === true;
    const sensitive = extended && body.includeSensitiveFields === true;
    const related = extended && body.includeAffiliations === true;
    const requestedColumns = body.columns;
    if (
      requestedColumns !== undefined &&
      (!Array.isArray(requestedColumns) ||
        !requestedColumns.length ||
        requestedColumns.length > 10 ||
        requestedColumns.some((key: unknown) => typeof key !== "string"))
    )
      throw new BadRequestException("Choose supported export columns.");
    const actor = await this.auth.authorizeWrite(request, "iam.export.run");
    if (!actor.has("iam.directory.view"))
      throw new ForbiddenException("Access denied");
    return this.db.transaction(async (tx) => {
      const rows = await selectedTargets(
        tx,
        actor,
        selection,
        this.auth.isDevelopment,
        "iam.export.run",
        undefined,
        25_000,
      );
      const visibleCategories = actor.iamCategories("iam.identity.view");
      const sensitiveCategories = sensitive
        ? actor.iamCategories("iam.identity-sensitive.view")
        : [];
      if (sensitive && !sensitiveCategories.length)
        throw new ForbiddenException("Access denied");
      const categories = [...new Set(rows.map((row) => row.category))].filter(
        (category) => visibleCategories.includes(category),
      );
      const standardColumns = new Map<string, string>();
      const customColumns = new Map<string, string>();
      const definitions = extended ? await attributeDefinitions(tx) : [];
      const customByCategory = new Map(
        categories.map((category) => [
          category,
          readableAttributes(definitions, actor, category).filter(
            (item) =>
              item.exportable &&
              !item.archived &&
              (!item.sensitive || sensitive),
          ),
        ]),
      );
      if (extended) {
        for (const category of categories) {
          for (const section of Object.values(identityProfileFields(category)))
            for (const [key, [label, , restricted]] of Object.entries(section))
              if (!restricted || sensitiveCategories.includes(category))
                standardColumns.set(key, label);
          for (const def of customByCategory.get(category) ?? [])
            customColumns.set(def.key, def.label + " (" + def.key + ")");
        }
      }
      const records =
        extended && rows.length
          ? await tx
              .select({
                accountId: identity.userId,
                profile: identity.profile,
                attributes: identity.attributes,
                year: identity.originalYear,
                organization: organizationalUnit.name,
                organizationCode: organizationalUnit.code,
                organizationCategories: organizationalUnit.applicableCategories,
              })
              .from(identity)
              .leftJoin(
                organizationalUnit,
                eq(organizationalUnit.id, identity.originalOrganizationId),
              )
              .where(
                inArray(
                  identity.userId,
                  rows
                    .filter(({ category }) =>
                      visibleCategories.includes(category),
                    )
                    .map(({ accountId }) => accountId),
                ),
              )
          : [];
      const recordByAccount = new Map(
        records.map((row) => [row.accountId, row]),
      );
      const organizationScope = actor.iamCategories("iam.organization.view");
      function extendedRow(row: (typeof rows)[number]) {
        const record = recordByAccount.get(row.accountId);
        const profileAccess = profilePermissions(actor, row.category);
        const standard = record
          ? visibleIdentityProfile(
              record.profile,
              row.category,
              sensitive && profileAccess.sensitive,
            )
          : {};
        const custom = record
          ? visibleAttributeValues(
              customByCategory.get(row.category) ?? [],
              record.attributes,
            )
          : {};
        return [
          record?.year?.toString() ?? "",
          record?.organizationCategories?.every((category) =>
            organizationScope.includes(category),
          )
            ? record.organizationCode + " · " + record.organization
            : "",
          ...Array.from(standardColumns.keys(), (key) => standard[key] ?? ""),
          ...Array.from(customColumns.keys(), (key) => {
            const value = custom[key];
            return Array.isArray(value)
              ? value.join(", ")
              : String(value ?? "");
          }),
        ];
      }
      const coreFields = [
        {
          key: "name",
          label: "Full Name",
          value: (row: (typeof rows)[number]) => row.fullName,
        },
        {
          key: "reference",
          label: "Institutional ID",
          value: (row: (typeof rows)[number]) => row.reference,
        },
        {
          key: "username",
          label: "Username",
          value: (row: (typeof rows)[number]) => row.username,
        },
        {
          key: "category",
          label: "Identity Category",
          value: (row: (typeof rows)[number]) => row.category,
        },
        {
          key: "status",
          label: "Account Status",
          value: (row: (typeof rows)[number]) => row.status,
        },
      ];
      if (
        Array.isArray(requestedColumns) &&
        requestedColumns.some(
          (key) => !coreFields.some((field) => field.key === key),
        )
      )
        throw new BadRequestException("Choose supported export columns.");
      const core = coreFields.filter(
        ({ key }) => !requestedColumns || requestedColumns.includes(key),
      );
      const affiliationRows =
        related && organizationScope.length
          ? await tx
              .select({
                id: identityAffiliation.accountId,
                name: organizationalUnit.name,
                code: organizationalUnit.code,
                startsAt: identityAffiliation.startedAt,
                endedAt: identityAffiliation.endedAt,
              })
              .from(identityAffiliation)
              .innerJoin(
                organizationalUnit,
                eq(organizationalUnit.id, identityAffiliation.unitId),
              )
              .where(
                and(
                  inArray(
                    identityAffiliation.accountId,
                    rows.map(({ accountId }) => accountId),
                  ),
                  sql`${organizationalUnit.applicableCategories} <@ ARRAY[${sql.join(
                    organizationScope.map((category) => sql`${category}`),
                    sql`,`,
                  )}]::identity_category[]`,
                ),
              )
              .orderBy(
                identityAffiliation.accountId,
                identityAffiliation.startedAt,
              )
          : [];
      const refs = new Map(
        rows.map(({ accountId, reference }) => [accountId, reference]),
      );
      const workbook = await writeWorkbookReport([
        {
          name: "Users",
          headings: [
            ...core.map((field) => field.label),
            ...(extended
              ? [
                  "Original Year",
                  "University ID Affiliation",
                  ...standardColumns.values(),
                  ...customColumns.values(),
                ]
              : []),
          ],
          rows: rows.map((row) => [
            ...core.map((field) => field.value(row)),
            ...(extended ? extendedRow(row) : []),
          ]),
        },
        ...(extended
          ? [
              {
                name: "Report Summary",
                headings: ["Property", "Value"],
                rows: [
                  ["Selection", selection.mode],
                  ["Rows", String(rows.length)],
                  ["Generated at", new Date().toISOString()],
                  [
                    "Category filter",
                    selection.mode === "filtered"
                      ? (selection.filters.category ?? "")
                      : "",
                  ],
                  [
                    "Account status filter",
                    selection.mode === "filtered"
                      ? (selection.filters.status ?? "")
                      : "",
                  ],
                  [
                    "Original year filter",
                    selection.mode === "filtered"
                      ? String(selection.filters.originalYear ?? "")
                      : "",
                  ],
                  [
                    "Custom field filter",
                    selection.mode === "filtered"
                      ? (selection.filters.attributeKey ?? "")
                      : "",
                  ],
                ],
              },
            ]
          : []),
        ...(related && organizationScope.length
          ? [
              {
                name: "Organizational Affiliations",
                headings: [
                  "Institutional ID",
                  "Affiliation",
                  "Unit code",
                  "Started",
                  "Ended",
                ],
                rows: affiliationRows.map((row) => [
                  refs.get(row.id) ?? "",
                  row.name,
                  row.code,
                  row.startsAt.toISOString(),
                  row.endedAt?.toISOString() ?? "",
                ]),
              },
            ]
          : []),
      ]);
      await tx.insert(iamHistory).values({
        actorId: actor.accountId,
        operation: "iam.export.run",
        outcome: "succeeded",
        context: JSON.stringify({
          mode: selection.mode,
          filters:
            selection.mode === "filtered"
              ? {
                  category: selection.filters.category,
                  status: selection.filters.status,
                  organizationId: selection.filters.organizationId,
                  originalYear: selection.filters.originalYear,
                  attributeKey: selection.filters.attributeKey,
                  searched: Boolean(selection.filters.search),
                }
              : undefined,
          identityFields: extended,
          sensitiveFields: sensitive,
          count: rows.length,
        }),
      });
      return workbook;
    });
  }

  private async assertFresh(
    tx: DatabaseTransaction,
    batch: StoredBatch,
    actor: EffectiveAccess,
  ) {
    const reviewed = batch.selection as ReturnType<typeof selectionSnapshot>;
    if (reviewed) {
      const current = selectionIds(
        await selectedTargets(
          tx,
          actor,
          reviewed.selection,
          this.auth.isDevelopment,
        ),
      );
      if (JSON.stringify(current) !== JSON.stringify(reviewed.ids))
        throw stale();
    }
    const [changedAccount] = await tx
      .select({ id: iamBatchRow.number })
      .from(iamBatchRow)
      .innerJoin(identity, eq(identity.userId, iamBatchRow.targetAccountId))
      .where(
        and(
          eq(iamBatchRow.batchId, batch.id),
          eq(iamBatchRow.status, "ready"),
          sql`${identity.revision} is distinct from (${iamBatchRow.input}->>'revision')`,
        ),
      )
      .limit(1);
    const [changedProfile] = await tx
      .select({ id: iamBatchRow.number })
      .from(iamBatchRow)
      .innerJoin(
        accessProfile,
        sql`${accessProfile.id} = ${iamBatchRow.input}->>'profileId'`,
      )
      .where(
        and(
          eq(iamBatchRow.batchId, batch.id),
          eq(iamBatchRow.status, "ready"),
          sql`${accessProfile.revision}::text is distinct from (${iamBatchRow.input}->>'profileRevision')`,
        ),
      )
      .limit(1);
    if (changedAccount || changedProfile) throw stale();
    if (
      batch.operation === "update" &&
      configuration(batch).affiliationUnitId
    ) {
      const {
        rows: [affiliation],
      } = await tx.execute<{ changed: boolean }>(sql`
        select exists(select 1 from ${iamBatchRow} r left join ${organizationalUnit} u on u.id::text = r.input->>'affiliationUnitId'
          where r.batch_id = ${batch.id} and r.status = 'ready' and r.input ? 'affiliationUnitId'
            and (u.revision::text is distinct from r.input->>'affiliationUnitRevision' or u.archived_at is not null)
        ) as changed
      `);
      if (affiliation?.changed) throw stale();
    }
    if (batch.operation === "create" || batch.operation === "update") {
      const definitions = await attributeDefinitions(tx);
      const { rows: revisions } = await tx.execute<{
        category: import("@great/shared").IdentityCategory;
        revision: string;
      }>(sql`
        select distinct input->>'category' as category, input->>'attributeRevision' as revision
        from ${iamBatchRow} where batch_id = ${batch.id} and status = 'ready' and input ? 'attributeRevision'
      `);
      if (
        revisions.some(
          ({ category, revision }) =>
            attributeRevision(definitions, category) !== revision,
        )
      )
        throw stale();
    }
    if (batch.operation === "grant") {
      const [windowChanged] = await tx
        .select({ number: iamBatchRow.number })
        .from(iamBatchRow)
        .where(
          and(
            eq(iamBatchRow.batchId, batch.id),
            eq(iamBatchRow.status, "ready"),
            sql`(
          (${iamBatchRow.input}->>'startsAt')::timestamptz < now() - interval '60 seconds'
          or (${iamBatchRow.input}->>'expiresAt')::timestamptz <= now()
        )`,
          ),
        )
        .limit(1);
      if (windowChanged) throw stale();
      const { rows } = await tx.execute<{ blocked: boolean }>(sql`
        select exists (
          select 1 from ${iamBatchRow} r
          join ${accessAssignment} a on a.account_id = r.target_account_id and a.profile_id = r.input->>'profileId'
          where r.batch_id = ${batch.id} and r.status = 'ready'
            and a.revoked_at is null and a.source_assignment_id is null
            and a.scope_type = coalesce(r.input->'scope'->>'scopeType', r.input->'scope'->>'type')
            and a.resource_id is not distinct from r.input->'scope'->>'resourceId'
            and to_jsonb(a.target_categories) is not distinct from r.input->'scope'->'targetCategories'
            and not exists (select 1 from ${assistantRelationship} link where link.assignment_id = a.id)
            and tstzrange(a.starts_at, a.expires_at, '[)') &&
              tstzrange(coalesce((r.input->>'startsAt')::timestamptz, now()),
                (r.input->>'expiresAt')::timestamptz, '[)')
        ) as blocked
      `);
      if (rows[0]?.blocked) throw stale();
    }
    if (batch.operation === "revoke") {
      const assignments = await tx
        .select({ assignment: accessAssignment, input: iamBatchRow.input })
        .from(iamBatchRow)
        .leftJoin(
          accessAssignment,
          sql`${accessAssignment.id}::text = ${iamBatchRow.input}->>'assignmentId'`,
        )
        .where(
          and(
            eq(iamBatchRow.batchId, batch.id),
            eq(iamBatchRow.status, "ready"),
          ),
        );
      if (
        assignments.some(
          ({ assignment, input }) =>
            !assignment ||
            Boolean(
              assignment.expiresAt && assignment.expiresAt <= new Date(),
            ) ||
            assignmentState(assignment) !==
              (input as BulkInput).assignmentState,
        )
      )
        throw stale();
    }
    if (batch.operation === "create") {
      const [collision] = await tx
        .execute<{ found: boolean }>(
          sql`select exists (
        select 1 from ${iamBatchRow} r where r.batch_id = ${batch.id} and r.status = 'ready' and (
          exists (select 1 from auth_user u where u.username = r.input->>'username')
          or not exists (select 1 from ${universityIdRule} rule
            where rule.category::text = r.input->>'category' and rule.active
              and rule.revision::text = r.input->>'idRuleRevision')
          or (r.input->>'organizationId' is not null and not exists (
            select 1 from ${organizationalUnit} unit
            where unit.id::text = r.input->>'organizationId'
              and unit.code = r.input->>'organizationCode' and unit.archived_at is null
          ))
          or not exists (select 1 from ${defaultAccess} d
            where d.category::text = r.input->>'category' and d.revision::text = r.input->>'baselineRevision')
        )
      ) as found`,
        )
        .then((data) => data.rows);
      if (collision?.found) throw stale();
    }
  }

  async confirm(request: FastifyRequest, id: string, payload: unknown) {
    const { batch } = await this.find(request, id, true);
    if (batch.status !== "ready")
      return this.summary(batch, await this.counts(id));
    const body = asObject(payload);
    if (
      body.confirmed !== true ||
      (batch.protectedChange && body.protectedConfirmed !== true)
    )
      throw new BadRequestException(
        "Confirm the reviewed changes before processing.",
      );
    if (batch.expiresAt <= new Date())
      throw new ConflictException(
        "This review expired. Review the records again.",
      );
    if (this.active)
      throw new HttpException(
        "Another batch is processing. Try again shortly.",
        429,
      );
    const requiresCredentials = usesCredentials(batch);
    this.active = true;
    try {
      const counts = await this.counts(id);
      if (!counts.ready)
        throw new BadRequestException("There are no ready records to process.");
      if (counts.invalid && body.excludeInvalid !== true)
        throw new BadRequestException(
          "Confirm that the invalid records will be excluded.",
        );
      if (this.credentials.hasGenerated(id) && this.deliveries.size >= 4)
        throw new HttpException(
          "Collect previous one-time credential deliveries before starting another generated batch.",
          429,
        );
      if (requiresCredentials && !this.credentials.has(id))
        throw safeCredentialError();
      const lease = randomUUID();
      const running = await this.db.transaction(async (tx) => {
        await tx.execute(sql`select pg_advisory_xact_lock(16273504)`);
        const actor = await this.operator(
          request,
          batch.operation as BulkOperation,
          true,
        );
        if (batch.protectedChange && !actor.superuser) throw unavailable();
        await this.assertFresh(tx, batch, actor);
        const [updated] = await tx
          .update(iamBatch)
          .set({
            status: "processing",
            lease,
            leaseUntil: new Date(Date.now() + leaseMs),
          })
          .where(and(eq(iamBatch.id, id), eq(iamBatch.status, "ready")))
          .returning();
        if (!updated)
          throw new ConflictException("This batch has already started.");
        await this.history(tx, updated, "confirmed", {
          excluded: counts.invalid,
          ready: counts.ready,
        });
        return updated;
      });
      const credentials = requiresCredentials
        ? this.credentials.take(id)
        : undefined;
      const principal = {
        id: batch.id,
        headers: { ...request.headers },
      } as FastifyRequest;
      setImmediate(() => {
        void this.run(
          principal,
          running,
          lease,
          credentials?.values,
          credentials?.generated,
        ).finally(() => {
          credentials?.values.clear();
          this.active = false;
        });
      });
      return this.summary(running, counts);
    } catch (error) {
      this.active = false;
      if (error instanceof StaleBatch) {
        this.credentials.remove(id);
        await this.db.transaction(async (tx) => {
          const [interrupted] = await tx
            .update(iamBatch)
            .set({ status: "interrupted", completedAt: new Date() })
            .where(and(eq(iamBatch.id, id), eq(iamBatch.status, "ready")))
            .returning();
          if (interrupted)
            await this.history(tx, interrupted, "interrupted", {
              reason: "stale_review",
            });
        });
      }
      throw error;
    }
  }

  private async run(
    request: FastifyRequest,
    batch: StoredBatch,
    lease: string,
    passwords?: Map<number, string>,
    generated?: Set<number>,
  ) {
    const delivery: [string, string][] = [];
    const operation = batch.operation as BulkOperation;
    const deadline = Date.now() + 20 * 60_000;
    const [permission] = bulkOperations[operation];
    const lock = and(
      eq(iamBatch.id, batch.id),
      eq(iamBatch.lease, lease),
      eq(iamBatch.status, "processing"),
      sql`${iamBatch.leaseUntil} > now()`,
    );
    const renew = () =>
      this.db
        .update(iamBatch)
        .set({ leaseUntil: new Date(Date.now() + leaseMs) })
        .where(lock)
        .returning({ id: iamBatch.id });
    try {
      for (;;) {
        if (!(await renew()).length) return;
        const rows = await this.db
          .select()
          .from(iamBatchRow)
          .where(
            and(
              eq(iamBatchRow.batchId, batch.id),
              eq(iamBatchRow.status, "ready"),
            ),
          )
          .orderBy(iamBatchRow.number)
          .limit(32);
        if (!rows.length) break;
        for (const row of rows) {
          if (Date.now() >= deadline)
            throw new ConflictException(
              "Batch processing reached its time limit.",
            );
          const input = rowInput(row)!;
          const password = passwords?.get(row.number);
          const key = and(
            eq(iamBatchRow.batchId, batch.id),
            eq(iamBatchRow.number, row.number),
            eq(iamBatchRow.status, "ready"),
          );
          const hook: BulkMutation = {
            verify: async (authority, tx) => {
              const {
                rows: [check],
              } = await tx.execute<{
                locked: string | null;
                affRev: string | null;
                ruleRev: string | null;
                ruleActive: boolean | null;
                orgCode: string | null;
                orgArchived: string | null;
                baseRev: string | null;
              }>(sql`
                with b as (
                  select id from ${iamBatch}
                  where ${lock} and ${iamBatch.leaseUntil} > now()
                  for update
                )
                select (select id from b) as locked,
                  ${input.affiliationUnitId ? sql`(select revision from ${organizationalUnit} where id = ${input.affiliationUnitId})` : sql`null`} as "affRev",
                  ${operation === "create" ? sql`(select revision from ${universityIdRule} where category = ${input.category!})` : sql`null`} as "ruleRev",
                  ${operation === "create" ? sql`(select active from ${universityIdRule} where category = ${input.category!})` : sql`null::boolean`} as "ruleActive",
                  ${operation === "create" && input.organizationId ? sql`(select code from ${organizationalUnit} where id = ${input.organizationId})` : sql`null`} as "orgCode",
                  ${operation === "create" && input.organizationId ? sql`(select archived_at::text from ${organizationalUnit} where id = ${input.organizationId})` : sql`null`} as "orgArchived",
                  ${input.baselineRevision ? sql`(select revision from ${defaultAccess} where category = ${input.category!})` : sql`null`} as "baseRev"
              `);
              if (!check?.locked)
                throw new ConflictException("The batch was interrupted.");
              authority.assertCategory(permission, input.category!);
              if (
                input.affiliationUnitId &&
                check.affRev !== input.affiliationUnitRevision
              )
                throw stale();
              if (
                input.attributeRevision &&
                attributeRevision(
                  await attributeDefinitions(tx),
                  input.category!,
                ) !== input.attributeRevision
              )
                throw stale();
              if (operation === "create") {
                if (
                  !input.idRuleRevision ||
                  !check.ruleActive ||
                  check.ruleRev !== input.idRuleRevision
                )
                  throw stale();
                if (
                  input.organizationId &&
                  (!check.orgCode ||
                    check.orgArchived ||
                    check.orgCode !== input.organizationCode)
                )
                  throw stale();
              }
              if (
                input.baselineRevision &&
                check.baseRev !== input.baselineRevision
              )
                throw stale();
              if (
                input.accountId &&
                (await authority.target(input.accountId)).revision !==
                  input.revision
              )
                throw stale();
              if (
                input.profileId &&
                (await authority.loadProfile(input.profileId))?.revision !==
                  input.profileRevision
              )
                throw stale();
              if (input.assignmentId) {
                const { assignment } = await bulkRevocation(
                  tx,
                  authority,
                  input.assignmentId,
                );
                if (
                  assignment.accountId !== input.accountId ||
                  assignmentState(assignment) !== input.assignmentState
                )
                  throw stale();
              }
            },
            complete: async (tx, result, history) => {
              const outcome = result as
                { id?: string; accountId?: string } | undefined;
              const created = outcome?.accountId
                ? (
                    await tx
                      .select({ reference: identity.institutionalReference })
                      .from(identity)
                      .where(eq(identity.userId, outcome.accountId))
                  )[0]?.reference
                : undefined;
              const updated = await tx
                .update(iamBatchRow)
                .set({
                  status: "succeeded",
                  targetAccountId: history.targetAccountId,
                  resultReference: created ?? outcome?.id,
                })
                .where(key)
                .returning({ number: iamBatchRow.number });
              if (!updated.length)
                throw new ConflictException(
                  "This row has already been processed.",
                );
            },
          };
          try {
            if (
              (credentialOperation(operation) || input.resetPassword) &&
              password === undefined
            )
              throw safeCredentialError();
            if (operation === "create")
              await this.users.create(
                request,
                {
                  fullName: input.fullName!,
                  organizationId: input.organizationId,
                  originalYear: input.originalYear,
                  attributes: input.attributes,
                  profile: input.profile,
                  accessProfileId: input.profileId,
                  accessScope: configuration(batch).scope,
                  accessStartsAt: input.startsAt,
                  accessExpiresAt: input.expiresAt,
                  username: input.username!,
                  category: input.category!,
                  password: password!,
                  confirmPassword: password!,
                },
                hook,
              );
            else if (operation === "update")
              await this.users.update(
                request,
                input.accountId!,
                {
                  fullName: input.fullName!,
                  revision: input.revision!,
                  attributes: input.attributes,
                  profile: input.profile,
                  affiliationUnitId: input.affiliationUnitId,
                  removeAssignmentId: input.assignmentId,
                  temporaryPassword: input.resetPassword ? password : undefined,
                  access:
                    input.profileId && input.scope
                      ? {
                          profileId: input.profileId,
                          scope: input.scope,
                          startsAt: input.startsAt,
                          expiresAt: input.expiresAt,
                        }
                      : undefined,
                },
                hook,
              );
            else if (operation === "reset")
              await this.users.reset(
                request,
                input.accountId!,
                {
                  password: password!,
                  confirmPassword: password!,
                  revision: input.revision!,
                },
                hook,
              );
            else if (operation === "grant")
              await this.assignments.grant(
                request,
                {
                  userId: input.accountId!,
                  profileId: input.profileId!,
                  scope: input.scope!,
                  startsAt: input.startsAt,
                  expiresAt: input.expiresAt,
                  confirmed: batch.protectedChange,
                },
                hook,
              );
            else if (operation === "revoke")
              await this.assignments.revoke(
                request,
                input.assignmentId!,
                batch.protectedChange,
                hook,
              );
            else
              await this.users.lifecycle(
                request,
                input.accountId!,
                {
                  action: operation,
                  revision: input.revision!,
                  reasonCode: "operator_request",
                },
                hook,
              );
            if (generated?.has(row.number) && input.username && password)
              delivery.push([input.username, password]);
          } catch (error) {
            await this.operator(request, operation, true);
            const code =
              error instanceof ForbiddenException
                ? "unavailable"
                : error instanceof ConflictException
                  ? "stale"
                  : "processing_error";
            await this.db
              .update(iamBatchRow)
              .set({ status: "failed", code })
              .where(
                and(key, sql`exists (select 1 from ${iamBatch} where ${lock})`),
              );
          } finally {
            passwords?.delete(row.number);
          }
          if ((row.number & 7) === 0 && !(await renew()).length) return;
        }
      }
      const counts = await this.counts(batch.id);
      await this.db.transaction(async (tx) => {
        const [finished] = await tx
          .update(iamBatch)
          .set({
            status:
              counts.failed || counts.invalid
                ? "completed_with_errors"
                : "completed",
            completedAt: new Date(),
            lease: null,
            leaseUntil: null,
          })
          .where(lock)
          .returning();
        if (finished) await this.history(tx, finished, "completed", counts);
      });
    } catch {
      await this.db
        .transaction(async (tx) => {
          const [interrupted] = await tx
            .update(iamBatch)
            .set({
              status: "interrupted",
              lease: null,
              leaseUntil: null,
              completedAt: new Date(),
            })
            .where(lock)
            .returning();
          if (interrupted) await this.history(tx, interrupted, "interrupted");
        })
        .catch(() => {
          /* A lost database connection is reflected when the lease expires. */
        });
    } finally {
      if (delivery.length) {
        const expiry = setTimeout(
          () => this.removeDelivery(batch.id),
          reviewMs,
        );
        expiry.unref();
        this.deliveries.set(batch.id, { values: delivery, expiry });
      }
    }
  }

  private removeDelivery(id: string) {
    const entry = this.deliveries.get(id);
    if (entry) clearTimeout(entry.expiry);
    this.deliveries.delete(id);
  }

  async deliverCredentials(
    request: FastifyRequest,
    id: string,
    payload: unknown,
  ) {
    const { batch, actor } = await this.find(request, id, true);
    if (asObject(payload).confirmed !== true)
      throw new BadRequestException("Confirm one-time credential delivery.");
    if (batch.status === "processing" || batch.status === "ready")
      throw new ConflictException("Wait until processing ends.");
    const delivery = this.deliveries.get(id);
    if (!delivery)
      throw new NotFoundException("Credential delivery is unavailable.");
    this.removeDelivery(id);
    try {
      const text =
        "Username\tTemporary password\n" +
        delivery.values.map((row) => row.join("\t")).join("\n") +
        "\n";
      await this.db.insert(iamHistory).values({
        actorId: actor.accountId,
        operation: "iam.bulk.credential-delivery",
        outcome: "succeeded",
        correlationId: id,
        context: JSON.stringify({ count: delivery.values.length }),
      });
      return text;
    } finally {
      delivery.values.length = 0;
    }
  }

  async cancel(request: FastifyRequest, id: string, payload: unknown) {
    const { batch, actor } = await this.find(request, id, true);
    if (asObject(payload).confirmed !== true)
      throw new BadRequestException("Confirm cancellation.");
    if (batch.status === "canceled") return this.details(request, id);
    const operation = batch.operation as BulkOperation;
    const updated = await this.db.transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(16273504)`);
      const current = await this.operator(request, operation, true);
      if (
        current.accountId !== actor.accountId ||
        (batch.protectedChange && !current.superuser)
      )
        throw unavailable();
      const [canceled] = await tx
        .update(iamBatch)
        .set({
          status: "canceled",
          completedAt: new Date(),
          lease: null,
          leaseUntil: null,
        })
        .where(
          and(
            eq(iamBatch.id, id),
            eq(iamBatch.actorId, current.accountId),
            inArray(iamBatch.status, ["ready", "processing"]),
          ),
        )
        .returning();
      if (!canceled)
        throw new ConflictException("This batch is already finished.");
      await this.history(tx, canceled, "canceled", await this.counts(id, tx));
      return canceled;
    });
    this.credentials.remove(id);
    return this.summary(updated, await this.counts(id));
  }

  async retry(request: FastifyRequest, id: string, payload: unknown) {
    const { batch, actor } = await this.find(request, id, true);
    const status = statusOf(batch);
    const missingInput = usesCredentials(batch) && !this.credentials.has(id);
    if (
      status !== "completed_with_errors" &&
      status !== "interrupted" &&
      status !== "canceled" &&
      !(status === "ready" && (batch.expiresAt <= new Date() || missingInput))
    )
      throw new ConflictException("This batch is unavailable for retry.");
    const settings = configuration(batch);
    const [permission, individual] = bulkOperations[settings.operation];
    const body = asObject(payload);
    const selected = body.rows;
    if (
      selected !== undefined &&
      (!Array.isArray(selected) ||
        !selected.length ||
        selected.length > maxBulkRows ||
        selected.some(
          (number: unknown) =>
            typeof number !== "number" ||
            !Number.isInteger(number) ||
            number < 1 ||
            number > maxBulkRows + 1,
        ))
    )
      throw new BadRequestException("Choose valid row numbers to retry.");
    const rows = await this.db
      .select()
      .from(iamBatchRow)
      .where(
        and(
          eq(iamBatchRow.batchId, id),
          Array.isArray(selected)
            ? inArray(iamBatchRow.number, selected)
            : undefined,
          sql`(${iamBatchRow.status} = 'ready' or (${iamBatchRow.status} = 'failed' and ${iamBatchRow.code} in ('processing_error','stale')))`,
        ),
      )
      .orderBy(iamBatchRow.number);
    if (Array.isArray(selected) && rows.length !== new Set(selected).size)
      throw new BadRequestException(
        "Select only eligible unfinished or failed rows.",
      );
    if (!rows.length)
      throw new BadRequestException(
        "There are no eligible records to retry. Correct any workbook errors and start a new operation.",
      );
    if (body.grid !== undefined && body.workbook !== undefined)
      throw new BadRequestException("Choose one credential source.");
    const generateCredentials = body.generateCredentials === true;
    const supplied =
      usesCredentials(batch) &&
      (!generateCredentials ||
        body.workbook !== undefined ||
        body.grid !== undefined)
        ? body.grid === undefined
          ? await readWorkbook(
              typeof body.workbook === "string" ? body.workbook : "",
              settings.operation,
              settings.category,
            )
          : readGrid(body.grid, settings.operation)
        : [];
    const credentials = new Map(
      supplied
        .filter((row) => !row.invalidCell)
        .map(({ cells, resetInput }) =>
          settings.operation === "update"
            ? [cells[0]?.trim(), resetInput]
            : settings.operation === "create"
              ? [cells[1]?.trim(), cells[3]]
              : [cells[0]?.trim(), cells[1]],
        ),
    );
    const source: WorkbookRow[] = rows.map((row) => {
      const input = rowInput(row)!;
      const password = credentials.get(input.reference) ?? "";
      const scope =
        input.scope?.type === "institution"
          ? input.scope.targetCategories?.length
            ? "institution:" + input.scope.targetCategories.join(",")
            : "institution"
          : input.scope?.type === "resource"
            ? "resource:" + input.scope.scopeType + ":" + input.scope.resourceId
            : input.scope?.type;
      const cells =
        settings.operation === "create"
          ? [
              input.fullName!,
              input.reference,
              input.username!,
              password,
              input.organizationCode ?? "",
              input.originalYear?.toString() ?? "",
            ]
          : settings.operation === "update"
            ? [input.reference, input.fullName!]
            : settings.operation === "grant"
              ? [
                  input.reference,
                  input.profileId!,
                  scope!,
                  input.startsAt ?? "",
                  input.expiresAt ?? "",
                ]
              : settings.operation === "revoke"
                ? [input.reference, input.assignmentId!]
                : settings.operation === "reset"
                  ? [input.reference, password]
                  : [input.reference];
      return {
        number: row.number,
        cells,
        attributes: input.attributeCells,
        operation: input.operationOverrides,
        resetRequested: input.resetPassword,
        resetInput: input.resetPassword
          ? password || (generateCredentials ? "GENERATE" : "")
          : undefined,
        profile: input.profile
          ? Object.fromEntries(
              Object.entries(input.profile).map(([key, value]) => [
                key,
                value || "#CLEAR",
              ]),
            )
          : undefined,
      };
    });
    const reviewed = await this.auth.review(
      request,
      permission,
      async (authority, tx) => {
        if (!authority.actor.has(individual))
          throw new ForbiddenException("Access denied");
        const targets =
          settings.operation === "create"
            ? []
            : await selectedTargets(
                tx,
                authority.actor,
                undefined,
                this.auth.isDevelopment,
                undefined,
                source.map((row) => row.cells[0]!),
              );
        return validateRows(
          tx,
          authority,
          this.assignments,
          settings,
          source,
          targets,
          false,
          generateCredentials,
        );
      },
    );
    return this.store(
      actor.accountId,
      settings,
      batch.source,
      reviewed.rows,
      undefined,
      batch.id,
      reviewed.warnings,
    );
  }
}
