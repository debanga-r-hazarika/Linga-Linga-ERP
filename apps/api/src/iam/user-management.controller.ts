import {
  Body,
  CallHandler,
  Controller,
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
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  MinLength,
} from "class-validator";
import type { FastifyReply, FastifyRequest } from "fastify";
import type {
  AccountStatus,
  CreateUserInput,
  IdentityCategory,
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
};
const detailFields = {
  ...directoryFields,
  revision: text,
  mustChangePassword: boolean,
  passwordConfigured: boolean,
  canLinkPerson: boolean,
  canViewAccess: boolean,
  canViewActivity: boolean,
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
  @ApiProperty()
  @IsString()
  @MinLength(1)
  @MaxLength(80)
  institutionalReference!: string;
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
}

class UpdateUserBody {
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
      users: { type: "array", items: object(directoryFields) },
      count: integer,
      page: integer,
      pageSize: integer,
      categories: categoryList,
      createCategories: categoryList,
    }),
  })
  directory(@Req() request: FastifyRequest, @Query() query: DirectoryQuery) {
    return this.users.directory(request, query);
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
  @ApiOkResponse({ schema: object(detailFields) })
  detail(@Req() request: FastifyRequest, @Param() params: AccountParam) {
    return this.users.detail(request, params.id);
  }

  @Patch(":id")
  @HttpCode(204)
  @ApiOperation({
    summary: "Change a user's full name at the supplied revision",
  })
  @ApiNoContentResponse()
  update(
    @Req() request: FastifyRequest,
    @Param() params: AccountParam,
    @Body() body: UpdateUserBody,
  ) {
    return this.users.update(request, params.id, body);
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
