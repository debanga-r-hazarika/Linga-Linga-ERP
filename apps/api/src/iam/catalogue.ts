import type { IdentityCategory, ProfileDefinition } from "@great/shared";

export const categories = [
  "staff",
  "faculty",
  "executive",
  "student",
  "parent",
] as const;
const professional = ["staff", "faculty", "executive"] as const;

export type Entitlement = {
  module: string;
  resource: string;
  action: string;
  label: string;
  description: string;
  eligibleCategories: readonly IdentityCategory[];
  scopeTypes: readonly string[];
  assignment: "system" | "configurable";
  delegable: boolean;
  defaultEligible: boolean;
};

export function supportsDefaultAccess(entry: Entitlement | undefined) {
  return (
    entry?.defaultEligible === true &&
    entry.module !== "iam" &&
    entry.scopeTypes.length === 1 &&
    entry.scopeTypes[0] === "self"
  );
}

function self(
  module: string,
  resource: string,
  action: string,
  label: string,
  description: string,
): Entitlement {
  return {
    module,
    resource,
    action,
    label,
    description,
    eligibleCategories: categories,
    scopeTypes: ["self"],
    assignment: "configurable",
    delegable: false,
    defaultEligible: true,
  };
}

function iam(
  resource: string,
  action: string,
  label: string,
  description: string,
  assignment: Entitlement["assignment"] = "system",
): Entitlement {
  return {
    module: "iam",
    resource,
    action,
    label,
    description,
    eligibleCategories: professional,
    scopeTypes: ["institution"],
    assignment,
    delegable: false,
    defaultEligible: false,
  };
}

