import { useState } from "react";
import { X } from "lucide-react";
import type {
  BulkFilters,
  IdentityCategory,
  UserDirectory,
} from "@great/shared";
import {
  ConditionGroups,
  type OrganizationOption,
  type ProfileOption,
} from "./condition-groups";
import { useIamWorkspace } from "./workspace-components";

export const advancedKeys = [
  "organizationId",
  "originalYear",
  "attributeKey",
  "attributeValue",
  "criteria",
] as const;

export const viewKeys = [
  "search",
  "category",
  "status",
  "sort",
  "direction",
  "pageSize",
  ...advancedKeys,
];

export function DirectoryFilters({
  open,
  onClose,
  data,
  filters,
  apply,
}: {
  open: boolean;
  onClose: () => void;
  data: UserDirectory;
  filters: BulkFilters;
  apply: (filters: Record<string, string>) => void;
}) {
  const [attributeKey, setAttributeKey] = useState(filters.attributeKey ?? "");
  const [attributeValue, setAttributeValue] = useState(
    filters.attributeValue ?? "",
  );

  const unitParams = new URLSearchParams({
    pageSize: "200",
    ...(filters.category ? { category: filters.category } : {}),
  });
  const units = useIamWorkspace<{
    units: (OrganizationOption & {
      applicableCategories: IdentityCategory[];
    })[];
  }>(
    "configuration/organization?" + unitParams,
    open && data.canFilterOrganization,
  );
  const profiles = useIamWorkspace<{
    profiles: ProfileOption[];
  }>("access/profiles?pageSize=100", open);

  if (!open) return null;

  const hasActiveLegacyFilters = Boolean(
    filters.status ||
    filters.organizationId ||
    filters.originalYear ||
    filters.attributeKey,
  );

  return (
    <section
      className="iam-sn-filter-panel"
      aria-label="Advanced filter builder"
    >
      <header className="iam-sn-filter-header">
        <div>
          <strong>Filter conditions</strong>
          <span className="iam-sn-filter-subtitle">
            Build queries with AND / OR conditions
          </span>
        </div>
        <button
          type="button"
          className="iam-close-btn"
          aria-label="Close advanced filters"
          onClick={onClose}
        >
          <X size={16} aria-hidden="true" />
        </button>
      </header>
      <ConditionGroups
        value={filters.criteria}
        customFields={data.identityProfileCategories.length > 0}
        canFilterOrganization={data.canFilterOrganization}
        organizations={units.data?.units ?? []}
        profiles={profiles.data?.profiles ?? []}
        attributes={data.filterableAttributes}
        attributeKey={attributeKey}
        attributeValue={attributeValue}
        onAttributeChange={(key, value) => {
          setAttributeKey(key);
          setAttributeValue(value);
        }}
        hasActiveLegacyFilters={hasActiveLegacyFilters}
        clearAll={() => {
          setAttributeKey("");
          setAttributeValue("");
          apply({
            status: "",
            ...Object.fromEntries(advancedKeys.map((key) => [key, ""])),
          });
        }}
        apply={(criteria) => {
          apply({
            criteria,
            attributeKey,
            attributeValue: attributeKey ? attributeValue : "",
          });
        }}
      />
    </section>
  );
}
