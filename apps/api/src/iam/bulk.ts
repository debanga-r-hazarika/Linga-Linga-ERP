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
  iamBulkDraft,
  iamBulkOnboardingForm,
  iamBulkImportMapping,
  identityAffiliation,
  iamHistory,
  identity,
  session,
  responsibility,
  universityIdRule,
  user,
  organizationalUnit,
  type createDatabase,
  type DatabaseTransaction,
} from "@great/database";
import type {
  BulkAccessImpact,
  BulkBatch,
  BulkCapabilities,
  BulkOperation,
  BulkOnboardingForm,
  BulkFormFieldPreference,
  BulkPage,
  BulkPreset,
  BulkRow,
  BulkRowStatus,
  BulkSelection,
  BulkSettings,
  BulkStatus,
} from "@great/shared";
import {
  bulkInputColumns,
  bulkOnboardingProfileFields,
  identityProfileFields,
} from "@great/shared";
import {
  profilePermissions,
  identityProfilePatch,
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
  operationValue,
  importMapping,
  categoryValue,
  bulkSettings,
  credentialOperation,
  correctableRowCodes,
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
  preparedGridFields,
  gridRecordCells,
  maxBulkRows,
  parentWardColumns,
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

  setRow(
    id: string,
    rowNumber: number,
    password?: string,
    generated?: boolean,
  ) {
    let entry = this.entries.get(id);
    if (!entry) {
      const timer = setTimeout(() => this.remove(id), reviewMs);
      timer.unref();
      entry = { values: new Map(), generated: new Set(), timer };
      this.entries.set(id, entry);
    }
    if (password) entry.values.set(rowNumber, password);
    else entry.values.delete(rowNumber);
    if (generated) entry.generated.add(rowNumber);
    else entry.generated.delete(rowNumber);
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
    const operations = (Object.keys(bulkOperations) as BulkOperation[]).filter(
      (operation) => allowed(actor, operation),
    );
    const targetCategories = Object.fromEntries(
      operations.map((operation) => {
        const [bulk, action] = bulkOperations[operation];
        return [
          operation,
          actor
            .iamCategories(bulk)
            .filter((category) =>
              actor.iamCategories(action).includes(category),
            ),
        ];
      }),
    );
    return {
      operations,
      targetCategories,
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

  async onboardingForm(
    request: FastifyRequest,
    categoryParam: string,
  ): Promise<BulkOnboardingForm> {
    const category = categoryValue(categoryParam);
    if (!category) throw new BadRequestException("Choose a category.");
    const actor = await this.operator(request, "create", false);
    if (
      !bulkOperations.create.every((operation) =>
        actor.iamCategories(operation).includes(category),
      )
    )
      throw new ForbiddenException("Access denied");
    const [stored] = await this.db
      .select()
      .from(iamBulkOnboardingForm)
      .where(eq(iamBulkOnboardingForm.category, category));
    return {
      category,
      revision: stored?.revision ?? "default",
      fields: (stored?.fields ?? []) as BulkFormFieldPreference[],
      canConfigure: actor
        .iamCategories("iam.identity-attributes.manage")
        .includes(category),
    };
  }

  async saveOnboardingForm(
    request: FastifyRequest,
    categoryParam: string,
    payload: unknown,
  ) {
    const { category } = await this.onboardingForm(request, categoryParam);
    const body = asObject(payload);
    if (!Array.isArray(body.fields) || body.fields.length > 20)
      throw new BadRequestException(
        "Configure up to 20 optional institutional fields.",
      );
    const available = bulkOnboardingProfileFields(category);
    const fields = body.fields.map((item) => {
      const { field, hidden, defaultValue, section } = asObject(item);
      if (
        typeof field !== "string" ||
        !Object.hasOwn(available, field) ||
        available[field]?.[2] ||
        typeof hidden !== "boolean" ||
        typeof defaultValue !== "string" ||
        defaultValue.length > 254 ||
        (hidden && defaultValue.trim())
      )
        throw new BadRequestException(
          "Choose an optional institutional field. Hidden fields cannot have defaults.",
        );
      if (
        section !== undefined &&
        section !== "personal" &&
        section !== "contact" &&
        section !== "institutional"
      )
        throw new BadRequestException("Choose a standard identity section.");
      return { field, hidden, defaultValue: defaultValue.trim(), section };
    });
    if (new Set(fields.map(({ field }) => field)).size !== fields.length)
      throw new BadRequestException("Configure each field only once.");
    const revision = randomUUID();
    await this.auth.mutate(
      request,
      "iam.identity-attributes.manage",
      async (authority, tx) => {
        authority.assertCategory("iam.identity-attributes.manage", category);
        identityProfilePatch(
          Object.fromEntries(
            fields.map(({ field, defaultValue }) => [field, defaultValue]),
          ),
          authority.actor,
          category,
        );
        const result = await (body.revision === "default"
          ? tx
              .insert(iamBulkOnboardingForm)
              .values({ category, fields, revision })
              .onConflictDoNothing()
              .returning({ category: iamBulkOnboardingForm.category })
          : typeof body.revision === "string" && uuidPattern.test(body.revision)
            ? tx
                .update(iamBulkOnboardingForm)
                .set({ fields, revision, updatedAt: new Date() })
                .where(
                  and(
                    eq(iamBulkOnboardingForm.category, category),
                    eq(iamBulkOnboardingForm.revision, body.revision),
                  ),
                )
                .returning({ category: iamBulkOnboardingForm.category })
            : []);
        if (!result.length)
          throw new ConflictException(
            "The form changed. Reload it before saving.",
          );
        return {
          result: undefined,
          history: { changes: { fields: ["identityProfile"] } },
        };
      },
      "administrative",
    );
    return { category, fields, revision, canConfigure: true };
  }

  private async mappingScope(
    request: FastifyRequest,
    operation: BulkOperation,
    rawCategory: unknown,
    write: boolean,
  ) {
    const actor = await this.operator(request, operation, write);
    const category = categoryValue(rawCategory);
    if (
      category &&
      !bulkOperations[operation].every((permission) =>
        actor.iamCategories(permission).includes(category),
      )
    )
      throw new ForbiddenException("Access denied");
    return and(
      eq(iamBulkImportMapping.ownerId, actor.accountId),
      eq(iamBulkImportMapping.operation, operation),
      sql`${iamBulkImportMapping.category} is not distinct from ${category ?? null}::identity_category`,
    );
  }

  async mappingTemplates(
    request: FastifyRequest,
    rawOperation: unknown,
    rawCategory: unknown,
  ) {
    const scope = await this.mappingScope(
      request,
      operationValue(rawOperation),
      rawCategory,
      false,
    );
    return this.db
      .select({
        id: iamBulkImportMapping.id,
        name: iamBulkImportMapping.name,
        revision: iamBulkImportMapping.revision,
        mapping: iamBulkImportMapping.mapping,
      })
      .from(iamBulkImportMapping)
      .where(scope)
      .orderBy(desc(iamBulkImportMapping.updatedAt))
      .limit(100);
  }

  async saveMappingTemplate(request: FastifyRequest, payload: unknown) {
    const body = asObject(payload);
    const operation = operationValue(body.operation);
    const actor = await this.operator(request, operation, true);
    const scope = await this.mappingScope(
      request,
      operation,
      body.category,
      true,
    );
    const name = typeof body.name === "string" ? body.name.trim() : "";
    if (!name || name.length > 80 || /\p{Cc}/u.test(name))
      throw new BadRequestException(
        "Enter a mapping name up to 80 characters.",
      );
    const mapping = importMapping(body.mapping);
    if (mapping.columns?.length !== bulkInputColumns[operation].length)
      throw new BadRequestException(
        "Inspect and map the source columns before saving.",
      );
    const returning = {
      id: iamBulkImportMapping.id,
      name: iamBulkImportMapping.name,
      revision: iamBulkImportMapping.revision,
      mapping: iamBulkImportMapping.mapping,
    };
    if (body.id === undefined) {
      const [created] = await this.db
        .insert(iamBulkImportMapping)
        .values({
          ownerId: actor.accountId,
          operation,
          category: categoryValue(body.category),
          name,
          mapping,
        })
        .returning(returning);
      return created;
    }
    if (
      typeof body.id !== "string" ||
      !uuidPattern.test(body.id) ||
      typeof body.revision !== "string" ||
      !uuidPattern.test(body.revision)
    )
      throw unavailable();
    const [updated] = await this.db
      .update(iamBulkImportMapping)
      .set({ name, mapping, revision: randomUUID(), updatedAt: new Date() })
      .where(
        and(
          scope,
          eq(iamBulkImportMapping.id, body.id),
          eq(iamBulkImportMapping.revision, body.revision),
        ),
      )
      .returning(returning);
    if (!updated)
      throw new ConflictException("Reopen the mapping before editing it.");
    return updated;
  }

  async deleteMappingTemplate(
    request: FastifyRequest,
    id: string,
    query: Record<string, string>,
  ) {
    if (!uuidPattern.test(id) || !uuidPattern.test(query.revision ?? ""))
      throw unavailable();
    const scope = await this.mappingScope(
      request,
      operationValue(query.operation),
      query.category,
      true,
    );
    const [removed] = await this.db
      .delete(iamBulkImportMapping)
      .where(
        and(
          scope,
          eq(iamBulkImportMapping.id, id),
          eq(iamBulkImportMapping.revision, query.revision!),
        ),
      )
      .returning({ id: iamBulkImportMapping.id });
    if (!removed) throw unavailable();
  }

  async drafts(
    request: FastifyRequest,
    draftId?: string,
    metadataOnly = false,
  ) {
    if (draftId && !uuidPattern.test(draftId)) throw unavailable();
    const actor = await this.auth.authenticatedAccess(request);
    const records = await this.db
      .select({
        id: iamBulkDraft.id,
        operation: iamBulkDraft.operation,
        name: iamBulkDraft.name,
        revision: iamBulkDraft.revision,
        updatedAt: iamBulkDraft.updatedAt,
        data:
          draftId && !metadataOnly
            ? iamBulkDraft.data
            : sql`jsonb_build_object('category', data -> 'category', 'gridFields', coalesce(data -> 'gridFields', '[]'::jsonb))`,
      })
      .from(iamBulkDraft)
      .where(
        and(
          eq(iamBulkDraft.ownerId, actor.accountId),
          draftId ? eq(iamBulkDraft.id, draftId) : undefined,
          sql`${iamBulkDraft.updatedAt} > now() - interval '30 days'`,
        ),
      )
      .orderBy(desc(iamBulkDraft.updatedAt))
      .limit(draftId ? 1 : 100);
    const scoped = records.filter((record) => {
      const operation = operationValue(record.operation);
      const category = categoryValue(asObject(record.data).category);
      return (
        allowed(actor, operation) &&
        (!category ||
          bulkOperations[operation].every((permission) =>
            actor.iamCategories(permission).includes(category),
          ))
      );
    });
    if (draftId && !metadataOnly && scoped[0]) {
      const stored = asObject(scoped[0].data);
      await this.checkPreparedFields(
        actor,
        categoryValue(stored.category),
        preparedGridFields(stored.gridFields),
      );
    }
    return scoped;
  }

  private async checkPreparedFields(
    actor: EffectiveAccess,
    category: BulkSettings["category"],
    fields: string[],
  ) {
    if (!fields.length) return;
    if (
      !category ||
      !actor.iamCategories("iam.identity.view").includes(category)
    )
      throw new ForbiddenException(
        "Choose an authorized identity category for additional grid fields.",
      );
    const standard = bulkOnboardingProfileFields(category);
    const custom = new Set(
      readableAttributes(await attributeDefinitions(this.db), actor, category)
        .filter(
          ({ sensitive, archived, importable }) =>
            !sensitive && !archived && importable,
        )
        .map(({ key }) => "Attribute: " + key),
    );
    if (
      fields.some((field) =>
        field.startsWith("Identity: ")
          ? !Object.hasOwn(standard, field.slice(10))
          : !custom.has(field),
      )
    )
      throw new ForbiddenException(
        "One or more prepared fields are unavailable under the current identity form.",
      );
  }

  async draftGridPage(request: FastifyRequest, id: string, rawPage?: string) {
    const [draft] = await this.drafts(request, id, true);
    if (!draft) throw unavailable();
    const page = positive(rawPage);
    const pageSize = 100;
    const actor = await this.auth.authenticatedAccess(request);
    const stored = asObject(draft.data);
    const fields = preparedGridFields(stored.gridFields);
    await this.checkPreparedFields(
      actor,
      categoryValue(stored.category),
      fields,
    );
    const {
      rows: [data],
    } = await this.db.execute<{
      revision: string;
      total: number;
      items: string[][];
      excludedRows: number[];
    }>(sql`
      select d.revision, jsonb_array_length(coalesce(d.data->'grid', '[]'::jsonb)) as total,
        coalesce((
          select jsonb_agg(entries.value order by entries.ordinality) from (
            select * from jsonb_array_elements(coalesce(d.data->'grid', '[]'::jsonb)) with ordinality
            where ordinality > ${(page - 1) * pageSize} order by ordinality limit ${pageSize}
          ) entries
        ), '[]'::jsonb) as items,
        coalesce((select jsonb_agg(value::integer - ${(page - 1) * pageSize}::integer)
          from jsonb_array_elements_text(coalesce(d.data->'excludedRows', '[]'::jsonb))
          where value::integer >= ${(page - 1) * pageSize} and value::integer < ${page * pageSize}), '[]'::jsonb) as "excludedRows"
      from ${iamBulkDraft} d where d.id = ${id} and d.owner_id = ${actor.accountId}
        and d.revision = ${draft.revision} and d.updated_at > now() - interval '30 days'
    `);
    if (!data)
      throw new ConflictException("The draft changed. Reload its records.");
    return {
      ...data,
      page,
      pageSize,
      fields: preparedGridFields(asObject(draft.data).gridFields),
    };
  }

  async saveDraftGridPage(
    request: FastifyRequest,
    id: string,
    payload: unknown,
  ) {
    const [draft] = await this.drafts(request, id, true);
    if (!draft) throw unavailable();
    const body = asObject(payload);
    const operation = operationValue(draft.operation);
    const actor = await this.operator(request, operation, true);
    const page = body.page;
    if (
      typeof page !== "number" ||
      !Number.isInteger(page) ||
      page < 1 ||
      page > 101 ||
      typeof body.revision !== "string" ||
      !uuidPattern.test(body.revision) ||
      !Array.isArray(body.grid) ||
      body.grid.length > 100
    )
      throw new BadRequestException(
        "Save a draft record page of up to 100 rows with its current revision.",
      );
    const password = bulkInputColumns[operation].findIndex(
      (heading) => heading === "Temporary Password",
    );
    const fields = preparedGridFields(asObject(draft.data).gridFields);
    await this.checkPreparedFields(
      actor,
      categoryValue(asObject(draft.data).category),
      fields,
    );
    const grid = body.grid.length
      ? readGrid(body.grid, operation, fields).map((record) =>
          gridRecordCells(record, fields).map((value, index) =>
            index === password ? "" : value,
          ),
        )
      : [];
    const revision = randomUUID();
    const offset = (page - 1) * 100;
    const excluded = [
      ...new Set(
        Array.isArray(body.excludedRows)
          ? body.excludedRows
              .filter(
                (index): index is number =>
                  Number.isInteger(index) && index >= 0 && index < grid.length,
              )
              .map((index) => index + offset)
          : [],
      ),
    ];
    const {
      rows: [saved],
    } = await this.db.execute<{ revision: string }>(sql`
      update ${iamBulkDraft} d
      set revision = ${revision}, updated_at = now(), data = jsonb_set(jsonb_set(d.data, '{grid}',
        coalesce((
          select jsonb_agg(value order by ordinality) from jsonb_array_elements(coalesce(d.data->'grid','[]'::jsonb)) with ordinality
          where ordinality <= ${offset}
        ), '[]'::jsonb) || ${JSON.stringify(grid)}::jsonb || coalesce((
          select jsonb_agg(value order by ordinality) from jsonb_array_elements(coalesce(d.data->'grid','[]'::jsonb)) with ordinality
          where ordinality > ${offset + 100}
        ), '[]'::jsonb)
      ), '{excludedRows}',
        coalesce((select jsonb_agg(value::integer) from jsonb_array_elements_text(coalesce(d.data->'excludedRows','[]'::jsonb))
          where value::integer < ${offset}), '[]'::jsonb) || ${JSON.stringify(excluded)}::jsonb ||
        coalesce((select jsonb_agg(value::integer + ${grid.length}::integer - 100)
          from jsonb_array_elements_text(coalesce(d.data->'excludedRows','[]'::jsonb))
          where value::integer >= ${offset + 100}), '[]'::jsonb)
      )
      where d.id = ${id} and d.owner_id = ${actor.accountId} and d.operation = ${operation}
        and d.revision = ${body.revision} and d.updated_at > now() - interval '30 days'
        and jsonb_array_length(coalesce(d.data->'grid','[]'::jsonb)) >= ${offset}
        and ${grid.length}::integer + ${offset}::integer
          + greatest(0, jsonb_array_length(coalesce(d.data->'grid','[]'::jsonb)) - ${offset + 100}) <= ${maxBulkRows}
      returning revision
    `);
    if (!saved)
      throw new ConflictException(
        "Reload the draft page or reduce the operation to 10,000 prepared records.",
      );
    return this.draftGridPage(request, id, String(page));
  }

  async saveDraft(request: FastifyRequest, id: string, payload: unknown) {
    if (!uuidPattern.test(id)) throw unavailable();
    const body = asObject(payload);
    const operation = operationValue(body.operation);
    const actor = await this.operator(request, operation, true);
    const data = asObject(body.data);
    const category = categoryValue(data.category);
    if (
      category &&
      !bulkOperations[operation].every((permission) =>
        actor.iamCategories(permission).includes(category),
      )
    )
      throw new ForbiddenException("Access denied");
    const name = typeof body.name === "string" ? body.name.trim() : "";
    if (!name || name.length > 80 || /\p{Cc}/u.test(name))
      throw new BadRequestException("Enter a draft name up to 80 characters.");
    const grid = data.grid === undefined ? [] : data.grid;
    if (!Array.isArray(grid))
      throw new BadRequestException("Enter valid draft rows.");
    const fields = [
      "commonUnit",
      "commonYear",
      "onboardingProfile",
      "onboardingScope",
      "profileId",
      "removeProfileId",
      "scope",
      "startsAt",
      "expiresAt",
      "wardExpiry",
      "sourceName",
      "formRevision",
      "reportingReference",
    ];
    const settings = Object.fromEntries(
      fields.flatMap((key) => {
        const value = data[key];
        return typeof value === "string" && value.length <= 256
          ? [[key, value]]
          : [];
      }),
    );
    const gridFields = preparedGridFields(data.gridFields);
    await this.checkPreparedFields(actor, category, gridFields);
    const validated = grid.length ? readGrid(grid, operation, gridFields) : [];
    const commonProfile =
      category && operation === "create"
        ? bulkSettings({
            operation,
            category,
            commonProfile: data.commonProfile,
          }).commonProfile
        : undefined;
    const excluded = new Set(
      Array.isArray(data.excludedRows)
        ? data.excludedRows.filter(
            (index): index is number =>
              Number.isInteger(index) && index >= 0 && index < grid.length,
          )
        : [],
    );
    const passwordIndex = bulkInputColumns[operation].findIndex(
      (label) => label === "Temporary Password",
    );
    const savedAction = bulkSettings({
      operation,
      category: category ?? (operation === "create" ? "student" : undefined),
      reasonCode: data.reasonCode,
      combinedLifecycle: data.combinedLifecycle,
      grants: operation === "grant" ? data.grants : undefined,
      revokeAllDirect: data.revokeAllDirect,
    });
    const safe = {
      ...settings,
      category: category ?? "",
      combined: operation === "update" && data.combined === true,
      combinedLifecycle: savedAction.combinedLifecycle,
      grants: savedAction.grants,
      revokeAllDirect: savedAction.revokeAllDirect,
      commonProfile,
      gridMode: data.gridMode === true,
      columnMode: data.columnMode === true,
      mapping: importMapping(data.mapping),
      additionalUnits:
        typeof data.additionalUnits === "string" &&
        data.additionalUnits.length <= 650
          ? data.additionalUnits
          : "",
      wardIds:
        typeof data.wardIds === "string" && data.wardIds.length <= 2600
          ? data.wardIds
          : "",
      wardKind: data.wardKind === "guardian" ? "guardian" : "parent",
      selection:
        data.selection === undefined || operation === "create"
          ? undefined
          : selectionValue(data.selection),
      reasonCode: savedAction.reasonCode,
      scopeCategories: Array.isArray(data.scopeCategories)
        ? [...new Set(data.scopeCategories.map(categoryValue).filter(Boolean))]
        : [],
      excludedRows: validated.flatMap(({ number }, index) =>
        excluded.has(number - 1) ? [index] : [],
      ),
      gridFields,
      grid: validated.map((record) =>
        gridRecordCells(record, gridFields).map((value, index) =>
          index === passwordIndex ? "" : value,
        ),
      ),
    };
    if (
      body.revision !== undefined &&
      (typeof body.revision !== "string" || !uuidPattern.test(body.revision))
    )
      throw new BadRequestException("Provide a valid draft revision.");
    const revision = randomUUID();
    const updatedAt = new Date();
    const [record] = await this.db.transaction(async (tx) => {
      await tx.execute(
        sql`select pg_advisory_xact_lock(hashtextextended(${"bulk-draft:" + actor.accountId}, 0))`,
      );
      await tx
        .delete(iamBulkDraft)
        .where(
          and(
            eq(iamBulkDraft.ownerId, actor.accountId),
            sql`${iamBulkDraft.updatedAt} <= now() - interval '30 days'`,
          ),
        );
      if (!body.revision) {
        const limit = await tx
          .select({ id: iamBulkDraft.id })
          .from(iamBulkDraft)
          .where(eq(iamBulkDraft.ownerId, actor.accountId))
          .offset(99)
          .limit(1);
        if (limit.length)
          throw new ConflictException(
            "Delete an unused draft before creating another. Each owner can keep up to 100 drafts.",
          );
      }
      return typeof body.revision === "string" &&
        uuidPattern.test(body.revision)
        ? tx
            .update(iamBulkDraft)
            .set({ name, data: safe, revision, updatedAt })
            .where(
              and(
                eq(iamBulkDraft.id, id),
                eq(iamBulkDraft.ownerId, actor.accountId),
                eq(iamBulkDraft.operation, operation),
                eq(iamBulkDraft.revision, body.revision),
                sql`${iamBulkDraft.updatedAt} > now() - interval '30 days'`,
              ),
            )
            .returning({ revision: iamBulkDraft.revision })
        : tx
            .insert(iamBulkDraft)
            .values({
              id,
              ownerId: actor.accountId,
              operation,
              name,
              revision,
              updatedAt,
              data: safe,
            })
            .onConflictDoNothing()
            .returning({ revision: iamBulkDraft.revision });
    });
    if (!record)
      throw new ConflictException(
        "This draft changed or expired. Reopen it before saving.",
      );
    return { id, operation, name, revision, updatedAt, data: safe };
  }

  async deleteDraft(request: FastifyRequest, id: string, revision: string) {
    if (!uuidPattern.test(id) || !uuidPattern.test(revision))
      throw unavailable();
    const actor = await this.auth.authenticatedAccess(request);
    const [record] = await this.drafts(request, id);
    if (!record) throw unavailable();
    await this.operator(request, operationValue(record.operation), true);
    const removed = await this.db
      .delete(iamBulkDraft)
      .where(
        and(
          eq(iamBulkDraft.id, id),
          eq(iamBulkDraft.ownerId, actor.accountId),
          eq(iamBulkDraft.revision, revision),
        ),
      )
      .returning({ id: iamBulkDraft.id });
    if (!removed.length)
      throw new ConflictException(
        "This draft changed. Reopen it before deleting.",
      );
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
    if (settings.wards?.length || settings.reportingReference)
      throw new BadRequestException(
        "Choose wards when reusing the configuration.",
      );
    if (settings.commonProfile && Object.keys(settings.commonProfile).length)
      throw new BadRequestException(
        "Enter common identity field values when reusing the configuration.",
      );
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
    csv = false,
    studio = false,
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
      const form =
        settings.operation === "create"
          ? await this.onboardingForm(request, settings.category)
          : undefined;
      const hidden = new Set(
        (form?.fields ?? [])
          .filter((field) => field.hidden)
          .map(({ field }) => field),
      );
      const eligible = Object.values(
        identityProfileFields(settings.category),
      ).flatMap((section) =>
        Object.entries(section).flatMap(([key, [label, input, sensitive]]) =>
          sensitive || hidden.has(key) ? [] : [{ key, label, input }],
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
              sql`${organizationalUnit.archivedAt} is null and ${settings.category}::identity_category = any(${organizationalUnit.applicableCategories})
        and ${organizationalUnit.applicableCategories} <@ ARRAY[${sql.join(
          orgScope.map((category) => sql`${category}`),
          sql`,`,
        )}]::identity_category[]`,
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
          ((settings.operation === "create" ||
            settings.operation === "update") &&
          settings.category === "parent"
            ? parentWardColumns.length +
              Number(studio && settings.operation === "create")
            : 0) -
          (includeOverrides ? 5 : 0),
      ),
      fields,
      affiliations,
      includeReset,
      includeOverrides && settings.operation === "update",
      csv,
      studio,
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
      return await inspectWorkbookColumns(body.workbook, {
        csv: body.fileFormat === "csv",
        delimiter: body.delimiter,
        headerRow: body.headerRow,
      });
    } finally {
      this.validating--;
    }
  }

  async correctionCells(request: FastifyRequest, id: string, number: number) {
    if (!Number.isInteger(number) || number < 1 || number > maxBulkRows + 50)
      throw unavailable();
    const { actor, batch } = await this.find(request, id, false);
    if (batch.actorId !== actor.accountId) throw unavailable();
    if (batch.status === "processing")
      throw new ConflictException("Wait for this operation to finish.");
    const [row] = await this.db
      .select()
      .from(iamBatchRow)
      .where(
        and(
          eq(iamBatchRow.batchId, id),
          eq(iamBatchRow.number, number),
          eq(iamBatchRow.status, "invalid"),
        ),
      );
    const cells = row ? rowInput(row)?.correctionCells : undefined;
    if (!row || !cells || !correctableRowCodes.has(row.code as RowCode))
      throw unavailable();
    return { cells };
  }

  async correctRowsInPlace(
    request: FastifyRequest,
    id: string,
    payload: unknown,
  ) {
    const { batch, actor } = await this.find(request, id, true);
    if (batch.actorId !== actor.accountId) throw unavailable();
    if (batch.status !== "ready" || batch.expiresAt <= new Date())
      throw new ConflictException(
        "Rows can only be corrected while the review is still active.",
      );
    const body = asObject(payload);
    if (!Array.isArray(body.rows) || !body.rows.length || body.rows.length > 50)
      throw new BadRequestException("Provide 1 to 50 rows to correct.");
    const operation = batch.operation as BulkOperation;
    const settings = configuration(batch);
    const parsed = body.rows.map((item) => {
      const rowObj = asObject(item);
      const num = Number(rowObj.number);
      if (!Number.isInteger(num) || num < 1)
        throw new BadRequestException("Provide a valid row number.");
      const [gridRow] = readGrid([rowObj.cells], operation);
      if (!gridRow) throw new BadRequestException("Provide valid row cells.");
      return { number: num, cells: gridRow.cells };
    });
    const numbers = parsed.map((r) => r.number);
    const [permission] = bulkOperations[operation];
    const result = await this.auth.review(
      request,
      permission,
      async (authority, tx) => {
        const existingRows = await tx
          .select()
          .from(iamBatchRow)
          .where(
            and(
              eq(iamBatchRow.batchId, id),
              inArray(iamBatchRow.number, numbers),
            ),
          );
        const byNumber = new Map(existingRows.map((r) => [r.number, r]));
        const records = parsed.map(({ number, cells }) => {
          const existing = byNumber.get(number);
          if (!existing || existing.status !== "invalid")
            throw new ConflictException(
              `Row ${number} is no longer awaiting correction.`,
            );
          const prevInput = rowInput(existing);
          return {
            number,
            cells,
            profile: prevInput?.profile,
            attributes: prevInput?.attributeCells
              ? prevInput.attributeCells
              : prevInput?.attributes
                ? Object.fromEntries(
                    Object.entries(prevInput.attributes).flatMap(([k, v]) =>
                      v == null
                        ? []
                        : [[k, Array.isArray(v) ? v.join("|") : String(v)]],
                    ),
                  )
                : undefined,
          };
        });
        const refs = parsed
          .map(({ cells }) => (cells[0] ?? "").trim())
          .filter(Boolean);
        const targets =
          operation !== "create" && refs.length
            ? await selectedTargets(
                tx,
                authority.actor,
                { mode: "selected", ids: refs },
                this.auth.isDevelopment,
              )
            : [];
        return validateRows(
          tx,
          authority,
          this.assignments,
          settings,
          records,
          targets,
          false,
          false,
        );
      },
    );
    await this.db.transaction(async (tx) => {
      const [current] = await tx
        .select()
        .from(iamBatch)
        .where(eq(iamBatch.id, id))
        .for("update");
      if (
        !current ||
        current.status !== "ready" ||
        current.expiresAt <= new Date()
      )
        throw new ConflictException("This review is no longer editable.");
      for (const validated of result.rows) {
        await tx
          .update(iamBatchRow)
          .set({
            status: validated.status,
            code: validated.code ?? null,
            input: validated.input ?? null,
            targetAccountId: validated.input?.accountId ?? null,
          })
          .where(
            and(
              eq(iamBatchRow.batchId, id),
              eq(iamBatchRow.number, validated.number),
            ),
          );
        if (credentialOperation(operation) && validated.status === "ready") {
          this.credentials.setRow(
            id,
            validated.number,
            validated.password,
            validated.generatedCredential,
          );
        }
      }
      await tx
        .update(iamBatch)
        .set({
          settings: { ...configuration(current), reviewRevision: randomUUID() },
        })
        .where(eq(iamBatch.id, id));
    });
    return this.details(request, id);
  }

  async prepareGridImport(request: FastifyRequest, payload: unknown) {
    const body = asObject(payload);
    const settings = bulkSettings(body);
    const actor = await this.operator(request, settings.operation, true);
    if (
      settings.category &&
      !bulkOperations[settings.operation].every((permission) =>
        actor.iamCategories(permission).includes(settings.category!),
      )
    )
      throw new ForbiddenException("Access denied");
    if (typeof body.workbook !== "string")
      throw new BadRequestException(
        "Choose the source file before preparing it.",
      );
    if (body.fileFormat === "csv" && body.columnMapping === undefined)
      throw new BadRequestException("Map the CSV columns first.");
    if (this.validating >= 2)
      throw new HttpException(
        "Other workbooks are being reviewed. Try again shortly.",
        429,
      );
    this.validating++;
    try {
      const records =
        body.columnMapping === undefined
          ? await readWorkbook(
              body.workbook,
              settings.operation,
              settings.category,
            )
          : await readMappedWorkbook(
              body.workbook,
              settings.operation,
              body.columnMapping,
              {
                csv: body.fileFormat === "csv",
                delimiter: body.delimiter,
              },
            );
      if (body.previewTransforms === true) {
        const password = bulkInputColumns[settings.operation].findIndex(
          (label) => label === "Temporary Password",
        );
        return {
          sample: records
            .filter(({ sourceCells }) => sourceCells)
            .slice(0, 5)
            .map(({ number, cells, sourceCells }) => ({
              number,
              changes: cells.flatMap((value, index) =>
                index === password || value === sourceCells?.[index]
                  ? []
                  : [
                      {
                        field: bulkInputColumns[settings.operation][index],
                        before: sourceCells?.[index] ?? "",
                        after: value,
                      },
                    ],
              ),
            })),
        };
      }
      const issue = records.find(({ invalidCell }) => invalidCell);
      if (issue)
        throw new BadRequestException(
          "Prepare row " +
            issue.number +
            " using plain text or the supported date format first.",
        );
      if (
        records.some(
          ({
            operation,
            wardFields,
            relatedWards,
            existingPersonReference,
            resetInput,
          }) =>
            Object.values(operation ?? {}).some(Boolean) ||
            wardFields?.some(Boolean) ||
            relatedWards?.length ||
            existingPersonReference ||
            resetInput,
        )
      )
        throw new BadRequestException(
          "Review related records and combined actions from the original source to preserve those instructions.",
        );
      const fields = preparedGridFields([
        ...new Set(
          records.flatMap(({ attributes, profile }) => [
            ...Object.keys(attributes ?? {}).map((key) => "Attribute: " + key),
            ...Object.keys(profile ?? {}).map((key) => "Identity: " + key),
          ]),
        ),
      ]);
      await this.checkPreparedFields(actor, settings.category, fields);
      const password = bulkInputColumns[settings.operation].findIndex(
        (label) => label === "Temporary Password",
      );
      return {
        fields,
        rows: records.map((record) =>
          gridRecordCells(record, fields).map((cell, index) =>
            index === password ? "" : cell,
          ),
        ),
        credentialsRemoved: password >= 0,
      };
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
        gridFields: body.gridFields,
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
    settings.studioReview = body.studioReview === true;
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
      const gridFields = preparedGridFields(body.gridFields);
      await this.checkPreparedFields(actor, settings.category, gridFields);
      const grid =
        body.grid === undefined
          ? undefined
          : readGrid(body.grid, settings.operation, gridFields);
      const excluded = new Set<number>();
      if (body.excludedGridRows !== undefined) {
        if (
          !grid ||
          !Array.isArray(body.excludedGridRows) ||
          body.excludedGridRows.length > maxBulkRows ||
          body.excludedGridRows.some(
            (number) =>
              !Number.isInteger(number) || number < 1 || number > maxBulkRows,
          )
        )
          throw new BadRequestException(
            "Choose valid prepared grid row numbers to exclude.",
          );
        for (const number of body.excludedGridRows) excluded.add(number);
      }
      const sharedPassword = body.sharedTemporaryPassword;
      if (
        sharedPassword !== undefined &&
        (!credentialOperation(settings.operation) ||
          typeof sharedPassword !== "string" ||
          sharedPassword.length < 8 ||
          sharedPassword.length > 256 ||
          sharedPassword === "GENERATE")
      )
        throw new BadRequestException(
          "Enter a valid shared temporary password for onboarding or reset.",
        );
      const generateCredentials = body.generateCredentials === true;
      if (body.fileFormat === "csv" && body.columnMapping === undefined)
        throw new BadRequestException(
          "Inspect the CSV and map its columns first.",
        );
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
                { csv: body.fileFormat === "csv", delimiter: body.delimiter },
              )
          : undefined);
      if (settings.revokeAllDirect && (file || !selection))
        throw new BadRequestException(
          "Select the accounts in Central Directory before listing all direct assignments.",
        );
      if (
        !file &&
        settings.operation === "update" &&
        !settings.affiliationUnitId &&
        !settings.profileId &&
        !settings.removeProfileId &&
        !settings.combinedLifecycle &&
        !settings.wards?.length
      )
        throw new BadRequestException(
          "Choose an affiliation or access profile, or upload the records to update.",
        );
      if (
        !file &&
        (!selection ||
          (credentialOperation(settings.operation) &&
            !generateCredentials &&
            !sharedPassword))
      )
        throw new BadRequestException("Upload the completed Excel template.");
      const [permission, individual] = bulkOperations[settings.operation];
      if (settings.operation === "create" && settings.category) {
        const form = await this.onboardingForm(request, settings.category);
        if (
          typeof body.formRevision === "string" &&
          body.formRevision !== form.revision
        )
          throw new ConflictException(
            "The onboarding form changed. Load its current fields and review the records again.",
          );
        settings.formRevision = form.revision;
        const hidden = new Set(
          form.fields.filter(({ hidden }) => hidden).map(({ field }) => field),
        );
        if (
          Object.keys(settings.commonProfile ?? {}).some((field) =>
            hidden.has(field),
          ) ||
          file?.some(({ profile }) =>
            Object.entries(profile ?? {}).some(
              ([key, value]) => hidden.has(key) && value.trim(),
            ),
          )
        )
          throw new BadRequestException(
            "Remove values for fields hidden by the current onboarding form.",
          );
        settings.commonProfile = {
          ...Object.fromEntries(
            form.fields
              .filter(({ defaultValue }) => defaultValue)
              .map(({ field, defaultValue }) => [field, defaultValue]),
          ),
          ...settings.commonProfile,
        };
      }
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
          let records: WorkbookRow[] =
            file ??
            targets.map((target, index) => ({
              number: index + 1,
              cells: [target.reference],
            }));
          if (typeof sharedPassword === "string") {
            const index = settings.operation === "create" ? 3 : 1;
            records = records.map((record) => {
              if (record.cells[index]) return record;
              const cells = [...record.cells];
              cells[index] = sharedPassword;
              return { ...record, cells };
            });
          }
          if (settings.grants?.length) {
            const size = records.reduce(
              (count, row) =>
                count + (row.cells[1]?.trim() ? 1 : settings.grants!.length),
              0,
            );
            if (size > maxBulkRows)
              throw new BadRequestException(
                "Select up to 10,000 resulting assignment records.",
              );
            records = records
              .map((row) => ({ ...row, originNumber: row.number }))
              .flatMap((row) =>
                row.cells[1]?.trim()
                  ? [row]
                  : settings.grants!.map((grant) => ({
                      ...row,
                      cells: [
                        row.cells[0] ?? "",
                        grant.profileId,
                        grant.scope,
                        grant.startsAt ?? "",
                        grant.expiresAt ?? "",
                      ],
                    })),
              )
              .map((row, index) => ({ ...row, number: index + 1 }));
          }
          if (settings.revokeAllDirect && targets.length) {
            const references = new Map(
              targets.map(({ accountId, reference }) => [accountId, reference]),
            );
            const selected = await tx
              .select({
                id: accessAssignment.id,
                accountId: accessAssignment.accountId,
              })
              .from(accessAssignment)
              .innerJoin(
                accessProfile,
                eq(accessProfile.id, accessAssignment.profileId),
              )
              .where(
                and(
                  inArray(accessAssignment.accountId, [...references.keys()]),
                  sql`${accessProfile.kind} <> 'baseline'`,
                  sql`${accessProfile.policy} <> 'protected' and ${accessProfile.id} not in ('iam.manager', 'iam.analyst')`,
                  sql`${accessAssignment.sourceAssignmentId} is null and ${accessAssignment.revokedAt} is null
                  and (${accessAssignment.expiresAt} is null or ${accessAssignment.expiresAt} > statement_timestamp())
                  and not exists (select 1 from ${assistantRelationship} r where r.assignment_id = ${accessAssignment.id})`,
                ),
              )
              .orderBy(accessAssignment.id)
              .limit(maxBulkRows + 1);
            if (selected.length > maxBulkRows)
              throw new BadRequestException(
                "Narrow the selection to 10,000 direct assignments.",
              );
            records = selected.map(({ id, accountId }, index) => ({
              number: index + 1,
              cells: [references.get(accountId)!, id],
            }));
          }
          if (!records.length)
            throw new BadRequestException(
              "Select at least one authorized account.",
            );
          const validation = await validateRows(
            tx,
            authority,
            this.assignments,
            settings,
            records.filter(
              ({ number, originNumber }) =>
                !excluded.has(originNumber ?? number),
            ),
            targets,
            Boolean(selection),
            generateCredentials,
          );
          for (const record of records) {
            if (excluded.has(record.originNumber ?? record.number))
              validation.rows.push({
                number: record.number,
                status: "skipped",
                code: "draft_exclusion",
              });
          }
          return { ...validation, ids: selectionIds(targets) };
        },
      );
      return await this.store(
        actor.accountId,
        settings,
        grid
          ? body.filename
            ? safeSource(body.filename)
            : "Editable grid"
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
              reviewRevision: randomUUID(),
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
      reviewRevision: configuration(batch).reviewRevision,
      processingStartedAt: configuration(batch).processingStartedAt,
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
    const email =
      input?.profile?.institutionalEmail ??
      input?.profile?.personalEmail ??
      input?.profile?.email;
    const affiliation = input?.affiliationLabel ?? input?.organizationCode;
    const employeeRef = input?.profile?.employeeReference;
    return {
      number: row.number,
      reference: input?.reference,
      detail: input
        ? [
            input.previousFullName
              ? input.previousFullName + " → " + input.fullName
              : input.fullName,
            email,
            input.username,
            affiliation,
            employeeRef ? "ID: " + employeeRef : undefined,
            input.originalYear && !employeeRef
              ? String(input.originalYear)
              : undefined,
            input.idPattern && !row.resultReference
              ? "Format: " + input.idPattern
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
      message:
        input?.issueMessage ??
        (code
          ? rowMessages[code]
          : row.status === "succeeded"
            ? row.resultReference
              ? `Completed (${row.resultReference})`
              : "Completed"
            : undefined),
    };
  }

  async rows(
    request: FastifyRequest,
    id: string,
    query: { page?: string; status?: string; code?: string; search?: string },
  ): Promise<BulkPage<BulkRow>> {
    const { actor, batch } = await this.find(request, id);
    const allowed = actor.iamCategories("iam.user-access.view");
    const page = positive(query.page);
    const search = query.search?.trim().slice(0, 128).toLowerCase();
    const where = and(
      eq(iamBatchRow.batchId, id),
      query.status ? eq(iamBatchRow.status, query.status) : undefined,
      query.code ? eq(iamBatchRow.code, query.code) : undefined,
      search
        ? sql`position(${search} in lower(concat_ws(' ', ${iamBatchRow.number}::text,
        ${iamBatchRow.code}, ${iamBatchRow.input}->>'reference', ${iamBatchRow.input}->>'fullName'))) > 0`
        : undefined,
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
          canCorrect:
            batch.actorId === actor.accountId &&
            row.status === "invalid" &&
            Boolean(input?.correctionCells),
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

  async identityImpact(
    request: FastifyRequest,
    batchId: string,
    number: number,
  ) {
    const { batch, actor } = await this.find(request, batchId);
    if (
      !Number.isInteger(number) ||
      number < 1 ||
      number > maxBulkRows + 50 ||
      (batch.operation !== "update" && batch.operation !== "create")
    )
      throw unavailable();
    const [record] = await this.db
      .select()
      .from(iamBatchRow)
      .where(
        and(eq(iamBatchRow.batchId, batchId), eq(iamBatchRow.number, number)),
      );
    const input = record && rowInput(record);
    if (
      !input?.category ||
      !actor.iamCategories("iam.identity.view").includes(input.category) ||
      (record.status !== "ready" && record.status !== "skipped")
    )
      throw unavailable();
    const [account] = input.accountId
      ? await this.db
          .select({
            revision: identity.revision,
            attributes: identity.attributes,
            profile: identity.profile,
          })
          .from(identity)
          .where(
            and(
              eq(identity.userId, input.accountId),
              actor.whereIamAccounts(
                "iam.directory.view",
                sql`${identity.category}`,
              ),
            ),
          )
      : [];
    if (input.accountId && account?.revision !== input.revision) throw stale();
    const standard = Object.assign(
      {},
      ...Object.values(identityProfileFields(input.category)),
    );
    const changes: { field: string; before: unknown; after: unknown }[] = [];
    if (
      input.fullName &&
      (batch.operation === "create" || input.previousFullName !== undefined) &&
      input.fullName !== input.previousFullName
    )
      changes.push({
        field: "Full name",
        before: input.previousFullName ?? null,
        after: input.fullName,
      });
    if (input.idPattern)
      changes.push({
        field: "Provisional University ID",
        before: null,
        after: input.idPattern,
      });
    if (input.username && batch.operation === "create")
      changes.push({
        field: "Proposed username",
        before: null,
        after: input.username,
      });
    for (const [key, value] of Object.entries(input.profile ?? {})) {
      const field = Object.hasOwn(standard, key) ? standard[key] : undefined;
      if (field && !field[2])
        changes.push({
          field: field[0],
          before: account?.profile[key] ?? null,
          after: value || null,
        });
    }
    if (input.attributes) {
      const definitions = readableAttributes(
        await attributeDefinitions(this.db),
        actor,
        input.category,
      );
      for (const field of definitions) {
        if (!field.sensitive && Object.hasOwn(input.attributes, field.key))
          changes.push({
            field: field.label,
            before: account?.attributes[field.key] ?? null,
            after: input.attributes[field.key],
          });
      }
    }
    if (input.affiliationLabel || input.organizationCode)
      changes.push({
        field: "Affiliation to add",
        before: null,
        after: input.affiliationLabel ?? input.organizationCode,
      });
    if (input.wards?.length)
      changes.push({
        field: "Authorized wards to add",
        before: null,
        after: input.wards.length,
      });
    return { changes, reference: input.reference };
  }

  async batchImpact(
    request: FastifyRequest,
    id: string,
    pageNumber?: string,
    filter?: string,
    searchText?: string,
  ) {
    const { batch, actor } = await this.find(request, id);
    const page = positive(pageNumber);
    const pageSize = 25;
    const search = searchText?.trim().slice(0, 128).toLowerCase();
    const visibleStatuses =
      filter === "all"
        ? ["ready", "skipped", "invalid", "failed", "succeeded"]
        : filter &&
            ["ready", "skipped", "invalid", "failed", "succeeded"].includes(
              filter,
            )
          ? [filter]
          : ["ready", "skipped"];
    const where = and(
      eq(iamBatchRow.batchId, id),
      inArray(iamBatchRow.status, visibleStatuses),
      search
        ? sql`position(${search} in lower(concat_ws(' ', ${iamBatchRow.number}::text,
        ${iamBatchRow.code}, ${iamBatchRow.input}->>'reference', ${iamBatchRow.input}->>'fullName'))) > 0`
        : undefined,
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
    const accounts = [
      ...new Set(
        rows.flatMap((row) => {
          const input = rowInput(row);
          const relevant =
            batch.operation === "deactivate" ||
            batch.operation === "suspend" ||
            batch.operation === "reactivate" ||
            batch.operation === "reset" ||
            input?.combinedLifecycle ||
            input?.resetPassword;
          return relevant &&
            input?.accountId &&
            input.category &&
            allowedAccess.has(input.category)
            ? [input.accountId]
            : [];
        }),
      ),
    ];
    const consequenceCounts = new Map<
      string,
      {
        accountId: string;
        sessions: number;
        activeAssignments: number;
        delegations: number;
        responsibilities: number;
      }
    >();
    if (accounts.length) {
      const { rows: results } = await this.db.execute<{
        accountId: string;
        sessions: number;
        activeAssignments: number;
        delegations: number;
        responsibilities: number;
      }>(sql`
        select subject.user_id as "accountId",
          case when ${actor.accountId === batch.actorId} then (
            select count(*)::int from ${session} s where s.user_id = subject.user_id and s.expires_at > now()
          ) else 0 end as sessions,
          (select count(*)::int from ${accessAssignment} a where a.account_id = subject.user_id
            and a.revoked_at is null and (a.expires_at is null or a.expires_at > now())) as "activeAssignments",
          (select count(*)::int from ${accessAssignment} a join ${accessAssignment} source on source.id = a.source_assignment_id
            join ${identity} recipient on recipient.user_id = a.account_id
            where source.account_id = subject.user_id and a.revoked_at is null and a.expires_at > now()
            and ${actor.whereIamAccounts("iam.user-access.view", sql`recipient.category`)}
            and (not recipient.synthetic or ${this.auth.isDevelopment})) as delegations,
          (select count(*)::int from ${responsibility} r where r.account_id = subject.user_id and r.ended_at is null
            and ${actor.whereIamAccounts("iam.assistant.manage", sql`subject.category`)}) as responsibilities
        from ${identity} subject
        where subject.user_id in (${sql.join(
          accounts.map((id) => sql`${id}`),
          sql`,`,
        )})
          and ${actor.whereIamAccounts("iam.user-access.view", sql`subject.category`)}
      `);
      for (const result of results)
        consequenceCounts.set(result.accountId, result);
    }
    const items = rows.map((row) => {
      const input = rowInput(row);
      const changes: string[] = [];
      if (row.code)
        changes.push(
          input?.issueMessage ?? rowMessages[row.code as RowCode] ?? row.code,
        );
      if (input?.idPattern)
        changes.push("Provisional University ID: " + input.idPattern);
      if (input?.username && batch.operation === "create")
        changes.push("Proposed username: " + input.username);
      if (input?.category && batch.operation === "create")
        changes.push("Default access: " + input.category);
      if (input && batch.operation === "reset")
        changes.push("Revoke sessions and require password change");
      if (input && batch.operation === "suspend")
        changes.push("Revoke sessions and preserve assignments");
      if (input && batch.operation === "reactivate")
        changes.push("Restore sign-in with current valid assignments");
      if (input && batch.operation === "deactivate")
        changes.push(
          "Revoke sessions and assignments and preserve identity history",
        );
      const consequences = input?.accountId
        ? consequenceCounts.get(input.accountId)
        : undefined;
      if (consequences) {
        const action = input?.combinedLifecycle ?? batch.operation;
        if (actor.accountId === batch.actorId && action !== "reactivate")
          changes.push(consequences.sessions + " current sessions");
        if (
          action === "deactivate" ||
          action === "suspend" ||
          action === "reactivate"
        )
          changes.push(
            consequences.activeAssignments +
              " current or scheduled assignments",
          );
        if (action === "deactivate" && consequences.delegations)
          changes.push(
            consequences.delegations + " visible dependent delegations",
          );
        if (
          (action === "deactivate" || action === "suspend") &&
          consequences.responsibilities
        )
          changes.push(
            consequences.responsibilities + " active responsibilities",
          );
      }
      if (input?.combinedLifecycle)
        changes.push("Account lifecycle: " + input.combinedLifecycle);
      if (input?.additionalUnits?.length)
        changes.push(
          "Add " +
            input.additionalUnits.length +
            " organizational affiliations",
        );
      if (input?.existingPersonAccount)
        changes.push(
          "Separate Parent account linked to an existing institutional person",
        );
      if (input?.reportingAccount)
        changes.push("Create authorized reporting relationship");
      if (input?.wards?.length)
        changes.push(
          `${input.wards.length} existing student relationship(s) will be created`,
        );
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
      if (input?.revocationKind)
        changes.push("Revoke " + input.revocationKind + " assignment");
      if (input?.removalProfileName)
        changes.push(`Revoke: ${input.removalProfileName}`);
      return {
        number: row.number,
        reference: input?.reference,
        fullName: input?.fullName ?? input?.previousFullName,
        category: input?.category,
        status: row.status,
        changes,
        canEditExclusion: row.code !== "draft_exclusion",
        canInspectIdentity: Boolean(
          (batch.operation === "create" || batch.operation === "update") &&
          input?.category &&
          actor.iamCategories("iam.identity.view").includes(input.category) &&
          (row.status === "ready" || row.status === "skipped"),
        ),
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
    await this.db.transaction(async (tx) => {
      const [current] = await tx
        .select()
        .from(iamBatch)
        .where(eq(iamBatch.id, id))
        .for("update");
      if (
        !current ||
        current.status !== "ready" ||
        current.expiresAt <= new Date()
      )
        throw new ConflictException("This review is no longer editable.");
      const updated = await tx
        .update(iamBatchRow)
        .set({
          status: excluded
            ? "skipped"
            : sql`case when ${iamBatchRow.code} is not null then 'invalid' else 'ready' end`,
        })
        .where(
          and(
            eq(iamBatchRow.batchId, id),
            eq(iamBatchRow.number, rowNumber),
            excluded
              ? inArray(iamBatchRow.status, ["ready", "invalid"])
              : eq(iamBatchRow.status, "skipped"),
            sql`${iamBatchRow.code} is distinct from 'draft_exclusion'`,
          ),
        )
        .returning({ number: iamBatchRow.number });
      if (!updated.length)
        throw new ConflictException(
          "This row cannot change state in its current status.",
        );
      await tx
        .update(iamBatch)
        .set({
          settings: { ...configuration(current), reviewRevision: randomUUID() },
        })
        .where(eq(iamBatch.id, id));
    });
    return this.details(request, id);
  }

  async reuseTargets(request: FastifyRequest, batchId: string, next: string) {
    const operation = operationValue(next);
    if (operation === "create")
      throw new BadRequestException("Choose an existing-account operation.");
    const { batch } = await this.find(request, batchId);
    if (batch.status === "processing" || batch.status === "ready")
      throw new ConflictException("Wait for the current operation to finish.");
    await this.operator(request, operation, true);
    const accounts = await this.db
      .selectDistinct({ id: iamBatchRow.targetAccountId })
      .from(iamBatchRow)
      .where(
        and(
          eq(iamBatchRow.batchId, batchId),
          inArray(iamBatchRow.status, ["succeeded", "failed"]),
          sql`${iamBatchRow.targetAccountId} is not null`,
        ),
      )
      .limit(maxBulkRows);
    if (!accounts.length) return { mode: "selected" as const, ids: [] };
    return this.auth.review(
      request,
      bulkOperations[operation][0],
      async ({ actor }, tx) => {
        const targets = await selectedTargets(
          tx,
          actor,
          {
            mode: "selected",
            ids: accounts.flatMap(({ id }) => (id ? [id] : [])),
          },
          this.auth.isDevelopment,
        );
        const eligible = targets.filter((target) => {
          if (operation === "grant" || operation === "revoke")
            return (
              !target.protected &&
              target.accountId !== actor.accountId &&
              actor
                .iamCategories(bulkOperations[operation][1])
                .includes(target.category) &&
              (!target.privileged || actor.superuser)
            );
          return (
            canManageAccount(actor, bulkOperations[operation][1], target) &&
            (operation !== "suspend" || target.status === "active") &&
            (operation !== "reactivate" || target.status !== "active") &&
            (operation !== "deactivate" || target.status !== "deactivated")
          );
        });
        return { mode: "selected" as const, ids: selectionIds(eligible) };
      },
    );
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
          .select({
            row: iamBatchRow,
            category: identity.category,
            dbFullName: user.name,
            dbRef: identity.institutionalReference,
            dbProfile: identity.profile,
            dbUsername: user.username,
          })
          .from(iamBatchRow)
          .leftJoin(identity, eq(identity.userId, iamBatchRow.targetAccountId))
          .leftJoin(user, eq(user.id, iamBatchRow.targetAccountId))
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
        const reportRowStatusLabel: Record<string, string> = {
          ready: "Ready",
          invalid: "Fix errors",
          skipped: "Skipped",
          succeeded: "Successful",
          failed: "Failed",
        };
        const toReportRow = (entry: (typeof records)[number]) => {
          const { row, category, dbFullName, dbRef, dbProfile, dbUsername } =
            entry;
          const input = rowInput(row);
          const profileObj = (dbProfile ?? {}) as Record<string, unknown>;
          const dbEmail =
            (typeof profileObj.institutionalEmail === "string"
              ? profileObj.institutionalEmail
              : undefined) ??
            (typeof profileObj.personalEmail === "string"
              ? profileObj.personalEmail
              : undefined) ??
            (typeof profileObj.email === "string" ? profileObj.email : "");
          const email =
            input?.profile?.institutionalEmail ??
            input?.profile?.personalEmail ??
            input?.profile?.email ??
            dbEmail;
          return [
            String(row.number),
            input?.fullName ?? dbFullName ?? "",
            input?.username ?? dbUsername ?? "",
            row.resultReference ?? dbRef ?? input?.reference ?? "",
            email,
            input?.reference ?? "",
            input?.category ?? category ?? settings.category ?? "",
            input?.organizationCode ?? settings.organizationCode ?? "",
            reportRowStatusLabel[row.status] ?? row.status,
            row.code
              ? (rowMessages[row.code as RowCode] ?? row.code)
              : row.status === "succeeded"
                ? "Completed"
                : "",
          ];
        };
        const reportHeadings = [
          "Row",
          "Full Name",
          "Username",
          "University ID",
          "Email",
          "Input Reference",
          "Category",
          "Affiliation",
          "Result",
          "Details / Reason",
        ];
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
              ["Total records", String(records.length)],
              ["Ready", String(counts.ready)],
              ["Fix errors", String(counts.invalid)],
              ["Skipped", String(counts.skipped)],
              ["Successful", String(counts.succeeded)],
              ["Failed", String(counts.failed)],
            ],
          },
          {
            name: "All Records",
            headings: reportHeadings,
            rows: records.map((entry) => toReportRow(entry)),
          },
          ...[
            { name: "Successful records", statuses: ["succeeded"] },
            { name: "Invalid and failed", statuses: ["invalid", "failed"] },
            { name: "Skipped and remaining", statuses: ["skipped", "ready"] },
          ].map(({ name, statuses }) => ({
            name,
            headings: reportHeadings,
            rows: records
              .filter(({ row }) => statuses.includes(row.status))
              .map((entry) => toReportRow(entry)),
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

  private async assertNoPriorSuccess(
    tx: DatabaseTransaction,
    batch: StoredBatch,
  ) {
    if (!batch.retryOf) return;
    const { rows } = await tx.execute<{ duplicate: boolean }>(sql`
      with recursive ancestors(id, retry_of) as (
        select id, retry_of from ${iamBatch} where id = ${batch.id}
        union all
        select parent.id, parent.retry_of from ${iamBatch} parent
        join ancestors child on child.retry_of = parent.id
      ), lineage(id) as (
        select id from ancestors where retry_of is null
        union all
        select child.id from ${iamBatch} child join lineage parent on child.retry_of = parent.id
      )
      select exists (
        select 1 from ${iamBatchRow} current
        join ${iamBatchRow} previous on previous.status = 'succeeded'
          and previous.batch_id in (select id from lineage where id <> ${batch.id})
          and case ${batch.operation}
            when 'create' then previous.input->>'reference' = current.input->>'reference'
            when 'revoke' then previous.input->>'assignmentId' = current.input->>'assignmentId'
            when 'grant' then previous.target_account_id = current.target_account_id
              and previous.input->>'profileId' = current.input->>'profileId'
              and previous.input->'scope' = current.input->'scope'
              and previous.input->>'startsAt' is not distinct from current.input->>'startsAt'
              and previous.input->>'expiresAt' is not distinct from current.input->>'expiresAt'
            else previous.target_account_id = current.target_account_id
          end
        where current.batch_id = ${batch.id} and current.status = 'ready'
      ) as duplicate
    `);
    if (rows[0]?.duplicate)
      throw new ConflictException(
        "A record in this operation already succeeded in a related batch. Exclude it and review the remaining records.",
      );
  }

  private async assertFresh(
    tx: DatabaseTransaction,
    batch: StoredBatch,
    actor: EffectiveAccess,
  ) {
    const formSettings = configuration(batch);
    if (
      batch.operation === "create" &&
      formSettings.category &&
      formSettings.formRevision
    ) {
      const [form] = await tx
        .select({ revision: iamBulkOnboardingForm.revision })
        .from(iamBulkOnboardingForm)
        .where(eq(iamBulkOnboardingForm.category, formSettings.category));
      if ((form?.revision ?? "default") !== formSettings.formRevision)
        throw stale();
    }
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
    if (
      batch.operation === "create" &&
      configuration(batch).category === "parent"
    ) {
      const { rows } = await tx.execute<{ stale: boolean }>(sql`
        select exists (
          select 1 from ${iamBatchRow} r
          left join lateral jsonb_array_elements(r.input->'wards') as w(ward) on true
          left join ${identity} student on student.user_id = w.ward->>'accountId'
          where r.batch_id = ${batch.id} and r.status = 'ready'
            and (student.revision is distinct from w.ward->>'revision'
              or student.category is distinct from 'student' or student.state is distinct from 'active'
              or student.synthetic or (w.ward->>'expiresAt')::timestamptz <= now())
        ) as stale
      `);
      if (rows[0]?.stale) throw stale();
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
      if (this.credentials.hasGenerated(id) && this.deliveries.size >= 4)
        throw new HttpException(
          "Collect previous one-time credential deliveries before starting another generated batch.",
          429,
        );
      if (requiresCredentials && !this.credentials.has(id))
        throw safeCredentialError();
      const lease = randomUUID();
      const { running, counts } = await this.db.transaction(async (tx) => {
        await tx.execute(sql`select pg_advisory_xact_lock(16273504)`);
        const actor = await this.operator(
          request,
          batch.operation as BulkOperation,
          true,
        );
        if (batch.protectedChange && !actor.superuser) throw unavailable();
        const [current] = await tx
          .select()
          .from(iamBatch)
          .where(eq(iamBatch.id, id))
          .for("update");
        if (
          !current ||
          current.status !== "ready" ||
          current.expiresAt <= new Date()
        )
          throw new ConflictException("This review is no longer active.");
        const { studioReview, reviewRevision } = configuration(current);
        if (
          (studioReview || body.reviewRevision !== undefined) &&
          body.reviewRevision !== reviewRevision
        )
          throw new ConflictException(
            "The reviewed records changed. Refresh the impact review and confirm again.",
          );
        const counts = await this.counts(id, tx);
        if (!counts.ready)
          throw new BadRequestException(
            "There are no ready records to process.",
          );
        if (counts.invalid && body.excludeInvalid !== true)
          throw new BadRequestException(
            "Confirm that the invalid records will be excluded.",
          );
        await this.assertNoPriorSuccess(tx, current);
        await this.assertFresh(tx, current, actor);
        const [updated] = await tx
          .update(iamBatch)
          .set({
            status: "processing",
            settings: {
              ...configuration(current),
              processingStartedAt: new Date().toISOString(),
            },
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
        return { running: updated, counts };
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
                const source = input.revocationKind
                  ? await this.assignments.reviewBulkRevocation(
                      tx,
                      authority,
                      input.assignmentId,
                    )
                  : undefined;
                if (
                  source &&
                  (source.kind !== input.revocationKind ||
                    (source.kind === "assistant" &&
                      source.assistantId !== input.assistantId))
                )
                  throw stale();
                const { assignment } =
                  source ??
                  (await bulkRevocation(tx, authority, input.assignmentId));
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
                  wards: input.wards,
                  additionalUnits: input.additionalUnits,
                  reportingAccount: input.reportingAccount,
                  linkAccountId: input.existingPersonAccount?.id,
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
                  wards: input.wards,
                  lifecycle: input.combinedLifecycle
                    ? {
                        action: input.combinedLifecycle,
                        reasonCode:
                          configuration(batch).reasonCode ?? "operator_request",
                      }
                    : undefined,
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
            else if (
              operation === "revoke" &&
              input.revocationKind === "assistant" &&
              input.assistantId
            )
              await this.assignments.endAssistantRelationship(
                request,
                input.assistantId,
                hook,
              );
            else if (
              operation === "revoke" &&
              input.revocationKind === "temporary"
            )
              await this.assignments.revokeTemporary(
                request,
                input.assignmentId!,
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
                  reasonCode:
                    configuration(batch).reasonCode ?? "operator_request",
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
        existingPersonReference: input.existingPersonAccount?.reference,
        relatedWards: input.wards?.map(({ reference, kind, expiresAt }) => ({
          reference,
          kind,
          expiresAt,
        })),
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
