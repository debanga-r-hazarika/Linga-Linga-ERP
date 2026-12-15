import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Inject,
  Param,
  Patch,
  Post,
  Query,
  Req,
  Res,
  UseInterceptors,
} from "@nestjs/common";
import {
  ApiOperation,
  ApiProperty,
  ApiPropertyOptional,
  ApiTags,
} from "@nestjs/swagger";
import { Type } from "class-transformer";
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsISO8601,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateNested,
} from "class-validator";
import type { FastifyReply, FastifyRequest } from "fastify";
import type {
  DomainScopeType,
  IdentityCategory,
  ResourceScope,
} from "@great/shared";
import {
  AccessAssignmentsService,
  type AssignmentInput,
  type DelegationInput,
} from "./access-assignments.js";
import { AccessProfilesService, type ProfileInput } from "./access-profiles.js";
import { categories } from "./catalogue.js";
import { PrivateAccountResponse } from "./user-management.controller.js";

const kinds = ["custom", "system", "baseline"] as const;
const profileStates = ["active", "disabled"] as const;
const reasons = [
  "operator_request",
  "institutional_change",
  "access_review",
] as const;
const timestamp = /T\d{2}:\d{2}.*(?:Z|[+-]\d{2}:\d{2})$/;
class IdParam {
  @ApiProperty() @IsString() @MinLength(1) @MaxLength(128) id!: string;
}
class CategoryParam {
  @ApiProperty({ enum: categories })
  @IsIn(categories)
  category!: IdentityCategory;
}
class Page {
  @ApiPropertyOptional()
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(10000)
  page?: number;
}
class ProfileCompareQuery {
  @ApiProperty() @IsString() @MinLength(1) @MaxLength(128) left!: string;
  @ApiProperty() @IsString() @MinLength(1) @MaxLength(128) right!: string;
}

class AffectedQuery extends Page {
  @ApiPropertyOptional({ enum: categories })
  @IsOptional()
  @IsIn(categories)
  category?: IdentityCategory;
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(120)
  search?: string;
}

class LandscapeQuery extends Page {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(120)
  search?: string;
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(128)
  profileId?: string;
  @ApiPropertyOptional({ enum: categories })
  @IsOptional()
  @IsIn(categories)
  category?: IdentityCategory;
  @ApiPropertyOptional({ enum: ["direct", "assistant", "temporary"] })
  @IsOptional()
  @IsIn(["direct", "assistant", "temporary"])
  sourceType?: "direct" | "assistant" | "temporary";
  @ApiPropertyOptional({ enum: ["active", "scheduled", "expired", "revoked"] })
  @IsOptional()
  @IsIn(["active", "scheduled", "expired", "revoked"])
  status?: "active" | "scheduled" | "expired" | "revoked";
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(64)
  scopeType?: string;
  @ApiPropertyOptional({ enum: [10, 25, 50] })
  @IsOptional()
  @Type(() => Number)
  @IsIn([10, 25, 50])
  pageSize?: number;
}

