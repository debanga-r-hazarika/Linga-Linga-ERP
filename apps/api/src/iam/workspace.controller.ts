import {
  BadRequestException,
  Controller,
  Get,
  Inject,
  Param,
  Query,
  Req,
  UseInterceptors,
} from "@nestjs/common";
import {
  ApiOkResponse,
  type ApiResponseSchemaHost,
  ApiOperation,
  ApiProperty,
  ApiPropertyOptional,
  ApiTags,
} from "@nestjs/swagger";
import { Type } from "class-transformer";
import {
  IsIn,
  IsDateString,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
} from "class-validator";
import type { AccountStatus, IdentityCategory } from "@great/shared";
import type { FastifyRequest } from "fastify";
import { categories } from "./catalogue.js";
import { PrivateAccountResponse } from "./user-management.controller.js";
import { IamWorkspaceService } from "./workspace.js";

type SchemaObject = Exclude<
  NonNullable<ApiResponseSchemaHost["schema"]>,
  { $ref: string }
>;
const text: SchemaObject = { type: "string" };
const integer: SchemaObject = { type: "integer", minimum: 0 };
const boolean: SchemaObject = { type: "boolean" };
const date: SchemaObject = { type: "string", format: "date-time" };
const identityCategory: SchemaObject = {
  type: "string",
  enum: [...categories],
};
const record = (
  properties: Record<string, SchemaObject>,
  optional: string[] = [],
): SchemaObject => ({
  type: "object",
  properties,
  required: Object.keys(properties).filter((key) => !optional.includes(key)),
});
const list = (items: SchemaObject): SchemaObject => ({ type: "array", items });
const page = (items: SchemaObject) =>
  record({
    items: list(items),
    page: integer,
    pageSize: integer,
    count: integer,
  });
const account = {
  accountId: text,
  fullName: text,
  username: text,
  institutionalReference: text,
  category: identityCategory,
  status: { ...text, enum: ["active", "suspended", "deactivated"] },
  mustChangePassword: boolean,
};
const event = {
  id: { ...text, format: "uuid" },
  time: date,
  actor: text,
  target: text,
  profile: text,
  category: identityCategory,
  operation: text,
  description: text,
  outcome: text,
};
const optionalEvent = ["actor", "target", "profile", "category", "description"];
const scope = record(
  {
    type: { ...text, enum: ["self", "institution", "resource"] },
    targetCategories: list(identityCategory),
    scopeType: text,
    resourceId: text,
  },
  ["targetCategories", "scopeType", "resourceId"],
);
const sourceType = {
  ...text,
  enum: ["default", "direct", "assistant", "temporary"],
};
const permission = record({ id: text, label: text, module: text });
const source = record(
  {
    id: text,
    type: sourceType,
    profile: text,
    permissions: list(permission),
    effectivePermissionIds: list(text),
    scope,
    startsAt: date,
    expiresAt: date,
    status: {
      ...text,
      enum: ["Effective", "Revoked", "Expired", "Scheduled", "Inactive"],
    },
    reason: text,
    grantedBy: text,
    relationship: text,
    originalProfile: text,
    removal: record({ lose: integer, retain: integer }),
  },
  [
    "scope",
    "startsAt",
    "expiresAt",
    "grantedBy",
    "relationship",
    "originalProfile",
    "removal",
  ],
);
const eventList = record(event, optionalEvent);

