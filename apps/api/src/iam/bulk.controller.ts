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
  description: "Base64 encoded operation template, up to 700 KB decoded.",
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
    total: integer,
    ready: integer,
    invalid: integer,
    skipped: integer,
    succeeded: integer,
    failed: integer,
    protectedChange: { type: "boolean" },
    credentialInputRequired: { type: "boolean" },
    retryOf: text,
    canDelete: { type: "boolean" },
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
      },
    },
  })
  operations(@Req() request: FastifyRequest) {
    return this.service.capabilities(request);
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
    return attachment(
      reply,
      await this.service.downloadTemplate(request, settings),
      "iam-" + settings.operation + "-template.xlsx",
    );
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
      properties: { selection },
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
