import { BadRequestException, ForbiddenException } from "@nestjs/common";
import {
  identityProfileFields,
  type IdentityCategory,
  type IdentityProfile,
} from "@great/shared";
import type { EffectiveAccess } from "./access.js";

export function profilePermissions(
  actor: EffectiveAccess,
  category: IdentityCategory,
) {
  const view = actor.iamCategories("iam.identity.view").includes(category);
  const sensitive =
    view &&
    actor.iamCategories("iam.identity-sensitive.view").includes(category);
  return {
    view,
    sensitive,
    editSensitive:
      sensitive &&
      actor.iamCategories("iam.identity-sensitive.edit").includes(category),
  };
}

export function visibleIdentityProfile(
  profile: IdentityProfile,
  category: IdentityCategory,
  sensitive: boolean,
) {
  return Object.fromEntries(
    Object.entries(
      Object.assign({}, ...Object.values(identityProfileFields(category))),
    )
      .filter(
        ([key, field]) =>
          (sensitive || !(field as [string, string, true?])[2]) &&
          Object.hasOwn(profile, key),
      )
      .map(([key]) => [key, profile[key]!]),
  );
}

export function identityProfilePatch(
  input: IdentityProfile,
  actor: EffectiveAccess,
  category: IdentityCategory,
): Record<string, string | null> {
  const permissions = profilePermissions(actor, category);
  if (!permissions.view) throw new ForbiddenException("Access denied");
  const patch: Record<string, string | null> = {};
  const sections = Object.values(identityProfileFields(category));
  if (Object.keys(input).length > 40)
    throw new BadRequestException("Too many identity fields.");
  for (const [key, value] of Object.entries(input)) {
    const field = sections.find((section) => Object.hasOwn(section, key))?.[
      key
    ];
    if (!field)
      throw new BadRequestException("Unknown identity profile field.");
    const [label, kind, sensitive] = field;
    if (sensitive && !permissions.editSensitive)
      throw new ForbiddenException("Access denied");
    if (typeof value !== "string")
      throw new BadRequestException("Invalid identity profile value.");
    const normalized = value.trim();
    const invalid = () =>
      new BadRequestException({
        field: key,
        message: "Enter a valid value for " + label.toLowerCase() + ".",
      });
    if (
      normalized.length > (kind === "multiline" ? 2000 : 254) ||
      /\p{Cc}/u.test(
        kind === "multiline" ? normalized.replace(/[\t\r\n]/g, "") : normalized,
      )
    )
      throw invalid();
    if (normalized && kind === "date") {
      const date = new Date(normalized + "T00:00:00Z");
      if (
        !/^\d{4}-\d{2}-\d{2}$/u.test(normalized) ||
        !Number.isFinite(date.valueOf()) ||
        date.toISOString().slice(0, 10) !== normalized ||
        (key === "birthDate" && date.valueOf() > Date.now())
      )
        throw invalid();
    }
    if (
      normalized &&
      kind === "email" &&
      (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/u.test(normalized) ||
        normalized.toLowerCase().endsWith(".invalid"))
    )
      throw invalid();
    if (
      normalized &&
      kind === "tel" &&
      (!/^[+\d ()x.-]{5,40}$/iu.test(normalized) || !/\d/u.test(normalized))
    )
      throw invalid();
    patch[key] = normalized || null;
  }
  return patch;
}