export const entitlementCatalogue = {
  "workspace.home.view": self(
    "workspace",
    "home",
    "view",
    "My Workspace",
    "Open the signed-in workspace.",
  ),
  "account.profile.view": self(
    "account",
    "profile",
    "view",
    "My Profile",
    "Read your signed-in profile.",
  ),
  "account.password.change": self(
    "account",
    "password",
    "change",
    "Change Password",
    "Change your own password.",
  ),
  "account.session.view": self(
    "account",
    "session",
    "view",
    "View Sessions",
    "Inspect your own active sessions.",
  ),
  "account.session.revoke": self(
    "account",
    "session",
    "revoke",
    "Revoke Session",
    "End your own active sessions.",
  ),
  "iam.overview.view": iam(
    "overview",
    "view",
    "View Overview",
    "Read authorized IAM overview information.",
    "configurable",
  ),
  "iam.directory.view": iam(
    "directory",
    "view",
    "View Users",
    "Read authorized directory records.",
    "configurable",
  ),
  "iam.account.create": iam(
    "account",
    "create",
    "Create User",
    "Provision accounts in authorized categories.",
  ),
  "iam.account.update": iam(
    "account",
    "update",
    "Update User",
    "Edit permitted account details.",
  ),
  "iam.account.reset-password": iam(
    "account",
    "reset-password",
    "Reset Password",
    "Set a temporary password for an authorized account.",
  ),
  "iam.account.suspend": iam(
    "account",
    "suspend",
    "Suspend User",
    "Suspend an authorized account.",
  ),
  "iam.account.reactivate": iam(
    "account",
    "reactivate",
    "Reactivate User",
    "Reactivate an authorized account.",
  ),
  "iam.account.deactivate": iam(
    "account",
    "deactivate",
    "Deactivate User",
    "Deactivate an authorized account.",
  ),
  "iam.profile.view": iam(
    "profile",
    "view",
    "View Access Profiles",
    "Read authorized access profiles.",
    "configurable",
  ),
  "iam.profile.manage": iam(
    "profile",
    "manage",
    "Manage Access Profiles",
    "Create or revise permitted operational profiles.",
  ),
  "iam.assignment.grant": iam(
    "assignment",
    "grant",
    "Assign Access",
    "Grant explicitly assignable profiles.",
  ),
  "iam.assignment.revoke": iam(
    "assignment",
    "revoke",
    "Revoke Access",
    "Revoke explicitly manageable assignments.",
  ),
  "iam.default.view": iam(
    "default",
    "view",
    "View Default Access",
    "Read approved category defaults.",
  ),
  "iam.default.configure": iam(
    "default",
    "configure",
    "Configure Default Access",
    "Manage eligible category defaults.",
  ),
  "iam.assistant.manage": iam(
    "assistant",
    "manage",
    "Manage Assistants",
    "Manage authorized assistant relationships.",
  ),
  "iam.delegation.manage": iam(
    "delegation",
    "manage",
    "Manage Temporary Access",
    "Manage authorized temporary delegations.",
  ),
  "iam.identity.view": iam(
    "identity",
    "view",
    "View Identity Records",
    "Read standard institutional identity fields for authorized categories.",
    "configurable",
  ),
  "iam.identity-sensitive.view": iam(
    "identity-sensitive",
    "view",
    "View Sensitive Identity Fields",
    "Read private personal and contact fields for authorized categories.",
  ),
  "iam.identity-sensitive.edit": iam(
    "identity-sensitive",
    "edit",
    "Edit Sensitive Identity Fields",
    "Change private personal and contact fields for authorized categories.",
  ),
  "iam.user-access.view": iam(
    "user-access",
    "view",
    "View User Access",
    "Inspect effective access for authorized accounts.",
    "configurable",
  ),
  "iam.bulk.onboard": iam(
    "bulk",
    "onboard",
    "Bulk Onboard",
    "Create users through authorized batch operations.",
  ),
  "iam.bulk.monitor": iam(
    "bulk",
    "monitor",
    "Monitor Institution Batches",
    "Read operation progress within granted account and operation scope.",
  ),
  "iam.bulk.manage": iam(
    "bulk",
    "manage",
    "Manage Users in Bulk",
    "Apply independently authorized account operations in bulk.",
  ),
  "iam.export.run": iam(
    "export",
    "run",
    "Export Users",
    "Export only authorized records and fields.",
  ),
  "iam.university-id.view": iam(
    "university-id",
    "view",
    "View University ID Conventions",
    "Read authorized University ID conventions.",
    "configurable",
  ),
  "iam.university-id.manage": iam(
    "university-id",
    "manage",
    "Manage University ID Conventions",
    "Configure University ID conventions.",
  ),
  "iam.organization.view": iam(
    "organization",
    "view",
    "View Organizational Structure",
    "Read institutional organizational records.",
    "configurable",
  ),
  "iam.identity-attributes.manage": iam(
    "identity-attributes",
    "manage",
    "Configure Identity Attributes",
    "Manage governed custom identity fields.",
  ),
  "iam.identity-relationships.manage": iam(
    "identity-relationships",
    "manage",
    "Manage Institutional Relationships",
    "Maintain authorized parent, guardian and reporting records.",
  ),
  "iam.affiliation.manage": iam(
    "affiliation",
    "manage",
    "Manage Identity Affiliations",
    "Add or end affiliations for authorized identity categories.",
  ),
  "iam.organization.manage": iam(
    "organization",
    "manage",
    "Manage Organizational Structure",
    "Manage institutional organizational records.",
  ),
  "iam.history.view": iam(
    "history",
    "view",
    "View Activity History",
    "Read authorized IAM activity.",
    "configurable",
  ),
} satisfies Record<string, Entitlement>;

export type BuiltinEntitlement = keyof typeof entitlementCatalogue;
export const registry: ReadonlyMap<string, Entitlement> = new Map(
  Object.entries(entitlementCatalogue),
);

