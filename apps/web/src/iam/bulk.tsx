import { dateLabel } from "./access/api";
import { bulkInputColumns, identityProfileFields } from "@great/shared";
import { useEffect, useState, type FormEvent } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowLeft,
  ChevronLeft,
  ChevronRight,
  Download,
  FileSpreadsheet,
  Plus,
  RotateCcw,
  Search,
  SlidersHorizontal,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import { Link, useLocation, useNavigate, useParams } from "react-router";
import type {
  AttributeDefinition,
  BulkAccessImpact,
  BulkBatch,
  BulkOperation,
  BulkPage,
  BulkPreset,
  BulkRow,
  BulkSelection,
  IdentityCategory,
} from "@great/shared";
import { Button, Dialog, Feedback, Loading } from "../components/ui";
import { categoryLabels, iamRequest, userError } from "./api";
import { useAccessQuery, type Directory } from "./access/api";
import {
  batchLabels,
  bulkDownload,
  bulkKey,
  bulkLabels,
  bulkRoot,
  consequences,
  encodeWorkbook,
  useBulkCapabilities,
} from "./bulk-api";
import "./bulk.css";
import "./users.css";

const rowLabels = {
  ready: "Ready",
  invalid: "Fix errors",
  skipped: "Skipped",
  succeeded: "Successful",
  failed: "Failed",
} as const;
const errorLabels = {
  cell_type: "Unsupported cell type",
  invalid_reference: "Invalid institutional ID",
  invalid_name: "Invalid name",
  invalid_affiliation: "Invalid affiliation or year",
  invalid_username: "Invalid username",
  invalid_password: "Invalid temporary password",
  duplicate: "Duplicate record",
  collision: "Existing username or institutional ID",
  unavailable: "Record unavailable",
  invalid_scope: "Invalid scope or dates",
  assignment_conflict: "Assignment conflict",
  invalid_assignment: "Invalid direct assignment",
  stale: "Record changed after review",
  processing_error: "Processing error",
} as const;
const batchTone = (status: BulkBatch["status"]) =>
  status === "completed"
    ? "iam-status-active"
    : status === "interrupted" || status === "completed_with_errors"
      ? "iam-status-suspended"
      : "";
const rowTone = (status: BulkRow["status"]) =>
  status === "succeeded" || status === "ready"
    ? "iam-status-active"
    : status === "invalid" || status === "failed"
      ? "iam-status-deactivated"
      : "";
const credentialOperation = (operation: BulkOperation) =>
  operation === "create" || operation === "reset";

import {
  AssignAccessFormSection,
  CreateUsersFormSection,
  LifecycleActionFormSection,
  OperationGuardrailBanner,
  operationMeta,
  RemoveAccessFormSection,
  ResetPasswordsFormSection,
  UpdateUsersFormSection,
} from "./bulk-forms";
import {
  createDraftId,
  deleteBulkDraft,
  formCodes,
  getBulkDraft,
  listBulkDrafts,
  saveBulkDraft,
  type BulkFormDraft,
} from "./bulk-drafts";
import type { OnboardingProfile } from "./onboarding-access";
import { useIamWorkspace, WorkflowSteps } from "./workspace-components";
import { BulkInputGrid } from "./bulk-input-grid";
import { ChartCard, DonutSummary, HorizontalBarList } from "./charts";

function FileInput({
  file,
  onChange,
}: {
  file?: File;
  onChange: (file?: File) => void;
}) {
  return (
    <label
      className="bulk-upload"
      onDragOver={(event) => event.preventDefault()}
      onDrop={(event) => {
        event.preventDefault();
        onChange(event.dataTransfer.files.item(0) ?? undefined);
      }}
    >
      <Upload size={20} strokeWidth={1.65} aria-hidden="true" />
      <span>Upload Excel</span>
      <input
        type="file"
        accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
        onChange={(event) => onChange(event.target.files?.item(0) ?? undefined)}
      />
      <small>{file ? file.name : ".xlsx up to 700 KB"}</small>
    </label>
  );
}

function Pager({
  page,
  total,
  size,
  setPage,
}: {
  page: number;
  total: number;
  size: number;
  setPage: (page: number) => void;
}) {
  const pages = Math.max(1, Math.ceil(total / size));
  if (pages <= 1) return null;
  return (
    <div className="bulk-pager" aria-label="Pagination">
      <Button
        disabled={page <= 1}
        aria-label="Previous page"
        onClick={() => setPage(page - 1)}
      >
        <ChevronLeft size={15} strokeWidth={1.75} aria-hidden="true" />
      </Button>
      <span>
        Page {page} of {pages}
      </span>
      <Button
        disabled={page >= pages}
        aria-label="Next page"
        onClick={() => setPage(page + 1)}
      >
        <ChevronRight size={15} strokeWidth={1.75} aria-hidden="true" />
      </Button>
    </div>
  );
}