class AccountId {
  @ApiProperty() @IsString() @MinLength(1) @MaxLength(128) id!: string;
}
class EventId {
  @ApiProperty({ format: "uuid" }) @IsUUID() id!: string;
}
class Lookup {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(120)
  search?: string;
}
class Paged {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(120)
  search?: string;
  @ApiPropertyOptional({ enum: categories })
  @IsOptional()
  @IsIn(categories)
  category?: IdentityCategory;
  @ApiPropertyOptional({ minimum: 1, maximum: 10000 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(10000)
  page?: number;
  @ApiPropertyOptional({ enum: [10, 25, 50] })
  @IsOptional()
  @Type(() => Number)
  @IsIn([10, 25, 50])
  pageSize?: number;
}
class Recipients extends Paged {
  @ApiPropertyOptional({ enum: ["active", "suspended", "deactivated"] })
  @IsOptional()
  @IsIn(["active", "suspended", "deactivated"])
  status?: AccountStatus;
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(128)
  profile?: string;
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(128)
  permission?: string;
}
class Activity extends Paged {
  @ApiPropertyOptional({ format: "date" })
  @IsOptional()
  @Matches(/^(?!0000)\d{4}-\d{2}-\d{2}$/)
  @IsDateString({ strict: true })
  start?: string;
  @ApiPropertyOptional({ format: "date" })
  @IsOptional()
  @Matches(/^(?!0000)\d{4}-\d{2}-\d{2}$/)
  @IsDateString({ strict: true })
  end?: string;
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(120)
  actor?: string;
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(128)
  target?: string;
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(96)
  operation?: string;
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(48)
  outcome?: string;
}

@ApiTags("Fusion IAM Workspace")
@Controller("iam")
@UseInterceptors(PrivateAccountResponse)
export class IamWorkspaceController {
  constructor(
    @Inject(IamWorkspaceService) private readonly service: IamWorkspaceService,
  ) {}

  @Get("overview")
  @ApiOperation({
    summary: "Read scoped institutional account and assignment metrics",
  })
  @ApiOkResponse({
    description:
      "Scoped metrics, attention indicators, recent activity and authorized shortcuts",
    schema: record(
      {
        accounts: list(
          record({
            category: identityCategory,
            active: integer,
            suspended: integer,
            deactivated: integer,
            pendingPassword: integer,
          }),
        ),
        access: record(
          {
            profiles: integer,
            recordedAssignments: integer,
            effectiveAssignments: integer,
            temporary: integer,
            expiring: integer,
            assistants: integer,
            protected: integer,
          },
          ["protected"],
        ),
        attention: record({ interrupted: integer, failed: integer }),
        recent: list(eventList),
        actions: list({
          ...text,
          enum: [
            "create-user",
            "assign",
            "create-profile",
            "bulk",
            "inspect",
            "history",
          ],
        }),
      },
      ["attention"],
    ),
  })
  overview(@Req() request: FastifyRequest) {
    return this.service.overview(request);
  }

  @Get("user-access")
  @ApiOperation({
    summary:
      "Search inspectable accounts or list candidates for a registered profile or permission",
  })
  @ApiOkResponse({
    description:
      "Bounded account page, with effective matching scopes for reverse inspection",
    schema: page(
      record(
        {
          ...account,
          grants: list(record({ profile: text, type: sourceType, scope })),
          superuser: boolean,
        },
        ["grants", "superuser"],
      ),
    ),
  })
  recipients(@Req() request: FastifyRequest, @Query() query: Recipients) {
    return this.service.recipients(request, query);
  }

  @Get("user-access/filters")
  @ApiOperation({
    summary:
      "Find visible profiles and registered permissions for access inspection",
  })
  @ApiOkResponse({
    schema: record({
      profiles: list(record({ id: text, name: text })),
      permissions: list(permission),
    }),
  })
  filters(@Req() request: FastifyRequest, @Query() query: Lookup) {
    return this.service.filters(request, query.search);
  }

  @Get("user-access/:id")
  @ApiOperation({
    summary:
      "Explain effective and historical sources for a single authorized account",
  })
  @ApiOkResponse({
    description:
      "Account, authorized access sources, relationship data and current status",
    schema: record({
      account: record(account),
      sources: list(source),
      responsibilities: list(record({ id: text, name: text, ended: boolean })),
      superuser: boolean,
      hasMoreSources: boolean,
    }),
  })
  inspection(@Req() request: FastifyRequest, @Param() { id }: AccountId) {
    return this.service.inspection(request, id);
  }

  @Get("activity")
  @ApiOperation({
    summary:
      "List visible operational history with filters and stable newest-first pagination",
  })
  @ApiOkResponse({
    description: "Bounded activity page",
    schema: page(eventList),
  })
  activity(@Req() request: FastifyRequest, @Query() query: Activity) {
    if (query.start && query.end && query.start > query.end)
      throw new BadRequestException(
        "The end date must be on or after the start date.",
      );
    return this.service.activity(request, query);
  }

  @Get("activity/:id")
  @ApiOperation({
    summary: "Read allowlisted and scoped details for an operational event",
  })
  @ApiOkResponse({
    description: "Visible event and available sanitized history fields",
    schema: record(
      {
        ...event,
        reason: text,
        previous: text,
        updated: text,
        batchId: text,
        batchOperation: text,
        scope,
        added: list(text),
        removed: list(text),
      },
      [
        ...optionalEvent,
        "reason",
        "previous",
        "updated",
        "batchId",
        "batchOperation",
        "scope",
      ],
    ),
  })
  event(@Req() request: FastifyRequest, @Param() { id }: EventId) {
    return this.service.event(request, id);
  }
}
