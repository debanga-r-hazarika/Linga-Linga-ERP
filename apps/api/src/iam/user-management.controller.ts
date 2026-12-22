import {
  Body,
  CallHandler,
  Controller,
  Delete,
  ExecutionContext,
  Get,
  HttpCode,
  Inject,
  NestInterceptor,
  Param,
  Patch,
  Post,
  Query,
  Req,
  UseInterceptors,
} from "@nestjs/common";
import {
  ApiCreatedResponse,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiOperation,
  ApiProperty,
  ApiPropertyOptional,
  ApiTags,
  ApiUnauthorizedResponse,
} from "@nestjs/swagger";
import { Type } from "class-transformer";
import {
  IsBoolean,
  IsIn,
  IsInt,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  MinLength,
} from "class-validator";
import type { FastifyReply, FastifyRequest } from "fastify";
import type {
  AccountStatus,
  AttributePatch,
  CreateUserInput,
  IdentityCategory,
  IdentityProfile,
  IdentityRelationshipKind,
  ResetUserPasswordInput,
  UserSort,
} from "@great/shared";
import { categories } from "./catalogue.js";
import {
  UserManagementService,
  type LifecycleAction,
} from "./user-management.js";

const statuses = ["active", "suspended", "deactivated"] as const;
const sorts = ["name", "reference", "username", "category", "status"] as const;
const directions = ["asc", "desc"] as const;
const lifecycleActions = ["suspend", "reactivate", "deactivate"] as const;
const reasons = [
  "operator_request",
  "institutional_change",
  "access_review",
] as const;
const text = { type: "string" };
const integer = { type: "integer" };
const boolean = { type: "boolean" };
const strings = { type: "array", items: text };
const categorySchema = { ...text, enum: [...categories] };
const categoryList = { type: "array", items: categorySchema };
const directoryFields = {
  accountId: text,
  fullName: text,
  institutionalReference: text,
  username: text,
  category: categorySchema,
  status: { ...text, enum: [...statuses] },
  defaultAccess: text,
  actions: {
    type: "array",
    items: { ...text, enum: ["edit", "reset", ...lifecycleActions] },
  },
  affiliation: text,
  originalYear: integer,
  institutionalEmail: text,
  designation: text,
  semesterReference: text,
  joiningDate: text,
  specialization: text,
  appointmentReference: text,
  wardCount: integer,
};
const directoryRequiredKeys = [
  "accountId",
  "fullName",
  "institutionalReference",
  "username",
  "category",
  "status",
  "defaultAccess",
  "actions",
];
const detailFields = {
  ...directoryFields,
  revision: text,
  mustChangePassword: boolean,
  passwordConfigured: boolean,
  canLinkPerson: boolean,
  canManageAffiliations: boolean,
  canManageRelationships: boolean,
  relationships: {
    type: "array",
    items: { type: "object", additionalProperties: true },
  },
  affiliations: {
    type: "array",
    items: {
      type: "object",
      properties: {
        id: text,
        unitId: text,
        name: text,
        code: text,
        startedAt: text,
        endedAt: { ...text, nullable: true },
        archived: boolean,
      },
    },
  },
  canViewAccess: boolean,
  canViewActivity: boolean,
  originalYear: integer,
  onboardingDate: text,
  profile: { type: "object", additionalProperties: text },
  customAttributes: { type: "object", additionalProperties: true },
  canViewSensitiveProfile: boolean,
  canEditSensitiveProfile: boolean,
  originalAffiliation: {
    type: "object",
    properties: { name: text, code: text, archived: boolean },
  },
};
const object = (properties: Record<string, object>) => ({
  type: "object",
  properties,
  required: Object.keys(properties),
});

class AccountParam {
  @ApiProperty({ description: "Stable institutional account ID" })
  @IsString()
  @MinLength(1)
  @MaxLength(128)
  id!: string;
}

