import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Header,
  HttpCode,
  Inject,
  Param,
  Patch,
  Post,
  Query,
  Req,
  Res,
} from "@nestjs/common";
import {
  ApiAcceptedResponse,
  ApiBody,
  ApiCreatedResponse,
  ApiOkResponse,
  ApiOperation,
  ApiQuery,
  ApiTags,
} from "@nestjs/swagger";
import type { FastifyReply, FastifyRequest } from "fastify";
import { asObject, bulkOperations, bulkSettings } from "./bulk-input.js";
import { BulkService } from "./bulk.js";
import { categories } from "./catalogue.js";

const xlsx =
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
const workbook = {
  type: "string",
  format: "byte",
  description: "Base64 encoded operation template, up to 1.5 MB decoded.",
};
const operation = {
  type: "string",
  enum: Object.keys(bulkOperations),
};
const batchStatus = [
  "ready",
  "processing",
  "completed",
  "completed_with_errors",
  "interrupted",
  "canceled",
];
const rowStatus = ["ready", "invalid", "skipped", "succeeded", "failed"];
const text = { type: "string" };
const integer = { type: "integer" };
const dateTime = { ...text, format: "date-time" };
const batchSchema = {
  type: "object",
  properties: {
    id: { ...text, format: "uuid" },
    operation,
    status: { ...text, enum: batchStatus },
    category: { ...text, enum: [...categories] },
    source: text,
    initiator: text,
    createdAt: dateTime,
    completedAt: dateTime,
    expiresAt: dateTime,
    reviewRevision: text,
    processingStartedAt: dateTime,
    total: integer,
    ready: integer,
    invalid: integer,
    skipped: integer,
    succeeded: integer,
    failed: integer,
    protectedChange: { type: "boolean" },
    credentialInputRequired: { type: "boolean" },
    usesCredentials: { type: "boolean" },
    retryOf: text,
    canDelete: { type: "boolean" },
    canControl: { type: "boolean" },
    generatedCredentialsAvailable: { type: "boolean" },
  },
};
const rowSchema = {
  type: "object",
  properties: {
    number: integer,
    reference: text,
    detail: text,
    status: { ...text, enum: rowStatus },
    code: text,
    message: text,
  },
};
function paginated(items: typeof batchSchema | typeof rowSchema) {
  return {
    type: "object",
    properties: {
      items: { type: "array", items },
      page: integer,
      total: integer,
    },
  };
}

function queryFields(query: Record<string, string>) {
  if (Object.values(query).some((value) => typeof value !== "string"))
    throw new BadRequestException("Enter each query filter only once.");
  return query;
}
const selection = {
  type: "object",
  description: "Server-resolved directory selection.",
  properties: {
    mode: { type: "string", enum: ["selected", "filtered", "all"] },
    ids: { type: "array", items: { type: "string" } },
    filters: { type: "object" },
    excluded: { type: "array", items: { type: "string" } },
  },
};
function attachment(reply: FastifyReply, bytes: Buffer, name: string) {
  return reply
    .header("Cache-Control", "private, no-store")
    .header("Content-Disposition", 'attachment; filename="' + name + '"')
    .header("X-Content-Type-Options", "nosniff")
    .type(xlsx)
    .send(bytes);
}

@ApiTags("IAM Bulk Operations")
@Controller("iam/bulk")
export class BulkController {
  constructor(@Inject(BulkService) private readonly service: BulkService) {}

  @Get("operations")
  @Header("Cache-Control", "private, no-store")
  @ApiOperation({
    summary: "Discover authorized bulk operations and directory export",
  })
  @ApiOkResponse({
    schema: {
      type: "object",
      properties: {
        operations: { type: "array", items: operation },
        exportDirectory: { type: "boolean" },
        institutionMonitoring: { type: "boolean" },
      },
    },
  })
  operations(@Req() request: FastifyRequest) {
    return this.service.capabilities(request);
  }

  @Get("forms/onboarding/:category")
  @Header("Cache-Control", "private, no-store")
  onboardingForm(
    @Req() request: FastifyRequest,
    @Param("category") category: string,
  ) {
    return this.service.onboardingForm(request, category);
  }

