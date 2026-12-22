import type { BulkTextTransform } from "@great/shared";
import type {
  BulkOperation,
  BulkSelection,
  IdentityCategory,
  BulkGrantConfiguration,
} from "@great/shared";

export const formCodes: Record<BulkOperation, string> = {
  create: "FRM-BULK-USR-01",
  update: "FRM-BULK-USR-02",
  grant: "FRM-BULK-ACC-01",
  revoke: "FRM-BULK-ACC-02",
  reset: "FRM-BULK-SEC-01",
  suspend: "FRM-BULK-LFC-01",
  reactivate: "FRM-BULK-LFC-02",
  deactivate: "FRM-BULK-LFC-03",
};

export type BulkFormDraftData = {
  category: IdentityCategory | "";
  reasonCode?: string;
  combinedLifecycle?: string;
  combined?: boolean;
  grants?: BulkGrantConfiguration[];
  revokeAllDirect?: boolean;
  formRevision?: string;
  wardIds?: string;
  wardKind?: "parent" | "guardian";
  wardExpiry?: string;
  sourceName?: string;
  reportingReference?: string;
  additionalUnits?: string;
  selection?: BulkSelection;
  mapping?: {
    columns?: number[];
    transforms?: BulkTextTransform[];
    wards?: number[];
    existingPerson?: number;
    attributes?: Record<string, number>;
    profile?: Record<string, number>;
    overrides?: Record<string, number>;
    reset?: number;
    headerRow?: number;
    delimiter?: string;
  };
  commonUnit: string;
  commonYear: string;
  commonProfile: Record<string, string>;
  onboardingProfile: string;
  onboardingScope: string;
  generate: boolean;
  affiliation?: { id: string; name: string };
  profileId: string;
  removeProfileId: string;
  scope: string;
  scopeCategories: IdentityCategory[];
  startsAt: string;
  expiresAt: string;
  templateFields: string[];
  templateReset: boolean;
  templateOverrides: boolean;
  gridMode: boolean;
  columnMode: boolean;
  grid: string[][];
  gridFields?: string[];
  excludedRows?: number[];
};

export type BulkFormDraft = {
  id: string;
  name: string;
  revision: string;
  operation: BulkOperation;
  updatedAt: string;
  data: BulkFormDraftData;
};

export function createDraftId() {
  return crypto.randomUUID();
}

export function redactLegacyDraftCredentials() {
  const key = "iam_bulk_form_drafts_v1";
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return;
    const data: unknown = JSON.parse(raw);
    if (!Array.isArray(data)) return;
    let updated = false;
    for (const draft of data) {
      const index =
        draft?.operation === "create"
          ? 3
          : draft?.operation === "reset"
            ? 1
            : -1;
      if (index < 0 || !Array.isArray(draft?.data?.grid)) continue;
      for (const row of draft.data.grid) {
        if (
          Array.isArray(row) &&
          typeof row[index] === "string" &&
          row[index]
        ) {
          row[index] = "";
          updated = true;
        }
      }
    }
    if (updated) localStorage.setItem(key, JSON.stringify(data));
  } catch {
    // Restricted browser storage does not affect server drafts.
  }
}