class DirectoryQuery {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(120)
  search?: string;
  @ApiPropertyOptional({ enum: categories })
  @IsOptional()
  @IsIn(categories)
  category?: IdentityCategory;
  @ApiPropertyOptional({ enum: statuses })
  @IsOptional()
  @IsIn(statuses)
  status?: AccountStatus;
  @ApiPropertyOptional() @IsOptional() @IsUUID() organizationId?: string;
  @ApiPropertyOptional()
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1900)
  @Max(9999)
  originalYear?: number;
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(48)
  attributeKey?: string;
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(512)
  attributeValue?: string;
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(4096)
  criteria?: string;
  @ApiPropertyOptional({ enum: ["true", "false"] })
  @IsOptional()
  @IsIn(["true", "false"])
  showHidden?: "true" | "false";
  @ApiPropertyOptional({ enum: sorts })
  @IsOptional()
  @IsIn(sorts)
  sort?: UserSort;
  @ApiPropertyOptional({ enum: directions })
  @IsOptional()
  @IsIn(directions)
  direction?: "asc" | "desc";
  @ApiPropertyOptional({ minimum: 1, maximum: 10000 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(10000)
  page?: number;
  @ApiPropertyOptional({ enum: [25, 50, 100] })
  @IsOptional()
  @Type(() => Number)
  @IsIn([25, 50, 100])
  pageSize?: number;
}

class UsernameQuery {
  @ApiProperty({ enum: categories })
  @IsIn(categories)
  category!: IdentityCategory;
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(120)
  fullName?: string;
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(64)
  username?: string;
}

class TemporaryCredentials {
  @ApiProperty({
    format: "password",
    writeOnly: true,
    minLength: 8,
    maxLength: 256,
  })
  @IsString()
  @MinLength(8)
  @MaxLength(256)
  password!: string;
  @ApiProperty({
    format: "password",
    writeOnly: true,
    minLength: 8,
    maxLength: 256,
  })
  @IsString()
  @MinLength(8)
  @MaxLength(256)
  confirmPassword!: string;
}

class CreateUserBody extends TemporaryCredentials implements CreateUserInput {
  @ApiProperty()
  @IsString()
  @MinLength(2)
  @MaxLength(120)
  fullName!: string;
  @ApiProperty({ enum: categories })
  @IsIn(categories)
  category!: IdentityCategory;
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(80)
  institutionalReference?: string;
  @ApiPropertyOptional() @IsOptional() @IsUUID() organizationId?: string;
  @ApiPropertyOptional({ minimum: 1900, maximum: 9999 })
  @IsOptional()
  @IsInt()
  @Min(1900)
  @Max(9999)
  originalYear?: number;
  @ApiProperty()
  @IsString()
  @MinLength(3)
  @MaxLength(64)
  username!: string;
  @ApiPropertyOptional({
    description: "An authorized existing account belonging to the same person",
  })
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(128)
  linkAccountId?: string;
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(128)
  accessProfileId?: string;
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(256)
  accessScope?: string;
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(50)
  accessStartsAt?: string;
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(50)
  accessExpiresAt?: string;
  @ApiPropertyOptional({ type: "object", additionalProperties: text })
  @IsOptional()
  @IsObject()
  profile?: IdentityProfile;
  @ApiPropertyOptional({ type: "object", additionalProperties: true })
  @IsOptional()
  @IsObject()
  attributes?: AttributePatch;
}

class UpdateUserBody {
  @ApiPropertyOptional({ type: "object", additionalProperties: text })
  @IsOptional()
  @IsObject()
  profile?: IdentityProfile;
  @ApiPropertyOptional({ type: "object", additionalProperties: true })
  @IsOptional()
  @IsObject()
  attributes?: AttributePatch;
  @ApiProperty()
  @IsString()
  @MinLength(2)
  @MaxLength(120)
  fullName!: string;
  @ApiProperty()
  @IsString()
  @MinLength(1)
  @MaxLength(128)
  revision!: string;
}
class RelationshipBody {
  @ApiProperty() @IsUUID() revision!: string;
  @ApiProperty({ enum: ["add", "end"] }) @IsIn(["add", "end"]) action!:
    "add" | "end";
  @ApiPropertyOptional() @IsOptional() @IsUUID() relationshipId?: string;
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(128)
  relatedId?: string;
  @ApiPropertyOptional({ enum: ["parent", "guardian", "reports_to"] })
  @IsOptional()
  @IsIn(["parent", "guardian", "reports_to"])
  kind?: IdentityRelationshipKind;
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(50)
  startsAt?: string;
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(50)
  expiresAt?: string;
}

class AffiliationBody {
  @ApiProperty() @IsUUID() unitId!: string;
  @ApiProperty({ enum: ["add", "end"] }) @IsIn(["add", "end"]) action!:
    "add" | "end";
  @ApiProperty() @IsUUID() revision!: string;
}

class ResetPasswordBody
  extends TemporaryCredentials
  implements ResetUserPasswordInput
{
  @ApiProperty()
  @IsString()
  @MinLength(1)
  @MaxLength(128)
  revision!: string;
}
class DirectoryVisibilityBody {
  @ApiProperty()
  @IsString()
  @MinLength(1)
  @MaxLength(128)
  revision!: string;
  @ApiProperty()
  @Type(() => Boolean)
  @IsBoolean()
  hidden!: boolean;
}

class LifecycleBody {
  @ApiProperty({ enum: lifecycleActions })
  @IsIn(lifecycleActions)
  action!: LifecycleAction;
  @ApiProperty()
  @IsString()
  @MinLength(1)
  @MaxLength(128)
  revision!: string;
  @ApiProperty({ enum: reasons })
  @IsIn(reasons)
  reasonCode!: (typeof reasons)[number];
}

export class PrivateAccountResponse implements NestInterceptor {
  intercept(context: ExecutionContext, next: CallHandler) {
    context
      .switchToHttp()
      .getResponse<FastifyReply>()
      .header("Cache-Control", "private, no-store");
    return next.handle();
  }
}

@ApiTags("User Management")
@ApiUnauthorizedResponse({ description: "Authentication required" })
@Controller("iam/users")
@UseInterceptors(PrivateAccountResponse)
export class UserManagementController {
  constructor(
    @Inject(UserManagementService)
    private readonly users: UserManagementService,
  ) {}

  @Get()
  @ApiOperation({
    summary: "List users with scoped search, filters, sorting and pagination",
  })
  @ApiOkResponse({
    schema: object({
      users: {
        type: "array",
        items: { ...object(directoryFields), required: directoryRequiredKeys },
      },
      count: integer,
      page: integer,
      pageSize: integer,
      categories: categoryList,
      createCategories: categoryList,
      identityProfileCategories: categoryList,
      canFilterOrganization: boolean,
      filterableAttributes: {
        type: "array",
        items: { type: "object", additionalProperties: true },
      },
      sensitiveIdentityEditCategories: categoryList,
    }),
  })
  directory(@Req() request: FastifyRequest, @Query() query: DirectoryQuery) {
    return this.users.directory(request, query);
  }

  @Get("summary")
  @ApiOperation({
    summary:
      "Authorized institution, category, organization and lifecycle attention summary",
  })
  summary(@Req() request: FastifyRequest) {
    return this.users.directorySummary(request);
  }

  @Get("views")
  @ApiOperation({
    summary: "List this operator’s authorized saved Directory views",
  })
  listViews(@Req() request: FastifyRequest) {
    return this.users.listViews(request);
  }

  @Post("views")
  @ApiOperation({
    summary: "Save this operator’s filters, sorting and visible columns",
  })
  saveView(@Req() request: FastifyRequest, @Body() body: unknown) {
    return this.users.saveView(request, body);
  }

  @Delete("views/:id")
  @HttpCode(204)
  deleteView(@Req() request: FastifyRequest, @Param("id") id: string) {
    return this.users.deleteView(request, id);
  }

  @Get("username")
  @ApiOperation({
    summary: "Suggest or check a username for authorized onboarding",
  })
  @ApiOkResponse({
    schema: object({
      username: text,
      available: boolean,
      suggestion: { ...text, nullable: true },
    }),
  })
  username(@Req() request: FastifyRequest, @Query() query: UsernameQuery) {
    return this.users.username(
      request,
      query.category,
      query.fullName,
      query.username,
    );
  }

  @Post()
  @ApiOperation({
    summary: "Create an institutional account with a temporary password",
  })
  @ApiCreatedResponse({ schema: object({ accountId: text }) })
  create(@Req() request: FastifyRequest, @Body() body: CreateUserBody) {
    return this.users.create(request, body);
  }

  @Get(":id")
  @ApiOperation({
    summary: "Read one authorized user's details and available actions",
  })
  @ApiOkResponse({
    schema: {
      ...object(detailFields),
      required: Object.keys(detailFields).filter(
        (key) =>
          ![
            "originalYear",
            "originalAffiliation",
            "onboardingDate",
            "profile",
            "canViewSensitiveProfile",
            "canEditSensitiveProfile",
            "customAttributes",
          ].includes(key),
      ),
    },
  })
  detail(@Req() request: FastifyRequest, @Param() params: AccountParam) {
    return this.users.detail(request, params.id);
  }

  @Patch(":id")
  @HttpCode(204)
  @ApiOperation({
    summary: "Update an authorized identity record at the supplied revision",
  })
  @ApiNoContentResponse()
  update(
    @Req() request: FastifyRequest,
    @Param() params: AccountParam,
    @Body() body: UpdateUserBody,
  ) {
    return this.users.update(request, params.id, body);
  }

  @Post(":id/relationships")
  @HttpCode(204)
  @ApiOperation({ summary: "Add or end an authorized identity relationship" })
  @ApiNoContentResponse()
  relationship(
    @Req() request: FastifyRequest,
    @Param() params: AccountParam,
    @Body() body: RelationshipBody,
  ) {
    return this.users.changeRelationship(request, params.id, body);
  }

  @Post(":id/affiliations")
  @HttpCode(204)
  @ApiOperation({
    summary: "Add or end an authorized organizational affiliation",
  })
  @ApiNoContentResponse()
  affiliation(
    @Req() request: FastifyRequest,
    @Param() params: AccountParam,
    @Body() body: AffiliationBody,
  ) {
    return this.users.changeAffiliation(request, params.id, body);
  }

  @Post(":id/reset-password")
  @HttpCode(204)
  @ApiOperation({
    summary: "Set a temporary password and revoke target sessions",
  })
  @ApiNoContentResponse()
  reset(
    @Req() request: FastifyRequest,
    @Param() params: AccountParam,
    @Body() body: ResetPasswordBody,
  ) {
    return this.users.reset(request, params.id, body);
  }

  @Patch(":id/visibility")
  @ApiOperation({
    summary: "Hide or unhide an authorized account in Central Directory",
  })
  @ApiNoContentResponse()
  visibility(
    @Req() request: FastifyRequest,
    @Param() params: AccountParam,
    @Body() body: DirectoryVisibilityBody,
  ) {
    return this.users.setDirectoryVisibility(request, params.id, body);
  }

  @Post(":id/lifecycle")
  @HttpCode(204)
  @ApiOperation({
    summary: "Suspend, reactivate or deactivate an authorized account",
  })
  @ApiNoContentResponse()
  lifecycle(
    @Req() request: FastifyRequest,
    @Param() params: AccountParam,
    @Body() body: LifecycleBody,
  ) {
    return this.users.lifecycle(request, params.id, body);
  }

  @Get(":id/access")
  @ApiOperation({
    summary: "Read a user's current Default Access and effective profiles",
  })
  @ApiOkResponse({
    schema: object({
      defaultAccess: text,
      profiles: strings,
      active: boolean,
      superuser: boolean,
    }),
  })
  access(@Req() request: FastifyRequest, @Param() params: AccountParam) {
    return this.users.userAccess(request, params.id);
  }

  @Get(":id/activity")
  @ApiOperation({
    summary: "Read a user's most recent authorized account activity",
  })
  @ApiOkResponse({
    schema: {
      type: "array",
      items: object({
        id: text,
        operation: text,
        occurredAt: { ...text, format: "date-time" },
        reasonCode: { ...text, nullable: true },
      }),
    },
  })
  history(@Req() request: FastifyRequest, @Param() params: AccountParam) {
    return this.users.history(request, params.id);
  }
}