  @Post("forms/onboarding/:category")
  @Header("Cache-Control", "private, no-store")
  saveOnboardingForm(
    @Req() request: FastifyRequest,
    @Param("category") category: string,
    @Body() payload: unknown,
  ) {
    return this.service.saveOnboardingForm(request, category, payload);
  }

  @Get("mapping-templates")
  @Header("Cache-Control", "private, no-store")
  mappingTemplates(
    @Req() request: FastifyRequest,
    @Query() query: Record<string, string>,
  ) {
    return this.service.mappingTemplates(
      request,
      query.operation,
      query.category,
    );
  }

  @Post("mapping-templates")
  @Header("Cache-Control", "private, no-store")
  saveMappingTemplate(
    @Req() request: FastifyRequest,
    @Body() payload: unknown,
  ) {
    return this.service.saveMappingTemplate(request, payload);
  }

  @Delete("mapping-templates/:id")
  @HttpCode(204)
  deleteMappingTemplate(
    @Req() request: FastifyRequest,
    @Param("id") id: string,
    @Query() query: Record<string, string>,
  ) {
    return this.service.deleteMappingTemplate(request, id, query);
  }

  @Get("drafts")
  @Header("Cache-Control", "private, no-store")
  drafts(@Req() request: FastifyRequest) {
    return this.service.drafts(request);
  }

  @Get("drafts/:id")
  @Header("Cache-Control", "private, no-store")
  draft(@Req() request: FastifyRequest, @Param("id") id: string) {
    return this.service.drafts(request, id);
  }

  @Get("drafts/:id/records")
  @Header("Cache-Control", "private, no-store")
  draftGridPage(
    @Req() request: FastifyRequest,
    @Param("id") id: string,
    @Query("page") page?: string,
  ) {
    return this.service.draftGridPage(request, id, page);
  }

  @Patch("drafts/:id/records")
  @Header("Cache-Control", "private, no-store")
  saveDraftGridPage(
    @Req() request: FastifyRequest,
    @Param("id") id: string,
    @Body() body: unknown,
  ) {
    return this.service.saveDraftGridPage(request, id, body);
  }

  @Post("drafts/:id")
  @Header("Cache-Control", "private, no-store")
  saveDraft(
    @Req() request: FastifyRequest,
    @Param("id") id: string,
    @Body() payload: unknown,
  ) {
    return this.service.saveDraft(request, id, payload);
  }

  @Delete("drafts/:id")
  @HttpCode(204)
  deleteDraft(
    @Req() request: FastifyRequest,
    @Param("id") id: string,
    @Query("revision") revision: string,
  ) {
    return this.service.deleteDraft(request, id, revision);
  }

  @Get("presets")
  @Header("Cache-Control", "private, no-store")
  presets(@Req() request: FastifyRequest) {
    return this.service.presets(request);
  }

  @Post("presets")
  @Header("Cache-Control", "private, no-store")
  savePreset(@Req() request: FastifyRequest, @Body() payload: unknown) {
    return this.service.savePreset(request, payload);
  }

  @Delete("presets/:id")
  @HttpCode(204)
  deletePreset(@Req() request: FastifyRequest, @Param("id") id: string) {
    return this.service.deletePreset(request, id);
  }

