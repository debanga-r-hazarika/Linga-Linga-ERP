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
  // Self-Service & Workspace
  "workspace.home.view": self(
    "workspace",
    "home",
    "view",
    "Workspace: Open Home",
    "Open the signed-in institutional workspace.",
  ),
  "account.profile.view": self(
    "account",
    "profile",
    "view",
    "Account: View Own Profile",
    "Read your signed-in profile and account details.",
  ),
  "account.password.change": self(
    "account",
    "password",
    "change",
    "Account: Change Own Password",
    "Update the password for your signed-in account.",
  ),
  "account.session.view": self(
    "account",
    "session",
    "view",
    "Account: View Active Sessions",
    "Inspect active sign-in sessions for your account.",
  ),
  "account.session.revoke": self(
    "account",
    "session",
    "revoke",
    "Account: Revoke Active Sessions",
    "End active sign-in sessions for your account.",
  ),

  // Overview
  "iam.overview.view": iam(
    "overview",
    "view",
    "Overview: View IAM Dashboard",
    "Read Fusion IAM KPIs, posture summaries, and overview metrics.",
    "configurable",
  ),

  // Central Directory
  "iam.directory.view": iam(
    "directory",
    "view",
    "Central Directory: View Users",
    "Browse and search authorized user records in the directory.",
    "configurable",
  ),
  "iam.account.create": iam(
    "account",
    "create",
    "Central Directory: Create User",
    "Provision new user accounts in authorized identity categories.",
  ),
  "iam.account.update": iam(
    "account",
    "update",
    "Central Directory: Update User",
    "Edit general account details for authorized users.",
  ),
  "iam.account.reset-password": iam(
    "account",
    "reset-password",
    "Central Directory: Reset Password",
    "Issue a temporary password for an authorized user account.",
  ),
  "iam.account.suspend": iam(
    "account",
    "suspend",
    "Central Directory: Suspend User",
    "Temporarily suspend an authorized user account.",
  ),
  "iam.account.reactivate": iam(
    "account",
    "reactivate",
    "Central Directory: Reactivate User",
    "Restore a suspended user account to active status.",
  ),
  "iam.account.deactivate": iam(
    "account",
    "deactivate",
    "Central Directory: Deactivate User",
    "Permanently deactivate an authorized user account.",
  ),
  "iam.identity.view": iam(
    "identity",
    "view",
    "Central Directory: View Identity Records",
    "Read standard institutional identity fields for authorized categories.",
    "configurable",
  ),
  "iam.identity-sensitive.view": iam(
    "identity-sensitive",
    "view",
    "Central Directory: View Sensitive Identity Fields",
    "Read private personal and contact details for authorized users.",
  ),
  "iam.identity-sensitive.edit": iam(
    "identity-sensitive",
    "edit",
    "Central Directory: Edit Sensitive Identity Fields",
    "Update private personal and contact details for authorized users.",
  ),
  "iam.identity-relationships.manage": iam(
    "identity-relationships",
    "manage",
    "Central Directory: Manage Relationships",
    "Maintain parent, guardian, and reporting relationships for users.",
  ),
  "iam.affiliation.manage": iam(
    "affiliation",
    "manage",
    "Central Directory: Manage Affiliations",
    "Add or end organizational affiliations for authorized identity categories.",
  ),
  "iam.export.run": iam(
    "export",
    "run",
    "Central Directory: Export Users",
    "Export authorized user directory records and permitted fields.",
  ),

  // Bulk Management
  "iam.bulk.onboard": iam(
    "bulk",
    "onboard",
    "Bulk Management: Create Users in Bulk",
    "Onboard and create new user accounts through batch operations.",
  ),
  "iam.bulk.manage": iam(
    "bulk",
    "manage",
    "Bulk Management: Modify & Assign in Bulk",
    "Apply authorized account updates and access changes in batch operations.",
  ),
  "iam.bulk.monitor": iam(
    "bulk",
    "monitor",
    "Bulk Management: Monitor Batch Operations",
    "View progress, results, and error reports for authorized batch jobs.",
  ),

  // Access Profiles
  "iam.profile.view": iam(
    "profile",
    "view",
    "Access Profiles: View Profiles",
    "Read authorized access profiles, permissions, and assigned user counts.",
    "configurable",
  ),
  "iam.profile.manage": iam(
    "profile",
    "manage",
    "Access Profiles: Create & Manage Profiles",
    "Create, edit, or disable operational access profiles in authorized categories.",
  ),
  "iam.default.view": iam(
    "default",
    "view",
    "Access Profiles: View Default Access",
    "Read Birthright / Default Access baselines for identity categories.",
  ),
  "iam.default.configure": iam(
    "default",
    "configure",
    "Access Profiles: Configure Default Access",
    "Modify Birthright / Default Access permissions for eligible categories.",
  ),

  // Access Assignments
  "iam.assignment.grant": iam(
    "assignment",
    "grant",
    "Access Assignments: Assign Access",
    "Grant explicitly assignable access profiles to authorized users.",
  ),
  "iam.assignment.revoke": iam(
    "assignment",
    "revoke",
    "Access Assignments: Revoke Access",
    "Revoke active or scheduled access profile assignments.",
  ),
  "iam.assistant.manage": iam(
    "assistant",
    "manage",
    "Access Assignments: Manage Assistants",
    "Assign or revoke authorized assistant access relationships.",
  ),
  "iam.delegation.manage": iam(
    "delegation",
    "manage",
    "Access Assignments: Manage Temporary Access",
    "Grant or revoke time-bound temporary access delegations.",
  ),

  // User Access
  "iam.user-access.view": iam(
    "user-access",
    "view",
    "User Access: View Effective Access",
    "Inspect effective permissions, access graph, and impact simulations for users.",
    "configurable",
  ),

  // Audit Logs
  "iam.history.view": iam(
    "history",
    "view",
    "Audit Logs: View Activity & Audit Logs",
    "Read Fusion IAM audit trails, timelines, and compliance exports.",
    "configurable",
  ),

  // Configuration
  "iam.university-id.view": iam(
    "university-id",
    "view",
    "Configuration: View University ID Formats",
    "Read configured University ID naming conventions and rules.",
    "configurable",
  ),
  "iam.university-id.manage": iam(
    "university-id",
    "manage",
    "Configuration: Manage University ID Formats",
    "Create or update University ID conventions and format rules.",
  ),
  "iam.organization.view": iam(
    "organization",
    "view",
    "Configuration: View Organizational Structure",
    "Read campuses, departments, and organizational hierarchy units.",
    "configurable",
  ),
  "iam.organization.manage": iam(
    "organization",
    "manage",
    "Configuration: Manage Organizational Structure",
    "Create, edit, or reorganize institutional hierarchy units.",
  ),
  "iam.identity-attributes.manage": iam(
    "identity-attributes",
    "manage",
    "Configuration: Manage Identity Attributes",
    "Configure governed custom identity fields and attribute schemas.",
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