class ProfileSearch extends Page {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(120)
  search?: string;
  @ApiPropertyOptional({ enum: kinds })
  @IsOptional()
  @IsIn(kinds)
  kind?: (typeof kinds)[number];
  @ApiPropertyOptional({ enum: profileStates })
  @IsOptional()
  @IsIn(profileStates)
  status?: (typeof profileStates)[number];
}
class ProfileBody implements ProfileInput {
  @ApiProperty() @IsString() @MinLength(1) @MaxLength(100) name!: string;
  @ApiProperty() @IsString() @MaxLength(500) description!: string;
  @ApiProperty({ enum: categories, isArray: true })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(5)
  @IsIn(categories, { each: true })
  categories!: IdentityCategory[];
  @ApiProperty({ type: [String] })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(256)
  @IsString({ each: true })
  @MaxLength(128, { each: true })
  permissions!: string[];
  @ApiProperty() @IsBoolean() analystAssignable!: boolean;
  @ApiProperty() @IsBoolean() disabled!: boolean;
}
class ProfilePreview extends ProfileBody {
  @ApiProperty() @IsString() @MinLength(1) @MaxLength(128) revision!: string;
}
class ProfileApply extends ProfilePreview {
  @ApiProperty() @Matches(/^[0-9a-f]{64}$/) token!: string;
}
class DefaultPreview {
  @ApiProperty() @IsString() @MinLength(1) @MaxLength(128) revision!: string;
  @ApiProperty({ type: [String] })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(256)
  @IsString({ each: true })
  @MaxLength(128, { each: true })
  permissions!: string[];
}
class DefaultApply extends DefaultPreview {
  @ApiProperty() @Matches(/^[0-9a-f]{64}$/) token!: string;
}
class ScopeBody {
  @ApiProperty({ enum: ["self", "institution", "resource"] })
  @IsIn(["self", "institution", "resource"])
  type!: ResourceScope["type"];
  @ApiPropertyOptional({ enum: categories, isArray: true })
  @IsOptional()
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(5)
  @IsIn(categories, { each: true })
  targetCategories?: IdentityCategory[];
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(64)
  scopeType?: DomainScopeType;
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(128)
  resourceId?: string;
}
class GrantBody {
  @ApiProperty() @IsString() @MinLength(1) @MaxLength(128) userId!: string;
  @ApiProperty() @IsString() @MinLength(1) @MaxLength(128) profileId!: string;
  @ApiProperty({ type: ScopeBody })
  @Type(() => ScopeBody)
  @ValidateNested()
  scope!: ScopeBody;
  @ApiPropertyOptional()
  @IsOptional()
  @IsISO8601({ strict: true })
  @Matches(timestamp)
  startsAt?: string;
  @ApiPropertyOptional()
  @IsOptional()
  @IsISO8601({ strict: true })
  @Matches(timestamp)
  expiresAt?: string;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() confirmed?: boolean;
}
class Confirm {
  @ApiProperty() @IsBoolean() confirmed!: boolean;
}
class RoleBody {
  @ApiProperty() @IsString() @MinLength(1) @MaxLength(128) accountId!: string;
  @ApiProperty() @IsString() @MinLength(1) @MaxLength(100) name!: string;
}
class AssistantBody extends GrantBody {
  @ApiProperty()
  @IsString()
  @MinLength(1)
  @MaxLength(128)
  responsibilityId!: string;
}
class TemporaryBody implements DelegationInput {
  @ApiProperty() @IsString() @MinLength(3) @MaxLength(32) username!: string;
  @ApiProperty() @IsString() @MinLength(1) @MaxLength(128) sourceId!: string;
  @ApiProperty() @IsString() @MinLength(1) @MaxLength(128) profileId!: string;
  @ApiPropertyOptional()
  @IsOptional()
  @IsISO8601({ strict: true })
  @Matches(timestamp)
  startsAt?: string;
  @ApiProperty()
  @IsISO8601({ strict: true })
  @Matches(timestamp)
  expiresAt!: string;
  @ApiPropertyOptional({ enum: reasons })
  @IsOptional()
  @IsIn(reasons)
  reasonCode?: (typeof reasons)[number];
}

function grantInput({ scope, ...input }: GrantBody): AssignmentInput {
  if (
    scope?.type === "resource" &&
    scope.resourceId &&
    scope.scopeType &&
    !scope.targetCategories
  )
    return {
      ...input,
      scope: {
        type: "resource",
        resourceId: scope.resourceId,
        scopeType: scope.scopeType,
      },
    };
  if (scope?.type === "institution" && !scope.resourceId && !scope.scopeType)
    return {
      ...input,
      scope: { type: "institution", targetCategories: scope.targetCategories },
    };
  if (
    scope?.type === "self" &&
    !scope.resourceId &&
    !scope.scopeType &&
    !scope.targetCategories
  )
    return { ...input, scope: { type: "self" } };
  throw new BadRequestException("Choose a valid access scope.");
}

@ApiTags("Access Profiles and Assignments")
@UseInterceptors(PrivateAccountResponse)
@Controller("iam/access")
export class AccessManagementController {
  constructor(
    @Inject(AccessProfilesService)
    private readonly profiles: AccessProfilesService,
    @Inject(AccessAssignmentsService)
    private readonly assignments: AccessAssignmentsService,
  ) {}

  @Get("profiles")
  @ApiOperation({
    summary: "Search visible profiles and scoped assignment counts",
  })
  list(@Req() request: FastifyRequest, @Query() query: ProfileSearch) {
    return this.profiles.list(request, query);
  }