  @Get("template")
  @ApiQuery({ name: "operation", enum: operation.enum })
  @ApiQuery({ name: "category", enum: [...categories], required: false })
  @ApiOperation({
    summary: "Download a versioned Excel template for an authorized operation",
  })
  @ApiOkResponse({
    content: { [xlsx]: { schema: { type: "string", format: "binary" } } },
  })
  async template(
    @Req() request: FastifyRequest,
    @Query() query: Record<string, string>,
    @Res() reply: FastifyReply,
  ) {
    const settings = bulkSettings(query);
    if (query.format === "csv") {
      const bytes = await this.service.downloadTemplate(
        request,
        settings,
        queryFields(query).fields,
        queryFields(query).includeReset === "true",
        queryFields(query).includeOverrides === "true",
        true,
      );
      return reply
        .header("Cache-Control", "private, no-store")
        .header(
          "Content-Disposition",
          "attachment; filename=iam-" + settings.operation + "-template.csv",
        )
        .type("text/csv; charset=utf-8")
        .send(bytes);
    }
    return attachment(
      reply,
      await this.service.downloadTemplate(
        request,
        settings,
        queryFields(query).fields,
        queryFields(query).includeReset === "true",
        queryFields(query).includeOverrides === "true",
        false,
        query.studio === "true",
      ),
      "iam-" + settings.operation + "-template.xlsx",
    );
  }

  @Post("inspect-workbook")
  @HttpCode(200)
  @Header("Cache-Control", "private, no-store")
  @ApiOperation({
    summary: "Inspect safe workbook column headings for import mapping",
  })
  inspect(@Req() request: FastifyRequest, @Body() body: unknown) {
    return this.service.inspectWorkbook(request, body);
  }

  @Post("prepare-grid-import")
  @HttpCode(200)
  @Header("Cache-Control", "private, no-store")
  prepareGridImport(@Req() request: FastifyRequest, @Body() payload: unknown) {
    return this.service.prepareGridImport(request, payload);
  }

  @Post("preview")
  @ApiCreatedResponse({ schema: batchSchema })
  @Header("Cache-Control", "private, no-store")
  @ApiOperation({
    summary:
      "Validate an Excel workbook or resolve a directory selection for review",
  })
  @ApiBody({
    schema: {
      type: "object",
      required: ["operation"],
      properties: {
        operation,
        workbook,
        selection,
        filename: { type: "string" },
        category: { type: "string" },
        profileId: { type: "string" },
        scope: { type: "string" },
        startsAt: { type: "string" },
        expiresAt: { type: "string" },
      },
    },
  })
  preview(@Req() request: FastifyRequest, @Body() body: unknown) {
    return this.service.preview(request, body);
  }

  @Post("selection-template")
  @HttpCode(200)
  @ApiOperation({
    summary:
      "Download a password reset template for an authorized directory selection",
  })
  @ApiBody({
    schema: {
      type: "object",
      required: ["selection"],
      properties: {
        selection,
        includeIdentityFields: { type: "boolean" },
        includeSensitiveFields: { type: "boolean" },
      },
    },
  })
  @ApiOkResponse({
    content: { [xlsx]: { schema: { type: "string", format: "binary" } } },
  })
  async selectionTemplate(
    @Req() request: FastifyRequest,
    @Body() body: unknown,
    @Res() reply: FastifyReply,
  ) {
    return attachment(
      reply,
      await this.service.selectedResetTemplate(request, body),
      "iam-reset-template.xlsx",
    );
  }

  @Get("summary")
  @Header("Cache-Control", "private, no-store")
  @ApiOperation({ summary: "Read authorized bulk dashboard summary metrics" })
  summary(@Req() request: FastifyRequest, @Query("scope") scope?: string) {
    return this.service.dashboardSummary(request, scope);
  }

  @Get("batches")
  @ApiQuery({ name: "operation", enum: operation.enum, required: false })
  @ApiQuery({ name: "status", enum: batchStatus, required: false })
  @ApiQuery({ name: "search", type: String, required: false })
  @ApiQuery({ name: "page", type: Number, required: false })
  @ApiOkResponse({ schema: paginated(batchSchema) })
  @Header("Cache-Control", "private, no-store")
  @ApiOperation({
    summary:
      "List the administrator's visible batches by operation, status, search and page",
  })
  batches(
    @Req() request: FastifyRequest,
    @Query() query: Record<string, string>,
  ) {
    return this.service.list(request, queryFields(query));
  }

  @Get("batches/:id")
  @ApiOkResponse({ schema: batchSchema })
  @Header("Cache-Control", "private, no-store")
  @ApiOperation({ summary: "Read the batch status and execution counts" })
  batch(@Req() request: FastifyRequest, @Param("id") id: string) {
    return this.service.details(request, id);
  }

