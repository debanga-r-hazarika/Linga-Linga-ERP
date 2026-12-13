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
  iamHistory,
  identity,
  type createDatabase,
  type DatabaseTransaction,
} from "@great/database";
import type {
  BulkBatch,
  BulkCapabilities,
  BulkOperation,
  BulkPage,
  BulkRow,
  BulkRowStatus,
  BulkSelection,
  BulkSettings,
  BulkStatus,
} from "@great/shared";
import type { FastifyRequest } from "fastify";
import { AccessAssignmentsService } from "./access-assignments.js";
import {
  AuthorizationService,
  canManageAccount,
  type BulkMutation,
} from "./authority.js";
import type { EffectiveAccess } from "./access.js";
import {
  asObject,
  bulkOperations,
  bulkSettings,
  credentialOperation,
  rowMessages,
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
  template,
  writeWorkbook,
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
const configuration = (row: StoredBatch) => row.settings as BulkSettings;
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
    { values: Map<number, string>; timer: NodeJS.Timeout }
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
    this.entries.set(id, { values, timer });
  }

  has(id: string) {
    return this.entries.has(id);
  }

  take(id: string) {
    const values = this.entries.get(id)?.values;
    this.remove(id);
    return values;
  }

  remove(id: string) {
    const entry = this.entries.get(id);
    if (entry) clearTimeout(entry.timer);
    this.entries.delete(id);
  }
}