  @Get("permissions")
  @ApiOperation({ summary: "Read the developer-managed permission catalogue" })
  permissions(@Req() request: FastifyRequest) {
    return this.profiles.permissions(request);
  }

  @Get("profiles/compare")
  @ApiOperation({
    summary: "Compare permissions and population of two visible profiles",
  })
  compareProfiles(
    @Req() request: FastifyRequest,
    @Query() query: ProfileCompareQuery,
  ) {
    return this.profiles.compare(request, query.left, query.right);
  }

  @Get("profiles/:id")
  @ApiOperation({
    summary: "Read a profile, its visible assignees and activity",
  })
  profile(
    @Req() request: FastifyRequest,
    @Param() { id }: IdParam,
    @Query() { page }: Page,
  ) {
    return this.profiles.get(request, id, page);
  }

  @Get("profiles/:id/affected")
  @ApiOperation({
    summary: "List paginated authorized identities assigned this profile",
  })
  affected(
    @Req() request: FastifyRequest,
    @Param() { id }: IdParam,
    @Query() query: AffectedQuery,
  ) {
    return this.profiles.affected(request, id, query);
  }

  @Post("profiles/:id/export")
  @ApiOperation({
    summary: "Export authorized assignees and permissions for one profile",
  })
  async exportProfile(
    @Req() request: FastifyRequest,
    @Param() { id }: IdParam,
    @Res() reply: FastifyReply,
  ) {
    const bytes = await this.profiles.exportAffected(request, id);
    return reply
      .code(200)
      .header("Cache-Control", "private, no-store")
      .header("X-Content-Type-Options", "nosniff")
      .header(
        "Content-Disposition",
        'attachment; filename="iam-profile-assignees.xlsx"',
      )
      .type("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")
      .send(bytes);
  }

  @Get("assignments")
  @ApiOperation({
    summary: "List institution-wide authorized assignments with filters",
  })
  landscape(@Req() request: FastifyRequest, @Query() query: LandscapeQuery) {
    return this.assignments.landscape(request, query);
  }

  @Post("assignments/export")
  @ApiOperation({
    summary: "Export filtered authorized access assignments to XLSX",
  })
  async exportLandscape(
    @Req() request: FastifyRequest,
    @Query() query: LandscapeQuery,
    @Res() reply: FastifyReply,
  ) {
    const bytes = await this.assignments.exportLandscape(request, query);
    return reply
      .code(200)
      .header("Cache-Control", "private, no-store")
      .header("X-Content-Type-Options", "nosniff")
      .header(
        "Content-Disposition",
        'attachment; filename="iam-access-assignments.xlsx"',
      )
      .type("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")
      .send(bytes);
  }

  @Post("profiles")
  @ApiOperation({ summary: "Create an eligible configurable profile" })
  create(@Req() request: FastifyRequest, @Body() body: ProfileBody) {
    return this.profiles.create(request, body);
  }

  @Post("profiles/:id/preview")
  @ApiOperation({ summary: "Preview affected users and assignment impact" })
  preview(
    @Req() request: FastifyRequest,
    @Param() { id }: IdParam,
    @Body() { revision, ...input }: ProfilePreview,
  ) {
    return this.profiles.preview(request, id, revision, input);
  }

  @Patch("profiles/:id")
  @ApiOperation({
    summary: "Apply a reviewed profile edit, disablement or restoration",
  })
  apply(
    @Req() request: FastifyRequest,
    @Param() { id }: IdParam,
    @Body() { revision, token, ...input }: ProfileApply,
  ) {
    return this.profiles.apply(request, id, revision, input, token);
  }

  @Get("defaults")
  @ApiOperation({
    summary: "Read visible category defaults and eligible options",
  })
  defaults(@Req() request: FastifyRequest) {
    return this.profiles.defaults(request);
  }

  @Post("defaults/:category/preview")
  @ApiOperation({ summary: "Preview a category-wide Default Access change" })
  previewDefault(
    @Req() request: FastifyRequest,
    @Param() { category }: CategoryParam,
    @Body() input: DefaultPreview,
  ) {
    return this.profiles.previewDefault(
      request,
      category,
      input.revision,
      input.permissions,
    );
  }