  @Get("batches/:id/reuse-targets")
  @Header("Cache-Control", "private, no-store")
  reuseTargets(
    @Req() request: FastifyRequest,
    @Param("id") id: string,
    @Query("operation") operation: string,
  ) {
    return this.service.reuseTargets(request, id, operation);
  }

  @Get("batches/:id/rows")
  @ApiQuery({ name: "status", enum: rowStatus, required: false })
  @ApiQuery({ name: "code", type: String, required: false })
  @ApiQuery({ name: "page", type: Number, required: false })
  @ApiOkResponse({ schema: paginated(rowSchema) })
  @Header("Cache-Control", "private, no-store")
  @ApiOperation({
    summary: "Read paginated row results filtered by status or error code",
  })
  rows(
    @Req() request: FastifyRequest,
    @Param("id") id: string,
    @Query() query: Record<string, string>,
  ) {
    return this.service.rows(request, id, queryFields(query));
  }

  @Get("batches/:id/impact")
  @Header("Cache-Control", "private, no-store")
  @ApiOperation({
    summary:
      "List paginated per-record change and impact summaries for a batch",
  })
  batchImpact(
    @Req() request: FastifyRequest,
    @Param("id") id: string,
    @Query("page") page?: string,
    @Query("status") status?: string,
    @Query("search") search?: string,
  ) {
    return this.service.batchImpact(request, id, page, status, search);
  }

  @Patch("batches/:id/rows/:number")
  @Header("Cache-Control", "private, no-store")
  @ApiOperation({
    summary: "Exclude or restore a ready record prior to batch execution",
  })
  toggleRowExclusion(
    @Req() request: FastifyRequest,
    @Param("id") id: string,
    @Param("number") number: string,
    @Body() body: unknown,
  ) {
    const obj = asObject(body);
    return this.service.toggleRowExclusion(
      request,
      id,
      Number(number),
      obj.excluded === true,
    );
  }

  @Get("batches/:id/rows/:number/correction")
  @Header("Cache-Control", "private, no-store")
  correctionCells(
    @Req() request: FastifyRequest,
    @Param("id") id: string,
    @Param("number") number: string,
  ) {
    return this.service.correctionCells(request, id, Number(number));
  }

  @Post("batches/:id/rows/correct")
  correctRowsInPlace(
    @Req() request: FastifyRequest,
    @Param("id") id: string,
    @Body() body: unknown,
  ) {
    return this.service.correctRowsInPlace(request, id, body);
  }

  @Get("batches/:id/rows/:number/identity-impact")
  @Header("Cache-Control", "private, no-store")
  identityImpact(
    @Req() request: FastifyRequest,
    @Param("id") id: string,
    @Param("number") number: string,
  ) {
    return this.service.identityImpact(request, id, Number(number));
  }

  @Get("batches/:id/rows/:number/impact")
  @Header("Cache-Control", "private, no-store")
  @ApiOperation({
    summary: "Review the authorized effective access impact for one row",
  })
  rowImpact(
    @Req() request: FastifyRequest,
    @Param("id") id: string,
    @Param("number") number: string,
  ) {
    return this.service.rowImpact(request, id, Number(number));
  }

  @Post("batches/:id/confirm")
  @HttpCode(202)
  @ApiAcceptedResponse({ schema: batchSchema })
  @Header("Cache-Control", "private, no-store")
  @ApiOperation({
    summary: "Confirm the reviewed data and queue ready records for processing",
  })
  @ApiBody({
    schema: {
      type: "object",
      required: ["confirmed"],
      properties: {
        confirmed: { type: "boolean" },
        excludeInvalid: { type: "boolean" },
        protectedConfirmed: { type: "boolean" },
      },
    },
  })
  confirm(
    @Req() request: FastifyRequest,
    @Param("id") id: string,
    @Body() body: unknown,
  ) {
    return this.service.confirm(request, id, body);
  }

