import { BadRequestException } from "@nestjs/common";
import { and, or, sql, type SQL } from "drizzle-orm";
import {
  accessAssignment,
  accessProfile,
  identity,
  identityAffiliation,
  organizationalUnit,
  user,
} from "@great/database";
import {
  directoryConditionFields,
  directoryConditionOperations,
  identityProfileFields,
  type DirectoryCondition,
  type DirectoryConditionGroup,
} from "@great/shared";
import { categories } from "./catalogue.js";
import type { EffectiveAccess } from "./access.js";

const invalid = () =>
  new BadRequestException(
    "Review the advanced filter fields, operators and values.",
  );

export function directoryConditions(
  raw: string | undefined,
  actor: EffectiveAccess,
) {
  if (!raw) return;
  let groups: unknown;
  try {
    groups = JSON.parse(raw);
  } catch {
    throw invalid();
  }
  if (!Array.isArray(groups) || !groups.length || groups.length > 3)
    throw invalid();
  let count = 0;
  const parts = groups.map((group: DirectoryConditionGroup) => {
    if (
      !group ||
      !["all", "any"].includes(group.match) ||
      !Array.isArray(group.conditions) ||
      !group.conditions.length
    )
      throw invalid();
    const items = group.conditions.map((condition) => {
      if (++count > 8) throw invalid();
      return conditionSql(condition, actor);
    });
    return group.match === "all" ? and(...items) : or(...items);
  });
  return and(...parts);
}

function conditionSql(
  condition: DirectoryCondition,
  actor: EffectiveAccess,
): SQL {
  if (
    !condition ||
    !Object.hasOwn(directoryConditionFields, condition.field) ||
    typeof condition.value !== "string" ||
    condition.value.length > 200 ||
    /\p{Cc}/u.test(condition.value)
  )
    throw invalid();
  const { field, operator } = condition;
  const type = directoryConditionFields[field].type;
  const operations: readonly string[] = directoryConditionOperations[type];
  if (!operations.includes(operator)) throw invalid();
  const raw = condition.value.trim();
  if (type === "status") {
    if (!["active", "suspended", "deactivated"].includes(raw)) throw invalid();
    return sql`${identity.state} = ${raw}`;
  }
  if (type === "organization") {
    const organizationScope = actor.iamCategories("iam.organization.view");
    if (
      !organizationScope.length ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu.test(
        raw,
      )
    )
      throw invalid();
    const scopeList = sql.join(
      organizationScope.map((category) => sql`${category}`),
      sql`,`,
    );
    return sql`(exists (
        select 1 from ${organizationalUnit} u
        where u.id = ${raw}::uuid
          and u.applicable_categories <@ ARRAY[${scopeList}]::identity_category[]
      ) and (
        ${identity.originalOrganizationId} = ${raw}::uuid
        or exists (
          select 1 from ${identityAffiliation} association
          where association.account_id = ${identity.userId}
            and association.unit_id = ${raw}::uuid
            and association.ended_at is null
        )
      ))`;
  }
  if (type === "profile") {
    if (!raw || !actor.iamCategories("iam.user-access.view").length)
      throw invalid();
    return sql`(${actor.whereIamAccounts("iam.user-access.view", sql`${identity.category}`)}
      and exists (
        select 1 from ${accessAssignment} assignment join ${accessProfile} profile on profile.id = assignment.profile_id
        where assignment.account_id = ${identity.userId} and profile.id = ${raw}
          and profile.retired_at is null and assignment.source_assignment_id is null
          and assignment.revoked_at is null and assignment.starts_at <= statement_timestamp()
          and (assignment.expires_at is null or assignment.expires_at > statement_timestamp())
          and (${actor.superuser} or profile.policy <> 'protected')
      ))`;
  }
  const basic = {
    fullName: sql`${identity.displayName}`,
    reference: sql`${identity.institutionalReference}`,
    username: sql`(select filter_user.username from ${user} filter_user where filter_user.id = ${identity.userId})`,
    onboardingDate: sql`(select filter_user.created_at::date from ${user} filter_user where filter_user.id = ${identity.userId})`,
    originalYear: sql`${identity.originalYear}`,
    mustChangePassword: sql`${identity.mustChangePassword}`,
  };
  let coverage: SQL | undefined;
  let column = basic[field as keyof typeof basic];
  if (!column) {
    const allowed = actor
      .iamCategories("iam.identity.view")
      .filter(
        (category) =>
          categories.includes(category) &&
          Object.values(identityProfileFields(category)).some(
            (section) => Object.hasOwn(section, field) && !section[field]?.[2],
          ),
      );
    if (!allowed.length) throw invalid();
    coverage = sql`${identity.category} = any(ARRAY[${sql.join(
      allowed.map((category) => sql`${category}`),
      sql`,`,
    )}]::identity_category[])`;
    column = sql`(${identity.profile}->>${field}::text)`;
  }
  let test: SQL;
  if (operator === "empty" || operator === "present") {
    test =
      operator === "empty"
        ? sql`${column} is null`
        : sql`${column} is not null`;
  } else {
    if (!raw) throw invalid();
    if (type === "boolean") {
      if (!["true", "false"].includes(raw)) throw invalid();
      test = sql`${column} = ${raw === "true"}`;
    } else if (type === "text") {
      test =
        operator === "is"
          ? sql`lower(${column}) = lower(${raw})`
          : operator === "starts"
            ? sql`strpos(lower(${column}), lower(${raw})) = 1`
            : sql`strpos(lower(${column}), lower(${raw})) > 0`;
    } else {
      let value: SQL;
      if (type === "number") {
        const year = Number(raw);
        if (!Number.isInteger(year) || year < 1900 || year > 9999)
          throw invalid();
        value = sql`${year}`;
      } else {
        const date = new Date(raw + "T00:00:00Z");
        if (
          !/^\d{4}-\d{2}-\d{2}$/u.test(raw) ||
          !Number.isFinite(date.valueOf()) ||
          date.toISOString().slice(0, 10) !== raw
        )
          throw invalid();
        value = field === "onboardingDate" ? sql`${raw}::date` : sql`${raw}`;
      }
      test =
        operator === "is"
          ? sql`${column} = ${value}`
          : operator === "gte"
            ? sql`${column} >= ${value}`
            : sql`${column} <= ${value}`;
    }
  }
  return and(coverage, test)!;
}
