import type { BulkOperation, IdentityCategory } from "@great/shared";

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
};

export type BulkFormDraft = {
  id: string;
  formCode: string;
  operation: BulkOperation;
  updatedAt: string;
  data: BulkFormDraftData;
};

const storageKey = "iam_bulk_form_drafts_v1";

export function listBulkDrafts(): BulkFormDraft[] {
  try {
    const raw = window.localStorage.getItem(storageKey);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as BulkFormDraft[]) : [];
  } catch {
    return [];
  }
}

export function getBulkDraft(id: string): BulkFormDraft | undefined {
  return listBulkDrafts().find((item) => item.id === id);
}

export function createDraftId(operation: BulkOperation) {
  const code = formCodes[operation].replace("FRM-BULK-", "DRF-");
  const suffix = Math.random().toString(36).slice(2, 6).toUpperCase();
  return `${code}-${suffix}`;
}

export function saveBulkDraft(draft: BulkFormDraft) {
  const existing = listBulkDrafts().filter((item) => item.id !== draft.id);
  const next = [draft, ...existing].slice(0, 20);
  try {
    window.localStorage.setItem(storageKey, JSON.stringify(next));
  } catch {
    // Ignore storage quota errors in restricted environments.
  }
  return next;
}

export function deleteBulkDraft(id: string) {
  const next = listBulkDrafts().filter((item) => item.id !== id);
  try {
    window.localStorage.setItem(storageKey, JSON.stringify(next));
  } catch {
    // Ignore storage errors.
  }
  return next;
}