  @Post("batches/:id/credentials")
  @HttpCode(200)
  @ApiOperation({
    summary: "Deliver generated credentials once to the authorized batch owner",
  })
  async credentials(
    @Req() request: FastifyRequest,
    @Param("id") id: string,
    @Body() body: unknown,
    @Res() reply: FastifyReply,
  ) {
    const content = await this.service.deliverCredentials(request, id, body);
    return reply
      .header("Cache-Control", "private, no-store")
      .header("X-Content-Type-Options", "nosniff")
      .header(
        "Content-Disposition",
        'attachment; filename="temporary-credentials.txt"',
      )
      .type("text/plain; charset=utf-8")
      .send(content);
  }

  @Post("batches/:id/report")
  @HttpCode(200)
  @ApiOperation({
    summary: "Export authorized batch metadata and sanitized results",
  })
  async report(
    @Req() request: FastifyRequest,
    @Param("id") id: string,
    @Res() reply: FastifyReply,
  ) {
    return attachment(
      reply,
      await this.service.exportBatch(request, id),
      "iam-batch-report.xlsx",
    );
  }

  @Get("batches/:id/errors")
  @ApiOperation({ summary: "Download sanitized Excel record errors" })
  @ApiOkResponse({
    content: { [xlsx]: { schema: { type: "string", format: "binary" } } },
  })
  async errors(
    @Req() request: FastifyRequest,
    @Param("id") id: string,
    @Res() reply: FastifyReply,
  ) {
    return attachment(
      reply,
      await this.service.errorReport(request, id),
      "iam-record-errors.xlsx",
    );
  }

  @Post("batches/:id/cancel")
  @HttpCode(200)
  @ApiOkResponse({ schema: batchSchema })
  @Header("Cache-Control", "private, no-store")
  @ApiOperation({ summary: "Stop processing after the current committed row" })
  cancel(
    @Req() request: FastifyRequest,
    @Param("id") id: string,
    @Body() body: unknown,
  ) {
    return this.service.cancel(request, id, body);
  }

  @Post("batches/:id/correct")
  @ApiCreatedResponse({ schema: batchSchema })
  @Header("Cache-Control", "private, no-store")
  @ApiOperation({ summary: "Validate corrected input in a linked review" })
  correct(
    @Req() request: FastifyRequest,
    @Param("id") id: string,
    @Body() body: unknown,
  ) {
    return this.service.correct(request, id, body);
  }

  @Post("batches/:id/retry")
  @ApiCreatedResponse({ schema: batchSchema })
  @Header("Cache-Control", "private, no-store")
  @ApiOperation({
    summary: "Prepare a new review for eligible failed or interrupted records",
  })
  @ApiBody({ schema: { type: "object", properties: { workbook } } })
  retry(
    @Req() request: FastifyRequest,
    @Param("id") id: string,
    @Body() body: unknown,
  ) {
    return this.service.retry(request, id, asObject(body));
  }

  @Delete("batches/:id")
  @HttpCode(200)
  @Header("Cache-Control", "private, no-store")
  @ApiOkResponse({
    schema: {
      type: "object",
      properties: {
        id: { ...text, format: "uuid" },
        deleted: { type: "boolean" },
      },
    },
  })
  @ApiOperation({
    summary: "Delete a batch that has not completed and its row details",
  })
  deleteBatch(@Req() request: FastifyRequest, @Param("id") id: string) {
    return this.service.deleteIncomplete(request, id);
  }

  @Post("export")
  @HttpCode(200)
  @ApiOperation({
    summary: "Export selected, filtered, or all authorized directory users",
  })
  @ApiBody({
    schema: {
      type: "object",
      required: ["selection"],
      properties: { selection },
    },
  })
  @ApiOkResponse({
    content: { [xlsx]: { schema: { type: "string", format: "binary" } } },
  })
  async export(
    @Req() request: FastifyRequest,
    @Body() body: unknown,
    @Res() reply: FastifyReply,
  ) {
    return attachment(
      reply,
      await this.service.exportDirectory(request, body),
      "iam-user-directory.xlsx",
    );
  }
}
