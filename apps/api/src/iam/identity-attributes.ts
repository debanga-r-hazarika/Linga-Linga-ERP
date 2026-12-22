import { BadRequestException, ForbiddenException } from "@nestjs/common";
import { createHash } from "node:crypto";
import { asc } from "drizzle-orm";
import {
  identityAttribute,
  type createDatabase,
  type DatabaseTransaction,
} from "@great/database";
import type {
  AttributeDefinition,
  AttributeValue,
  AttributeValues,
  IdentityCategory,
} from "@great/shared";
import type { EffectiveAccess } from "./access.js";
import { profilePermissions } from "./identity-profile.js";

type Queryable = ReturnType<typeof createDatabase>["db"] | DatabaseTransaction;

export function attributeDefinitions(db: Queryable) {
  return db
    .select()
    .from(identityAttribute)
    .orderBy(asc(identityAttribute.displayOrder), asc(identityAttribute.key));
}

export function readableAttributes(
  definitions: AttributeDefinition[],
  actor: EffectiveAccess,
  category: IdentityCategory,
) {
  const profile = profilePermissions(actor, category);
  return profile.view
    ? definitions.filter(
        (def) =>
          def.applicableCategories.includes(category) &&
          (!def.sensitive || profile.sensitive),
      )
    : [];
}

export function validAttributeValue(
  definition: AttributeDefinition,
  value: unknown,
): value is AttributeValue {
  const { type, options, minimum, maximum } = definition;
  const inRange = (value: number) =>
    value >= (minimum ?? -Infinity) && value <= (maximum ?? Infinity);
  if (type === "boolean") return typeof value === "boolean";
  if (type === "number")
    return (
      typeof value === "number" && Number.isFinite(value) && inRange(value)
    );
  if (type === "multiselect")
    return (
      Array.isArray(value) &&
      value.length > 0 &&
      value.length <= options.length &&
      new Set(value).size === value.length &&
      value.every((item) => typeof item === "string" && options.includes(item))
    );
  if (
    typeof value !== "string" ||
    !value.trim() ||
    /\p{Cc}/u.test(
      type === "multiline" ? value.replace(/[\t\r\n]/g, "") : value,
    )
  )
    return false;
  if (type === "select") return options.includes(value);
  if (type === "date") {
    if (!/^\d{4}-\d\d-\d\d$/u.test(value)) return false;
    const date = new Date(value + "T00:00:00Z");
    return (
      Number.isFinite(date.valueOf()) &&
      date.toISOString().slice(0, 10) === value
    );
  }
  return (
    value.length <= (type === "text" ? 254 : 2000) && inRange(value.length)
  );
}

export function validateIdentityAttributes(
  allDefinitions: AttributeDefinition[],
  values: Record<string, unknown> | undefined,
  actor: EffectiveAccess,
  category: IdentityCategory,
  creating: boolean,
) {
  const permissions = profilePermissions(actor, category);
  const definitions = allDefinitions.filter(
    (def) => !def.archived && def.applicableCategories.includes(category),
  );
  const available = new Map(definitions.map((def) => [def.key, def]));
  const entries = Object.entries(values ?? {});
  if (entries.length > 100)
    throw new BadRequestException("Too many custom fields.");
  const result: Record<string, AttributeValue | null> = {};
  for (const [key, submitted] of entries) {
    const definition = available.get(key);
    if (
      !permissions.view ||
      !definition ||
      (definition.sensitive && !permissions.editSensitive)
    )
      throw new ForbiddenException("This custom field is unavailable.");
    const value =
      typeof submitted === "string" ? submitted.trim() || null : submitted;
    if (value === null && !definition.required) result[key] = null;
    else if (validAttributeValue(definition, value)) result[key] = value;
    else
      throw new BadRequestException({
        field: "attributes." + key,
        message: "Enter a valid value for " + definition.label + ".",
      });
  }
  if (creating)
    for (const definition of definitions) {
      if (Object.hasOwn(result, definition.key)) continue;
      if (definition.defaultValue !== null)
        result[definition.key] = definition.defaultValue;
      else if (definition.required)
        throw new BadRequestException({
          field: "attributes." + definition.key,
          message:
            definition.sensitive && !permissions.editSensitive
              ? "An authorized operator must complete a required identity field."
              : "Enter a value for " + definition.label + ".",
        });
    }
  return result;
}

export async function identityAttributePatch(
  db: DatabaseTransaction,
  values: Record<string, unknown> | undefined,
  actor: EffectiveAccess,
  category: IdentityCategory,
  creating: boolean,
) {
  return validateIdentityAttributes(
    await attributeDefinitions(db),
    values,
    actor,
    category,
    creating,
  );
}

export function attributeRevision(
  definitions: AttributeDefinition[],
  category: IdentityCategory,
) {
  return createHash("sha256")
    .update(
      JSON.stringify(
        definitions
          .filter(
            (def) =>
              def.applicableCategories.includes(category) && !def.archived,
          )
          .map(({ key, revision }) => [key, revision]),
      ),
    )
    .digest("hex");
}

export function bulkAttributeValues(
  definitions: AttributeDefinition[],
  cells: Record<string, string>,
  actor: EffectiveAccess,
  category: IdentityCategory,
  existing?: AttributeValues,
) {
  const allowed = new Map(
    readableAttributes(definitions, actor, category)
      .filter((def) => !def.archived && !def.sensitive && def.importable)
      .map((def) => [def.key, def]),
  );
  return Object.fromEntries(
    Object.entries(cells)
      .filter(([, value]) => value.trim() && value.trim() !== "#KEEP")
      .map(([key, value]) => {
        const definition = allowed.get(key);
        if (!definition)
          throw new BadRequestException(
            "This custom field is unavailable for import.",
          );
        const input = value.trim();
        const action = /^(#APPEND|#REMOVE|#REPLACE):/u.exec(input)?.[1];
        const raw = action ? input.slice(action.length + 1).trim() : input;
        if (action === "#APPEND" || action === "#REMOVE") {
          if (definition.type !== "multiselect" || !existing)
            throw new BadRequestException(
              "Append and remove require an existing multiselect field.",
            );
          const current = existing[key];
          const values = Array.isArray(current) ? current : [];
          const changed = raw
            .split("|")
            .map((item) => item.trim())
            .filter(Boolean);
          if (
            !changed.length ||
            changed.some((item) => !definition.options.includes(item))
          )
            throw new BadRequestException(
              "Select valid values for the multiselect change.",
            );
          return [
            key,
            action === "#APPEND"
              ? [...new Set([...values, ...changed])]
              : values.filter((item) => !changed.includes(item)),
          ];
        }
        const parsed =
          !action && raw === "#CLEAR"
            ? null
            : definition.type === "number"
              ? /^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/iu.test(raw)
                ? Number(raw)
                : raw
              : definition.type === "boolean"
                ? raw.toLowerCase() === "true"
                  ? true
                  : raw.toLowerCase() === "false"
                    ? false
                    : raw
                : definition.type === "multiselect"
                  ? raw
                      .split("|")
                      .map((item) => item.trim())
                      .filter(Boolean)
                  : raw;
        return [key, parsed];
      }),
  );
}

export function visibleAttributeValues(
  definitions: AttributeDefinition[],
  values: AttributeValues,
) {
  return Object.fromEntries(
    definitions
      .filter(({ key }) => Object.hasOwn(values, key))
      .map(({ key }) => [key, values[key]!]),
  );
}