function StartOperation({
  operations,
  selection,
  initialOperation,
  lockedOperation,
  draftId,
  onClose,
}: {
  operations: BulkOperation[];
  selection?: BulkSelection;
  initialOperation?: BulkOperation;
  lockedOperation?: boolean;
  draftId?: string;
  onClose: () => void;
}) {
  const client = useQueryClient();
  const navigate = useNavigate();
  const choices = selection
    ? operations.filter((item) => item !== "create")
    : operations;
  const initialDraft = draftId ? getBulkDraft(draftId) : undefined;
  const resolvedInitialOp =
    initialDraft && choices.includes(initialDraft.operation)
      ? initialDraft.operation
      : initialOperation && choices.includes(initialOperation)
        ? initialOperation
        : (choices[0] ?? "create");
  const [operation, setOperation] = useState<BulkOperation>(resolvedInitialOp);
  const [activeDraftId, setActiveDraftId] = useState<string>(
    () => initialDraft?.id ?? createDraftId(resolvedInitialOp),
  );
  const [draftSavedAt, setDraftSavedAt] = useState<string>(
    () => initialDraft?.updatedAt ?? "",
  );
  const [draftNotice, setDraftNotice] = useState("");
  const [category, setCategory] = useState<IdentityCategory | "">(
    () => initialDraft?.data.category ?? "",
  );
  const [file, setFile] = useState<File>();
  const [profileId, setProfileId] = useState(
    () => initialDraft?.data.profileId ?? "",
  );
  const [removeProfileId, setRemoveProfileId] = useState(
    () => initialDraft?.data.removeProfileId ?? "",
  );
  const [scope, setScope] = useState(
    () => initialDraft?.data.scope ?? "institution",
  );
  const [scopeCategories, setScopeCategories] = useState<IdentityCategory[]>(
    () => initialDraft?.data.scopeCategories ?? [],
  );
  const [startsAt, setStartsAt] = useState(
    () => initialDraft?.data.startsAt ?? "",
  );
  const [expiresAt, setExpiresAt] = useState(
    () => initialDraft?.data.expiresAt ?? "",
  );
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [workbookMode, setWorkbookMode] = useState(false);
  const [gridMode, setGridMode] = useState(
    () => initialDraft?.data.gridMode ?? false,
  );
  const [columnMode, setColumnMode] = useState(
    () => initialDraft?.data.columnMode ?? false,
  );
  const [workbookSheets, setWorkbookSheets] = useState<
    { id: number; name: string; rows: number; columns: string[] }[]
  >([]);
  const [workbookSheetId, setWorkbookSheetId] = useState<number>();
  const [mappedColumns, setMappedColumns] = useState<number[]>([]);
  const [attributeMappings, setAttributeMappings] = useState<
    Record<string, number>
  >({});
  const [profileMappings, setProfileMappings] = useState<
    Record<string, number>
  >({});
  const [resetMapping, setResetMapping] = useState(0);
  const [overrideMappings, setOverrideMappings] = useState<
    Record<string, number>
  >({});
  const [hasHeaders, setHasHeaders] = useState(true);
  const attrCatalog = useIamWorkspace<{ attributes: AttributeDefinition[] }>(
    "configuration/identity-attributes",
    columnMode && (operation === "create" || operation === "update"),
  );
  const mappableAttributes = (attrCatalog.data?.attributes ?? []).filter(
    (definition) =>
      !definition.archived &&
      !definition.sensitive &&
      definition.importable &&
      (!category || definition.applicableCategories.includes(category)),
  );
  const mappableProfileFields =
    category && (operation === "create" || operation === "update")
      ? Object.values(identityProfileFields(category))
          .flatMap((section) => Object.entries(section))
          .filter(([, [, , sensitive]]) => !sensitive)
      : [];
  const [templateFields, setTemplateFields] = useState<string[]>(
    () => initialDraft?.data.templateFields ?? [],
  );
  const [templateReset, setTemplateReset] = useState(
    () => initialDraft?.data.templateReset ?? false,
  );
  const [templateOverrides, setTemplateOverrides] = useState(
    () => initialDraft?.data.templateOverrides ?? false,
  );
  const [commonYear, setCommonYear] = useState(
    () => initialDraft?.data.commonYear ?? "",
  );
  const [commonUnit, setCommonUnit] = useState(
    () => initialDraft?.data.commonUnit ?? "",
  );
  const [commonProfile, setCommonProfile] = useState<Record<string, string>>(
    () => initialDraft?.data.commonProfile ?? {},
  );
  const rules = useIamWorkspace<{
    rules: {
      category: IdentityCategory;
      includeYear: boolean;
      organizationType: string | null;
    }[];
  }>(
    "configuration/university-ids",
    operation === "create" && Boolean(category),
  );
  const rule = rules.data?.rules.find((item) => item.category === category);
  const workbookSheet = workbookSheets.find(({ id }) => id === workbookSheetId);
  const [generate, setGenerate] = useState(
    () => initialDraft?.data.generate ?? false,
  );
  const [grid, setGrid] = useState<string[][]>(
    () => initialDraft?.data.grid ?? [],
  );
  const needsFile =
    !selection || credentialOperation(operation) || workbookMode;
  const profileOperation =
    operation === "grant" || operation === "revoke" || operation === "update";
  const [affiliation, setAffiliation] = useState<{
    id: string;
    name: string;
  }>();
  const [unitSearch, setUnitSearch] = useState("");
  const unitQuery = new URLSearchParams({
    search: unitSearch.trim(),
    pageSize: "200",
    status: "active",
    ...(category ? { category } : {}),
  });
  const affiliations = useIamWorkspace<{
    units: { id: string; name: string; code: string }[];
    count: number;
    pageSize: number;
  }>("configuration/organization?" + unitQuery, operation === "update");
  const [presetName, setPresetName] = useState("");
  const [presetId, setPresetId] = useState("");
  const [onboardingScope, setOnboardingScope] = useState(
    () => initialDraft?.data.onboardingScope ?? "",
  );
  const [onboardingProfile, setOnboardingProfile] = useState(
    () => initialDraft?.data.onboardingProfile ?? "",
  );
  const onboarding = useIamWorkspace<{ profiles: OnboardingProfile[] }>(
    "configuration/identity-attributes/onboarding/" + category,
    operation === "create" && Boolean(category),
  );
  const profiles = useAccessQuery<Directory>(
    "/profiles?pageSize=100",
    profileOperation,
  );

  const presets = useQuery({
    queryKey: [...bulkKey, "presets"],
    queryFn: ({ signal }) =>
      iamRequest<BulkPreset[]>(client, bulkRoot + "/presets", { signal }),
    retry: false,
  });
  const scopedValue =
    operation === "create"
      ? onboardingScope
      : scope === "institution" && scopeCategories.length
        ? scope + ":" + scopeCategories.join(",")
        : scope;

  async function savePreset() {
    if (busy || !presetName.trim()) return;
    setBusy(true);
    setError("");
    try {
      const item = await iamRequest<BulkPreset>(client, bulkRoot + "/presets", {
        method: "POST",
        body: {
          name: presetName,
          settings: {
            operation,
            ...(operation === "create"
              ? {
                  organizationCode: commonUnit || undefined,
                  originalYear: commonYear ? Number(commonYear) : undefined,
                  commonProfile,
                }
              : {}),
            category: category || undefined,
            affiliationUnitId: affiliation?.id,
            removeProfileId: removeProfileId || undefined,
            profileId:
              (operation === "create" ? onboardingProfile : profileId) ||
              undefined,
            scope: scopedValue || undefined,
          },
        },
      });
      await presets.refetch();
      setPresetId(item.id);
    } catch (error) {
      setError(userError(error));
    } finally {
      setBusy(false);
    }
  }

  function loadPreset(id: string) {
    const preset = presets.data?.find((item) => item.id === id);
    if (!preset) return;
    choose(preset.settings.operation);
    const settings = preset.settings;
    setPresetId(id);
    setPresetName(preset.name);
    setCategory(settings.category ?? "");
    setCommonYear(settings.originalYear?.toString() ?? "");
    setCommonUnit(settings.organizationCode ?? "");
    setCommonProfile(settings.commonProfile ?? {});
    setRemoveProfileId(settings.removeProfileId ?? "");
    setAffiliation(
      settings.affiliationUnitId
        ? { id: settings.affiliationUnitId, name: "Saved affiliation" }
        : undefined,
    );
    if (settings.operation === "create") {
      setOnboardingProfile(settings.profileId ?? "");
      setOnboardingScope(settings.scope ?? "");
    } else {
      setProfileId(settings.profileId ?? "");
      const [type, targets] = (settings.scope ?? "institution").split(":");
      setScope(type ?? "institution");
      setScopeCategories(
        (targets?.split(",") ?? []).filter((entry): entry is IdentityCategory =>
          Object.hasOwn(categoryLabels, entry),
        ),
      );
    }
  }

  async function deletePreset() {
    if (!presetId || busy) return;
    setBusy(true);
    try {
      await iamRequest(
        client,
        bulkRoot + "/presets/" + encodeURIComponent(presetId),
        { method: "DELETE" },
      );
      setPresetId("");
      await presets.refetch();
    } catch (error) {
      setError(userError(error));
    } finally {
      setBusy(false);
    }
  }

  function useColumnSheet(
    sheet: NonNullable<typeof workbookSheet>,
    header: boolean,
  ) {
    setWorkbookSheetId(sheet.id);
    setMappedColumns(
      bulkInputColumns[operation].map((field, index) => {
        const source = header
          ? sheet.columns.findIndex(
              (title) => title.toLowerCase() === field.toLowerCase(),
            )
          : index;
        return source < sheet.columns.length ? source + 1 : 0;
      }),
    );
    const findHeader = (...candidates: string[]) => {
      if (!header) return 0;
      const lowered = candidates.map((item) => item.toLowerCase());
      const index = sheet.columns.findIndex((title) =>
        lowered.includes(title.trim().toLowerCase()),
      );
      return index >= 0 ? index + 1 : 0;
    };
    setAttributeMappings(
      Object.fromEntries(
        mappableAttributes
          .map((definition) => [
            definition.key,
            findHeader(
              "Attribute: " + definition.key,
              definition.label,
              definition.key,
            ),
          ])
          .filter(([, col]) => Number(col) > 0),
      ),
    );
    setProfileMappings(
      Object.fromEntries(
        mappableProfileFields
          .map(([key, [label]]) => [
            key,
            findHeader("Identity: " + key, label, key),
          ])
          .filter(([, col]) => Number(col) > 0),
      ),
    );
    setResetMapping(
      operation === "update"
        ? findHeader("Security: Temporary Password", "Temporary Password")
        : 0,
    );
    setOverrideMappings(
      operation === "update"
        ? Object.fromEntries(
            [
              ["affiliationCode", "Organization: Add Unit Code"],
              ["grantProfile", "Access: Add Profile ID"],
              ["grantScope", "Access: Scope"],
              ["removeProfile", "Access: Remove Profile ID"],
            ]
              .map(([key, label]) => [key!, findHeader(label!)])
              .filter(([, col]) => Number(col) > 0),
          )
        : {},
    );
  }

  async function inspect() {
    if (!file || busy) return;
    setBusy(true);
    setError("");
    try {
      const items = await iamRequest<typeof workbookSheets>(
        client,
        bulkRoot + "/inspect-workbook",
        {
          method: "POST",
          body: {
            operation,
            category: category || undefined,
            workbook: await encodeWorkbook(file),
          },
        },
      );
      setWorkbookSheets(items);
      if (items[0]) useColumnSheet(items[0], hasHeaders);
    } catch (error) {
      setError(userError(error));
    } finally {
      setBusy(false);
    }
  }

  function choose(value: BulkOperation) {
    setOperation(value);
    setActiveDraftId(createDraftId(value));
    setDraftSavedAt("");
    setDraftNotice("");
    setFile(undefined);
    setError("");
    setCategory("");
    setProfileId("");
    setRemoveProfileId("");
    setScope("institution");
    setScopeCategories([]);
    setStartsAt("");
    setExpiresAt("");
    setWorkbookMode(false);
    setGrid([]);
    setGridMode(false);
    setColumnMode(false);
    setWorkbookSheets([]);
    setWorkbookSheetId(undefined);
    setGenerate(false);
    setOnboardingScope("");
    setOnboardingProfile("");
    setTemplateFields([]);
    setTemplateReset(false);
    setTemplateOverrides(false);
    setCommonYear("");
    setCommonUnit("");
    setCommonProfile({});
    setAffiliation(undefined);
    setUnitSearch("");
  }

  async function download() {
    setError("");
    try {
      const params = new URLSearchParams({
        operation,
        ...(category ? { category } : {}),
        ...(templateFields.length ? { fields: templateFields.join(",") } : {}),
        ...(templateReset ? { includeReset: "true" } : {}),
        ...(templateOverrides ? { includeOverrides: "true" } : {}),
      });
      if (selection && operation === "reset")
        await bulkDownload(
          client,
          "/selection-template",
          "iam-reset-template.xlsx",
          { selection },
        );
      else
        await bulkDownload(
          client,
          "/template?" + params,
          "iam-" + operation + "-template.xlsx",
        );
    } catch (error) {
      setError(userError(error));
    }
  }

  function handleSaveDraft() {
    const now = new Date().toISOString();
    saveBulkDraft({
      id: activeDraftId,
      operation,
      formCode: formCodes[operation],
      updatedAt: now,
      data: {
        category,
        profileId,
        removeProfileId,
        scope,
        scopeCategories,
        startsAt,
        expiresAt,
        gridMode,
        columnMode,
        templateFields,
        templateReset,
        templateOverrides,
        commonYear,
        commonUnit,
        commonProfile,
        onboardingProfile,
        onboardingScope,
        generate,
        grid,
      },
    });
    setDraftSavedAt(now);
    setDraftNotice(
      `Draft ${activeDraftId} saved (${formCodes[operation]}). You can close and resume anytime.`,
    );
  }

  function handleDeleteDraft() {
    deleteBulkDraft(activeDraftId);
    onClose();
  }

  async function review(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    if (operation === "create") {
      if (!category) {
        setError("Select an identity category before reviewing records.");
        return;
      }
      if (
        commonYear.trim() &&
        (!/^\d{4}$/.test(commonYear.trim()) ||
          Number(commonYear.trim()) < 1900 ||
          Number(commonYear.trim()) > 9999)
      ) {
        setError("Common year must be a 4-digit year between 1900 and 9999.");
        return;
      }
      if (
        commonUnit.trim() &&
        !/^[A-Za-z0-9_-]{1,32}$/.test(commonUnit.trim())
      ) {
        setError(
          "Common unit code must be 1-32 letters, numbers, hyphens, or underscores.",
        );
        return;
      }
      if (gridMode ? !grid.length : !file) {
        setError(
          "Upload an Excel workbook or add rows to the editable grid before reviewing.",
        );
        return;
      }
    }
    setBusy(true);
    setError("");
    try {
      const body = {
        operation,
        ...(operation === "create"
          ? {
              organizationCode: commonUnit || undefined,
              originalYear: commonYear ? Number(commonYear) : undefined,
              commonProfile,
            }
          : {}),
        category: category || undefined,
        affiliationUnitId: operation === "update" ? affiliation?.id : undefined,
        removeProfileId:
          operation === "update" ? removeProfileId || undefined : undefined,
        selection,
        profileId:
          (operation === "create" ? onboardingProfile : profileId) || undefined,
        scope:
          operation === "create"
            ? onboardingScope || undefined
            : scope === "institution" && scopeCategories.length
              ? scope + ":" + scopeCategories.join(",")
              : scope,
        startsAt: startsAt ? new Date(startsAt).toISOString() : undefined,
        expiresAt: expiresAt ? new Date(expiresAt).toISOString() : undefined,
        filename: !gridMode ? file?.name : undefined,
        workbook: !gridMode && file ? await encodeWorkbook(file) : undefined,
        columnMapping: columnMode
          ? {
              sheetId: workbookSheetId,
              header: hasHeaders,
              columns: mappedColumns,
              ...(Object.values(attributeMappings).some((col) => col > 0)
                ? { attributeColumns: attributeMappings }
                : {}),
              ...(Object.values(profileMappings).some((col) => col > 0)
                ? { profileColumns: profileMappings }
                : {}),
              ...(operation === "update" && resetMapping > 0
                ? { resetColumn: resetMapping }
                : {}),
              ...(operation === "update" &&
              Object.values(overrideMappings).some((col) => col > 0)
                ? { operationColumns: overrideMappings }
                : {}),
            }
          : undefined,
        grid: gridMode && grid.length ? grid : undefined,
        generateCredentials: generate,
      };
      const batch = await iamRequest<BulkBatch>(client, bulkRoot + "/preview", {
        method: "POST",
        body,
      });
      if (draftSavedAt) deleteBulkDraft(activeDraftId);
      setFile(undefined);
      setGrid([]);
      void client.invalidateQueries({ queryKey: [...bulkKey, "batches"] });
      navigate(bulkRoot + "/" + batch.id);
    } catch (error) {
      setError(error instanceof Error ? error.message : userError(error));
    } finally {
      setBusy(false);
    }
  }

  const meta = operationMeta[operation];
  const OpIcon = meta.icon;

  return (
    <div className="iam-page bulk-page snow-form-page">
      <div className="snow-topbar">
        <Button
          type="button"
          onClick={() => {
            if (!busy) onClose();
          }}
        >
          <ArrowLeft size={15} strokeWidth={1.75} aria-hidden="true" />
          <span>Back to Bulk Management</span>
        </Button>
      </div>

      <header className="snow-form-header">
        <div className="snow-form-header-main">
          <div className="snow-code-row">
            <span className="snow-code-badge" title="Unique form code">
              {formCodes[operation]}
            </span>
            <span
              className="snow-draft-badge"
              title="Resumable draft reference"
            >
              {activeDraftId}
            </span>
            <span className={`bulk-risk-pill bulk-risk-${meta.risk}`}>
              {meta.riskLabel}
            </span>
            {draftSavedAt && (
              <span className="snow-saved-at">
                Saved {dateLabel(draftSavedAt)}
              </span>
            )}
          </div>
          <div className="snow-title-row">
            <OpIcon size={20} strokeWidth={1.75} aria-hidden="true" />
            <h1>{bulkLabels[operation]}</h1>
          </div>
          <p className="iam-muted">{consequences[operation]}</p>
        </div>
        <div className="snow-header-actions">
          <Button type="button" disabled={busy} onClick={handleSaveDraft}>
            Save Draft
          </Button>
          {draftSavedAt && (
            <Button type="button" disabled={busy} onClick={handleDeleteDraft}>
              <Trash2 size={14} strokeWidth={1.75} aria-hidden="true" />
              <span>Delete Draft</span>
            </Button>
          )}
          <Button type="button" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button
            type="submit"
            form="bulk-snow-form"
            variant="primary"
            disabled={
              busy ||
              (columnMode && !workbookSheet) ||
              (needsFile &&
                !(generate && selection && operation === "reset") &&
                (gridMode ? !grid.length : !file))
            }
          >
            {busy ? "Validating…" : "Review Records"}
          </Button>
        </div>
      </header>

      {draftNotice && <Feedback tone="info">{draftNotice}</Feedback>}

      <WorkflowSteps
        steps={[
          {
            label: selection ? "1. Data Source (Directory)" : "1. Data Source",
            state: file || grid.length || selection ? "done" : "current",
            ...(needsFile
              ? {
                  jump: () =>
                    document.getElementById("bulk-input-source")?.focus(),
                }
              : {}),
          },
          {
            label: "2. Operations",
            state: operation === "create" && !category ? "current" : "done",
            jump: () =>
              document.getElementById("bulk-operation-settings")?.focus(),
          },
          {
            label: selection ? "3. Mapping (Direct)" : "3. Mapping & Transform",
            state: selection ? "done" : file || gridMode ? "done" : "pending",
          },
          {
            label: "4. Validation",
            state: busy ? "current" : "pending",
          },
          {
            label: "5. Impact Review",
            state: "pending",
          },
          {
            label: "6. Execute & Monitor",
            state: "pending",
          },
        ]}
      />
      <div className="iam-subpanel" aria-live="polite">
        <strong>Operation summary:</strong> {bulkLabels[operation]}
        {category ? " · " + categoryLabels[category] : ""}
        {gridMode && grid.length
          ? " · " + grid.length + " editable grid rows"
          : file
            ? " · Workbook: " + file.name
            : selection
              ? " · Directory selection"
              : ""}
        {affiliation ? " · Add " + affiliation.name : ""}
        {onboardingProfile || profileId
          ? " · Access configuration attached"
          : ""}
      </div>
      <form
        id="bulk-snow-form"
        className="bulk-form snow-section-stack"
        onSubmit={review}
      >
        {selection && (
          <p>
            {selection.mode === "selected"
              ? selection.ids.length + " individually selected users"
              : "Users matching the current directory filters"}{" "}
            will be resolved and reviewed on the server.
          </p>
        )}
        <details>
          <summary>Saved operation configurations</summary>
          <div className="bulk-form">
            <label className="field">
              Use a saved configuration
              <select
                value={presetId}
                onChange={(event) =>
                  event.target.value
                    ? loadPreset(event.target.value)
                    : setPresetId("")
                }
              >
                <option value="">Choose a configuration</option>
                {presets.data
                  ?.filter((item) => choices.includes(item.settings.operation))
                  .map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.name}
                    </option>
                  ))}
              </select>
            </label>
            <label className="field">
              Configuration name
              <input
                value={presetName}
                onChange={(event) => setPresetName(event.target.value)}
                maxLength={80}
              />
            </label>
            <div className="bulk-actions">
              <Button
                disabled={
                  busy ||
                  !presetName.trim() ||
                  (operation === "create" && !category)
                }
                onClick={() => void savePreset()}
              >
                Save settings
              </Button>
              <Button
                disabled={busy || !presetId}
                onClick={() => void deletePreset()}
              >
                Delete configuration
              </Button>
            </div>
          </div>
        </details>
        {!lockedOperation && (
          <div
            className="bulk-op-switcher"
            role="tablist"
            aria-label="Bulk operation"
          >
            {choices.map((item) => {
              const Icon = operationMeta[item].icon;
              const selected = item === operation;
              return (
                <button
                  key={item}
                  type="button"
                  role="tab"
                  aria-selected={selected}
                  disabled={busy}
                  className={
                    selected ? "bulk-op-pill is-active" : "bulk-op-pill"
                  }
                  onClick={() => choose(item)}
                >
                  <Icon size={14} aria-hidden="true" />
                  <span>{bulkLabels[item]}</span>
                </button>
              );
            })}
          </div>
        )}
        <OperationGuardrailBanner operation={operation} />

        {operation === "create" && (
          <CreateUsersFormSection
            category={category}
            onCategoryChange={(next) => {
              setCategory(next);
              setTemplateFields([]);
              setCommonYear("");
              setCommonUnit("");
              setCommonProfile({});
              setOnboardingProfile("");
              setOnboardingScope("");
              setFile(undefined);
            }}
            rule={rule}
            commonUnit={commonUnit}
            setCommonUnit={setCommonUnit}
            commonYear={commonYear}
            setCommonYear={setCommonYear}
            commonProfile={commonProfile}
            setCommonProfile={setCommonProfile}
            presetId={presetId}
            onboardingProfile={onboardingProfile}
            onboardingScope={onboardingScope}
            onboardingProfiles={onboarding.data?.profiles ?? []}
            onOnboardingChange={(id, scope) => {
              setOnboardingProfile(id);
              setOnboardingScope(scope);
            }}
            generate={generate}
            setGenerate={setGenerate}
          />
        )}
        {operation === "update" && (
          <UpdateUsersFormSection
            category={category}
            onCategoryChange={(next) => {
              setCategory(next);
              setTemplateFields([]);
              setFile(undefined);
            }}
            affiliation={affiliation}
            setAffiliation={setAffiliation}
            units={affiliations.data?.units ?? []}
            unitSearch={unitSearch}
            setUnitSearch={setUnitSearch}
            profileId={profileId}
            setProfileId={setProfileId}
            removeProfileId={removeProfileId}
            setRemoveProfileId={setRemoveProfileId}
            profiles={profiles.data?.profiles ?? []}
            scope={scope}
            setScope={setScope}
            scopeCategories={scopeCategories}
            setScopeCategories={setScopeCategories}
            startsAt={startsAt}
            setStartsAt={setStartsAt}
            expiresAt={expiresAt}
            setExpiresAt={setExpiresAt}
            needsFile={needsFile}
            templateReset={templateReset}
            setTemplateReset={setTemplateReset}
            templateOverrides={templateOverrides}
            setTemplateOverrides={setTemplateOverrides}
          />
        )}
        {operation === "grant" && (
          <AssignAccessFormSection
            profileId={profileId}
            setProfileId={setProfileId}
            profiles={profiles.data?.profiles ?? []}
            needsFile={needsFile}
            scope={scope}
            setScope={setScope}
            scopeCategories={scopeCategories}
            setScopeCategories={setScopeCategories}
            startsAt={startsAt}
            setStartsAt={setStartsAt}
            expiresAt={expiresAt}
            setExpiresAt={setExpiresAt}
          />
        )}
        {operation === "revoke" && (
          <RemoveAccessFormSection
            profileId={profileId}
            setProfileId={setProfileId}
            profiles={profiles.data?.profiles ?? []}
            needsFile={needsFile}
          />
        )}
        {operation === "reset" && (
          <ResetPasswordsFormSection
            generate={generate}
            setGenerate={setGenerate}
          />
        )}
        {(operation === "suspend" ||
          operation === "reactivate" ||
          operation === "deactivate") && (
          <LifecycleActionFormSection operation={operation} />
        )}
        {selection && profileOperation && (
          <label className="bulk-checkbox">
            <input
              type="checkbox"
              checked={workbookMode}
              onChange={(event) => {
                setWorkbookMode(event.target.checked);
                setFile(undefined);
              }}
            />
            <span>
              {operation === "update"
                ? "Use a workbook or grid for per-user changes"
                : "Use a workbook for per-user assignment details"}
            </span>
          </label>
        )}
        {needsFile &&
          category &&
          (operation === "create" || operation === "update") && (
            <details>
              <summary>Configure identity fields in the Excel template</summary>
              <fieldset className="field">
                <legend>Optional template columns</legend>
                <div className="iam-details-grid">
                  {Object.values(identityProfileFields(category))
                    .flatMap((section) => Object.entries(section))
                    .filter(([, [, , sensitive]]) => !sensitive)
                    .map(([key, [label]]) => (
                      <label className="bulk-checkbox" key={key}>
                        <input
                          type="checkbox"
                          checked={templateFields.includes(key)}
                          disabled={
                            !templateFields.includes(key) &&
                            templateFields.length >= 12
                          }
                          onChange={(event) =>
                            setTemplateFields(
                              event.target.checked
                                ? [...templateFields, key]
                                : templateFields.filter(
                                    (field) => field !== key,
                                  ),
                            )
                          }
                        />
                        {label}
                      </label>
                    ))}
                </div>
              </fieldset>
            </details>
          )}
        {needsFile && (
          <section className="snow-card">
            <div className="snow-card-head">
              <span className="snow-step-num">Input</span>
              <div>
                <h3>Template &amp; Data Input</h3>
                <span className="snow-hint">
                  Download template or enter rows
                </span>
              </div>
            </div>
            <div className="snow-field-row">
              <Button
                type="button"
                disabled={busy || (operation === "create" && !category)}
                onClick={() => void download()}
              >
                <Download size={15} strokeWidth={1.65} aria-hidden="true" />{" "}
                <span>Download Template</span>
              </Button>
              <span className="snow-hint">Get formatted workbook</span>
            </div>
            {credentialOperation(operation) && (
              <Feedback tone="info">
                Use a unique temporary password for each user when possible.
                Keep this workbook private. Users must change the password at
                first sign-in.
              </Feedback>
            )}
            <label className="field">
              <span className="snow-label-row">
                <span>Input source</span>
                <span className="snow-hint">Excel or grid entry</span>
              </span>
              <select
                id="bulk-input-source"
                value={gridMode ? "grid" : columnMode ? "mapped" : "workbook"}
                onChange={(event) => {
                  setGridMode(event.target.value === "grid");
                  setColumnMode(event.target.value === "mapped");
                  setGrid([]);
                  setFile(undefined);
                  setWorkbookSheets([]);
                  setWorkbookSheetId(undefined);
                }}
              >
                <option value="workbook">Versioned Excel template</option>
                <option value="mapped">
                  Excel workbook with mapped columns
                </option>
                <option value="grid">Editable grid</option>
              </select>
            </label>
            {gridMode ? (
              <BulkInputGrid
                key={operation + category}
                operation={operation}
                rows={grid}
                change={setGrid}
              />
            ) : (
              <FileInput
                key={operation + category}
                file={file}
                onChange={(next) => {
                  setFile(next);
                  setWorkbookSheets([]);
                  setWorkbookSheetId(undefined);
                }}
              />
            )}
            {columnMode && (
              <div className="bulk-form">
                <Button disabled={busy || !file} onClick={() => void inspect()}>
                  Inspect workbook columns
                </Button>
                {workbookSheet && (
                  <>
                    <label className="field">
                      Source worksheet
                      <select
                        value={workbookSheet.id}
                        onChange={(event) => {
                          const sheet = workbookSheets.find(
                            ({ id }) => id === Number(event.target.value),
                          );
                          if (sheet) useColumnSheet(sheet, hasHeaders);
                        }}
                      >
                        {workbookSheets.map((sheet) => (
                          <option key={sheet.id} value={sheet.id}>
                            {sheet.name} · {sheet.rows} rows
                          </option>
                        ))}
                      </select>
                    </label>
                    <label className="bulk-checkbox">
                      <input
                        type="checkbox"
                        checked={hasHeaders}
                        onChange={(event) => {
                          setHasHeaders(event.target.checked);
                          useColumnSheet(workbookSheet, event.target.checked);
                        }}
                      />{" "}
                      First row contains headings
                    </label>
                    <div className="iam-details-grid">
                      {bulkInputColumns[operation].map((field, index) => (
                        <label key={field} className="field">
                          {field}
                          <select
                            value={mappedColumns[index]}
                            onChange={(event) =>
                              setMappedColumns(
                                mappedColumns.map((column, i) =>
                                  i === index
                                    ? Number(event.target.value)
                                    : column,
                                ),
                              )
                            }
                          >
                            <option value={0}>Leave blank</option>
                            {workbookSheet.columns.map((column, position) => (
                              <option key={position} value={position + 1}>
                                {hasHeaders
                                  ? column
                                  : "Column " + (position + 1)}
                              </option>
                            ))}
                          </select>
                        </label>
                      ))}
                      {(operation === "create" || operation === "update") &&
                        mappableProfileFields.map(([key, [label]]) => (
                          <label key={"profile:" + key} className="field">
                            Identity: {label}
                            <select
                              value={profileMappings[key] ?? 0}
                              onChange={(event) =>
                                setProfileMappings((current) => ({
                                  ...current,
                                  [key]: Number(event.target.value),
                                }))
                              }
                            >
                              <option value={0}>Leave blank</option>
                              {workbookSheet.columns.map((column, position) => (
                                <option key={position} value={position + 1}>
                                  {hasHeaders
                                    ? column
                                    : "Column " + (position + 1)}
                                </option>
                              ))}
                            </select>
                          </label>
                        ))}
                      {(operation === "create" || operation === "update") &&
                        mappableAttributes.map((definition) => (
                          <label
                            key={"attr:" + definition.key}
                            className="field"
                          >
                            Attribute: {definition.label}
                            <select
                              value={attributeMappings[definition.key] ?? 0}
                              onChange={(event) =>
                                setAttributeMappings((current) => ({
                                  ...current,
                                  [definition.key]: Number(event.target.value),
                                }))
                              }
                            >
                              <option value={0}>Leave blank</option>
                              {workbookSheet.columns.map((column, position) => (
                                <option key={position} value={position + 1}>
                                  {hasHeaders
                                    ? column
                                    : "Column " + (position + 1)}
                                </option>
                              ))}
                            </select>
                          </label>
                        ))}
                      {operation === "update" && (
                        <>
                          <label className="field">
                            Security: Temporary Password
                            <select
                              value={resetMapping}
                              onChange={(event) =>
                                setResetMapping(Number(event.target.value))
                              }
                            >
                              <option value={0}>Leave blank</option>
                              {workbookSheet.columns.map((column, position) => (
                                <option key={position} value={position + 1}>
                                  {hasHeaders
                                    ? column
                                    : "Column " + (position + 1)}
                                </option>
                              ))}
                            </select>
                          </label>
                          {[
                            ["affiliationCode", "Organization: Add Unit Code"],
                            ["grantProfile", "Access: Add Profile ID"],
                            ["grantScope", "Access: Scope"],
                            ["removeProfile", "Access: Remove Profile ID"],
                          ].map(([key, label]) => (
                            <label key={key} className="field">
                              {label}
                              <select
                                value={overrideMappings[key!] ?? 0}
                                onChange={(event) =>
                                  setOverrideMappings((current) => ({
                                    ...current,
                                    [key!]: Number(event.target.value),
                                  }))
                                }
                              >
                                <option value={0}>Leave blank</option>
                                {workbookSheet.columns.map(
                                  (column, position) => (
                                    <option key={position} value={position + 1}>
                                      {hasHeaders
                                        ? column
                                        : "Column " + (position + 1)}
                                    </option>
                                  ),
                                )}
                              </select>
                            </label>
                          ))}
                        </>
                      )}
                    </div>
                  </>
                )}
              </div>
            )}
          </section>
        )}
        {error && <Feedback>{error}</Feedback>}
        <div className="bulk-actions bulk-end">
          <Button type="button" onClick={handleSaveDraft} disabled={busy}>
            Save Draft
          </Button>
          <Button type="button" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button
            type="submit"
            variant="primary"
            disabled={
              busy ||
              (columnMode && !workbookSheet) ||
              (needsFile &&
                !(generate && selection && operation === "reset") &&
                (gridMode ? !grid.length : !file))
            }
          >
            {busy ? "Validating…" : "Review Records"}
          </Button>
        </div>
      </form>
    </div>
  );
}

