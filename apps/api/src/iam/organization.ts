import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Get,
  Inject,
  NotFoundException,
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
import {
  Allow,
  ArrayMaxSize,
  ArrayMinSize,
  ArrayUnique,
  IsArray,
  IsInt,
  IsBoolean,
  Min,
  Max,
  IsIn,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  MaxLength,
  MinLength,
} from "class-validator";
import { Type } from "class-transformer";
import { and, asc, eq, sql } from "drizzle-orm";
import {
  identity,
  iamHistory,
  accessAssignment,
  identityAffiliation,
  identityAttribute,
  organizationalUnit,
  universityIdRule,
  universityIdSequence,
  type createDatabase,
} from "@great/database";
import {
  attributeTypes,
  identityProfileFields,
  type AttributeDefinition,
  type IdentityCategory,
  type IdentityProfileSection,
} from "@great/shared";
import {
  attributeDefinitions,
  readableAttributes,
  validAttributeValue,
} from "./identity-attributes.js";
import type { FastifyReply, FastifyRequest } from "fastify";
import { categories } from "./catalogue.js";
import { AccessAssignmentsService } from "./access-assignments.js";
import { AuthorizationService } from "./authority.js";
import { writeWorkbookReport } from "./bulk-workbook.js";
import { PrivateAccountResponse } from "./user-management.controller.js";