type SystemProfile = Omit<ProfileDefinition, "revision" | "retiredAt">;
const viewer = [
  "iam.identity.view",
  "iam.university-id.view",
  "iam.organization.view",
  "iam.overview.view",
  "iam.directory.view",
  "iam.profile.view",
  "iam.user-access.view",
  "iam.history.view",
] satisfies BuiltinEntitlement[];
const analyst = [
  "iam.identity.view",
  "iam.university-id.view",
  "iam.organization.view",
  "iam.overview.view",
  "iam.directory.view",
  "iam.profile.view",
  "iam.account.create",
  "iam.account.update",
  "iam.account.reset-password",
  "iam.bulk.onboard",
  "iam.assignment.grant",
] satisfies BuiltinEntitlement[];
export const requiredBaselinePermissions = [
  "workspace.home.view",
  "account.profile.view",
  "account.password.change",
  "account.session.view",
  "account.session.revoke",
] as const satisfies readonly BuiltinEntitlement[];
const title = (category: string) =>
  category[0]!.toUpperCase() + category.slice(1);
export const baselineId = (category: IdentityCategory) => "base." + category;

export const systemProfiles: ReadonlyMap<string, SystemProfile> = new Map(
  [
    ...categories.map((category): SystemProfile => ({
      id: baselineId(category),
      name: title(category) + " Base Access",
      description: "Self-service access for " + title(category) + " accounts.",
      kind: "baseline",
      eligibleCategories: [category],
      policy: "default_only",
      entitlementIds: requiredBaselinePermissions,
    })),
    ...(
      [
        [
          "iam.manager",
          "IAM Manager",
          "Manage accounts, profiles and operational access.",
          "protected",
          Object.keys(entitlementCatalogue).filter((id) =>
            id.startsWith("iam."),
          ),
        ],
        [
          "iam.analyst",
          "IAM Analyst",
          "Administer ordinary accounts and authorized onboarding.",
          "protected",
          analyst,
        ],
        [
          "iam.viewer",
          "IAM Viewer",
          "Read authorized IAM information.",
          "manager",
          viewer,
        ],
      ] as const
    ).map(([id, name, description, policy, entitlementIds]): SystemProfile => ({
      id,
      name,
      description,
      kind: "standard",
      eligibleCategories: professional,
      policy,
      entitlementIds,
    })),
  ].map((profile) => [profile.id, profile]),
);

function sameMembers(left: readonly string[], right: readonly string[]) {
  return (
    left.length === right.length &&
    new Set(left).size === left.length &&
    left.every((id) => right.includes(id))
  );
}

export function validateProfile(
  profile: ProfileDefinition,
  catalogue: ReadonlyMap<string, Entitlement> = registry,
) {
  if (
    profile.retiredAt ||
    !profile.eligibleCategories.length ||
    !profile.entitlementIds.length ||
    profile.eligibleCategories.length !==
      new Set(profile.eligibleCategories).size ||
    profile.entitlementIds.length !== new Set(profile.entitlementIds).size ||
    !profile.eligibleCategories.every((category) =>
      categories.includes(category),
    )
  )
    return false;
  const system = systemProfiles.get(profile.id);
  if (system) {
    if (
      profile.kind !== system.kind ||
      (system.policy === "protected"
        ? profile.policy !== "protected"
        : !["manager", "analyst", "default_only"].includes(profile.policy) ||
          (system.kind === "baseline" && profile.policy !== system.policy)) ||
      (system.kind === "baseline" &&
        (!sameMembers(profile.eligibleCategories, system.eligibleCategories) ||
          !requiredBaselinePermissions.every((id) =>
            profile.entitlementIds.includes(id),
          ) ||
          !profile.entitlementIds.every((id) =>
            supportsDefaultAccess(catalogue.get(id)),
          )))
    )
      return false;
  } else if (
    profile.kind !== "custom" ||
    !["manager", "analyst", "protected"].includes(profile.policy)
  ) {
    return false;
  }
  return profile.entitlementIds.every((id) => {
    const entry = catalogue.get(id);
    return (
      entry &&
      (system || entry.assignment === "configurable") &&
      profile.eligibleCategories.every((category) =>
        entry.eligibleCategories.includes(category),
      )
    );
  });
}