function BatchHistory({
  operations,
  monitor,
}: {
  operations: BulkOperation[];
  monitor: boolean;
}) {
  const client = useQueryClient();
  const [deleteBatch, setDeleteBatch] = useState<BulkBatch>();
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [deleteError, setDeleteError] = useState("");
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState("");
  const [term, setTerm] = useState("");
  const [status, setStatus] = useState("");
  const [operation, setOperation] = useState("");
  const [scope, setScope] = useState("");
  const [category, setCategory] = useState("");
  const [since, setSince] = useState("");
  const [completedSince, setCompletedSince] = useState("");
  const [operator, setOperator] = useState("");
  const [attention, setAttention] = useState(false);
  const [filtersOpen, setFiltersOpen] = useState(false);
  useEffect(() => {
    const timer = window.setTimeout(() => setTerm(search.trim()), 200);
    return () => window.clearTimeout(timer);
  }, [search]);
  const params = new URLSearchParams({
    page: String(page),
    search: term,
    status,
    operation,
    scope,
    category,
    since,
    completedSince,
    operator,
    attention: attention ? "true" : "",
  });
  const list = useQuery({
    queryKey: [...bulkKey, "batches", params.toString()],
    queryFn: ({ signal }) =>
      iamRequest<BulkPage<BulkBatch>>(client, bulkRoot + "/batches?" + params, {
        signal,
      }),
    refetchInterval: (query) =>
      query.state.data?.items.some((batch) => batch.status === "processing")
        ? 2_000
        : false,
    retry: false,
  });
  const dashboard = useQuery({
    queryKey: [...bulkKey, "dashboard-summary", scope],
    queryFn: ({ signal }) =>
      iamRequest<{
        batchesTotal: number;
        byStatus: Record<string, number>;
        byOperation: { operation: string; count: number }[];
        rows: { total: number; succeeded: number; failed: number };
        avgDurationMs: number;
      }>(
        client,
        bulkRoot +
          "/summary" +
          (scope ? "?scope=" + encodeURIComponent(scope) : ""),
        { signal },
      ),
    retry: false,
  });
  return (
    <div className="access-stack">
      {dashboard.data && (
        <section className="iam-section" aria-label="Bulk processing dashboard">
          <div className="iam-summary-kpi-grid">
            <div className="iam-summary-kpi">
              <span>Recent batches</span>
              <strong>{dashboard.data.batchesTotal.toLocaleString()}</strong>
            </div>
            <div className="iam-summary-kpi">
              <span>Rows processed</span>
              <strong>{dashboard.data.rows.total.toLocaleString()}</strong>
            </div>
            <div className="iam-summary-kpi" data-tone="gain">
              <span>Succeeded rows</span>
              <strong>{dashboard.data.rows.succeeded.toLocaleString()}</strong>
            </div>
            <div
              className="iam-summary-kpi"
              data-tone={dashboard.data.rows.failed > 0 ? "warn" : undefined}
            >
              <span>Failed rows</span>
              <strong>{dashboard.data.rows.failed.toLocaleString()}</strong>
            </div>
            <div className="iam-summary-kpi">
              <span>Avg duration (s)</span>
              <strong>
                {dashboard.data.avgDurationMs
                  ? Number((dashboard.data.avgDurationMs / 1000).toFixed(1))
                  : 0}
              </strong>
            </div>
          </div>
          <div className="iam-split-grid">
            <ChartCard
              title="Batch status distribution"
              subtitle="Click any state to filter batches below"
            >
              <DonutSummary
                centerLabel="Batches"
                centerValue={dashboard.data.batchesTotal}
                segments={[
                  {
                    id: "ready",
                    label: "Pending review / Ready",
                    value: dashboard.data.byStatus.ready ?? 0,
                    tone: "c2",
                    onSelect: () => {
                      setStatus(status === "ready" ? "" : "ready");
                      setPage(1);
                    },
                  },
                  {
                    id: "processing",
                    label: "Processing",
                    value: dashboard.data.byStatus.processing ?? 0,
                    tone: "c4",
                    onSelect: () => {
                      setStatus(status === "processing" ? "" : "processing");
                      setPage(1);
                    },
                  },
                  {
                    id: "completed",
                    label: "Completed",
                    value: dashboard.data.byStatus.completed ?? 0,
                    tone: "ok",
                    onSelect: () => {
                      setStatus(status === "completed" ? "" : "completed");
                      setPage(1);
                    },
                  },
                  {
                    id: "attention",
                    label: "Partial / Interrupted / Canceled",
                    value:
                      (dashboard.data.byStatus.completed_with_errors ?? 0) +
                      (dashboard.data.byStatus.interrupted ?? 0) +
                      (dashboard.data.byStatus.canceled ?? 0),
                    tone: "warn",
                    onSelect: () => {
                      setAttention(!attention);
                      setPage(1);
                    },
                  },
                ]}
              />
            </ChartCard>
            <ChartCard
              title="Operations mix"
              subtitle="Click an operation type to filter"
            >
              <HorizontalBarList
                items={dashboard.data.byOperation.slice(0, 6).map((item) => ({
                  id: item.operation,
                  label:
                    bulkLabels[item.operation as BulkOperation] ??
                    item.operation,
                  value: item.count,
                  onSelect: () => {
                    setOperation(
                      operation === item.operation ? "" : item.operation,
                    );
                    setPage(1);
                  },
                }))}
                emptyLabel="No bulk operations run yet."
              />
            </ChartCard>
          </div>
        </section>
      )}
      <section
        className="iam-panel bulk-section"
        aria-labelledby="batch-history-title"
      >
        <div className="iam-panel-heading">
          <div>
            <h2 id="batch-history-title">Recent batches</h2>
            <p className="iam-muted">
              Track validation, execution progress, retries, and completed
              batches.
            </p>
          </div>
          {list.data && (
            <span className="iam-result-count">
              {list.data.total.toLocaleString()}{" "}
              {list.data.total === 1 ? "batch" : "batches"}
            </span>
          )}
        </div>
        {(() => {
          const activeFilterCount = [
            operation,
            status,
            category,
            since,
            completedSince,
            scope,
            operator,
            attention ? "true" : "",
          ].filter(Boolean).length;
          return (
            <>
              <div className="iam-toolbar iam-toolbar-directory org-toolbar">
                <label className="iam-search">
                  <Search size={15} strokeWidth={1.75} aria-hidden="true" />
                  <span className="sr-only">Search batches</span>
                  <input
                    type="search"
                    placeholder="Search batch ID, filename, or source"
                    value={search}
                    maxLength={96}
                    onChange={(event) => {
                      setSearch(event.target.value);
                      setPage(1);
                    }}
                  />
                </label>
                <div className="iam-toolbar-end">
                  <Button
                    type="button"
                    className={
                      filtersOpen || activeFilterCount > 0
                        ? "iam-filter-toggle is-active"
                        : "iam-filter-toggle"
                    }
                    aria-expanded={filtersOpen}
                    onClick={() => setFiltersOpen((open) => !open)}
                  >
                    <SlidersHorizontal size={14} aria-hidden="true" />
                    <span>Filters</span>
                    {activeFilterCount > 0 && (
                      <span className="iam-filter-badge">
                        {activeFilterCount}
                      </span>
                    )}
                  </Button>
                </div>
              </div>
              {filtersOpen && (
                <section
                  className="iam-sn-filter-panel"
                  aria-label="Filter bulk batches"
                >
                  <header className="iam-sn-filter-header">
                    <div>
                      <strong>Filter batches</strong>
                      <span className="iam-sn-filter-subtitle">
                        Narrow by operation, status, category, date range, or
                        records needing attention
                      </span>
                    </div>
                    <button
                      type="button"
                      className="iam-close-btn"
                      aria-label="Close batch filters"
                      onClick={() => setFiltersOpen(false)}
                    >
                      <X size={16} aria-hidden="true" />
                    </button>
                  </header>
                  <div className="iam-sn-form iam-audit-filter-body">
                    <div className="iam-audit-filter-grid">
                      <label className="field">
                        Operation
                        <select
                          value={operation}
                          onChange={(event) => {
                            setOperation(event.target.value);
                            setPage(1);
                          }}
                        >
                          <option value="">All operations</option>
                          {operations.map((value) => (
                            <option key={value} value={value}>
                              {bulkLabels[value]}
                            </option>
                          ))}
                        </select>
                      </label>
                      <label className="field">
                        Batch status
                        <select
                          value={status}
                          onChange={(event) => {
                            setStatus(event.target.value);
                            setPage(1);
                          }}
                        >
                          <option value="">All statuses</option>
                          {Object.entries(batchLabels).map(([value, label]) => (
                            <option key={value} value={value}>
                              {label}
                            </option>
                          ))}
                        </select>
                      </label>
                      <label className="field">
                        Identity category
                        <select
                          value={category}
                          onChange={(event) => {
                            setCategory(event.target.value);
                            setPage(1);
                          }}
                        >
                          <option value="">All categories</option>
                          {Object.entries(categoryLabels).map(([id, label]) => (
                            <option key={id} value={id}>
                              {label}
                            </option>
                          ))}
                        </select>
                      </label>
                      <label className="field">
                        Created on or after
                        <input
                          type="date"
                          value={since}
                          onChange={(event) => {
                            setSince(event.target.value);
                            setPage(1);
                          }}
                        />
                      </label>
                      <label className="field">
                        Completed on or after
                        <input
                          type="date"
                          value={completedSince}
                          onChange={(event) => {
                            setCompletedSince(event.target.value);
                            setPage(1);
                          }}
                        />
                      </label>
                      <label className="field">
                        Records needing attention
                        <select
                          value={attention ? "true" : ""}
                          onChange={(event) => {
                            setAttention(event.target.value === "true");
                            setPage(1);
                          }}
                        >
                          <option value="">All outcomes</option>
                          <option value="true">
                            Has invalid or failed records
                          </option>
                        </select>
                      </label>
                      {monitor && (
                        <>
                          <label className="field">
                            Batch visibility
                            <select
                              value={scope}
                              onChange={(event) => {
                                setScope(event.target.value);
                                setPage(1);
                              }}
                            >
                              <option value="">My batches</option>
                              <option value="institution">
                                Institution monitoring
                              </option>
                            </select>
                          </label>
                          <label className="field">
                            Operator name
                            <div className="iam-search iam-search-full">
                              <Search
                                size={15}
                                strokeWidth={1.75}
                                aria-hidden="true"
                              />
                              <input
                                type="search"
                                placeholder="Filter by operator"
                                value={operator}
                                maxLength={96}
                                onChange={(event) => {
                                  setOperator(event.target.value);
                                  setPage(1);
                                }}
                              />
                            </div>
                          </label>
                        </>
                      )}
                    </div>
                    {(activeFilterCount > 0 || search) && (
                      <div className="iam-sn-footer">
                        <span className="iam-sn-limit-note">
                          {activeFilterCount > 0
                            ? `${activeFilterCount} active ${activeFilterCount === 1 ? "filter" : "filters"}`
                            : "Search filter active"}
                        </span>
                        <Button
                          type="button"
                          onClick={() => {
                            setSearch("");
                            setOperation("");
                            setStatus("");
                            setCategory("");
                            setSince("");
                            setCompletedSince("");
                            setScope("");
                            setOperator("");
                            setAttention(false);
                            setPage(1);
                          }}
                        >
                          Clear all filters
                        </Button>
                      </div>
                    )}
                  </div>
                </section>
              )}
            </>
          );
        })()}
        {list.isPending && <Loading label="Loading batches…" />}
        {list.isError && <Feedback>{userError(list.error)}</Feedback>}
        {list.data && !list.data.items.length && (
          <div className="iam-empty">
            <FileSpreadsheet size={24} strokeWidth={1.65} aria-hidden="true" />
            <p>
              {term || status || operation
                ? "No matching batches."
                : "New batches will appear here after review."}
            </p>
          </div>
        )}
        {!!list.data?.items.length && (
          <>
            <div
              className="iam-table-wrap"
              tabIndex={0}
              role="region"
              aria-label="Batch history table"
            >
              <table className="iam-table bulk-table">
                <caption className="sr-only">Batch history</caption>
                <thead>
                  <tr>
                    <th scope="col">Operation</th>
                    <th scope="col">Status</th>
                    <th scope="col">Initiator</th>
                    <th scope="col">Started</th>
                    <th scope="col">Finished</th>
                    <th scope="col">Records</th>
                    <th scope="col">Successful</th>
                    <th scope="col">Failed</th>
                    <th scope="col">Skipped</th>
                    <th scope="col">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {list.data.items.map((batch) => (
                    <tr key={batch.id}>
                      <th scope="row">
                        <Link to={bulkRoot + "/" + batch.id}>
                          {bulkLabels[batch.operation]}
                        </Link>
                        <small>{batch.source}</small>
                      </th>
                      <td>
                        <span
                          className={`iam-status ${batchTone(batch.status)}`}
                        >
                          <span aria-hidden="true" />
                          {batchLabels[batch.status]}
                        </span>
                      </td>
                      <td>{batch.initiator}</td>
                      <td className="iam-identifier">
                        {new Date(batch.createdAt).toLocaleString()}
                      </td>
                      <td className="iam-identifier">
                        {batch.completedAt
                          ? new Date(batch.completedAt).toLocaleString()
                          : "—"}
                      </td>
                      <td className="iam-number">{batch.total}</td>
                      <td className="iam-number">{batch.succeeded}</td>
                      <td className="iam-number">{batch.failed}</td>
                      <td className="iam-number">
                        {batch.skipped +
                          (batch.status === "ready" ? 0 : batch.invalid)}
                      </td>
                      <td>
                        {batch.canDelete && (
                          <Button
                            onClick={() => {
                              setDeleteError("");
                              setDeleteBatch(batch);
                            }}
                            aria-label={`Delete ${bulkLabels[batch.operation]} batch`}
                          >
                            <Trash2
                              size={14}
                              strokeWidth={1.65}
                              aria-hidden="true"
                            />{" "}
                            <span>Delete</span>
                          </Button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <Pager
              page={page}
              total={list.data.total}
              size={20}
              setPage={setPage}
            />
          </>
        )}
        {deleteBatch && (
          <Dialog
            title="Delete incomplete batch?"
            onClose={() => {
              if (!deleteBusy) setDeleteBatch(undefined);
            }}
            className="bulk-dialog"
          >
            <div className="bulk-form">
              <p>
                This will permanently remove the{" "}
                {bulkLabels[deleteBatch.operation].toLowerCase()} batch and its{" "}
                {deleteBatch.total}{" "}
                {deleteBatch.total === 1 ? "row result" : "row results"} from
                batch history. Activity History keeps a deletion event. Batches
                with successful records or linked retries are retained.
              </p>
              {deleteError && <Feedback>{deleteError}</Feedback>}
              <div className="bulk-actions bulk-end">
                <Button
                  disabled={deleteBusy}
                  onClick={() => setDeleteBatch(undefined)}
                >
                  Cancel
                </Button>
                <Button
                  variant="danger"
                  disabled={deleteBusy}
                  onClick={async () => {
                    setDeleteBusy(true);
                    setDeleteError("");
                    try {
                      await iamRequest<{ id: string; deleted: true }>(
                        client,
                        bulkRoot +
                          "/batches/" +
                          encodeURIComponent(deleteBatch.id),
                        { method: "DELETE" },
                      );
                      setDeleteBatch(undefined);
                      await client.invalidateQueries({
                        queryKey: [...bulkKey, "batches"],
                      });
                    } catch (error) {
                      setDeleteError(
                        error instanceof Error
                          ? error.message
                          : userError(error),
                      );
                    } finally {
                      setDeleteBusy(false);
                    }
                  }}
                >
                  {deleteBusy ? "Deleting…" : "Delete batch"}
                </Button>
              </div>
            </div>
          </Dialog>
        )}
      </section>
    </div>
  );
}

function RowImpact({
  batchId,
  row,
  close,
}: {
  batchId: string;
  row: number;
  close: () => void;
}) {
  const client = useQueryClient();
  const query = useQuery({
    queryKey: [...bulkKey, batchId, "impact", row],
    queryFn: ({ signal }) =>
      iamRequest<BulkAccessImpact>(
        client,
        bulkRoot +
          "/batches/" +
          encodeURIComponent(batchId) +
          "/rows/" +
          row +
          "/impact",
        { signal },
      ),
    retry: false,
  });
  const data = query.data;
  return (
    <Dialog
      title={"Access impact for row " + row}
      className="bulk-dialog"
      onClose={close}
    >
      {query.isPending ? (
        <Loading label="Calculating effective access…" />
      ) : query.isError ? (
        <Feedback>{userError(query.error)}</Feedback>
      ) : (
        data && (
          <>
            <p>
              <strong>
                {data.action === "add" ? "Add " : "Remove "}
                {data.profile}
              </strong>
            </p>
            {data.currentAccessRestricted && (
              <Feedback tone="info">
                This account has no current effective access. The listed changes
                describe the configured grant or removal.
              </Feedback>
            )}
            <dl className="iam-data-list">
              <div>
                <dt>
                  {data.action === "add"
                    ? "Permissions with new coverage"
                    : "Permissions losing coverage"}
                </dt>
                <dd>{data.permissionsChanged.join(", ") || "None"}</dd>
              </div>
              <div>
                <dt>Equivalent coverage through other sources</dt>
                <dd>{data.equivalentCoverage.join(", ") || "None"}</dd>
              </div>
              {data.unresolvedOverlap.length > 0 && (
                <div>
                  <dt>Scope overlap requires review</dt>
                  <dd>{data.unresolvedOverlap.join(", ")}</dd>
                </div>
              )}
              <div>
                <dt>Currently effective retained profiles</dt>
                <dd>{data.retainedProfiles.join(", ") || "None"}</dd>
              </div>
              {data.startsAt && (
                <div>
                  <dt>{data.planned ? "Scheduled start" : "Effective from"}</dt>
                  <dd>{dateLabel(data.startsAt)}</dd>
                </div>
              )}
              {data.expiresAt && (
                <div>
                  <dt>Expires</dt>
                  <dd>{dateLabel(data.expiresAt)}</dd>
                </div>
              )}
              {data.action === "remove" && (
                <div>
                  <dt>Visible dependent grants</dt>
                  <dd>{data.visibleDependentGrants}</dd>
                </div>
              )}
            </dl>
          </>
        )
      )}
      <div className="bulk-actions bulk-end">
        <Button onClick={close}>Close</Button>
      </div>
    </Dialog>
  );
}

function BatchDetails({ id }: { id: string }) {
  const client = useQueryClient();
  const navigate = useNavigate();
  const [impactRow, setImpactRow] = useState<number>();
  const [page, setPage] = useState(1);
  const [status, setStatus] = useState("");
  const [code, setCode] = useState("");
  const [file, setFile] = useState<File>();
  const [confirm, setConfirm] = useState(false);
  const [exclude, setExclude] = useState(false);
  const [protectedConfirm, setProtectedConfirm] = useState(false);
  const [retry, setRetry] = useState(false);
  const [correction, setCorrection] = useState(false);
  const [correctionRows, setCorrectionRows] = useState<string[][]>([]);
  const [cancel, setCancel] = useState(false);
  const [retryNumbers, setRetryNumbers] = useState("");
  const [retryGrid, setRetryGrid] = useState<string[][]>([]);
  const [retryGridMode, setRetryGridMode] = useState(false);
  const [regenerate, setRegenerate] = useState(false);
  const [delivery, setDelivery] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [impactPage, setImpactPage] = useState(1);
  const [rowTab, setRowTab] = useState<"records" | "impact">("records");
  const path = bulkRoot + "/batches/" + encodeURIComponent(id);
  const query = useQuery({
    queryKey: [...bulkKey, id],
    queryFn: ({ signal }) => iamRequest<BulkBatch>(client, path, { signal }),
    refetchInterval: (query) =>
      query.state.data?.status === "processing" ? 1_500 : false,
    retry: false,
  });
  const batch = query.data;
  const exportCapability = useBulkCapabilities();
  const params = new URLSearchParams({ page: String(page), status, code });
  const rows = useQuery({
    queryKey: [
      ...bulkKey,
      id,
      "rows",
      params.toString(),
      batch?.status,
      batch?.ready,
    ],
    queryFn: ({ signal }) =>
      iamRequest<BulkPage<BulkRow>>(client, path + "/rows?" + params, {
        signal,
      }),
    enabled: !!batch,
    retry: false,
  });
  const batchImpact = useQuery({
    queryKey: [
      ...bulkKey,
      id,
      "impact",
      impactPage,
      batch?.ready,
      batch?.skipped,
    ],
    queryFn: ({ signal }) =>
      iamRequest<{
        items: {
          number: number;
          reference?: string;
          fullName?: string;
          category?: IdentityCategory;
          status: BulkRow["status"];
          changes: string[];
          canInspectAccess: boolean;
        }[];
        page: number;
        pageSize: number;
        total: number;
      }>(client, path + "/impact?page=" + impactPage, { signal }),
    enabled: !!batch && rowTab === "impact",
    retry: false,
  });

  async function toggleExclude(rowNumber: number, excluded: boolean) {
    setBusy(true);
    setError("");
    try {
      const updated = await iamRequest<BulkBatch>(
        client,
        path + "/rows/" + rowNumber,
        { method: "PATCH", body: { excluded } },
      );
      client.setQueryData([...bulkKey, id], updated);
      await rows.refetch();
    } catch (err) {
      setError(userError(err));
    } finally {
      setBusy(false);
    }
  }

  useEffect(() => {
    if (
      batch?.status === "completed" ||
      batch?.status === "completed_with_errors" ||
      batch?.status === "interrupted" ||
      batch?.status === "canceled"
    ) {
      void client.invalidateQueries({ queryKey: ["iam", "users"] });
      void client.invalidateQueries({ queryKey: ["iam", "access-operations"] });
    }
  }, [batch?.status, client]);

  async function correct() {
    if (busy || !correctionRows.length) return;
    setBusy(true);
    setError("");
    try {
      const draft = await iamRequest<BulkBatch>(client, path + "/correct", {
        method: "POST",
        body: { grid: correctionRows },
      });
      setCorrectionRows([]);
      closeCorrection();
      navigate(bulkRoot + "/" + draft.id);
      void client.invalidateQueries({ queryKey: [...bulkKey, "batches"] });
    } catch (error) {
      setError(userError(error));
    } finally {
      setBusy(false);
    }
  }

  function closeCorrection() {
    setCorrection(false);
    setCorrectionRows([]);
    setError("");
  }

  async function deliver() {
    setBusy(true);
    setError("");
    try {
      await bulkDownload(
        client,
        "/batches/" + id + "/credentials",
        "temporary-credentials.txt",
        { confirmed: true },
      );
      setDelivery(false);
      await query.refetch();
    } catch (error) {
      setError(userError(error));
    } finally {
      setBusy(false);
    }
  }

  async function act(action: "confirm" | "retry" | "cancel") {
    setBusy(true);
    setError("");
    try {
      const body =
        action === "confirm"
          ? {
              confirmed: true,
              excludeInvalid: exclude,
              protectedConfirmed: protectedConfirm,
            }
          : action === "cancel"
            ? { confirmed: true }
            : {
                workbook:
                  !retryGridMode && file
                    ? await encodeWorkbook(file)
                    : undefined,
                grid: retryGridMode && retryGrid.length ? retryGrid : undefined,
                generateCredentials: regenerate,
                rows: retryNumbers.trim()
                  ? retryNumbers
                      .trim()
                      .split(/[\s,]+/)
                      .map(Number)
                  : undefined,
              };
      const result = await iamRequest<BulkBatch>(client, path + "/" + action, {
        method: "POST",
        body,
      });
      setConfirm(false);
      setRetry(false);
      setCancel(false);
      setRetryGrid([]);
      setFile(undefined);
      if (action === "retry") navigate(bulkRoot + "/" + result.id);
      else client.setQueryData([...bulkKey, id], result);
      void client.invalidateQueries({ queryKey: [...bulkKey, "batches"] });
    } catch (error) {
      setError(error instanceof Error ? error.message : userError(error));
      void query.refetch();
    } finally {
      setBusy(false);
    }
  }
  const credentialMissing = !!batch?.credentialInputRequired && !!batch.ready;
  const expired = !!batch && new Date(batch.expiresAt).getTime() <= Date.now();
  const canStart =
    batch?.canControl &&
    batch.status === "ready" &&
    batch.ready > 0 &&
    !credentialMissing &&
    !expired;
  const canRetry =
    batch?.canControl &&
    (((batch.status === "interrupted" || batch.status === "canceled") &&
      batch.ready + batch.failed > 0) ||
      (batch.status === "completed_with_errors" && batch.failed > 0) ||
      (batch.status === "ready" &&
        batch.ready > 0 &&
        (expired || credentialMissing)));

  return (
    <div className="iam-page bulk-page">
      <Link className="iam-back" to={bulkRoot}>
        <ArrowLeft size={15} strokeWidth={1.75} aria-hidden="true" />
        <span>Bulk Management</span>
      </Link>
      {query.isPending && <Loading label="Loading batch…" />}
      {query.isError && <Feedback>{userError(query.error)}</Feedback>}
      {batch && (
        <>
          <header className="iam-header">
            <div>
              <h1>
                {batch.status === "ready"
                  ? "Review Records"
                  : bulkLabels[batch.operation]}
              </h1>
              <p>
                {batch.status === "ready"
                  ? bulkLabels[batch.operation] + " · "
                  : ""}
                {batch.source}
                {batch.category ? " · " + categoryLabels[batch.category] : ""}
              </p>
            </div>
            <div className="bulk-actions">
              {batch.generatedCredentialsAvailable && (
                <Button
                  variant="primary"
                  onClick={() => {
                    setError("");
                    setDelivery(true);
                  }}
                >
                  Collect generated credentials
                </Button>
              )}
              {exportCapability.data?.exportDirectory && (
                <Button
                  onClick={() =>
                    void bulkDownload(
                      client,
                      "/batches/" + id + "/report",
                      "iam-batch-report.xlsx",
                      {},
                    ).catch((error: unknown) => setError(userError(error)))
                  }
                >
                  <Download size={15} strokeWidth={1.65} aria-hidden="true" />{" "}
                  Download batch report
                </Button>
              )}
              {batch.invalid + batch.failed > 0 && (
                <Button
                  onClick={() => {
                    void bulkDownload(
                      client,
                      "/batches/" + id + "/errors",
                      "iam-record-errors.xlsx",
                    ).catch((error: unknown) => setError(userError(error)));
                  }}
                >
                  <Download size={15} strokeWidth={1.65} aria-hidden="true" />
                  <span>Download Error Report</span>
                </Button>
              )}
              {batch.canControl &&
                (batch.status === "processing" || batch.status === "ready") && (
                  <Button
                    onClick={() => {
                      setError("");
                      setCancel(true);
                    }}
                  >
                    Cancel batch
                  </Button>
                )}
              {canStart && (
                <Button
                  variant="primary"
                  onClick={() => {
                    setError("");
                    setConfirm(true);
                  }}
                >
                  Start Processing
                </Button>
              )}
              {batch.canControl &&
                batch.status !== "processing" &&
                batch.invalid + batch.failed > 0 && (
                  <Button
                    onClick={() => {
                      setError("");
                      setCorrection(true);
                    }}
                  >
                    Correct records
                  </Button>
                )}
              {canRetry && (
                <Button
                  variant="primary"
                  onClick={() => {
                    setError("");
                    setRetry(true);
                  }}
                >
                  {batch.status === "ready"
                    ? "Review Again"
                    : "Retry Failed Records"}
                </Button>
              )}
            </div>
          </header>
          <WorkflowSteps
            steps={[
              { label: "Configure operation", state: "done" },
              {
                label: "Review impact",
                state: batch.status === "ready" ? "current" : "done",
              },
              {
                label: "Execute",
                state:
                  batch.status === "processing"
                    ? "current"
                    : batch.status === "ready"
                      ? "pending"
                      : "done",
              },
              {
                label: "Inspect results",
                state:
                  batch.status === "ready" || batch.status === "processing"
                    ? "pending"
                    : "current",
              },
            ]}
          />
          {error && !confirm && !retry && !cancel && !delivery && (
            <Feedback>{error}</Feedback>
          )}
          {credentialMissing && batch.status === "ready" && (
            <Feedback tone="info">
              Upload the credential workbook again to review the remaining
              records.
            </Feedback>
          )}
          <section
            className="iam-panel bulk-section"
            aria-label="Batch summary"
          >
            <h2>{batchLabels[batch.status]}</h2>
            <p>{consequences[batch.operation]}</p>
            {batch.warnings.map((warning) => (
              <Feedback key={warning.code + warning.rows.join(",")} tone="info">
                The same temporary password is used for rows{" "}
                {warning.rows.join(", ")}. This is allowed; each user must
                change it at first sign-in.
              </Feedback>
            ))}
            <dl className="bulk-counts" aria-live="polite">
              {[
                ["Records", batch.total],
                [batch.status === "ready" ? "Ready" : "Remaining", batch.ready],
                ["Fix errors", batch.invalid],
                ["Skipped", batch.skipped],
                ["Successful", batch.succeeded],
                ["Failed", batch.failed],
              ].map(([label, value]) => (
                <div key={label}>
                  <dt>{label}</dt>
                  <dd>{value}</dd>
                </div>
              ))}
            </dl>
            <dl className="iam-data-list">
              <div>
                <dt>Batch reference</dt>
                <dd>{batch.id}</dd>
              </div>
              <div>
                <dt>Initiated by</dt>
                <dd>{batch.initiator}</dd>
              </div>
              <div>
                <dt>Input source</dt>
                <dd>{batch.source}</dd>
              </div>
              <div>
                <dt>Created</dt>
                <dd>{dateLabel(batch.createdAt)}</dd>
              </div>
              {batch.completedAt && (
                <>
                  <div>
                    <dt>Completed</dt>
                    <dd>{dateLabel(batch.completedAt)}</dd>
                  </div>
                  <div>
                    <dt>Duration</dt>
                    <dd>
                      {Math.max(
                        0.1,
                        (new Date(batch.completedAt).getTime() -
                          new Date(batch.createdAt).getTime()) /
                          1000,
                      ).toFixed(2)}
                      s
                    </dd>
                  </div>
                </>
              )}
            </dl>
            {batch.status === "processing" && (
              <label className="bulk-progress">
                {batch.total - batch.ready} of {batch.total} reviewed records
                resolved
                <progress value={batch.total - batch.ready} max={batch.total} />
              </label>
            )}
            {batch.retryOf && (
              <Link to={bulkRoot + "/" + batch.retryOf}>Original batch</Link>
            )}
          </section>
          <section
            className="iam-panel bulk-section"
            aria-labelledby="batch-record-title"
          >
            <div className="iam-panel-heading">
              <h2 id="batch-record-title">
                {rowTab === "impact"
                  ? "Batch impact review"
                  : batch.status === "ready"
                    ? "Validation results"
                    : "Record results"}
              </h2>
              <div className="bulk-actions">
                <Button
                  variant={rowTab === "records" ? "primary" : undefined}
                  onClick={() => setRowTab("records")}
                >
                  Validation &amp; results
                </Button>
                <Button
                  variant={rowTab === "impact" ? "primary" : undefined}
                  onClick={() => setRowTab("impact")}
                >
                  Paginated impact review
                </Button>
              </div>
            </div>
            {rowTab === "impact" ? (
              <>
                {batchImpact.isPending && (
                  <Loading label="Loading batch impact…" />
                )}
                {batchImpact.isError && (
                  <Feedback>{userError(batchImpact.error)}</Feedback>
                )}
                {batchImpact.data && !batchImpact.data.total && (
                  <div className="iam-empty">
                    <p>No active ready or skipped records for impact review.</p>
                  </div>
                )}
                {!!batchImpact.data?.items.length && (
                  <>
                    <div
                      className="iam-table-wrap"
                      tabIndex={0}
                      role="region"
                      aria-label="Paginated batch impact records"
                    >
                      <table className="iam-table bulk-table">
                        <thead>
                          <tr>
                            <th scope="col">Row</th>
                            <th scope="col">Identity</th>
                            <th scope="col">Planned changes</th>
                            <th scope="col">Status</th>
                            <th scope="col">Actions</th>
                          </tr>
                        </thead>
                        <tbody>
                          {batchImpact.data.items.map((item) => (
                            <tr key={item.number}>
                              <th scope="row" className="iam-identifier">
                                {item.number}
                              </th>
                              <td>
                                <div>{item.fullName ?? "—"}</div>
                                <small className="iam-identifier">
                                  {item.reference ?? "New ID"}
                                  {item.category
                                    ? " · " + categoryLabels[item.category]
                                    : ""}
                                </small>
                              </td>
                              <td>
                                <div className="iam-inline-chips">
                                  {item.changes.length ? (
                                    item.changes.map((c, idx) => (
                                      <span key={idx} className="iam-chip">
                                        {c}
                                      </span>
                                    ))
                                  ) : (
                                    <span className="iam-muted">
                                      No delta recorded
                                    </span>
                                  )}
                                </div>
                              </td>
                              <td>{rowLabels[item.status]}</td>
                              <td>
                                <div className="bulk-actions">
                                  {item.canInspectAccess && (
                                    <Button
                                      onClick={() => setImpactRow(item.number)}
                                    >
                                      Access impact
                                    </Button>
                                  )}
                                  {batch.canControl &&
                                    batch.status === "ready" &&
                                    (item.status === "ready" ||
                                      item.status === "skipped") && (
                                      <Button
                                        disabled={busy}
                                        onClick={() =>
                                          void toggleExclude(
                                            item.number,
                                            item.status === "ready",
                                          )
                                        }
                                      >
                                        {item.status === "ready"
                                          ? "Exclude row"
                                          : "Restore row"}
                                      </Button>
                                    )}
                                </div>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                    <Pager
                      page={impactPage}
                      total={batchImpact.data.total}
                      size={batchImpact.data.pageSize}
                      setPage={setImpactPage}
                    />
                  </>
                )}
              </>
            ) : (
              <>
                <div className="iam-toolbar iam-toolbar-directory org-toolbar">
                  <div className="bulk-actions">
                    <select
                      className="iam-inline-select"
                      aria-label="Record status"
                      value={status}
                      onChange={(event) => {
                        setStatus(event.target.value);
                        setPage(1);
                      }}
                    >
                      <option value="">All records</option>
                      {Object.entries(rowLabels).map(([value, label]) => (
                        <option key={value} value={value}>
                          {label}
                        </option>
                      ))}
                    </select>
                    <select
                      className="iam-inline-select"
                      aria-label="Error reason"
                      value={code}
                      onChange={(event) => {
                        setCode(event.target.value);
                        setPage(1);
                      }}
                    >
                      <option value="">All error reasons</option>
                      {Object.entries(errorLabels).map(([value, label]) => (
                        <option key={value} value={value}>
                          {label}
                        </option>
                      ))}
                    </select>
                    {(status || code) && (
                      <Button
                        type="button"
                        onClick={() => {
                          setStatus("");
                          setCode("");
                          setPage(1);
                        }}
                      >
                        <RotateCcw size={13} aria-hidden="true" />
                        <span>Clear</span>
                      </Button>
                    )}
                  </div>
                </div>
                {rows.isPending && <Loading label="Loading records…" />}
                {rows.isError && <Feedback>{userError(rows.error)}</Feedback>}
                {rows.data && !rows.data.total && (
                  <div className="iam-empty">
                    <p>No records match these filters.</p>
                  </div>
                )}
                {!!rows.data?.items.length && (
                  <>
                    <div
                      className="iam-table-wrap"
                      tabIndex={0}
                      role="region"
                      aria-label="Validation and result records table"
                    >
                      <table className="iam-table bulk-table">
                        <caption className="sr-only">
                          Bulk record results
                        </caption>
                        <thead>
                          <tr>
                            <th scope="col">Row</th>
                            <th scope="col">Institutional ID</th>
                            <th scope="col">Record details</th>
                            <th scope="col">Status</th>
                            <th scope="col">Result</th>
                          </tr>
                        </thead>
                        <tbody>
                          {rows.data.items.map((row) => (
                            <tr key={row.number}>
                              <th scope="row" className="iam-identifier">
                                {row.number}
                              </th>
                              <td className="iam-identifier">
                                {row.reference ?? "—"}
                              </td>
                              <td>
                                {row.detail ?? "—"}
                                {row.canInspectImpact && (
                                  <div>
                                    <Button
                                      onClick={() => setImpactRow(row.number)}
                                      aria-label={
                                        "Review access impact for row " +
                                        row.number
                                      }
                                    >
                                      Review access impact
                                    </Button>
                                  </div>
                                )}
                              </td>
                              <td>
                                <span
                                  className={`iam-status ${rowTone(row.status)}`}
                                >
                                  <span aria-hidden="true" />
                                  {rowLabels[row.status]}
                                </span>
                              </td>
                              <td>
                                {row.message ?? "—"}
                                {batch.canControl &&
                                  batch.status === "ready" &&
                                  (row.status === "ready" ||
                                    row.status === "skipped") && (
                                    <div>
                                      <Button
                                        disabled={busy}
                                        onClick={() =>
                                          void toggleExclude(
                                            row.number,
                                            row.status === "ready",
                                          )
                                        }
                                      >
                                        {row.status === "ready"
                                          ? "Exclude row"
                                          : "Restore row"}
                                      </Button>
                                    </div>
                                  )}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                    <Pager
                      page={page}
                      total={rows.data.total}
                      size={50}
                      setPage={setPage}
                    />
                  </>
                )}
              </>
            )}
          </section>
          {impactRow !== undefined && (
            <RowImpact
              batchId={id}
              row={impactRow}
              close={() => setImpactRow(undefined)}
            />
          )}
          {confirm && (
            <Dialog
              title={"Confirm " + bulkLabels[batch.operation]}
              onClose={() => {
                if (!busy) setConfirm(false);
              }}
              className="bulk-dialog"
            >
              <div className="bulk-form">
                <p>
                  {batch.ready} ready records will be processed in separate
                  transactions. Runtime errors can still occur.{" "}
                  {consequences[batch.operation]}
                </p>
                {batch.warnings.map((warning) => (
                  <Feedback
                    key={warning.code + warning.rows.join(",")}
                    tone="info"
                  >
                    Rows {warning.rows.join(", ")} share a temporary password.
                    Processing can continue; users must change it at first
                    sign-in.
                  </Feedback>
                ))}
                {batch.invalid > 0 && (
                  <fieldset className="field">
                    <legend>Validation policy</legend>
                    <label className="bulk-checkbox">
                      <input
                        type="radio"
                        name="validationPolicy"
                        checked={!exclude}
                        onChange={() => setExclude(false)}
                      />{" "}
                      Require all records to pass validation
                    </label>
                    <label className="bulk-checkbox">
                      <input
                        type="radio"
                        name="validationPolicy"
                        checked={exclude}
                        onChange={() => setExclude(true)}
                      />{" "}
                      Process valid records and retain invalid records for
                      correction
                    </label>
                  </fieldset>
                )}
                {batch.protectedChange && (
                  <label className="bulk-checkbox">
                    <input
                      type="checkbox"
                      checked={protectedConfirm}
                      onChange={(event) =>
                        setProtectedConfirm(event.target.checked)
                      }
                    />
                    Confirm the reviewed changes to IAM Manager or IAM Analyst
                    access.
                  </label>
                )}
                {error && <Feedback>{error}</Feedback>}
                <div className="bulk-actions bulk-end">
                  <Button disabled={busy} onClick={() => setConfirm(false)}>
                    Cancel
                  </Button>
                  <Button
                    variant="primary"
                    disabled={
                      busy ||
                      (batch.invalid > 0 && !exclude) ||
                      (batch.protectedChange && !protectedConfirm)
                    }
                    onClick={() => void act("confirm")}
                  >
                    {busy ? "Starting…" : "Start Processing"}
                  </Button>
                </div>
              </div>
            </Dialog>
          )}
          {delivery && (
            <Dialog
              title="Collect generated credentials"
              className="bulk-dialog"
              onClose={() => {
                if (!busy) setDelivery(false);
              }}
            >
              <p>
                This download contains temporary passwords for successful
                generated records. Deliver each password through the
                institution’s approved secure channel. The file can be
                downloaded once.
              </p>
              {error && <Feedback>{error}</Feedback>}
              <div className="bulk-actions bulk-end">
                <Button disabled={busy} onClick={() => setDelivery(false)}>
                  Close
                </Button>
                <Button
                  disabled={busy}
                  variant="primary"
                  onClick={() => void deliver()}
                >
                  Download credentials once
                </Button>
              </div>
            </Dialog>
          )}
          {cancel && (
            <Dialog
              title="Cancel batch"
              className="bulk-dialog"
              onClose={() => {
                if (!busy) setCancel(false);
              }}
            >
              <p>
                Each committed record stays in the batch history. You can review
                unfinished records for another attempt.
              </p>
              {error && <Feedback>{error}</Feedback>}
              <div className="bulk-actions bulk-end">
                <Button disabled={busy} onClick={() => setCancel(false)}>
                  Keep batch
                </Button>
                <Button
                  variant="primary"
                  disabled={busy}
                  onClick={() => void act("cancel")}
                >
                  Confirm cancellation
                </Button>
              </div>
            </Dialog>
          )}
          {correction && (
            <Dialog
              title="Correct records"
              className="bulk-dialog bulk-builder"
              onClose={() => {
                if (!busy) closeCorrection();
              }}
            >
              <p>
                Enter the corrected records or paste a mapped selection. The new
                review uses the original operation settings and records a link
                to this batch.
              </p>
              <BulkInputGrid
                operation={batch.operation}
                rows={correctionRows}
                change={setCorrectionRows}
              />
              {error && <Feedback>{error}</Feedback>}
              <div className="bulk-actions bulk-end">
                <Button disabled={busy} onClick={closeCorrection}>
                  Cancel
                </Button>
                <Button
                  disabled={busy || !correctionRows.length}
                  variant="primary"
                  onClick={() => void correct()}
                >
                  Validate corrections
                </Button>
              </div>
            </Dialog>
          )}
          {retry && (
            <Dialog
              title="Review Remaining Records"
              onClose={() => {
                if (!busy) setRetry(false);
              }}
              className="bulk-dialog"
            >
              <div className="bulk-form">
                <p>
                  Review records eligible for another attempt. Successful
                  records stay in the original batch.
                </p>
                <label className="field">
                  Row numbers (optional)
                  <input
                    value={retryNumbers}
                    onChange={(event) => setRetryNumbers(event.target.value)}
                    placeholder="All eligible rows"
                  />
                </label>
                {batch.usesCredentials && (
                  <>
                    <label className="bulk-checkbox">
                      <input
                        type="checkbox"
                        checked={regenerate}
                        onChange={(event) =>
                          setRegenerate(event.target.checked)
                        }
                      />
                      Generate new temporary passwords for rows without supplied
                      passwords
                    </label>
                    <label className="field">
                      Credential source
                      <select
                        value={retryGridMode ? "grid" : "workbook"}
                        onChange={(event) => {
                          setRetryGridMode(event.target.value === "grid");
                          setRetryGrid([]);
                          setFile(undefined);
                        }}
                      >
                        <option value="workbook">Excel workbook</option>
                        <option value="grid">Editable grid</option>
                      </select>
                    </label>
                    {retryGridMode ? (
                      <BulkInputGrid
                        operation={batch.operation}
                        rows={retryGrid}
                        change={setRetryGrid}
                      />
                    ) : (
                      <FileInput file={file} onChange={setFile} />
                    )}
                  </>
                )}
                {error && <Feedback>{error}</Feedback>}
                <div className="bulk-actions bulk-end">
                  <Button disabled={busy} onClick={() => setRetry(false)}>
                    Cancel
                  </Button>
                  <Button
                    variant="primary"
                    disabled={
                      busy ||
                      (batch.usesCredentials &&
                        !regenerate &&
                        (retryGridMode ? !retryGrid.length : !file))
                    }
                    onClick={() => void act("retry")}
                  >
                    {busy ? "Validating…" : "Review Records"}
                  </Button>
                </div>
              </div>
            </Dialog>
          )}
        </>
      )}
    </div>
  );
}

export default function BulkOperations() {
  const { id, operation: routeOp } = useParams();
  const { state, search } = useLocation();
  const navigate = useNavigate();
  const directory = state as {
    selection?: BulkSelection;
    returnTo?: string;
  } | null;
  const searchParams = new URLSearchParams(search);
  const draftId = searchParams.get("draft") ?? undefined;
  const startParam = searchParams.get("start") === "1";
  const [drafts, setDrafts] = useState<BulkFormDraft[]>(() => listBulkDrafts());
  useEffect(() => {
    setDrafts(listBulkDrafts());
  }, [routeOp, id]);
  const capabilities = useBulkCapabilities(!id);
  if (id) return <BatchDetails key={id} id={id} />;
  const operations = capabilities.data?.operations ?? [];
  const validRouteOp =
    routeOp && operations.includes(routeOp as BulkOperation)
      ? (routeOp as BulkOperation)
      : undefined;
  const showFullForm = Boolean(
    validRouteOp || directory?.selection || startParam,
  );

  if (
    capabilities.isPending &&
    (routeOp || directory?.selection || startParam)
  ) {
    return (
      <div className="iam-page bulk-page">
        <Loading label="Loading bulk operation form…" />
      </div>
    );
  }

  if (showFullForm && operations.length) {
    return (
      <StartOperation
        key={(validRouteOp ?? "default") + ":" + (draftId ?? "new")}
        operations={operations}
        selection={directory?.selection}
        initialOperation={validRouteOp}
        lockedOperation={Boolean(validRouteOp)}
        draftId={draftId}
        onClose={() => {
          setDrafts(listBulkDrafts());
          if (directory?.returnTo) navigate(directory.returnTo);
          else navigate(bulkRoot);
        }}
      />
    );
  }

  return (
    <div className="iam-page bulk-page">
      <header className="iam-header">
        <div>
          <p className="iam-module">Fusion IAM</p>
          <h1>Bulk Management</h1>
          <p>Prepare account changes in Excel and track each batch here.</p>
        </div>
        {!!operations.length && (
          <Button
            variant="primary"
            onClick={() => navigate(bulkRoot + "/new/" + operations[0])}
          >
            <Plus size={15} strokeWidth={1.75} aria-hidden="true" />
            <span>Start New Operation</span>
          </Button>
        )}
      </header>
      {capabilities.isPending && <Loading label="Checking bulk operations…" />}
      {capabilities.isError && (
        <Feedback>{userError(capabilities.error)}</Feedback>
      )}
      {capabilities.data && !operations.length && (
        <Feedback>You don’t have access to Bulk Management.</Feedback>
      )}
      {!!operations.length && (
        <>
          <section
            className="iam-panel bulk-section"
            aria-labelledby="bulk-available"
          >
            <div className="iam-panel-heading">
              <div>
                <h2 id="bulk-available">Bulk operations</h2>
                <p className="iam-muted">
                  Launch a dedicated ServiceNow-style form for any authorized
                  bulk operation.
                </p>
              </div>
            </div>
            <div className="bulk-operation-grid">
              {operations.map((operation) => {
                const meta = operationMeta[operation];
                const Icon = meta.icon;
                return (
                  <button
                    key={operation}
                    type="button"
                    className="bulk-op-card"
                    onClick={() => navigate(bulkRoot + "/new/" + operation)}
                  >
                    <div className="bulk-op-card-top">
                      <span className="bulk-op-card-title">
                        <Icon size={16} aria-hidden="true" />
                        <strong>{bulkLabels[operation]}</strong>
                      </span>
                      <span className="snow-code-badge">
                        {formCodes[operation]}
                      </span>
                    </div>
                    <p>{consequences[operation]}</p>
                    <div className="bulk-op-card-foot">
                      <span className={`bulk-risk-pill bulk-risk-${meta.risk}`}>
                        {meta.riskLabel}
                      </span>
                      <span className="bulk-op-card-cta">Open form →</span>
                    </div>
                  </button>
                );
              })}
            </div>
          </section>
          {drafts.length > 0 && (
            <section
              className="iam-panel bulk-section"
              aria-labelledby="bulk-saved-drafts"
            >
              <div className="iam-panel-heading">
                <div>
                  <h2 id="bulk-saved-drafts">Saved form drafts</h2>
                  <p className="iam-muted">
                    Resume an in-progress bulk operation form or delete unused
                    drafts.
                  </p>
                </div>
                <span className="iam-result-count">
                  {drafts.length} {drafts.length === 1 ? "draft" : "drafts"}
                </span>
              </div>
              <div className="snow-draft-list">
                {drafts.map((draft) => (
                  <div key={draft.id} className="snow-draft-row">
                    <div className="snow-draft-meta">
                      <span className="snow-code-badge">{draft.formCode}</span>
                      <span className="snow-draft-badge">{draft.id}</span>
                      <strong>
                        {bulkLabels[draft.operation] ?? draft.operation}
                      </strong>
                      {draft.data.category && (
                        <span className="iam-muted">
                          · {categoryLabels[draft.data.category]}
                        </span>
                      )}
                      <span className="iam-muted">
                        · Updated {dateLabel(draft.updatedAt)}
                      </span>
                    </div>
                    <div className="bulk-actions">
                      <Button
                        type="button"
                        onClick={() =>
                          navigate(
                            bulkRoot +
                              "/new/" +
                              draft.operation +
                              "?draft=" +
                              encodeURIComponent(draft.id),
                          )
                        }
                      >
                        Resume
                      </Button>
                      <Button
                        type="button"
                        onClick={() => setDrafts(deleteBulkDraft(draft.id))}
                      >
                        <Trash2
                          size={14}
                          strokeWidth={1.75}
                          aria-hidden="true"
                        />
                        <span>Delete</span>
                      </Button>
                    </div>
                  </div>
                ))}
              </div>
            </section>
          )}
          <BatchHistory
            operations={operations}
            monitor={Boolean(capabilities.data?.institutionMonitoring)}
          />
        </>
      )}
    </div>
  );
}