  @Patch("defaults/:category")
  @ApiOperation({ summary: "Apply reviewed Default Access for a category" })
  default(
    @Req() request: FastifyRequest,
    @Param() { category }: CategoryParam,
    @Body() input: DefaultApply,
  ) {
    return this.profiles.applyDefault(
      request,
      category,
      input.revision,
      input.permissions,
      input.token,
    );
  }

  @Get("users/:id")
  @ApiOperation({
    summary: "Read a scoped account's access and assistant relationships",
  })
  account(@Req() request: FastifyRequest, @Param() { id }: IdParam) {
    return this.assignments.account(request, id);
  }

  @Get("users/:id/options")
  @ApiOperation({
    summary: "Read eligible assignment profiles and scope types",
  })
  options(@Req() request: FastifyRequest, @Param() { id }: IdParam) {
    return this.assignments.options(request, id);
  }

  @Post("assignments")
  @ApiOperation({ summary: "Assign a scoped access profile" })
  grant(@Req() request: FastifyRequest, @Body() body: GrantBody) {
    return this.assignments.grant(request, grantInput(body));
  }

  @Post("assignments/:id/revoke")
  @ApiOperation({ summary: "Remove a profile assignment" })
  revoke(
    @Req() request: FastifyRequest,
    @Param() { id }: IdParam,
    @Body() { confirmed }: Confirm,
  ) {
    return this.assignments.revoke(request, id, confirmed);
  }

  @Post("responsibilities")
  @ApiOperation({ summary: "Add an institutional responsibility label" })
  role(@Req() request: FastifyRequest, @Body() body: RoleBody) {
    return this.assignments.changeResponsibility(
      request,
      body.accountId,
      body.name,
    );
  }

  @Patch("responsibilities/:id")
  @ApiOperation({ summary: "Update an institutional responsibility label" })
  updateRole(
    @Req() request: FastifyRequest,
    @Param() { id }: IdParam,
    @Body() body: RoleBody,
  ) {
    return this.assignments.changeResponsibility(
      request,
      body.accountId,
      body.name,
      id,
    );
  }

  @Post("responsibilities/:id/end")
  @ApiOperation({
    summary: "End a responsibility and its dedicated assistant access",
  })
  endRole(@Req() request: FastifyRequest, @Param() { id }: IdParam) {
    return this.assignments.endResponsibility(request, id);
  }

  @Post("assistants")
  @ApiOperation({
    summary: "Create an assistant relationship with its own assignment",
  })
  assistant(
    @Req() request: FastifyRequest,
    @Body() { responsibilityId, ...body }: AssistantBody,
  ) {
    return this.assignments.assistant(
      request,
      responsibilityId,
      grantInput(body),
    );
  }

  @Patch("assistants/:id")
  @ApiOperation({
    summary: "Replace the dedicated access for an assistant relationship",
  })
  updateAssistant(
    @Req() request: FastifyRequest,
    @Param() { id }: IdParam,
    @Body() { responsibilityId, ...body }: AssistantBody,
  ) {
    return this.assignments.assistant(
      request,
      responsibilityId,
      grantInput(body),
      id,
    );
  }

  @Post("assistants/:id/end")
  @ApiOperation({
    summary: "End a relationship and remove its dedicated access",
  })
  endAssistant(@Req() request: FastifyRequest, @Param() { id }: IdParam) {
    return this.assignments.endAssistantRelationship(request, id);
  }

  @Get("temporary")
  @ApiOperation({
    summary:
      "Read the signed-in account's temporary access and eligible source assignments",
  })
  temporary(@Req() request: FastifyRequest) {
    return this.assignments.temporary(request);
  }

  @Post("temporary")
  @ApiOperation({
    summary:
      "Delegate an eligible subset of the signed-in account's own assignment",
  })
  delegate(@Req() request: FastifyRequest, @Body() body: TemporaryBody) {
    return this.assignments.delegate(request, body);
  }

  @Post("temporary/:id/revoke")
  @ApiOperation({ summary: "Remove temporary access early" })
  revokeTemporary(@Req() request: FastifyRequest, @Param() { id }: IdParam) {
    return this.assignments.revokeTemporary(request, id);
  }
}