const types = [
  "institution",
  "administrative_department",
  "school",
  "programme",
  "executive_office",
  "other",
] as const;
const allowedParents: Record<(typeof types)[number], readonly string[]> = {
  institution: [],
  administrative_department: ["institution", "administrative_department"],
  school: ["institution"],
  programme: ["institution", "school"],
  executive_office: ["institution"],
  other: [...types],
};
class UnitInput {
  @ApiProperty() @IsString() @MinLength(1) @MaxLength(120) name!: string;
  @ApiProperty()
  @IsString()
  @Matches(/^[A-Z0-9][A-Z0-9_-]{0,31}$/)
  code!: string;
  @ApiProperty() @IsString() @MinLength(1) @MaxLength(32) shortName!: string;
  @ApiProperty({ enum: types }) @IsIn(types) unitType!: (typeof types)[number];
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(80)
  customType?: string;
  @ApiPropertyOptional() @IsOptional() @IsUUID() parentId?: string;
  @ApiProperty() @IsString() @MaxLength(500) description!: string;
  @ApiProperty({ enum: categories, isArray: true })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(5)
  @ArrayUnique()
  @IsIn(categories, { each: true })
  applicableCategories!: IdentityCategory[];
}
class UnitUpdate extends UnitInput {
  @ApiProperty() @IsUUID() revision!: string;
}
class UnitId {
  @ApiProperty() @IsUUID() id!: string;
}
class UnitSearch {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(120)
  search?: string;
}
class UnitPage extends UnitSearch {
  @ApiPropertyOptional({ minimum: 1, maximum: 10000 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(10000)
  page?: number;
  @ApiPropertyOptional({ minimum: 1, maximum: 100 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  pageSize?: number;
  @ApiPropertyOptional({ enum: types })
  @IsOptional()
  @IsIn(types)
  unitType?: (typeof types)[number];
  @ApiPropertyOptional({ enum: categories })
  @IsOptional()
  @IsIn(categories)
  category?: IdentityCategory;
  @ApiPropertyOptional({ enum: ["active", "archived"] })
  @IsOptional()
  @IsIn(["active", "archived"])
  status?: "active" | "archived";
  @ApiPropertyOptional() @IsOptional() @IsUUID() parentId?: string;
}
class UnitLifecycle {
  @ApiProperty() @IsUUID() revision!: string;
}
class IdRuleInput {
  @ApiProperty() @IsUUID() revision!: string;
  @ApiProperty() @IsString() @Matches(/^[A-Z][A-Z0-9]{0,15}$/) prefix!: string;
  @ApiProperty({ enum: ["/", "-", "."] })
  @IsIn(["/", "-", "."])
  separator!: string;
  @ApiProperty() @IsBoolean() includeYear!: boolean;
  @ApiProperty({ type: [String] })
  @IsArray()
  @ArrayMinSize(4)
  @ArrayMaxSize(4)
  @ArrayUnique()
  @IsIn(["prefix", "year", "organization", "serial"], { each: true })
  segmentOrder!: string[];
  @ApiPropertyOptional({ enum: types })
  @IsOptional()
  @IsIn(types)
  organizationType?: (typeof types)[number] | null;
  @ApiProperty({ minimum: 3, maximum: 9 })
  @IsInt()
  @Min(3)
  @Max(9)
  serialLength!: number;
  @ApiProperty({ minimum: 1, maximum: 999999999 })
  @IsInt()
  @Min(1)
  @Max(999999999)
  startingSerial!: number;
  @ApiProperty() @IsBoolean() active!: boolean;
}
class CategoryParam {
  @ApiProperty({ enum: categories })
  @IsIn(categories)
  category!: IdentityCategory;
}
class AttributeKey {
  @ApiProperty()
  @Matches(/^[a-z][a-z0-9_]{2,47}$/u)
  key!: string;
}
class AttributeInput implements Omit<
  AttributeDefinition,
  "key" | "revision" | "defaultValue" | "minimum" | "maximum"
> {
  @ApiPropertyOptional() @IsOptional() @IsUUID() revision?: string;
  @ApiProperty() @IsString() @MinLength(1) @MaxLength(100) label!: string;
  @ApiProperty() @IsString() @MaxLength(500) help!: string;
  @ApiProperty({ enum: attributeTypes })
  @IsIn(attributeTypes)
  type!: AttributeDefinition["type"];
  @ApiProperty({ enum: categories, isArray: true })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(5)
  @ArrayUnique()
  @IsIn(categories, { each: true })
  applicableCategories!: IdentityCategory[];
  @ApiProperty() @IsBoolean() sensitive!: boolean;
  @ApiProperty() @IsBoolean() required!: boolean;
  @ApiProperty() @IsBoolean() archived!: boolean;
  @ApiPropertyOptional() @Allow() defaultValue?: unknown;
  @ApiProperty({ type: [String] })
  @IsArray()
  @ArrayMaxSize(60)
  @ArrayUnique()
  @IsString({ each: true })
  @MaxLength(100, { each: true })
  options!: string[];
  @ApiPropertyOptional() @IsOptional() @IsInt() minimum?: number;
  @ApiPropertyOptional() @IsOptional() @IsInt() maximum?: number;
  @ApiProperty() @IsInt() @Min(0) @Max(10000) displayOrder!: number;
  @ApiProperty()
  @IsIn(["personal", "contact", "institutional"])
  section!: IdentityProfileSection;
  @ApiProperty() @IsBoolean() importable!: boolean;
  @ApiProperty() @IsBoolean() exportable!: boolean;
  @ApiProperty() @IsBoolean() filterable!: boolean;
}
class SequencePage {
  @ApiPropertyOptional({ minimum: 1, maximum: 10000 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(10000)
  page?: number;
}
type DB = ReturnType<typeof createDatabase>["db"];

export class OrganizationService {
  constructor(
    private readonly db: DB,
    private readonly auth: AuthorizationService,
    private readonly assignments: AccessAssignmentsService,
  ) {}
  async listAttributes(request: FastifyRequest) {
    const actor = await this.auth.authorize(
      request,
      "iam.identity-attributes.manage",
    );
    const allowed = actor.iamCategories("iam.identity-attributes.manage");
    const definitions = await attributeDefinitions(this.db);
    return {
      definitions: definitions.filter((row) =>
        row.applicableCategories.every((category) =>
          allowed.includes(category),
        ),
      ),
    };
  }

  async attributeImpact(request: FastifyRequest, key: string) {
    const actor = await this.auth.authorize(
      request,
      "iam.identity-attributes.manage",
    );
    const [definition] = await this.db
      .select()
      .from(identityAttribute)
      .where(eq(identityAttribute.key, key));
    const categories = actor.iamCategories("iam.identity-attributes.manage");
    if (
      !definition ||
      !definition.applicableCategories.every(
        (category) =>
          categories.includes(category) &&
          actor.iamCategories("iam.directory.view").includes(category) &&
          (!definition.sensitive ||
            actor
              .iamCategories("iam.identity-sensitive.view")
              .includes(category)),
      )
    )
      throw new NotFoundException("Attribute not found.");
    const {
      rows: [counts],
    } = await this.db.execute<{ eligible: number; populated: number }>(sql`
      select count(*)::int as eligible, count(*) filter (where ${identity.attributes} ? ${key})::int as populated
      from ${identity}
      where ${identity.category} = any(ARRAY[${sql.join(
        definition.applicableCategories.map((category) => sql`${category}`),
        sql`,`,
      )}]::identity_category[])
        and (${this.auth.isDevelopment} or not ${identity.synthetic})
    `);
    return { ...counts!, missing: counts!.eligible - counts!.populated };
  }

  async onboardingAttributes(
    request: FastifyRequest,
    category: IdentityCategory,
  ) {
    const actor = await this.auth.authorize(request, "iam.account.create");
    if (!actor.iamCategories("iam.account.create").includes(category))
      throw new NotFoundException("Identity category not found.");
    const definitions = await attributeDefinitions(this.db);
    return {
      profiles: await this.assignments.provisioningOptions(actor, category),
      definitions: readableAttributes(definitions, actor, category).filter(
        (row) => !row.archived,
      ),
    };
  }

  async saveAttribute(
    request: FastifyRequest,
    key: string,
    input: AttributeInput,
  ) {
    return this.auth.mutate(
      request,
      "iam.identity-attributes.manage",
      async (authority, tx) => {
        for (const category of input.applicableCategories)
          authority.assertCategory("iam.identity-attributes.manage", category);
        const reserved = new Set([
          "fullname",
          "username",
          "universityid",
          "institutionalreference",
          "category",
          "status",
          "organizationid",
          "originalyear",
          "password",
          "confirmpassword",
          "revision",
          "constructor",
          "prototype",
        ]);
        for (const category of categories)
          for (const section of Object.values(identityProfileFields(category)))
            for (const field of Object.keys(section))
              reserved.add(field.toLowerCase());
        if (reserved.has(key.replaceAll("_", "")))
          throw new BadRequestException(
            "That key is reserved for a standard identity field.",
          );
        const { defaultValue, revision: expectedRevision, ...fields } = input;
        const [existing] = await tx
          .select()
          .from(identityAttribute)
          .where(eq(identityAttribute.key, key))
          .for("update");
        if (existing) {
          for (const category of existing.applicableCategories)
            authority.assertCategory(
              "iam.identity-attributes.manage",
              category,
            );
          if (existing.revision !== expectedRevision)
            throw new ConflictException(
              "This attribute changed. Reload and review it.",
            );
        } else if (expectedRevision)
          throw new NotFoundException("Attribute not found.");
        const minimum = input.minimum ?? null;
        const maximum = input.maximum ?? null;
        const label = input.label.trim();
        const options = input.options.map((value) => value.trim());
        const selectable =
          input.type === "select" || input.type === "multiselect";
        if (
          !label ||
          selectable !== Boolean(options.length) ||
          options.some((item) => !item) ||
          new Set(options).size !== options.length ||
          (minimum !== null && maximum !== null && minimum > maximum) ||
          ((minimum !== null || maximum !== null) &&
            !["text", "multiline", "number"].includes(input.type))
        )
          throw new BadRequestException(
            "Review the label, options and validation bounds.",
          );
        const revision = globalThis.crypto.randomUUID();
        const row: AttributeDefinition = {
          ...fields,
          key,
          label,
          options,
          minimum,
          maximum,
          defaultValue: null,
          revision,
        };
        if (defaultValue != null) {
          if (!validAttributeValue(row, defaultValue))
            throw new BadRequestException(
              "The default value must satisfy the field validation.",
            );
          row.defaultValue = defaultValue;
        }
        if (existing) {
          // Stream a bounded set of distinct stored values when changing validation;
          // archived definitions retain their values and are excluded from writes.
          const validityChanged =
            row.type !== existing.type ||
            row.minimum !== existing.minimum ||
            row.maximum !== existing.maximum ||
            JSON.stringify(row.options) !== JSON.stringify(existing.options);
          if (validityChanged) {
            const { rows: values } = await tx.execute<{ value: unknown }>(sql`
            select distinct ${identity.attributes}->${key}::text as value
            from ${identity} where ${identity.attributes} ? ${key} limit 10001
          `);
            if (
              values.length > 10000 ||
              values.some(({ value }) => !validAttributeValue(row, value))
            )
              throw new ConflictException(
                "Existing values require correction before changing this validation.",
              );
          }
          await tx
            .update(identityAttribute)
            .set(row)
            .where(eq(identityAttribute.key, key));
        } else await tx.insert(identityAttribute).values(row);
        return {
          result: { key, revision },
          history: {
            changes: {
              access: {
                action: row.archived
                  ? "Identity attribute archived"
                  : existing
                    ? "Identity attribute updated"
                    : "Identity attribute created",
                reference: key,
              },
            },
          },
        };
      },
    );
  }

  async idRules(request: FastifyRequest) {
    const actor = await this.auth.authorize(request, "iam.university-id.view");
    const allowed = actor.iamCategories("iam.university-id.view");
    if (!allowed.length && !actor.superuser)
      throw new NotFoundException("University ID rules not found.");
    const rules = await this.db.select().from(universityIdRule);
    const sequences = await this.db
      .select({
        category: universityIdSequence.category,
        count: sql<number>`count(*)::int`,
      })
      .from(universityIdSequence)
      .groupBy(universityIdSequence.category);
    return {
      rules: rules
        .map((rule) => ({
          ...rule,
          sequenceCount:
            sequences.find((entry) => entry.category === rule.category)
              ?.count ?? 0,
        }))
        .filter((rule) => allowed.includes(rule.category) || actor.superuser),
      canManage: actor.has("iam.university-id.manage"),
      sequenceCategories:
        actor.iamCategories("iam.organization.view").length ===
        categories.length
          ? actor
              .iamCategories("iam.university-id.manage")
              .filter((category) => allowed.includes(category))
          : [],
    };
  }
  async sequencePage(
    request: FastifyRequest,
    category: IdentityCategory,
    page: number,
  ) {
    const actor = await this.auth.authorize(
      request,
      "iam.university-id.manage",
    );
    if (
      !actor.iamCategories("iam.university-id.manage").includes(category) ||
      !actor.iamCategories("iam.university-id.view").includes(category) ||
      actor.iamCategories("iam.organization.view").length !== categories.length
    )
      throw new NotFoundException("University ID sequences not found.");
    const pageSize = 25;
    const items = await this.db
      .select({
        partition: universityIdSequence.partition,
        lastSerial: universityIdSequence.lastSerial,
      })
      .from(universityIdSequence)
      .where(eq(universityIdSequence.category, category))
      .orderBy(asc(universityIdSequence.partition))
      .limit(pageSize + 1)
      .offset((page - 1) * pageSize);
    return {
      items: items.slice(0, pageSize),
      page,
      hasNext: items.length > pageSize,
    };
  }

  async changeIdRule(
    request: FastifyRequest,
    category: IdentityCategory,
    input: IdRuleInput,
  ) {
    return this.auth.mutate(
      request,
      "iam.university-id.manage",
      async (authority, tx) => {
        authority.assertCategory("iam.university-id.manage", category);
        const [existing] = await tx
          .select()
          .from(universityIdRule)
          .where(eq(universityIdRule.category, category))
          .for("update");
        if (!existing)
          throw new NotFoundException("University ID rule not found.");
        if (existing.revision !== input.revision)
          throw new ConflictException(
            "This rule changed. Reload and review it.",
          );
        if (input.startingSerial >= 10 ** input.serialLength)
          throw new BadRequestException(
            "Starting serial must fit the configured length.",
          );
        if (input.active && input.organizationType) {
          const {
            rows: [incompatible],
          } = await tx.execute<{ exists: boolean }>(sql`
            select exists(select 1 from ${organizationalUnit}
              where ${category}::identity_category = any(${organizationalUnit.applicableCategories})
              and ${organizationalUnit.archivedAt} is null and strpos(${organizationalUnit.code}, ${input.separator}) > 0) as exists
          `);
          if (incompatible?.exists)
            throw new BadRequestException(
              "Choose a separator that does not occur in eligible affiliation codes.",
            );
        }
        const [duplicate] = await tx
          .select()
          .from(universityIdRule)
          .where(eq(universityIdRule.prefix, input.prefix));
        if (duplicate && duplicate.category !== category)
          throw new ConflictException("Choose a distinct category prefix.");
        await tx
          .update(universityIdRule)
          .set({
            prefix: input.prefix,
            separator: input.separator,
            includeYear: input.includeYear,
            segmentOrder: input.segmentOrder,
            organizationType: input.organizationType ?? null,
            serialLength: input.serialLength,
            startingSerial: input.startingSerial,
            active: input.active,
            revision: crypto.randomUUID(),
            updatedAt: new Date(),
          })
          .where(eq(universityIdRule.category, category));
        return {
          result: { category },
          history: {
            changes: {
              access: {
                action: "University ID rule updated",
                reference: category,
              },
            },
          },
        };
      },
    );
  }
  private unitFilter(allowed: IdentityCategory[], filter: UnitPage) {
    const term = (filter.search ?? "").trim().replace(/[\\%_]/g, "\\$&");
    return sql`u.applicable_categories <@ ARRAY[${sql.join(
      allowed.map((v) => sql`${v}`),
      sql`,`,
    )}]::identity_category[]
      and (${!term} or u.name ilike ${"%" + term + "%"} or u.code ilike ${"%" + term + "%"})
      and ${filter.category ? sql`${filter.category}::identity_category = any(u.applicable_categories)` : sql`true`}
      and ${filter.unitType ? sql`u.unit_type = ${filter.unitType}` : sql`true`}
      and ${filter.status === "active" ? sql`u.archived_at is null` : filter.status === "archived" ? sql`u.archived_at is not null` : sql`true`}
      and ${filter.parentId ? sql`u.parent_id = ${filter.parentId}::uuid` : sql`true`}`;
  }

  async exportOrganization(request: FastifyRequest, filter: UnitPage) {
    const actor = await this.auth.authorizeWrite(request, "iam.export.run");
    const allowed = actor
      .iamCategories("iam.organization.view")
      .filter((category) =>
        actor.iamCategories("iam.export.run").includes(category),
      );
    if (!allowed.length)
      throw new NotFoundException("Organizational export is unavailable.");
    return this.db.transaction(async (tx) => {
      const { rows } = await tx.execute<{
        name: string;
        code: string;
        shortName: string;
        unitType: string;
        customType: string | null;
        parent: string | null;
        categories: string;
        status: string;
        description: string;
      }>(sql`
        select u.name,u.code, u.short_name as "shortName", u.unit_type as "unitType",
          u.custom_type as "customType",
          parent.code as parent, array_to_string(u.applicable_categories, ', ') as categories,
          case when u.archived_at is null then 'Active' else 'Archived' end as status, u.description
        from ${organizationalUnit} u left join ${organizationalUnit} parent
          on parent.id=u.parent_id and parent.applicable_categories <@ ARRAY[${sql.join(
            allowed.map((category) => sql`${category}`),
            sql`,`,
          )}]::identity_category[]
        where ${this.unitFilter(allowed, filter)} order by lower(u.name),u.id limit 25001
      `);
      if (rows.length > 25000)
        throw new BadRequestException(
          "Refine the filters to export up to 25,000 organizational units.",
        );
      const workbook = await writeWorkbookReport([
        {
          name: "Organizational Structure",
          headings: [
            "Name",
            "Code",
            "Short Name",
            "Type",
            "Parent Code",
            "Applicable Categories",
            "Status",
            "Description",
          ],
          rows: rows.map((row) => [
            row.name,
            row.code,
            row.shortName,
            row.unitType === "other" && row.customType
              ? `other: ${row.customType}`
              : row.unitType,
            row.parent ?? "",
            row.categories,
            row.status,
            row.description,
          ]),
        },
        {
          name: "Report Summary",
          headings: ["Property", "Value"],
          rows: [
            ["Rows", String(rows.length)],
            ["Generated at", new Date().toISOString()],
            ["Type filter", filter.unitType ?? ""],
            ["Category filter", filter.category ?? ""],
            ["Status filter", filter.status ?? ""],
          ],
        },
      ]);
      await tx.insert(iamHistory).values({
        actorId: actor.accountId,
        operation: "iam.export.run",
        outcome: "succeeded",
        context: JSON.stringify({
          action: "Organizational structure exported",
          count: rows.length,
        }),
      });
      return workbook;
    });
  }

  async list(request: FastifyRequest, filter: UnitPage) {
    const actor = await this.auth.authorize(request, "iam.organization.view");
    const allowed = actor.iamCategories("iam.organization.view");
    const where = this.unitFilter(allowed, filter);
    const page = filter.page ?? 1;
    const pageSize = filter.pageSize ?? 25;
    const {
      rows: [result],
    } = await this.db.execute<{ units: unknown[]; count: number }>(sql`
      with visible as (
        select u.id, u.name, u.code, u.short_name as "shortName", u.unit_type as "unitType",
          u.custom_type as "customType",
          u.parent_id as "parentId", u.description, u.applicable_categories as "applicableCategories",
          u.archived_at as "archivedAt", u.revision,
          (select count(*)::int from ${organizationalUnit} child where child.parent_id = u.id
            and child.applicable_categories <@ ARRAY[${sql.join(
              allowed.map((v) => sql`${v}`),
              sql`,`,
            )}]::identity_category[]) as children
        from ${organizationalUnit} u where ${where}
      ), page_rows as (
        select v.*, parent.name as "parentName", parent.code as "parentCode"
        from visible v
        left join ${organizationalUnit} parent
          on parent.id = v."parentId"
          and parent.applicable_categories <@ ARRAY[${sql.join(
            allowed.map((v) => sql`${v}`),
            sql`,`,
          )}]::identity_category[]
        order by lower(v.name), v.id limit ${pageSize} offset ${(page - 1) * pageSize}
      )
      select (select count(*)::int from visible) as count,
        coalesce((select jsonb_agg(page_rows order by lower(name), id) from page_rows), '[]'::jsonb) as units
    `);
    return {
      ...result!,
      page,
      pageSize,
      canManage: actor.has("iam.organization.manage"),
    };
  }

  async tree(request: FastifyRequest, filter: UnitPage) {
    const actor = await this.auth.authorize(request, "iam.organization.view");
    const allowed = actor.iamCategories("iam.organization.view");
    const dirAllowed = actor.iamCategories("iam.directory.view");
    const dirSql = dirAllowed.length
      ? sql`${actor.whereIamAccounts("iam.directory.view", sql`account.category`)}`
      : sql`false`;
    const where = this.unitFilter(allowed, filter);
    const { rows } = await this.db.execute<{
      id: string;
      name: string;
      code: string;
      shortName: string;
      unitType: string;
      customType: string | null;
      parentId: string | null;
      parentName: string | null;
      description: string;
      applicableCategories: IdentityCategory[];
      archivedAt: string | null;
      revision: string;
      children: number;
      activeChildren: number;
      identityCount: number;
      activeAffiliations: number;
    }>(sql`
      select u.id, u.name, u.code, u.short_name as "shortName", u.unit_type as "unitType",
        u.custom_type as "customType",
        u.parent_id as "parentId", parent.name as "parentName", u.description,
        to_jsonb(u.applicable_categories) as "applicableCategories",
        to_jsonb(u.archived_at) #>> '{}' as "archivedAt", u.revision,
        (select count(*)::int from ${organizationalUnit} child where child.parent_id = u.id
          and child.applicable_categories <@ ARRAY[${sql.join(
            allowed.map((v) => sql`${v}`),
            sql`,`,
          )}]::identity_category[]) as children,
        (select count(*)::int from ${organizationalUnit} child where child.parent_id = u.id
          and child.archived_at is null
          and child.applicable_categories <@ ARRAY[${sql.join(
            allowed.map((v) => sql`${v}`),
            sql`,`,
          )}]::identity_category[]) as "activeChildren",
        (select count(*)::int from ${identity} account where account.original_organization_id = u.id
          and ${dirSql} and (${this.auth.isDevelopment} or not account.synthetic)) as "identityCount",
        (select count(*)::int from ${identityAffiliation} aff join ${identity} account on account.user_id = aff.account_id
          where aff.unit_id = u.id and aff.ended_at is null
            and ${dirSql} and (${this.auth.isDevelopment} or not account.synthetic)) as "activeAffiliations"
      from ${organizationalUnit} u
      left join ${organizationalUnit} parent on parent.id = u.parent_id
        and parent.applicable_categories <@ ARRAY[${sql.join(
          allowed.map((v) => sql`${v}`),
          sql`,`,
        )}]::identity_category[]
      where ${where}
      order by lower(u.name), u.id
      limit 150
    `);
    let ancestors: {
      id: string;
      name: string;
      code: string;
      parentId: string | null;
      unitType: string;
    }[] = [];
    if (filter.parentId) {
      const { rows: path } = await this.db.execute<{
        id: string;
        name: string;
        code: string;
        parentId: string | null;
        unitType: string;
        depth: number;
      }>(sql`
        with recursive trail as (
          select u.id, u.name, u.code, u.parent_id as "parentId", u.unit_type as "unitType", 0 as depth
          from ${organizationalUnit} u
          where u.id = ${filter.parentId}::uuid
            and u.applicable_categories <@ ARRAY[${sql.join(
              allowed.map((v) => sql`${v}`),
              sql`,`,
            )}]::identity_category[]
          union all
          select p.id, p.name, p.code, p.parent_id, p.unit_type, trail.depth + 1
          from ${organizationalUnit} p join trail on trail."parentId" = p.id
          where trail.depth < 12
            and p.applicable_categories <@ ARRAY[${sql.join(
              allowed.map((v) => sql`${v}`),
              sql`,`,
            )}]::identity_category[]
        )
        select id, name, code, "parentId", "unitType", depth from trail order by depth desc
      `);
      ancestors = path;
    }
    return {
      nodes: rows,
      ancestors,
      canManage: actor.has("iam.organization.manage"),
    };
  }

  async impact(request: FastifyRequest, id: string) {
    const actor = await this.auth.authorize(request, "iam.organization.view");
    const allowed = actor.iamCategories("iam.organization.view");
    const {
      rows: [result],
    } = await this.db.execute<{
      id: string;
      children: number;
      activeChildren: number;
      visibleIdentities: number;
      activeAffiliations: number;
      scheduledOrActiveScopes: number;
      descendants: number;
      applicableIdRules: number;
    }>(sql`
      with recursive descendants as (
        select child.id, child.applicable_categories from ${organizationalUnit} child where child.parent_id = ${id}::uuid
        union
        select child.id, child.applicable_categories from ${organizationalUnit} child join descendants parent on parent.id = child.parent_id
      )
      select u.id,
        (select count(*)::int from descendants where applicable_categories <@ ARRAY[${sql.join(
          allowed.map((value) => sql`${value}`),
          sql`,`,
        )}]::identity_category[]) as descendants,
        (select count(*)::int from ${universityIdRule} rule where rule.active and rule.organization_type = u.unit_type
          and rule.category = any(u.applicable_categories)
          and ${actor.whereIamAccounts("iam.university-id.view", sql`rule.category`)}) as "applicableIdRules",
        (select count(*)::int from ${organizationalUnit} child where child.parent_id = u.id) as children,
        (select count(*)::int from ${organizationalUnit} child where child.parent_id = u.id and child.archived_at is null) as "activeChildren",
        (select count(*)::int from ${identity} account where account.original_organization_id = u.id
          and ${actor.whereIamAccounts("iam.directory.view", sql`account.category`)}
          and (${this.auth.isDevelopment} or not account.synthetic)) as "visibleIdentities",
        (select count(*)::int from ${identityAffiliation} affiliation join ${identity} account on account.user_id = affiliation.account_id
          where affiliation.unit_id = u.id and affiliation.ended_at is null
          and ${actor.whereIamAccounts("iam.directory.view", sql`account.category`)}
          and (${this.auth.isDevelopment} or not account.synthetic)) as "activeAffiliations",
        (select count(*)::int from ${accessAssignment} assignment join ${identity} account on account.user_id = assignment.account_id
          where assignment.resource_id = u.id::text and assignment.scope_type in ('organizational-unit','department','programme','institution','school','academic_department','administrative_department','administrative_unit','executive_office')
            and assignment.revoked_at is null and (assignment.expires_at is null or assignment.expires_at > statement_timestamp())
            and ${actor.whereIamAccounts("iam.user-access.view", sql`account.category`)}
            and (${this.auth.isDevelopment} or not account.synthetic)) as "scheduledOrActiveScopes"
      from ${organizationalUnit} u where u.id = ${id}::uuid
        and u.applicable_categories <@ ARRAY[${sql.join(
          allowed.map((v) => sql`${v}`),
          sql`,`,
        )}]::identity_category[]
        and not exists (select 1 from ${organizationalUnit} child where child.parent_id = u.id
          and not (child.applicable_categories <@ ARRAY[${sql.join(
            allowed.map((v) => sql`${v}`),
            sql`,`,
          )}]::identity_category[]))
    `);
    if (!result) throw new NotFoundException("Organizational unit not found.");
    return result;
  }

  async lifecycle(
    request: FastifyRequest,
    id: string,
    revision: string,
    archive: boolean,
  ) {
    return this.auth.mutate(
      request,
      "iam.organization.manage",
      async (authority, tx) => {
        const [unit] = await tx
          .select()
          .from(organizationalUnit)
          .where(eq(organizationalUnit.id, id))
          .for("update");
        if (!unit)
          throw new NotFoundException("Organizational unit not found.");
        for (const category of unit.applicableCategories)
          authority.assertCategory("iam.organization.manage", category);
        if (unit.revision !== revision)
          throw new ConflictException(
            "This unit changed. Reload and review it.",
          );
        if (archive === Boolean(unit.archivedAt))
          throw new ConflictException(
            "This unit is already in the requested state.",
          );
        if (archive) {
          const [child] = await tx
            .select({ id: organizationalUnit.id })
            .from(organizationalUnit)
            .where(
              and(
                eq(organizationalUnit.parentId, id),
                sql`${organizationalUnit.archivedAt} is null`,
              ),
            )
            .limit(1);
          if (child)
            throw new ConflictException("Archive active child units first.");
          const [dependent] = await tx
            .select({ id: identityAffiliation.id })
            .from(identityAffiliation)
            .where(
              and(
                eq(identityAffiliation.unitId, id),
                sql`${identityAffiliation.endedAt} is null`,
              ),
            )
            .limit(1);
          if (dependent)
            throw new ConflictException(
              "End active identity affiliations before archiving this unit.",
            );
          const scope = await tx
            .select({ id: accessAssignment.id })
            .from(accessAssignment)
            .where(
              and(
                eq(accessAssignment.resourceId, id),
                sql`${accessAssignment.scopeType} in ('organizational-unit','department','programme','institution','school','academic_department','administrative_department','administrative_unit','executive_office')
              and ${accessAssignment.revokedAt} is null
              and (${accessAssignment.expiresAt} is null or ${accessAssignment.expiresAt} > statement_timestamp())`,
              ),
            )
            .limit(1);
          if (scope.length)
            throw new ConflictException(
              "Review current and scheduled access assignments before archiving this unit.",
            );
        } else if (unit.parentId) {
          const [parent] = await tx
            .select()
            .from(organizationalUnit)
            .where(eq(organizationalUnit.id, unit.parentId));
          if (!parent || parent.archivedAt)
            throw new ConflictException("Reactivate the parent unit first.");
        }
        await tx
          .update(organizationalUnit)
          .set({
            archivedAt: archive ? new Date() : null,
            updatedAt: new Date(),
            updatedBy: authority.actor.accountId,
            revision: crypto.randomUUID(),
          })
          .where(eq(organizationalUnit.id, id));
        return {
          result: { id, archived: archive },
          history: {
            changes: {
              access: {
                action: archive
                  ? "Organizational unit archived"
                  : "Organizational unit reactivated",
                reference: id,
              },
            },
          },
        };
      },
    );
  }
  async save(
    request: FastifyRequest,
    input: UnitInput,
    id?: string,
    revision?: string,
  ) {
    return this.auth.mutate(
      request,
      "iam.organization.manage",
      async (authority, tx) => {
        for (const category of input.applicableCategories)
          authority.assertCategory("iam.organization.manage", category);
        const name = input.name.trim();
        const shortName = input.shortName.trim();
        if (!name || !shortName)
          throw new BadRequestException("Enter a name and short name.");
        const customType =
          input.unitType === "other" ? (input.customType ?? "").trim() : null;
        if (input.unitType === "other" && !customType)
          throw new BadRequestException(
            "Specify the organizational unit type.",
          );
        const [existing] = id
          ? await tx
              .select()
              .from(organizationalUnit)
              .where(eq(organizationalUnit.id, id))
              .for("update")
          : [];
        if (id && !existing)
          throw new NotFoundException("Organizational unit not found.");
        if (existing) {
          for (const category of existing.applicableCategories)
            authority.assertCategory("iam.organization.manage", category);
          if (existing.revision !== revision)
            throw new ConflictException(
              "This unit changed. Reload and review it.",
            );
          if (existing.archivedAt)
            throw new ConflictException(
              "Reactivate the unit before editing it.",
            );
        }
        if (
          input.unitType === "institution"
            ? Boolean(input.parentId)
            : !input.parentId
        )
          throw new BadRequestException("Choose an appropriate parent unit.");
        if (input.parentId) {
          const [parent] = await tx
            .select()
            .from(organizationalUnit)
            .where(eq(organizationalUnit.id, input.parentId))
            .for("update");
          if (
            !parent ||
            parent.archivedAt ||
            !allowedParents[input.unitType].includes(parent.unitType)
          )
            throw new BadRequestException(
              "Choose an active parent of an appropriate type.",
            );
          for (const category of parent.applicableCategories)
            authority.assertCategory("iam.organization.manage", category);
          if (id) {
            const { rows } = await tx.execute(sql`
            with recursive ancestors as (
              select id, parent_id from ${organizationalUnit} where id = ${input.parentId}::uuid
              union select u.id, u.parent_id from ${organizationalUnit} u join ancestors a on a.parent_id = u.id
            ) select 1 from ancestors where id = ${id}::uuid
          `);
            if (rows.length)
              throw new BadRequestException(
                "A unit cannot be moved inside its own hierarchy.",
              );
          }
        }
        if (existing && existing.unitType !== input.unitType) {
          const children = await tx
            .select({ type: organizationalUnit.unitType })
            .from(organizationalUnit)
            .where(
              and(
                eq(organizationalUnit.parentId, existing.id),
                sql`${organizationalUnit.archivedAt} is null`,
              ),
            );
          if (
            children.some(
              (child) =>
                !allowedParents[
                  child.type as keyof typeof allowedParents
                ]?.includes(input.unitType),
            )
          )
            throw new ConflictException(
              "The new type is incompatible with an active child unit.",
            );
        }
        if (
          existing &&
          existing.applicableCategories.some(
            (category) => !input.applicableCategories.includes(category),
          )
        ) {
          const [dependent] = await tx
            .select({ id: identityAffiliation.id })
            .from(identityAffiliation)
            .innerJoin(
              identity,
              eq(identity.userId, identityAffiliation.accountId),
            )
            .where(
              and(
                eq(identityAffiliation.unitId, existing.id),
                sql`${identityAffiliation.endedAt} is null`,
                sql`not (${identity.category} = any(ARRAY[${sql.join(
                  input.applicableCategories.map(
                    (category) => sql`${category}`,
                  ),
                  sql`,`,
                )}]::identity_category[]))`,
              ),
            )
            .limit(1);
          if (dependent)
            throw new ConflictException(
              "Active identity affiliations require the current categories.",
            );
        }
        const {
          rows: [ambiguous],
        } = await tx.execute<{ exists: boolean }>(sql`
          select exists(select 1 from ${universityIdRule} rule
            where rule.active and rule.organization_type is not null
              and rule.category = any(ARRAY[${sql.join(
                input.applicableCategories.map((category) => sql`${category}`),
                sql`,`,
              )}]::identity_category[])
              and strpos(${input.code}, rule.separator) > 0) as exists
        `);
        if (ambiguous?.exists)
          throw new BadRequestException(
            "The code contains a separator used by an active University ID rule.",
          );
        const [duplicate] = await tx
          .select({ id: organizationalUnit.id })
          .from(organizationalUnit)
          .where(eq(organizationalUnit.code, input.code))
          .limit(1);
        if (duplicate && duplicate.id !== id)
          throw new ConflictException(
            "That organizational code is already in use.",
          );
        const data = {
          ...input,
          name,
          shortName,
          customType,
          parentId: input.parentId ?? null,
          updatedBy: authority.actor.accountId,
          updatedAt: new Date(),
          revision: crypto.randomUUID(),
        };
        const [result] = existing
          ? await tx
              .update(organizationalUnit)
              .set(data)
              .where(
                and(
                  eq(organizationalUnit.id, existing.id),
                  eq(organizationalUnit.revision, revision!),
                ),
              )
              .returning()
          : await tx
              .insert(organizationalUnit)
              .values({ ...data, createdBy: authority.actor.accountId })
              .returning();
        if (!result)
          throw new ConflictException(
            "This unit changed. Reload and review it.",
          );
        return {
          result: { id: result.id },
          history: {
            changes: {
              access: {
                action: existing
                  ? "Organizational unit updated"
                  : "Organizational unit created",
                reference: result.id,
              },
            },
          },
        };
      },
    );
  }
}
@ApiTags("University ID Configuration")
@Controller("iam/configuration/university-ids")
@UseInterceptors(PrivateAccountResponse)
export class UniversityIdController {
  constructor(
    @Inject(OrganizationService) private readonly service: OrganizationService,
  ) {}
  @Get()
  @ApiOperation({
    summary: "Read University ID conventions within authorized categories",
  })
  list(@Req() request: FastifyRequest) {
    return this.service.idRules(request);
  }
  @Get(":category/sequences")
  @ApiOperation({
    summary:
      "Inspect sequence partitions for authorized configuration administrators",
  })
  sequences(
    @Req() request: FastifyRequest,
    @Param() { category }: CategoryParam,
    @Query() { page = 1 }: SequencePage,
  ) {
    return this.service.sequencePage(request, category, page);
  }

  @Patch(":category")
  @ApiOperation({ summary: "Update future University ID conventions" })
  update(
    @Req() request: FastifyRequest,
    @Param() { category }: CategoryParam,
    @Body() body: IdRuleInput,
  ) {
    return this.service.changeIdRule(request, category, body);
  }
}

@ApiTags("Organizational Structure")
@Controller("iam/configuration/organization")
@UseInterceptors(PrivateAccountResponse)
export class OrganizationController {
  constructor(
    @Inject(OrganizationService) private readonly service: OrganizationService,
  ) {}
  @Get()
  @ApiOperation({
    summary: "List organizational units within authorized categories",
  })
  list(@Req() req: FastifyRequest, @Query() query: UnitPage) {
    return this.service.list(req, query);
  }
  @Get("tree")
  @ApiOperation({
    summary:
      "List connected hierarchy nodes with authorized counts and breadcrumbs",
  })
  tree(@Req() req: FastifyRequest, @Query() query: UnitPage) {
    return this.service.tree(req, query);
  }
  @Post()
  @ApiOperation({ summary: "Create an organizational unit" })
  create(@Req() req: FastifyRequest, @Body() body: UnitInput) {
    return this.service.save(req, body);
  }
  @Post("export")
  @ApiOperation({
    summary: "Export authorized organizational units matching current filters",
  })
  async export(
    @Req() req: FastifyRequest,
    @Query() filter: UnitPage,
    @Res() reply: FastifyReply,
  ) {
    const workbook = await this.service.exportOrganization(req, filter);
    return reply
      .code(200)
      .header("Cache-Control", "private, no-store")
      .header("X-Content-Type-Options", "nosniff")
      .header(
        "Content-Disposition",
        'attachment; filename="iam-organizational-structure.xlsx"',
      )
      .type("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")
      .send(workbook);
  }

  @Get(":id/impact")
  @ApiOperation({
    summary: "Inspect visible direct child dependencies before changing a unit",
  })
  impact(@Req() req: FastifyRequest, @Param() { id }: UnitId) {
    return this.service.impact(req, id);
  }
  @Post(":id/archive")
  @ApiOperation({ summary: "Archive a unit without active children" })
  archive(
    @Req() req: FastifyRequest,
    @Param() { id }: UnitId,
    @Body() { revision }: UnitLifecycle,
  ) {
    return this.service.lifecycle(req, id, revision, true);
  }
  @Post(":id/reactivate")
  @ApiOperation({ summary: "Reactivate a unit with an active parent" })
  reactivate(
    @Req() req: FastifyRequest,
    @Param() { id }: UnitId,
    @Body() { revision }: UnitLifecycle,
  ) {
    return this.service.lifecycle(req, id, revision, false);
  }
  @Patch(":id")
  @ApiOperation({
    summary: "Update an organizational unit with revision checking",
  })
  update(
    @Req() req: FastifyRequest,
    @Param() { id }: UnitId,
    @Body() { revision, ...body }: UnitUpdate,
  ) {
    return this.service.save(req, body, id, revision);
  }
}

@ApiTags("Identity Attribute Configuration")
@Controller("iam/configuration/identity-attributes")
@UseInterceptors(PrivateAccountResponse)
export class IdentityAttributeController {
  constructor(
    @Inject(OrganizationService) private readonly service: OrganizationService,
  ) {}

  @Get()
  list(@Req() request: FastifyRequest) {
    return this.service.listAttributes(request);
  }

  @Get(":key/impact")
  @ApiOperation({
    summary: "Show authorized existing-value and missing-value counts",
  })
  impact(@Req() request: FastifyRequest, @Param() { key }: AttributeKey) {
    return this.service.attributeImpact(request, key);
  }

  @Get("onboarding/:category")
  onboarding(
    @Req() request: FastifyRequest,
    @Param() { category }: CategoryParam,
  ) {
    return this.service.onboardingAttributes(request, category);
  }

  @Patch(":key")
  save(
    @Req() request: FastifyRequest,
    @Param() { key }: AttributeKey,
    @Body() input: AttributeInput,
  ) {
    return this.service.saveAttribute(request, key, input);
  }
}
