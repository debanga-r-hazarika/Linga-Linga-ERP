export type IdentityCategory =
  "staff" | "faculty" | "executive" | "student" | "parent";

export type DomainScopeType =
  | "organizational-unit"
  | "department"
  | "programme"
  | "allocated-resource"
  | "authorized-ward"
  | `${string}.${string}`;

export type ResourceScope =
  | { type: "institution"; targetCategories?: readonly IdentityCategory[] }
  | { type: "self" }
  | { type: "resource"; scopeType: DomainScopeType; resourceId: string };

export type ProfileDefinition = {
  id: string;
  name: string;
  description: string;
  kind: "baseline" | "standard" | "custom";
  eligibleCategories: readonly IdentityCategory[];
  policy: "default_only" | "protected" | "manager" | "analyst";
  retiredAt: Date | null;
  revision: string;
  entitlementIds: readonly string[];
};