export class BulkService {
  private readonly credentials = new CredentialInputs();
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
      exportDirectory:
        actor.has("iam.directory.view") && actor.has("iam.export.run"),
    };
  }

  async downloadTemplate(request: FastifyRequest, settings: BulkSettings) {
    const actor = await this.operator(request, settings.operation, false);
    if (
      settings.category &&
      !bulkOperations[settings.operation].every((permission) =>
        actor.iamCategories(permission).includes(settings.category!),
      )
    )
      throw new ForbiddenException("Access denied");
    return template(settings.operation, settings.category);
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

  async preview(request: FastifyRequest, payload: unknown) {
    const body = asObject(payload);
    const settings = bulkSettings(body);
    const actor = await this.operator(request, settings.operation, true);
    const selection =
      body.selection === undefined ? undefined : selectionValue(body.selection);
    if (
      selection &&
      (settings.operation === "create" ||
        settings.operation === "update" ||
        selection.mode === "all")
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
      const file =
        typeof body.workbook === "string"
          ? await readWorkbook(
              body.workbook,
              settings.operation,
              settings.category,
            )
          : undefined;
      if (!file && (!selection || credentialOperation(settings.operation)))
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
          );
          return { ...validation, ids: selectionIds(targets) };
        },
      );
      return await this.store(
        actor.accountId,
        settings,
        file ? safeSource(body.filename) : "User Management selection",
        reviewed.rows,
        selectionSnapshot(selection, reviewed.ids),
        undefined,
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
    const requiresCredentials =
      credentialOperation(settings.operation) &&
      rows.some((row) => row.status === "ready");
    if (requiresCredentials) this.credentials.save(id, rows);
    try {
      const batch = await this.db.transaction(async (tx) => {
        const [stored] = await tx
          .insert(iamBatch)
          .values({
            id,
            actorId,
            operation: settings.operation,
            settings: { ...settings, warnings },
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
      .where(and(eq(iamBatch.id, id), eq(iamBatch.actorId, actor.accountId)));
    if (!batch) throw unavailable();
    const operation = batch.operation as BulkOperation;
    await this.operator(request, operation, write);
    if (batch.protectedChange && !actor.superuser) throw unavailable();
    const settings = configuration(batch);
    const scopes = bulkOperations[operation];
    if (
      settings.category &&
      !scopes.every((permission) =>
        actor.iamCategories(permission).includes(settings.category!),
      )
    )
      throw unavailable();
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
            and ${actor.whereIamAccounts(scopes[1], sql`${identity.category}`)})`,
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
      credentialInputRequired:
        credentialOperation(batch.operation as BulkOperation) &&
        !this.credentials.has(batch.id),
      retryOf: batch.retryOf ?? undefined,
      canDelete:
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
    const { batch } = await this.find(request, id);
    const [initiator] = await this.db
      .select({ name: identity.displayName })
      .from(identity)
      .where(eq(identity.userId, batch.actorId));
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
    },
  ): Promise<BulkPage<BulkBatch>> {
    const actor = await this.auth.authenticatedAccess(request);
    const operations = (Object.keys(bulkOperations) as BulkOperation[]).filter(
      (operation) => allowed(actor, operation),
    );
    if (!operations.length) throw new ForbiddenException("Access denied");
    const search = (query.search ?? "").trim().slice(0, 96);
    const operation = query.operation;
    const page = positive(query.page);
    const where = and(
      eq(iamBatch.actorId, actor.accountId),
      inArray(iamBatch.operation, operations),
      actor.superuser ? undefined : eq(iamBatch.protectedChange, false),
      operation ? eq(iamBatch.operation, operation) : undefined,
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
    const [batches, total, initiator] = await Promise.all([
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
      this.db
        .select({ name: identity.displayName })
        .from(identity)
        .where(eq(identity.userId, actor.accountId)),
    ]);
    const ids = batches.map((batch) => batch.id);
    const [grouped, linkedRetries] = await Promise.all([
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
    const counts = new Map(batches.map((batch) => [batch.id, emptyCounts()]));
    for (const row of grouped)
      counts.get(row.id)![row.status as BulkRowStatus] = row.count;
    return {
      items: batches.map((batch) =>
        this.summary(
          batch,
          counts.get(batch.id)!,
          initiator[0]?.name,
          retained.has(batch.id),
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
    return {
      number: row.number,
      reference: input?.reference,
      detail: input
        ? [
            input.fullName,
            input.username,
            input.profileName,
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
    await this.find(request, id);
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
      items: rows.map((row) => this.rowView(row)),
      total: total[0]!.count,
      page,
    };
  }

  async errorReport(request: FastifyRequest, id: string) {
    const { batch } = await this.find(request, id);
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

  async exportDirectory(request: FastifyRequest, payload: unknown) {
    const selection = selectionValue(asObject(payload).selection);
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
      );
      const workbook = await writeWorkbook(
        "Users",
        [
          "Full Name",
          "Institutional ID",
          "Username",
          "Identity Category",
          "Account Status",
        ],
        rows.map((row) => [
          row.fullName,
          row.reference,
          row.username,
          row.category,
          row.status,
        ]),
      );
      await tx.insert(iamHistory).values({
        actorId: actor.accountId,
        operation: "iam.export.run",
        outcome: "succeeded",
        context: JSON.stringify({
          mode: selection.mode,
          filters:
            selection.mode === "filtered" ? selection.filters : undefined,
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
          exists (select 1 from institutional_identity i where i.institutional_reference = r.input->>'reference')
          or exists (select 1 from auth_user u where u.username = r.input->>'username')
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
    const requiresCredentials = credentialOperation(
      batch.operation as BulkOperation,
    );
    this.active = true;
    try {
      const counts = await this.counts(id);
      if (!counts.ready)
        throw new BadRequestException("There are no ready records to process.");
      if (counts.invalid && body.excludeInvalid !== true)
        throw new BadRequestException(
          "Confirm that the invalid records will be excluded.",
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
      const passwords = requiresCredentials
        ? this.credentials.take(id)
        : undefined;
      const principal = {
        id: batch.id,
        headers: { ...request.headers },
      } as FastifyRequest;
      setImmediate(() => {
        void this.run(principal, running, lease, passwords).finally(() => {
          passwords?.clear();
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
  ) {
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
              const [locked] = await tx
                .select({ id: iamBatch.id })
                .from(iamBatch)
                .where(and(lock, sql`${iamBatch.leaseUntil} > now()`))
                .for("update");
              if (!locked)
                throw new ConflictException("The batch was interrupted.");
              authority.assertCategory(permission, input.category!);
              if (input.baselineRevision) {
                const [baseline] = await tx
                  .select({ revision: defaultAccess.revision })
                  .from(defaultAccess)
                  .where(eq(defaultAccess.category, input.category!));
                if (baseline?.revision !== input.baselineRevision)
                  throw stale();
              }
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
              const outcome = result as { id?: string } | undefined;
              const updated = await tx
                .update(iamBatchRow)
                .set({
                  status: "succeeded",
                  targetAccountId: history.targetAccountId,
                  resultReference: outcome?.id,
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
            if (credentialOperation(operation) && password === undefined)
              throw safeCredentialError();
            if (operation === "create")
              await this.users.create(
                request,
                {
                  fullName: input.fullName!,
                  institutionalReference: input.reference,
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
                { fullName: input.fullName!, revision: input.revision! },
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
          if (!(await renew()).length) return;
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
    }
  }

  async retry(request: FastifyRequest, id: string, payload: unknown) {
    const { batch, actor } = await this.find(request, id, true);
    const status = statusOf(batch);
    const missingInput =
      credentialOperation(batch.operation as BulkOperation) &&
      !this.credentials.has(id);
    if (
      status !== "completed_with_errors" &&
      status !== "interrupted" &&
      !(status === "ready" && (batch.expiresAt <= new Date() || missingInput))
    )
      throw new ConflictException("This batch is unavailable for retry.");
    const settings = configuration(batch);
    const [permission, individual] = bulkOperations[settings.operation];
    const rows = await this.db
      .select()
      .from(iamBatchRow)
      .where(
        and(
          eq(iamBatchRow.batchId, id),
          sql`(${iamBatchRow.status} = 'ready' or (${iamBatchRow.status} = 'failed' and ${iamBatchRow.code} in ('processing_error','stale')))`,
        ),
      )
      .orderBy(iamBatchRow.number);
    if (!rows.length)
      throw new BadRequestException(
        "There are no eligible records to retry. Correct any workbook errors and start a new operation.",
      );
    const body = asObject(payload);
    const supplied = credentialOperation(settings.operation)
      ? await readWorkbook(
          typeof body.workbook === "string" ? body.workbook : "",
          settings.operation,
          settings.category,
        )
      : [];
    const credentials = new Map(
      supplied
        .filter((row) => !row.invalidCell)
        .map(({ cells }) =>
          settings.operation === "create"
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
          ? [input.fullName!, input.reference, input.username!, password]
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
      return { number: row.number, cells };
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
