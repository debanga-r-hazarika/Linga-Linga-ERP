import {
  bulkIdentitySources,
  bulkOnboardingProfileFields,
  identityProfileSections,
  type IdentityProfileSection,
  bulkTextTransforms,
  applyBulkTextTransform,
  type BulkTextTransform,
  type BulkImportMapping,
  type BulkImportMappingTemplate,
  type AssignmentLandscapeItem,
  type BulkOnboardingForm,
  type BulkFormFieldPreference,
} from "@great/shared";
import { dateLabel } from "./access/api";
import { bulkInputColumns, identityProfileFields } from "@great/shared";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowLeft,
  ChevronLeft,
  ChevronRight,
  Download,
  FileSpreadsheet,
  Layers,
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
  BulkGrantConfiguration,
  BulkOperation,
  BulkPage,
  BulkPreset,
  BulkRow,
  BulkSelection,
  IdentityCategory,
} from "@great/shared";
import { Button, Dialog, Feedback, Loading } from "../components/ui";
import { categoryLabels, iamRequest, useDirectory, userError } from "./api";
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
  OperationNoticeBanner,
  operationMeta,
  RemoveAccessFormSection,
  ResetPasswordsFormSection,
  UpdateUsersFormSection,
} from "./bulk-forms";
import {
  createDraftId,
  redactLegacyDraftCredentials,
  type BulkFormDraft,
} from "./bulk-drafts";
import { useIamWorkspace, WorkflowSteps } from "./workspace-components";
import { BulkInputGrid } from "./bulk-input-grid";
import { DraftRecordEditor } from "./bulk-draft-records";
import { ChartCard, DonutSummary, HorizontalBarList } from "./charts";

function FileInput({
  file,
  onChange,
  allowCsv = false,
}: {
  file?: File;
  allowCsv?: boolean;
  onChange: (file?: File) => void;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const accept = allowCsv ? ".xlsx,.csv" : ".xlsx";
  const formatHint = allowCsv
    ? ".xlsx or .csv up to 1.5 MB"
    : ".xlsx up to 1.5 MB";
  return (
    <div>
      <input
        ref={inputRef}
        className="sr-only"
        type="file"
        aria-label={allowCsv ? "Upload Excel or CSV" : "Upload Excel"}
        accept={accept}
        onChange={(event) => onChange(event.target.files?.item(0) ?? undefined)}
      />
      {file ? (
        <div className="bulk-file-chip">
          <div className="bulk-file-chip-main">
            <span className="bulk-file-chip-icon">
              <FileSpreadsheet size={16} aria-hidden="true" />
            </span>
            <div className="bulk-file-chip-text">
              <strong>{file.name}</strong>
              <span>{(file.size / 1024).toFixed(1)} KB</span>
            </div>
            <span className="bulk-file-status-ok">Attached</span>
          </div>
          <div className="bulk-actions">
            <Button type="button" onClick={() => inputRef.current?.click()}>
              Replace
            </Button>
            <Button
              type="button"
              aria-label="Remove uploaded file"
              onClick={() => {
                if (inputRef.current) inputRef.current.value = "";
                onChange(undefined);
              }}
            >
              <X size={14} strokeWidth={1.75} aria-hidden="true" />
              <span>Remove</span>
            </Button>
          </div>
        </div>
      ) : (
        <div
          className="bulk-upload-box"
          onDragOver={(event) => event.preventDefault()}
          onDrop={(event) => {
            event.preventDefault();
            onChange(event.dataTransfer.files.item(0) ?? undefined);
          }}
        >
          <div className="bulk-upload-box-main">
            <Upload size={16} strokeWidth={1.75} aria-hidden="true" />
            <span>
              Drop {allowCsv ? "Excel or CSV" : "Excel"} file here, or choose a
              file
            </span>
          </div>
          <div className="bulk-upload-box-meta">
            <small className="bulk-muted">{formatHint}</small>
            <Button type="button" onClick={() => inputRef.current?.click()}>
              Choose file
            </Button>
          </div>
        </div>
      )}
    </div>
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

const wardColumnLabels = [
  "Ward University IDs",
  "Ward Relationship",
  "Ward Expires At",
];
const studioWorkflow = {
  create: [
    "Onboarding category",
    "Prepare identities",
    "Provisioning impact",
    "Execute",
  ],
  update: [
    "Change configuration",
    "Prepare records",
    "Before and after",
    "Execute",
  ],
  grant: [
    "Profiles and scope",
    "Target identities",
    "Effective access gains",
    "Execute",
  ],
  revoke: [
    "Assignment selection",
    "Target identities",
    "Effective access losses",
    "Execute",
  ],
  reset: ["Credential policy", "Eligible accounts", "Confirm resets"],
  suspend: ["Suspension reason", "Eligible accounts", "Confirm suspension"],
  reactivate: [
    "Reactivation reason",
    "Eligible accounts",
    "Confirm reactivation",
  ],
  deactivate: [
    "Deactivation reason",
    "Eligible accounts",
    "Review dependencies",
    "Confirm deactivation",
  ],
} satisfies Record<BulkOperation, string[]>;

function OnboardingFormConfiguration({
  config,
  save,
}: {
  config: BulkOnboardingForm;
  save: (fields: BulkFormFieldPreference[]) => Promise<void>;
}) {
  const available = bulkOnboardingProfileFields(config.category);
  const defaultSections = new Map(
    Object.entries(identityProfileFields(config.category)).flatMap(
      ([section, values]) =>
        Object.keys(values).map(
          (key) => [key, section as IdentityProfileSection] as const,
        ),
    ),
  );
  const [fields, setFields] = useState<BulkFormFieldPreference[]>(() => [
    ...config.fields,
    ...Object.entries(available)
      .filter(
        ([field, [, , sensitive]]) =>
          !sensitive && !config.fields.some((entry) => entry.field === field),
      )
      .map(([field]) => ({ field, hidden: false, defaultValue: "" })),
  ]);
  const [saving, setSaving] = useState(false);
  async function persist(next: BulkFormFieldPreference[]) {
    setSaving(true);
    try {
      await save(next);
    } finally {
      setSaving(false);
    }
  }
  return (
    <details className="bulk-collapsible">
      <summary>Form configuration</summary>
      <div className="bulk-form">
        <p className="iam-muted">
          {categoryLabels[config.category]} optional onboarding fields
        </p>
        {fields.map(({ field, hidden, defaultValue, section }, index) => (
          <div className="bulk-actions" key={field}>
            <label className="bulk-checkbox">
              <input
                type="checkbox"
                checked={!hidden}
                onChange={(event) =>
                  setFields(
                    fields.map((item) =>
                      item.field === field
                        ? {
                            ...item,
                            hidden: !event.target.checked,
                            defaultValue: event.target.checked
                              ? item.defaultValue
                              : "",
                          }
                        : item,
                    ),
                  )
                }
              />
              Show {available[field]?.[0]}
            </label>
            <label className="field">
              Default for {available[field]?.[0]}
              <input
                disabled={hidden}
                value={defaultValue}
                maxLength={254}
                type={available[field]?.[1] === "date" ? "date" : "text"}
                onChange={(event) =>
                  setFields(
                    fields.map((item) =>
                      item.field === field
                        ? { ...item, defaultValue: event.target.value }
                        : item,
                    ),
                  )
                }
              />
            </label>
            <label className="field">
              Section for {available[field]?.[0]}
              <select
                value={section ?? defaultSections.get(field)}
                onChange={(event) => {
                  const section = event.target.value as IdentityProfileSection;
                  setFields(
                    fields.map((item) =>
                      item.field === field ? { ...item, section } : item,
                    ),
                  );
                }}
              >
                {Object.entries(identityProfileSections).map(([id, label]) => (
                  <option key={id} value={id}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
            <Button
              type="button"
              disabled={index === 0}
              onClick={() => {
                const order = fields.slice();
                [order[index - 1], order[index]] = [
                  order[index]!,
                  order[index - 1]!,
                ];
                setFields(order);
              }}
            >
              Move {available[field]?.[0]} up
            </Button>
          </div>
        ))}
        <p className="iam-muted">
          Order:{" "}
          {fields
            .filter(({ hidden }) => !hidden)
            .map(({ field }) => available[field]?.[0])
            .join(" · ") || "No optional fields"}
        </p>
        <div className="bulk-actions">
          <Button
            type="button"
            disabled={saving}
            onClick={() => void persist(fields)}
          >
            Save form configuration
          </Button>
          <Button
            type="button"
            disabled={saving}
            onClick={() => void persist([])}
          >
            Reset optional fields
          </Button>
        </div>
      </div>
    </details>
  );
}

function WardSelection({ choose }: { choose: (id: string) => void }) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const directory = useDirectory(
    new URLSearchParams({
      category: "student",
      status: "active",
      search,
      page: String(page),
      pageSize: "10",
    }).toString(),
    open,
  );
  return (
    <details onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary>Find existing students</summary>
      <label className="field">
        Student name or University ID
        <input
          value={search}
          onChange={(event) => {
            setSearch(event.target.value);
            setPage(1);
          }}
        />
      </label>
      {directory.isFetching && <Loading label="Finding students…" />}
      {directory.isError && <Feedback>{userError(directory.error)}</Feedback>}
      {directory.data && directory.data.count === 0 && (
        <p>No students match this search.</p>
      )}
      {directory.data?.users.map(
        ({ accountId, fullName, institutionalReference }) => (
          <div key={accountId} className="bulk-actions">
            <span>
              {fullName} · {institutionalReference}
            </span>
            <Button
              type="button"
              onClick={() => choose(institutionalReference)}
              aria-label={"Select " + fullName + " as a ward"}
            >
              Select student
            </Button>
          </div>
        ),
      )}
      {directory.data && (
        <Pager
          page={page}
          total={directory.data.count}
          size={10}
          setPage={setPage}
        />
      )}
    </details>
  );
}

function AssignmentSelection({
  profileId,
  category,
  select,
}: {
  profileId: string;
  category: IdentityCategory | "";
  select: (row: string[]) => void;
}) {
  const [search, setSearch] = useState("");
  const [scope, setScope] = useState("");
  const [status, setStatus] = useState("active");
  const [sourceType, setSourceType] = useState("direct");
  const [page, setPage] = useState(1);
  const params = new URLSearchParams({
    sourceType,
    page: String(page),
    pageSize: "10",
    ...(search ? { search } : {}),
    ...(profileId ? { profileId } : {}),
    ...(category ? { category } : {}),
    ...(scope ? { scopeType: scope } : {}),
    ...(status ? { status } : {}),
  });
  const list = useAccessQuery<{
    items: AssignmentLandscapeItem[];
    count: number;
    pageSize: number;
  }>("/assignments?" + params, true);
  return (
    <section className="iam-subpanel">
      <h2>Select specific assignments</h2>
      <div className="bulk-actions">
        <label className="field">
          Assignment source
          <select
            value={sourceType}
            onChange={(event) => {
              setSourceType(event.target.value);
              setPage(1);
            }}
          >
            <option value="direct">Direct assignment</option>
            <option value="assistant">Assistant access</option>
            <option value="temporary">Temporary delegation</option>
          </select>
        </label>
        <label className="field">
          Search assignments
          <input
            value={search}
            onChange={(event) => {
              setSearch(event.target.value);
              setPage(1);
            }}
          />
        </label>
        <label className="field">
          Scope type
          <input
            value={scope}
            onChange={(event) => {
              setScope(event.target.value);
              setPage(1);
            }}
          />
        </label>
        <label className="field">
          Assignment validity
          <select
            value={status}
            onChange={(event) => {
              setStatus(event.target.value);
              setPage(1);
            }}
          >
            <option value="active">Current</option>
            <option value="scheduled">Scheduled</option>
          </select>
        </label>
      </div>
      {list.isPending && <Loading label="Finding assignments…" />}
      {list.isError && <Feedback>{userError(list.error)}</Feedback>}
      {list.data && !list.data.count && (
        <p>No assignments match these filters.</p>
      )}
      {list.data?.items.map((item) => (
        <div className="bulk-actions" key={item.id}>
          <span>
            {item.fullName} · {item.institutionalReference} · {item.profileName}{" "}
            · {item.status}
          </span>
          <Button
            type="button"
            disabled={
              item.sourceType === "direct"
                ? !item.canRevoke
                : item.profilePolicy === "protected"
            }
            onClick={() => select([item.institutionalReference, item.id])}
            aria-label={
              "Queue " + item.profileName + " removal for " + item.fullName
            }
          >
            Queue removal
          </Button>
          {!item.canRevoke && (
            <small>
              {item.sourceType === "direct"
                ? "Restricted"
                : "Authorization checked in review"}
            </small>
          )}
        </div>
      ))}
      {list.data && (
        <Pager
          page={page}
          total={list.data.count}
          size={list.data.pageSize}
          setPage={setPage}
        />
      )}
    </section>
  );
}

function DirectoryTargetSelection({
  operation,
  category,
  selection,
  setSelection,
}: {
  operation: BulkOperation;
  category: IdentityCategory | "";
  selection?: BulkSelection;
  setSelection: (next?: BulkSelection) => void;
}) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const status = operation === "suspend" ? "active" : "";
  const params = new URLSearchParams({ page: String(page), pageSize: "10" });
  if (category) params.set("category", category);
  if (status) params.set("status", status);
  if (search.trim()) params.set("search", search.trim());
  const list = useDirectory(params.toString(), open);
  const selected = new Set(selection?.mode === "selected" ? selection.ids : []);
  return (
    <details
      className="bulk-collapsible"
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary>Choose target accounts from Central Directory</summary>
      <div className="bulk-form">
        <label className="field">
          Find target accounts
          <input
            type="search"
            placeholder="Search by name or University ID"
            value={search}
            maxLength={120}
            onChange={(event) => {
              setSearch(event.target.value);
              setPage(1);
            }}
          />
        </label>
        {list.isFetching && <Loading label="Finding target accounts…" />}
        {list.isError && <Feedback>{userError(list.error)}</Feedback>}
        {list.data?.users.map((user) => (
          <label className="bulk-checkbox" key={user.accountId}>
            <input
              type="checkbox"
              checked={selected.has(user.accountId)}
              onChange={(event) => {
                if (event.target.checked) selected.add(user.accountId);
                else selected.delete(user.accountId);
                setSelection(
                  selected.size
                    ? { mode: "selected", ids: [...selected] }
                    : undefined,
                );
              }}
            />
            <span>
              {user.fullName} · {user.institutionalReference} · {user.status}
            </span>
          </label>
        ))}
        {!!list.data?.count && (
          <Pager
            page={page}
            total={list.data.count}
            size={list.data.pageSize}
            setPage={setPage}
          />
        )}
        <div className="bulk-actions">
          <Button
            type="button"
            disabled={
              !list.data?.count || list.isFetching || list.data.count > 10_000
            }
            onClick={() =>
              setSelection({
                mode: "filtered",
                filters: {
                  search: search.trim() || undefined,
                  category: category || undefined,
                  status: status || undefined,
                },
              })
            }
          >
            Select all {list.data?.count ?? 0} matching accounts
          </Button>
          {selection && (
            <Button type="button" onClick={() => setSelection(undefined)}>
              Clear Directory selection
            </Button>
          )}
        </div>
      </div>
    </details>
  );
}

function StartOperation({
  operations,
  targetCategories,
  selection: directorySelection,
  initialOperation,
  lockedOperation,
  combined = false,
  initialDraft,
  onClose,
}: {
  operations: BulkOperation[];
  targetCategories?: Partial<Record<BulkOperation, IdentityCategory[]>>;
  selection?: BulkSelection;
  initialOperation?: BulkOperation;
  lockedOperation?: boolean;
  combined?: boolean;
  initialDraft?: BulkFormDraft;
  onClose: () => void;
}) {
  const client = useQueryClient();
  const navigate = useNavigate();
  const [selection, setSelection] = useState(directorySelection);
  const [sharedPassword, setSharedPassword] = useState("");
  const choices = selection
    ? operations.filter((item) => item !== "create")
    : operations;
  const resolvedInitialOp =
    initialDraft && choices.includes(initialDraft.operation)
      ? initialDraft.operation
      : initialOperation && choices.includes(initialOperation)
        ? initialOperation
        : (choices[0] ?? "create");
  const [operation, setOperation] = useState<BulkOperation>(resolvedInitialOp);
  const [activeDraftId, setActiveDraftId] = useState<string>(
    () => initialDraft?.id ?? createDraftId(),
  );
  const [draftSavedAt, setDraftSavedAt] = useState<string>(
    () => initialDraft?.updatedAt ?? "",
  );
  const [editingDraftRecords, setEditingDraftRecords] = useState(false);
  const [draftNotice, setDraftNotice] = useState("");
  const [draftName, setDraftName] = useState(
    () => initialDraft?.name ?? bulkLabels[resolvedInitialOp],
  );
  const [draftRevision, setDraftRevision] = useState(initialDraft?.revision);
  const [category, setCategory] = useState<IdentityCategory | "">(
    () => initialDraft?.data.category ?? "",
  );
  const [combinedLifecycle, setCombinedLifecycle] = useState(
    initialDraft?.data.combinedLifecycle ?? "",
  );
  const [reasonCode, setReasonCode] = useState(
    initialDraft?.data.reasonCode ?? "operator_request",
  );
  const lifecycle =
    operation === "suspend" ||
    operation === "reactivate" ||
    operation === "deactivate";
  const [additionalUnits] = useState(initialDraft?.data.additionalUnits ?? "");
  const [reportingReference] = useState(
    initialDraft?.data.reportingReference ?? "",
  );
  const [wardIds, setWardIds] = useState(initialDraft?.data.wardIds ?? "");
  const [wardKind, setWardKind] = useState<"parent" | "guardian">(
    initialDraft?.data.wardKind ?? "parent",
  );
  const [wardExpiry, setWardExpiry] = useState(
    initialDraft?.data.wardExpiry ?? "",
  );
  const formQuery = useQuery({
    queryKey: [...bulkKey, "onboarding-form", category],
    queryFn: ({ signal }) =>
      iamRequest<BulkOnboardingForm>(
        client,
        bulkRoot + "/forms/onboarding/" + category,
        { signal },
      ),
    enabled: operation === "create" && Boolean(category),
    retry: false,
  });
  const formSettings = formQuery.data;
  async function saveFormSettings(fields: BulkFormFieldPreference[]) {
    if (!formSettings) return;
    setError("");
    try {
      const response = await iamRequest<BulkOnboardingForm>(
        client,
        bulkRoot + "/forms/onboarding/" + category,
        {
          method: "POST",
          body: { revision: formSettings.revision, fields },
        },
      );
      client.setQueryData([...bulkKey, "onboarding-form", category], response);
      const hidden = new Set(
        response.fields
          .filter((field) => field.hidden)
          .map((field) => field.field),
      );
      setCommonProfile(
        Object.fromEntries(
          Object.entries(commonProfile).filter(([field]) => !hidden.has(field)),
        ),
      );
    } catch (error) {
      setError(userError(error));
      void formQuery.refetch();
    }
  }
  const [file, setFile] = useState<File>();
  const [fileGridPreview, setFileGridPreview] = useState(() =>
    Boolean(initialDraft?.data.grid?.length && !initialDraft.data.gridMode),
  );
  const [uploadInspecting, setUploadInspecting] = useState(false);
  const [uploadInspection, setUploadInspection] = useState<{
    rows: number;
    issues: string[];
    error?: string;
  }>();
  const [grants, setGrants] = useState<BulkGrantConfiguration[]>(
    initialDraft?.data.grants ?? [],
  );
  const [revokeAllDirect, setRevokeAllDirect] = useState(
    initialDraft?.data.revokeAllDirect ?? false,
  );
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
  const [headerRow, setHeaderRow] = useState(
    initialDraft?.data.mapping?.headerRow ?? 1,
  );
  const [existingPersonMapping, setExistingPersonMapping] = useState(
    initialDraft?.data.mapping?.existingPerson ?? 0,
  );
  const [wardMapping, setWardMapping] = useState(
    initialDraft?.data.mapping?.wards ?? [0, 0, 0],
  );
  const [delimiter, setDelimiter] = useState(
    initialDraft?.data.mapping?.delimiter ?? "",
  );
  const [transforms, setTransforms] = useState<BulkTextTransform[]>(
    () =>
      initialDraft?.data.mapping?.transforms ??
      bulkInputColumns[operation].map(() => "preserve"),
  );
  const [transformPreviewed, setTransformPreviewed] = useState(false);
  const [transformSample, setTransformSample] = useState<
    {
      number: number;
      changes: { field: string; before: string; after: string }[];
    }[]
  >([]);
  const [transformExample, setTransformExample] = useState("");
  const [transformField, setTransformField] = useState(0);
  const [mappingTemplateId, setMappingTemplateId] = useState("");
  const [mappingName, setMappingName] = useState("");
  const mappingQuery = useQuery({
    queryKey: [...bulkKey, "mapping-templates", operation, category],
    queryFn: ({ signal }) =>
      iamRequest<BulkImportMappingTemplate[]>(
        client,
        bulkRoot +
          "/mapping-templates?" +
          new URLSearchParams({ operation, category }),
        { signal },
      ),
    enabled: columnMode,
  });
  const mappingTemplate = mappingQuery.data?.find(
    ({ id }) => id === mappingTemplateId,
  );

  function currentMapping(): BulkImportMapping {
    return {
      columns: mappedColumns,
      transforms,
      wards: wardMapping,
      existingPerson: existingPersonMapping,
      headerRow,
      delimiter,
      reset: resetMapping,
      attributes: attributeMappings,
      profile: profileMappings,
      overrides: overrideMappings,
    };
  }

  async function saveMappingTemplate(duplicate: boolean) {
    setBusy(true);
    setError("");
    try {
      const saved = await iamRequest<BulkImportMappingTemplate>(
        client,
        bulkRoot + "/mapping-templates",
        {
          method: "POST",
          body: {
            operation,
            category,
            name: mappingName,
            id: duplicate ? undefined : mappingTemplate?.id,
            revision: duplicate ? undefined : mappingTemplate?.revision,
            mapping: currentMapping(),
          },
        },
      );
      setMappingTemplateId(saved.id);
      await mappingQuery.refetch();
    } catch (error) {
      setError(userError(error));
    } finally {
      setBusy(false);
    }
  }

  async function deleteMappingTemplate() {
    if (!mappingTemplate) return;
    setBusy(true);
    setError("");
    try {
      await iamRequest(
        client,
        bulkRoot +
          "/mapping-templates/" +
          mappingTemplate.id +
          "?" +
          new URLSearchParams({
            operation,
            category,
            revision: mappingTemplate.revision,
          }),
        { method: "DELETE" },
      );
      setMappingTemplateId("");
      setMappingName("");
      await mappingQuery.refetch();
    } catch (error) {
      setError(userError(error));
    } finally {
      setBusy(false);
    }
  }
  const hasHeaders = headerRow > 0;
  const csv = Boolean(file && /\.csv$/iu.test(file.name));
  const importFormat = {
    fileFormat: csv ? "csv" : undefined,
    delimiter: csv && delimiter ? delimiter : undefined,
  };
  const attrCatalog = useIamWorkspace<{ attributes: AttributeDefinition[] }>(
    "configuration/identity-attributes",
    (columnMode || gridMode) &&
      (operation === "create" || operation === "update"),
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
          .filter(
            ([key, [, , sensitive]]) =>
              !sensitive &&
              !formSettings?.fields.some(
                (field) => field.field === key && field.hidden,
              ),
          )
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
  const [excludedRows, setExcludedRows] = useState<number[]>(
    initialDraft?.data.excludedRows ?? [],
  );
  const [gridFields, setGridFields] = useState<string[]>(
    initialDraft?.data.gridFields ?? [],
  );
  const [newGridField, setNewGridField] = useState("");
  const [grid, setGrid] = useState<string[][]>(
    () => initialDraft?.data.grid ?? [],
  );
  const needsFile =
    !selection ||
    workbookMode ||
    (credentialOperation(operation) &&
      !(operation === "reset" && (generate || sharedPassword)));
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
  }>(
    "configuration/organization?" + unitQuery,
    operation === "update" || (operation === "create" && Boolean(category)),
  );
  const [presetName, setPresetName] = useState("");
  const [presetId, setPresetId] = useState("");
  const [onboardingScope, setOnboardingScope] = useState(
    () => initialDraft?.data.onboardingScope ?? "",
  );
  const [onboardingProfile, setOnboardingProfile] = useState(
    () => initialDraft?.data.onboardingProfile ?? "",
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
    setWardMapping(wardColumnLabels.map((heading) => findHeader(heading)));
    setExistingPersonMapping(findHeader("Same Person University ID"));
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
              ["lifecycle", "Account: Lifecycle transition"],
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
            ...importFormat,
            headerRow,
            workbook: await encodeWorkbook(file, true),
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

  function restoreMappings(saved = initialDraft?.data.mapping) {
    if (!saved || !workbookSheet) return;
    const col = (index: number) =>
      index <= workbookSheet.columns.length ? index : 0;
    if (saved.columns?.length === bulkInputColumns[operation].length)
      setMappedColumns(saved.columns.map(col));
    if (saved.transforms?.length === bulkInputColumns[operation].length)
      setTransforms(saved.transforms);
    if (saved.wards?.length === wardColumnLabels.length)
      setWardMapping(saved.wards.map(col));
    const safe = (value?: Record<string, number>) =>
      Object.fromEntries(
        Object.entries(value ?? {}).map(([key, index]) => [key, col(index)]),
      );
    setAttributeMappings(safe(saved.attributes));
    setProfileMappings(safe(saved.profile));
    setOverrideMappings(safe(saved.overrides));
    setResetMapping(col(saved.reset ?? 0));
    setExistingPersonMapping(col(saved.existingPerson ?? 0));
  }

  function choose(value: BulkOperation) {
    setOperation(value);
    setActiveDraftId(createDraftId());
    setDraftSavedAt("");
    setDraftName(bulkLabels[value]);
    setDraftRevision(undefined);
    setDraftNotice("");
    setFile(undefined);
    setError("");
    setCategory("");
    setReasonCode("operator_request");
    setWardIds("");
    setWardExpiry("");
    setWardKind("parent");
    setProfileId("");
    setGrants([]);
    setRevokeAllDirect(false);
    setRemoveProfileId("");
    setScope("institution");
    setScopeCategories([]);
    setStartsAt("");
    setExpiresAt("");
    setWorkbookMode(false);
    setGrid([]);
    setGridFields([]);
    setNewGridField("");
    setExcludedRows([]);
    setGridMode(false);
    setColumnMode(false);
    setMappingTemplateId("");
    setMappingName("");
    setTransforms(bulkInputColumns[value].map(() => "preserve"));
    setTransformField(0);
    setTransformExample("");
    setWorkbookSheets([]);
    setWorkbookSheetId(undefined);
    setGenerate(false);
    setSharedPassword("");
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

  async function download(csvTemplate = false) {
    setError("");
    try {
      const params = new URLSearchParams({
        operation,
        studio: "true",
        ...(category ? { category } : {}),
        ...(templateFields.length ? { fields: templateFields.join(",") } : {}),
        ...(templateReset ? { includeReset: "true" } : {}),
        ...(templateOverrides ? { includeOverrides: "true" } : {}),
      });
      if (csvTemplate) params.set("format", "csv");
      if (!csvTemplate && selection && operation === "reset")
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
          "iam-" +
            operation +
            (csvTemplate ? "-template.csv" : "-template.xlsx"),
        );
    } catch (error) {
      setError(userError(error));
    }
  }

  async function handleSaveDraft(duplicate = false) {
    const id = duplicate ? createDraftId() : activeDraftId;
    setBusy(true);
    setError("");
    try {
      const saved = await iamRequest<BulkFormDraft>(
        client,
        bulkRoot + "/drafts/" + id,
        {
          method: "POST",
          body: {
            name: duplicate ? draftName.slice(0, 73) + " (copy)" : draftName,
            operation,
            revision: duplicate ? undefined : draftRevision,
            data: {
              category,
              grants,
              revokeAllDirect,
              combined,
              combinedLifecycle: combinedLifecycle || undefined,
              formRevision: formSettings?.revision,
              profileId,
              removeProfileId,
              scope,
              scopeCategories,
              startsAt,
              expiresAt,
              gridMode,
              columnMode,
              selection,
              additionalUnits,
              reportingReference,
              wardIds,
              wardKind,
              wardExpiry,
              reasonCode,
              sourceName: file?.name ?? initialDraft?.data.sourceName,
              mapping: currentMapping(),
              excludedRows,
              gridFields,
              commonYear,
              commonUnit,
              commonProfile,
              onboardingProfile,
              onboardingScope,
              generate,
              grid: grid.map((row) =>
                row.map((cell, index) =>
                  bulkInputColumns[operation][index] === "Temporary Password"
                    ? ""
                    : cell,
                ),
              ),
            },
          },
        },
      );
      setActiveDraftId(saved.id);
      setDraftName(saved.name);
      setDraftRevision(saved.revision);
      setDraftSavedAt(saved.updatedAt);
      setDraftNotice(
        "Draft saved. You can reload or resume this draft anytime.",
      );
      void client.invalidateQueries({ queryKey: [...bulkKey, "drafts"] });
      window.history.replaceState(
        null,
        "",
        window.location.pathname + "?draft=" + encodeURIComponent(saved.id),
      );
    } catch (error) {
      setError(userError(error));
    } finally {
      setBusy(false);
    }
  }

  async function handleDeleteDraft() {
    if (!draftRevision) return;
    setBusy(true);
    setError("");
    try {
      await iamRequest(
        client,
        bulkRoot + "/drafts/" + activeDraftId + "?revision=" + draftRevision,
        { method: "DELETE" },
      );
      void client.invalidateQueries({ queryKey: [...bulkKey, "drafts"] });
      onClose();
    } catch (error) {
      setError(userError(error));
    } finally {
      setBusy(false);
    }
  }

  useEffect(() => {
    setTransformPreviewed(false);
    setTransformSample([]);
  }, [file, workbookSheetId, mappedColumns, transforms, headerRow, delimiter]);

  async function previewTransforms() {
    if (!file || !workbookSheet || busy) return;
    setBusy(true);
    setError("");
    try {
      const response = await iamRequest<{ sample: typeof transformSample }>(
        client,
        bulkRoot + "/prepare-grid-import",
        {
          method: "POST",
          body: {
            operation,
            category: category || undefined,
            ...importFormat,
            previewTransforms: true,
            workbook: await encodeWorkbook(file, true),
            columnMapping: {
              sheetId: workbookSheet.id,
              header: hasHeaders,
              headerRow,
              columns: mappedColumns,
              transforms,
            },
          },
        },
      );
      setTransformSample(response.sample);
      setTransformPreviewed(true);
    } catch (error) {
      setError(userError(error));
    } finally {
      setBusy(false);
    }
  }

  function diagnoseFetchedRows(rows: string[][]): string[] {
    if (!rows.length) {
      return ["No data rows were found below the template header."];
    }
    const issues: string[] = [];
    const seenRefs = new Set<string>();
    const seenUsers = new Set<string>();
    const limit = Math.min(rows.length, 200);
    for (let i = 0; i < limit; i++) {
      const row = rows[i] ?? [];
      const rowNum = i + 1;
      const cell = (index: number) => (row[index] ?? "").trim();
      if (operation === "create") {
        if (!cell(0)) issues.push(`Row ${rowNum}: Missing Full Name.`);
        const ref = cell(1);
        if (!ref) issues.push(`Row ${rowNum}: Missing Row Reference.`);
        else if (seenRefs.has(ref.toLowerCase())) {
          issues.push(`Row ${rowNum}: Duplicate Row Reference "${ref}".`);
        } else seenRefs.add(ref.toLowerCase());
        const username = cell(2);
        if (!username) issues.push(`Row ${rowNum}: Missing Username.`);
        else if (seenUsers.has(username.toLowerCase())) {
          issues.push(`Row ${rowNum}: Duplicate Username "${username}".`);
        } else seenUsers.add(username.toLowerCase());
        if (!cell(3) && !generate && !sharedPassword) {
          issues.push(
            `Row ${rowNum}: Missing Temporary Password (or enable auto-generate).`,
          );
        }
        if (rule?.organizationType && !cell(4) && !commonUnit) {
          issues.push(
            `Row ${rowNum}: Missing Affiliation Code (and no Common affiliation selected).`,
          );
        }
        if (rule?.includeYear && !cell(5) && !commonYear) {
          issues.push(
            `Row ${rowNum}: Missing Enrollment / Joining Year (and no Common year selected).`,
          );
        }
      } else {
        const ref = cell(0);
        if (!ref) {
          issues.push(
            `Row ${rowNum}: Missing ${bulkInputColumns[operation][0] ?? "target identifier"}.`,
          );
        }
      }
      if (issues.length >= 25) break;
    }
    return issues;
  }

  async function inspectUploadedFile(nextFile: File) {
    setUploadInspecting(true);
    setUploadInspection(undefined);
    setError("");
    try {
      const prepared = await iamRequest<{
        rows: string[][];
        credentialsRemoved: boolean;
        fields: string[];
      }>(client, bulkRoot + "/prepare-grid-import", {
        method: "POST",
        body: {
          operation,
          category: category || undefined,
          ...importFormat,
          workbook: await encodeWorkbook(nextFile, false),
        },
      });
      setGrid(prepared.rows);
      setGridFields(prepared.fields);
      setExcludedRows([]);
      setUploadInspection({
        rows: prepared.rows.length,
        issues: diagnoseFetchedRows(prepared.rows),
      });
    } catch (err) {
      setUploadInspection({
        rows: 0,
        issues: [],
        error: userError(err),
      });
    } finally {
      setUploadInspecting(false);
    }
  }

  async function prepareGrid() {
    if (!file || busy) return;
    setBusy(true);
    setError("");
    try {
      const prepared = await iamRequest<{
        rows: string[][];
        credentialsRemoved: boolean;
        fields: string[];
      }>(client, bulkRoot + "/prepare-grid-import", {
        method: "POST",
        body: {
          operation,
          category: category || undefined,
          ...importFormat,
          workbook: await encodeWorkbook(file, columnMode),
          columnMapping: columnMode
            ? {
                sheetId: workbookSheetId,
                header: hasHeaders,
                headerRow,
                columns: mappedColumns,
                transforms,
                attributeColumns: attributeMappings,
                profileColumns: profileMappings,
                operationColumns: overrideMappings,
                ...(resetMapping ? { resetColumn: resetMapping } : {}),
                ...(operation === "create" &&
                category === "parent" &&
                wardMapping.some(Boolean)
                  ? { wardColumns: wardMapping }
                  : {}),
              }
            : undefined,
        },
      });
      setGrid(prepared.rows);
      setGridFields(prepared.fields);
      setExcludedRows([]);
      setFileGridPreview(true);
      setDraftNotice(
        prepared.credentialsRemoved
          ? "Loaded rows into grid. Supply temporary passwords or enable auto-generate."
          : `Loaded ${prepared.rows.length} rows from ${file.name}.`,
      );
    } catch (error) {
      setError(userError(error));
    } finally {
      setBusy(false);
    }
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
      if (gridMode || fileGridPreview ? !grid.length : !file) {
        setError(
          "Upload an Excel workbook or add rows to the editable grid before reviewing.",
        );
        return;
      }
    }
    setBusy(true);
    setError("");
    try {
      const usingGrid = gridMode || fileGridPreview;
      const body = {
        operation,
        sharedTemporaryPassword: credentialOperation(operation)
          ? sharedPassword || undefined
          : undefined,
        additionalUnitCodes:
          operation === "create" && additionalUnits.trim()
            ? additionalUnits
                .split("|")
                .map((code) => code.trim())
                .filter(Boolean)
            : undefined,
        reportingReference:
          operation === "create" &&
          category !== "student" &&
          category !== "parent"
            ? reportingReference.trim() || undefined
            : undefined,
        gridFields: usingGrid ? gridFields : undefined,
        grants: operation === "grant" && grants.length ? grants : undefined,
        revokeAllDirect:
          operation === "revoke" && revokeAllDirect && !needsFile,
        studioReview: true,
        excludedGridRows:
          usingGrid && grid.length && excludedRows.length
            ? excludedRows.map((index) => index + 1)
            : undefined,
        combinedLifecycle: combined
          ? combinedLifecycle || undefined
          : undefined,
        formRevision:
          operation === "create" ? formSettings?.revision : undefined,
        reasonCode: lifecycle || combinedLifecycle ? reasonCode : undefined,
        ...(operation === "create"
          ? {
              organizationCode: commonUnit || undefined,
              originalYear: commonYear ? Number(commonYear) : undefined,
              commonProfile,
            }
          : {}),
        wards:
          (operation === "create" || operation === "update") &&
          category === "parent"
            ? wardIds
                .split(/[|\n]/u)
                .map((reference) => reference.trim())
                .filter(Boolean)
                .map((reference) => ({
                  reference,
                  kind: wardKind,
                  expiresAt: wardExpiry
                    ? new Date(wardExpiry).toISOString()
                    : undefined,
                }))
            : undefined,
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
        startsAt:
          startsAt && !(operation === "grant" && grants.length)
            ? new Date(startsAt).toISOString()
            : undefined,
        expiresAt:
          expiresAt && !(operation === "grant" && grants.length)
            ? new Date(expiresAt).toISOString()
            : undefined,
        filename: file?.name,
        ...importFormat,
        workbook:
          !usingGrid && file
            ? await encodeWorkbook(file, columnMode)
            : undefined,
        columnMapping:
          !usingGrid && columnMode
            ? {
                sheetId: workbookSheetId,
                ...(operation === "create" &&
                category === "parent" &&
                existingPersonMapping
                  ? { existingPersonColumn: existingPersonMapping }
                  : {}),

                header: hasHeaders,
                headerRow,
                columns: mappedColumns,
                transforms,
                ...(operation === "create" &&
                category === "parent" &&
                wardMapping.some(Boolean)
                  ? { wardColumns: wardMapping }
                  : {}),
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
        grid: usingGrid && grid.length ? grid : undefined,
        generateCredentials: generate,
      };
      const batch = await iamRequest<BulkBatch>(client, bulkRoot + "/preview", {
        method: "POST",
        body,
      });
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
    <div className="iam-page bulk-page bulk-studio-page">
      <div className="bulk-studio-topbar">
        <Button
          type="button"
          onClick={() => {
            if (!busy) onClose();
          }}
        >
          <ArrowLeft size={15} strokeWidth={1.75} aria-hidden="true" />
          <span>Back to Bulk Management</span>
        </Button>
        <div className="bulk-studio-actions">
          <Button
            type="button"
            disabled={busy}
            onClick={() => void handleSaveDraft()}
          >
            Save Draft
          </Button>
          {draftSavedAt && (
            <Button
              type="button"
              disabled={busy}
              onClick={() => void handleSaveDraft(true)}
            >
              Duplicate
            </Button>
          )}
          {draftSavedAt && (
            <Button
              type="button"
              disabled={busy}
              onClick={() => void handleDeleteDraft()}
            >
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
                (gridMode || fileGridPreview ? !grid.length : !file))
            }
          >
            {busy ? "Validating…" : "Review Records"}
          </Button>
        </div>
      </div>

      <header className="bulk-studio-header">
        <div className="bulk-studio-header-main">
          <span className={`bulk-op-icon bulk-op-icon-${meta.risk}`}>
            <OpIcon size={18} strokeWidth={1.75} aria-hidden="true" />
          </span>
          <div className="bulk-studio-header-text">
            <div className="bulk-studio-title-row">
              <h1>
                {combined
                  ? "Advanced Combined Operations"
                  : bulkLabels[operation]}
              </h1>
              <span className={`bulk-risk-pill bulk-risk-${meta.risk}`}>
                {meta.riskLabel}
              </span>
              {draftSavedAt && (
                <span className="bulk-studio-saved">
                  Saved {dateLabel(draftSavedAt)}
                </span>
              )}
            </div>
            <p className="bulk-studio-subtitle">
              {combined
                ? "Apply identity, affiliation, access, and lifecycle updates together per record."
                : meta.summary}
            </p>
          </div>
        </div>
      </header>

      {initialDraft?.data.formRevision &&
        formSettings &&
        initialDraft.data.formRevision !== formSettings.revision && (
          <Feedback tone="info">
            The onboarding form has changed since this draft was saved. Review
            current fields before submitting.
          </Feedback>
        )}
      {draftNotice && <Feedback tone="info">{draftNotice}</Feedback>}

      {editingDraftRecords && (
        <DraftRecordEditor
          id={activeDraftId}
          operation={operation}
          close={() => setEditingDraftRecords(false)}
          sync={async () => {
            const [draft] = await iamRequest<BulkFormDraft[]>(
              client,
              bulkRoot + "/drafts/" + activeDraftId,
            );
            if (!draft) throw new Error("The draft is no longer available.");
            setGrid(draft.data.grid);
            setGridFields(draft.data.gridFields ?? []);
            setExcludedRows(draft.data.excludedRows ?? []);
            setDraftRevision(draft.revision);
            setDraftSavedAt(draft.updatedAt);
          }}
        />
      )}
      <div className="bulk-studio-workspace">
        <aside className="bulk-studio-rail" aria-label="Operation overview">
          <div className="bulk-studio-summary" aria-live="polite">
            <span className="bulk-studio-summary-title">Scope summary</span>
            <div className="bulk-studio-summary-pills">
              <span className="bulk-summary-pill">
                {combined ? "Combined" : bulkLabels[operation]}
              </span>
              {category && (
                <span className="bulk-summary-pill">
                  {categoryLabels[category]}
                </span>
              )}
              {gridMode && grid.length > 0 && (
                <span className="bulk-summary-pill">
                  {grid.length} grid {grid.length === 1 ? "row" : "rows"}
                </span>
              )}
              {!gridMode && file && (
                <span className="bulk-summary-pill">{file.name}</span>
              )}
              {selection && (
                <span className="bulk-summary-pill">
                  {selection.mode === "selected"
                    ? `${selection.ids.length} selected`
                    : "Filtered directory"}
                </span>
              )}
              {affiliation && (
                <span className="bulk-summary-pill">{affiliation.name}</span>
              )}
              {(onboardingProfile || profileId) && (
                <span className="bulk-summary-pill">Access attached</span>
              )}
            </div>
          </div>
          <label className="field">
            Draft name
            <input
              value={draftName}
              maxLength={80}
              onChange={(event) => setDraftName(event.target.value)}
            />
          </label>
          {draftRevision && gridMode && grid.length > 0 && (
            <Button type="button" onClick={() => setEditingDraftRecords(true)}>
              Edit saved record pages
            </Button>
          )}
          <details className="bulk-studio-navigation" open>
            <summary>Workflow steps</summary>
            <WorkflowSteps
              steps={studioWorkflow[operation].map((label, index) => ({
                label,
                state: index === 0 ? "current" : "pending",
                jump:
                  index < 2
                    ? () =>
                        document
                          .getElementById(
                            index === 0
                              ? "bulk-operation-settings"
                              : "bulk-input-source",
                          )
                          ?.focus()
                    : undefined,
              }))}
            />
          </details>
        </aside>
        <form
          id="bulk-snow-form"
          className="bulk-form bulk-section-stack"
          onSubmit={review}
        >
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

          <OperationNoticeBanner operation={operation} />

          <section className="bulk-card" aria-label="Saved presets">
            <div className="iam-details-grid">
              <label className="field">
                Preset
                <select
                  value={presetId}
                  onChange={(event) =>
                    event.target.value
                      ? loadPreset(event.target.value)
                      : setPresetId("")
                  }
                >
                  <option value="">Choose a saved preset…</option>
                  {presets.data
                    ?.filter((item) =>
                      choices.includes(item.settings.operation),
                    )
                    .map((item) => (
                      <option key={item.id} value={item.id}>
                        {item.name}
                      </option>
                    ))}
                </select>
              </label>
              <label className="field">
                Save current settings as preset
                <div className="bulk-actions">
                  <input
                    placeholder="Preset name"
                    value={presetName}
                    onChange={(event) => setPresetName(event.target.value)}
                    maxLength={80}
                  />
                  <Button
                    type="button"
                    disabled={
                      busy ||
                      !presetName.trim() ||
                      (operation === "create" && !category)
                    }
                    onClick={() => void savePreset()}
                  >
                    Save preset
                  </Button>
                  {presetId && (
                    <Button
                      type="button"
                      disabled={busy}
                      onClick={() => void deletePreset()}
                    >
                      Delete
                    </Button>
                  )}
                </div>
              </label>
            </div>
          </section>

          {operation !== "create" && (
            <section className="bulk-card">
              <header className="bulk-card-head">
                <div className="bulk-card-head-left">
                  <span className="bulk-step-badge">Target</span>
                  <h2>Target Scope</h2>
                </div>
                <span className="bulk-card-tag">Directory or spreadsheet</span>
              </header>
              {selection && (
                <div className="bulk-target-banner">
                  <span>
                    {selection.mode === "selected"
                      ? `${selection.ids.length} selected directory accounts`
                      : "All accounts matching current directory filters"}
                  </span>
                  <Button type="button" onClick={() => setSelection(undefined)}>
                    Clear selection
                  </Button>
                </div>
              )}
              <DirectoryTargetSelection
                operation={operation}
                category={category}
                selection={selection}
                setSelection={(next) => {
                  setSelection(next);
                  if (next) {
                    setWorkbookMode(false);
                    setGridMode(false);
                    setColumnMode(false);
                    setGridFields([]);
                    setGrid([]);
                    setExcludedRows([]);
                    setFile(undefined);
                  }
                }}
              />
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
                      ? "Also upload a workbook or grid for per-user changes"
                      : "Also upload a workbook for per-user assignment details"}
                  </span>
                </label>
              )}
            </section>
          )}

          {combined && (
            <section className="bulk-card">
              <header className="bulk-card-head">
                <div className="bulk-card-head-left">
                  <span className="bulk-step-badge">+</span>
                  <h2>Combined Transaction Scope</h2>
                </div>
                <span className="bulk-card-tag">Per-record atomic flow</span>
              </header>
              <div className="bulk-combined-pillars">
                <div className="bulk-combined-pillar">
                  <strong>1. Identity &amp; Affiliations</strong>
                  <span>Validate attributes and units</span>
                </div>
                <div className="bulk-combined-pillar">
                  <strong>2. Access &amp; Credentials</strong>
                  <span>Apply grants, revokes, or resets</span>
                </div>
                <div className="bulk-combined-pillar">
                  <strong>3. Lifecycle State</strong>
                  <span>Commit state transition &amp; audit</span>
                </div>
              </div>
              <div className="iam-details-grid">
                <label className="field">
                  Lifecycle action
                  <select
                    value={combinedLifecycle}
                    onChange={(event) =>
                      setCombinedLifecycle(event.target.value)
                    }
                  >
                    <option value="">Keep current state</option>
                    <option value="suspend">Suspend users</option>
                    <option value="reactivate">Reactivate users</option>
                    <option value="deactivate">Deactivate users</option>
                  </select>
                </label>
                {combinedLifecycle && (
                  <label className="field">
                    Lifecycle reason
                    <select
                      value={reasonCode}
                      onChange={(event) => setReasonCode(event.target.value)}
                    >
                      <option value="operator_request">Operator request</option>
                      <option value="institutional_change">
                        Institutional change
                      </option>
                      <option value="access_review">Access review</option>
                    </select>
                  </label>
                )}
              </div>
            </section>
          )}

          {operation === "create" && (
            <CreateUsersFormSection
              category={category}
              allowedCategories={targetCategories?.[operation]}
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
              units={affiliations.data?.units ?? []}
              commonYear={commonYear}
              setCommonYear={setCommonYear}
              generate={generate}
              setGenerate={setGenerate}
              sharedPassword={sharedPassword}
              setSharedPassword={setSharedPassword}
            />
          )}

          {formSettings?.canConfigure && operation === "create" && (
            <OnboardingFormConfiguration
              key={category + formSettings.revision}
              config={formSettings}
              save={saveFormSettings}
            />
          )}

          {(operation === "create" || operation === "update") &&
            category === "parent" && (
              <section className="bulk-card">
                <header className="bulk-card-head">
                  <div className="bulk-card-head-left">
                    <span className="bulk-step-badge">+</span>
                    <h2>Authorized Wards</h2>
                  </div>
                  <span className="bulk-card-tag">Student links</span>
                </header>
                <label className="field">
                  Existing student University IDs
                  <textarea
                    placeholder="One student University ID per line"
                    value={wardIds}
                    onChange={(event) => setWardIds(event.target.value)}
                    required={operation === "create" && gridMode}
                    aria-describedby="bulk-ward-guidance"
                  />
                </label>
                <WardSelection
                  choose={(id) => {
                    const selected = wardIds
                      .split(/[|\n]/u)
                      .map((value) => value.trim())
                      .filter(Boolean);
                    if (selected.includes(id)) {
                      setDraftNotice("This student is already selected.");
                      return;
                    }
                    if (selected.length >= 20) {
                      setError("Select up to 20 wards per parent.");
                      return;
                    }
                    setWardIds([...selected, id].join("\n"));
                    setDraftNotice(
                      "Student added. Confirm the relationship type before reviewing.",
                    );
                  }}
                />
                <small id="bulk-ward-guidance">
                  Applies to every parent in this batch unless overridden per
                  row.
                </small>
                <div className="iam-details-grid">
                  <label className="field">
                    Relationship
                    <select
                      value={wardKind}
                      onChange={(event) =>
                        setWardKind(
                          event.target.value === "guardian"
                            ? "guardian"
                            : "parent",
                        )
                      }
                    >
                      <option value="parent">Parent</option>
                      <option value="guardian">Guardian</option>
                    </select>
                  </label>
                  <label className="field">
                    Relationship expiration (optional)
                    <input
                      type="datetime-local"
                      value={wardExpiry}
                      onChange={(event) => setWardExpiry(event.target.value)}
                    />
                  </label>
                </div>
              </section>
            )}

          {operation === "update" && (
            <UpdateUsersFormSection
              category={category}
              allowedCategories={targetCategories?.[operation]}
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
            <>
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
              <section className="bulk-card">
                <header className="bulk-card-head">
                  <div className="bulk-card-head-left">
                    <span className="bulk-step-badge">2</span>
                    <h2>Queued Assignments (Optional)</h2>
                  </div>
                  <span className="bulk-card-tag">Multi-profile grants</span>
                </header>
                <div className="bulk-actions">
                  <Button
                    type="button"
                    disabled={!profileId || grants.length === 20}
                    onClick={() => {
                      const grant = {
                        profileId,
                        scope: scopedValue,
                        startsAt: startsAt
                          ? new Date(startsAt).toISOString()
                          : undefined,
                        expiresAt: expiresAt
                          ? new Date(expiresAt).toISOString()
                          : undefined,
                      };
                      if (
                        grants.some(
                          (item) =>
                            JSON.stringify(item) === JSON.stringify(grant),
                        )
                      ) {
                        setDraftNotice("This assignment is already queued.");
                        return;
                      }
                      setGrants([...grants, grant]);
                    }}
                  >
                    Queue profile and scope
                  </Button>
                </div>
                {grants.length > 0 && (
                  <div className="bulk-queued-list">
                    {grants.map((grant, index) => (
                      <div
                        className="bulk-queued-item"
                        key={JSON.stringify(grant)}
                      >
                        <span>
                          {profiles.data?.profiles.find(
                            ({ id }) => id === grant.profileId,
                          )?.name ?? grant.profileId}{" "}
                          · {grant.scope}
                          {grant.expiresAt
                            ? " · Ends " + dateLabel(grant.expiresAt)
                            : ""}
                        </span>
                        <Button
                          type="button"
                          onClick={() =>
                            setGrants(
                              grants.filter(
                                (_, position) => position !== index,
                              ),
                            )
                          }
                          aria-label={"Remove queued assignment " + (index + 1)}
                        >
                          Remove
                        </Button>
                      </div>
                    ))}
                  </div>
                )}
              </section>
            </>
          )}

          {operation === "revoke" && (
            <>
              <RemoveAccessFormSection
                profileId={profileId}
                setProfileId={setProfileId}
                profiles={profiles.data?.profiles ?? []}
                needsFile={needsFile || revokeAllDirect}
              />
              {selection && !needsFile && (
                <label className="bulk-checkbox">
                  <input
                    type="checkbox"
                    checked={revokeAllDirect}
                    onChange={(event) =>
                      setRevokeAllDirect(event.target.checked)
                    }
                  />
                  <span>
                    Review all eligible direct assignments for the selected
                    accounts
                  </span>
                </label>
              )}
              <AssignmentSelection
                profileId={profileId}
                category={category}
                select={(row) => {
                  if (
                    grid.length >= 10000 ||
                    grid.some((existing) => existing[1] === row[1])
                  )
                    return;
                  setGrid((records) => [...records, row]);
                  setColumnMode(false);
                  setGridMode(true);
                  if (selection) setWorkbookMode(true);
                  setDraftNotice(
                    "Assignment queued in the data grid. Review before execution.",
                  );
                }}
              />
            </>
          )}

          {operation === "reset" && (
            <ResetPasswordsFormSection
              generate={generate}
              setGenerate={setGenerate}
              sharedPassword={sharedPassword}
              setSharedPassword={setSharedPassword}
            />
          )}

          {(operation === "suspend" ||
            operation === "reactivate" ||
            operation === "deactivate") && (
            <LifecycleActionFormSection
              operation={operation}
              reasonCode={reasonCode}
              setReasonCode={setReasonCode}
            />
          )}

          {needsFile &&
            category &&
            (operation === "create" || operation === "update") && (
              <details className="bulk-collapsible">
                <summary>
                  Optional identity columns in Excel template (
                  {templateFields.length}/12)
                </summary>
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
                        <span>{label}</span>
                      </label>
                    ))}
                </div>
              </details>
            )}

          {needsFile && (
            <section className="bulk-card">
              <header className="bulk-card-head">
                <div className="bulk-card-head-left">
                  <span className="bulk-step-badge">Input</span>
                  <h2>Template &amp; Data Input</h2>
                </div>
                <div className="bulk-actions">
                  <Button
                    type="button"
                    disabled={busy || (operation === "create" && !category)}
                    onClick={() => void download()}
                  >
                    <Download size={14} strokeWidth={1.65} aria-hidden="true" />
                    <span>Download Template</span>
                  </Button>
                  <Button
                    type="button"
                    disabled={busy || (operation === "create" && !category)}
                    onClick={() => void download(true)}
                  >
                    CSV headings
                  </Button>
                </div>
              </header>
              <label className="field">
                Input source
                <select
                  id="bulk-input-source"
                  value={gridMode ? "grid" : columnMode ? "mapped" : "workbook"}
                  onChange={(event) => {
                    setGridMode(event.target.value === "grid");
                    setColumnMode(event.target.value === "mapped");
                    setFileGridPreview(false);
                    setUploadInspection(undefined);
                    setGrid([]);
                    setGridFields([]);
                    setExcludedRows([]);
                    setFile(undefined);
                    setWorkbookSheets([]);
                    setWorkbookSheetId(undefined);
                  }}
                >
                  <option value="workbook">Versioned Excel template</option>
                  <option value="mapped">
                    Excel or CSV with mapped columns
                  </option>
                  <option value="grid">Editable grid</option>
                  {operation === "create" &&
                    bulkIdentitySources
                      .filter(({ available }) => !available)
                      .map(({ id, label }) => (
                        <option key={id} value={id} disabled>
                          {label} (adapter unavailable)
                        </option>
                      ))}
                </select>
              </label>
              {gridMode || fileGridPreview ? (
                <>
                  {fileGridPreview && (
                    <div className="bulk-target-banner">
                      <span>
                        {file ? (
                          <>
                            Viewing {grid.length} fetched{" "}
                            {grid.length === 1 ? "row" : "rows"} from{" "}
                            <strong>{file.name}</strong>
                          </>
                        ) : (
                          <>
                            Restored {grid.length} saved{" "}
                            {grid.length === 1 ? "row" : "rows"}
                            {initialDraft?.data.sourceName ? (
                              <>
                                {" "}
                                from{" "}
                                <strong>{initialDraft.data.sourceName}</strong>
                              </>
                            ) : null}
                          </>
                        )}
                      </span>
                      <Button
                        type="button"
                        onClick={() => setFileGridPreview(false)}
                      >
                        {file ? "Back to Excel file" : "Upload new Excel file"}
                      </Button>
                    </div>
                  )}
                  <BulkInputGrid
                    key={operation + category + gridFields.join("|")}
                    operation={operation}
                    rows={grid}
                    change={setGrid}
                    extraHeadings={gridFields}
                    excludedRows={excludedRows}
                    setExcludedRows={setExcludedRows}
                    toolbarExtra={
                      category &&
                      (operation === "create" || operation === "update") ? (
                        <div className="bulk-grid-field-row">
                          <select
                            aria-label="Optional grid field"
                            value={newGridField}
                            onChange={(event) =>
                              setNewGridField(event.target.value)
                            }
                          >
                            <option value="">Add optional column…</option>
                            {mappableProfileFields
                              .filter(
                                ([key]) =>
                                  !gridFields.includes("Identity: " + key),
                              )
                              .map(([key, [label]]) => (
                                <option key={key} value={"Identity: " + key}>
                                  {label}
                                </option>
                              ))}
                            {mappableAttributes
                              .filter(
                                ({ key }) =>
                                  !gridFields.includes("Attribute: " + key),
                              )
                              .map(({ key, label }) => (
                                <option key={key} value={"Attribute: " + key}>
                                  {label}
                                </option>
                              ))}
                          </select>
                          <Button
                            type="button"
                            disabled={!newGridField || gridFields.length >= 20}
                            onClick={() => {
                              setGridFields([...gridFields, newGridField]);
                              setGrid(grid.map((record) => [...record, ""]));
                              setNewGridField("");
                            }}
                          >
                            Add column
                          </Button>
                        </div>
                      ) : undefined
                    }
                    columnDataTypes={Object.fromEntries(
                      mappableAttributes.map((field) => [
                        "Attribute: " + field.key,
                        {
                          kind:
                            field.type === "number" ||
                            field.type === "date" ||
                            field.type === "boolean"
                              ? field.type
                              : "choice",
                          options:
                            field.type === "boolean"
                              ? ["true", "false"]
                              : field.options,
                        },
                      ]),
                    )}
                  />
                </>
              ) : (
                <>
                  <FileInput
                    key={operation + category}
                    file={file}
                    allowCsv={columnMode}
                    onChange={(next) => {
                      setFile(next);
                      setFileGridPreview(false);
                      setUploadInspection(undefined);
                      setWorkbookSheets([]);
                      setWorkbookSheetId(undefined);
                      if (next && !columnMode) {
                        void inspectUploadedFile(next);
                      }
                    }}
                  />
                  {file &&
                    !columnMode &&
                    (uploadInspecting || uploadInspection) && (
                      <div className="bulk-upload-inspection">
                        {uploadInspecting ? (
                          <span className="bulk-muted">
                            Reading rows and checking formatting…
                          </span>
                        ) : uploadInspection?.error ? (
                          <Feedback tone="error">
                            {uploadInspection.error}
                          </Feedback>
                        ) : (
                          uploadInspection &&
                          (() => {
                            const liveIssues = diagnoseFetchedRows(grid);
                            const liveRows = grid.length;
                            return (
                              <>
                                <div className="bulk-upload-inspection-head">
                                  <div className="bulk-upload-inspection-summary">
                                    <strong>
                                      {liveRows}{" "}
                                      {liveRows === 1 ? "row" : "rows"} fetched
                                    </strong>
                                    <span
                                      className={
                                        liveIssues.length
                                          ? "bulk-file-status-warn"
                                          : "bulk-file-status-ok"
                                      }
                                    >
                                      {liveIssues.length
                                        ? `${liveIssues.length} ${liveIssues.length === 1 ? "issue" : "issues"} found`
                                        : "Ready"}
                                    </span>
                                  </div>
                                  <div className="bulk-actions">
                                    <Button
                                      type="button"
                                      disabled={uploadInspecting || !file}
                                      onClick={() =>
                                        file && void inspectUploadedFile(file)
                                      }
                                    >
                                      <RotateCcw
                                        size={14}
                                        strokeWidth={1.75}
                                        aria-hidden="true"
                                      />
                                      <span>Refresh</span>
                                    </Button>
                                    <Button
                                      type="button"
                                      disabled={liveRows === 0}
                                      onClick={() => setFileGridPreview(true)}
                                    >
                                      View / edit fetched rows ({liveRows})
                                    </Button>
                                  </div>
                                </div>
                                {liveIssues.length > 0 && (
                                  <ul className="bulk-issue-list">
                                    {liveIssues.slice(0, 8).map((issue) => (
                                      <li key={issue}>{issue}</li>
                                    ))}
                                    {liveIssues.length > 8 && (
                                      <li>and {liveIssues.length - 8} more…</li>
                                    )}
                                  </ul>
                                )}
                              </>
                            );
                          })()
                        )}
                      </div>
                    )}
                </>
              )}
              {!gridMode &&
                !fileGridPreview &&
                file &&
                columnMode &&
                workbookSheet && (
                  <div className="bulk-actions">
                    <Button
                      type="button"
                      disabled={busy}
                      onClick={() => void prepareGrid()}
                    >
                      Open these records in the data grid
                    </Button>
                  </div>
                )}
              {columnMode && (
                <div className="bulk-form">
                  <div className="iam-details-grid">
                    <label className="field">
                      Header row (0 for no headings)
                      <input
                        type="number"
                        min={0}
                        max={50}
                        value={headerRow}
                        onChange={(event) => {
                          setHeaderRow(Number(event.target.value));
                          setWorkbookSheets([]);
                          setWorkbookSheetId(undefined);
                        }}
                      />
                    </label>
                    {csv && (
                      <label className="field">
                        CSV delimiter
                        <select
                          value={delimiter}
                          onChange={(event) => {
                            setDelimiter(event.target.value);
                            setWorkbookSheets([]);
                            setWorkbookSheetId(undefined);
                          }}
                        >
                          <option value="">Detect from first row</option>
                          <option value=",">Comma</option>
                          <option value=";">Semicolon</option>
                          <option value={"\t"}>Tab</option>
                        </select>
                      </label>
                    )}
                  </div>
                  <div className="bulk-actions">
                    <Button
                      type="button"
                      disabled={busy || !file}
                      onClick={() => void inspect()}
                    >
                      Inspect source columns
                    </Button>
                  </div>
                  <details className="bulk-collapsible">
                    <summary>Mapping templates</summary>
                    <div className="bulk-form">
                      <div className="iam-details-grid">
                        <label className="field">
                          Saved mapping
                          <select
                            value={mappingTemplateId}
                            onChange={(event) => {
                              const selected = mappingQuery.data?.find(
                                ({ id }) => id === event.target.value,
                              );
                              setMappingTemplateId(selected?.id ?? "");
                              setMappingName(selected?.name ?? "");
                            }}
                          >
                            <option value="">New mapping</option>
                            {(mappingQuery.data ?? []).map(({ id, name }) => (
                              <option value={id} key={id}>
                                {name}
                              </option>
                            ))}
                          </select>
                        </label>
                        <label className="field">
                          Mapping name
                          <input
                            value={mappingName}
                            maxLength={80}
                            onChange={(event) =>
                              setMappingName(event.target.value)
                            }
                          />
                        </label>
                      </div>
                      <div className="bulk-actions">
                        <Button
                          type="button"
                          disabled={!mappingTemplate || !workbookSheet}
                          onClick={() =>
                            restoreMappings(mappingTemplate?.mapping)
                          }
                        >
                          Apply saved column positions
                        </Button>
                        <Button
                          type="button"
                          disabled={
                            busy || !workbookSheet || !mappingName.trim()
                          }
                          onClick={() => void saveMappingTemplate(false)}
                        >
                          Save mapping
                        </Button>
                        {mappingTemplate && (
                          <Button
                            type="button"
                            disabled={
                              busy || !workbookSheet || !mappingName.trim()
                            }
                            onClick={() => void saveMappingTemplate(true)}
                          >
                            Save as new mapping
                          </Button>
                        )}
                        {mappingTemplate && (
                          <Button
                            type="button"
                            disabled={busy}
                            onClick={() => void deleteMappingTemplate()}
                          >
                            Delete mapping
                          </Button>
                        )}
                      </div>
                    </div>
                  </details>
                  {workbookSheet && (
                    <>
                      {initialDraft?.data.mapping?.columns && (
                        <div className="bulk-actions">
                          <Button
                            type="button"
                            onClick={() => restoreMappings()}
                          >
                            Restore saved column positions
                          </Button>
                        </div>
                      )}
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
                      {(operation === "create" || operation === "update") &&
                        category === "parent" && (
                          <div className="iam-details-grid">
                            {operation === "create" && (
                              <label className="field">
                                Same Person University ID
                                <select
                                  value={existingPersonMapping}
                                  onChange={(event) =>
                                    setExistingPersonMapping(
                                      Number(event.target.value),
                                    )
                                  }
                                >
                                  <option value={0}>
                                    No existing account link
                                  </option>
                                  {workbookSheet!.columns.map(
                                    (heading, position) => (
                                      <option
                                        value={position + 1}
                                        key={position}
                                      >
                                        {heading}
                                      </option>
                                    ),
                                  )}
                                </select>
                              </label>
                            )}
                            {wardColumnLabels.map((label, index) => (
                              <label className="field" key={label}>
                                {label}
                                <select
                                  value={wardMapping[index]}
                                  onChange={(event) => {
                                    const source = Number(event.target.value);
                                    setWardMapping(
                                      wardMapping.map((column, position) =>
                                        position === index ? source : column,
                                      ),
                                    );
                                  }}
                                >
                                  <option value={0}>
                                    Use common configuration
                                  </option>
                                  {workbookSheet.columns.map(
                                    (heading, position) => (
                                      <option
                                        value={position + 1}
                                        key={position}
                                      >
                                        {heading}
                                      </option>
                                    ),
                                  )}
                                </select>
                              </label>
                            ))}
                          </div>
                        )}
                      <details className="bulk-collapsible">
                        <summary>Text transformations</summary>
                        <div className="bulk-form">
                          <div className="iam-details-grid">
                            <label className="field">
                              Destination field
                              <select
                                value={transformField}
                                onChange={(event) =>
                                  setTransformField(Number(event.target.value))
                                }
                              >
                                {bulkInputColumns[operation].map(
                                  (field, index) =>
                                    field === "Temporary Password" ? null : (
                                      <option value={index} key={field}>
                                        {field}
                                      </option>
                                    ),
                                )}
                              </select>
                            </label>
                            <label className="field">
                              Transform
                              <select
                                value={transforms[transformField] ?? "preserve"}
                                onChange={(event) => {
                                  const transform = event.target
                                    .value as BulkTextTransform;
                                  setTransforms(
                                    transforms.map((value, index) =>
                                      index === transformField
                                        ? transform
                                        : value,
                                    ),
                                  );
                                }}
                              >
                                {bulkTextTransforms.map((transform) => (
                                  <option key={transform} value={transform}>
                                    {transform}
                                  </option>
                                ))}
                              </select>
                            </label>
                            <label className="field">
                              Example input
                              <input
                                value={transformExample}
                                maxLength={100}
                                onChange={(event) =>
                                  setTransformExample(event.target.value)
                                }
                              />
                            </label>
                          </div>
                          {transformExample && (
                            <p className="iam-muted">
                              Preview:{" "}
                              <output aria-label="Transformed example">
                                {applyBulkTextTransform(
                                  transformExample,
                                  transforms[transformField] ?? "preserve",
                                )}
                              </output>
                            </p>
                          )}
                          <div className="bulk-actions">
                            <Button
                              type="button"
                              disabled={busy}
                              onClick={() => void previewTransforms()}
                            >
                              Preview source transformations
                            </Button>
                          </div>
                          {transformPreviewed &&
                            !transformSample.some(
                              ({ changes }) => changes.length,
                            ) && (
                              <p role="status">
                                No changes for the sampled records.
                              </p>
                            )}
                          {transformSample.some(
                            ({ changes }) => changes.length,
                          ) && (
                            <div className="iam-table-wrap">
                              <table className="iam-table">
                                <thead>
                                  <tr>
                                    <th scope="col">Row</th>
                                    <th scope="col">Field</th>
                                    <th scope="col">Before</th>
                                    <th scope="col">After</th>
                                  </tr>
                                </thead>
                                <tbody>
                                  {transformSample.flatMap(
                                    ({ number, changes }) =>
                                      changes.map(
                                        ({ field, before, after }) => (
                                          <tr key={number + field}>
                                            <th scope="row">{number}</th>
                                            <td>{field}</td>
                                            <td>{before}</td>
                                            <td>{after}</td>
                                          </tr>
                                        ),
                                      ),
                                  )}
                                </tbody>
                              </table>
                            </div>
                          )}
                        </div>
                      </details>

                      <div className="bulk-mapping-group">
                        <h3 className="bulk-mapping-group-title">
                          Core columns
                        </h3>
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
                        </div>
                      </div>

                      {(operation === "create" || operation === "update") &&
                        mappableProfileFields.length > 0 && (
                          <details className="bulk-collapsible">
                            <summary>
                              Identity fields ({mappableProfileFields.length})
                            </summary>
                            <div className="iam-details-grid">
                              {mappableProfileFields.map(([key, [label]]) => (
                                <label key={"profile:" + key} className="field">
                                  {label}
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
                                    {workbookSheet.columns.map(
                                      (column, position) => (
                                        <option
                                          key={position}
                                          value={position + 1}
                                        >
                                          {hasHeaders
                                            ? column
                                            : "Column " + (position + 1)}
                                        </option>
                                      ),
                                    )}
                                  </select>
                                </label>
                              ))}
                            </div>
                          </details>
                        )}

                      {(operation === "create" || operation === "update") &&
                        mappableAttributes.length > 0 && (
                          <details className="bulk-collapsible">
                            <summary>
                              Custom attributes ({mappableAttributes.length})
                            </summary>
                            <div className="iam-details-grid">
                              {mappableAttributes.map((definition) => (
                                <label
                                  key={"attr:" + definition.key}
                                  className="field"
                                >
                                  {definition.label}
                                  <select
                                    value={
                                      attributeMappings[definition.key] ?? 0
                                    }
                                    onChange={(event) =>
                                      setAttributeMappings((current) => ({
                                        ...current,
                                        [definition.key]: Number(
                                          event.target.value,
                                        ),
                                      }))
                                    }
                                  >
                                    <option value={0}>Leave blank</option>
                                    {workbookSheet.columns.map(
                                      (column, position) => (
                                        <option
                                          key={position}
                                          value={position + 1}
                                        >
                                          {hasHeaders
                                            ? column
                                            : "Column " + (position + 1)}
                                        </option>
                                      ),
                                    )}
                                  </select>
                                </label>
                              ))}
                            </div>
                          </details>
                        )}

                      {operation === "update" && (
                        <details className="bulk-collapsible">
                          <summary>Per-row overrides</summary>
                          <div className="iam-details-grid">
                            <label className="field">
                              Security: Temporary Password
                              <select
                                value={resetMapping}
                                onChange={(event) =>
                                  setResetMapping(Number(event.target.value))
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
                            {[
                              [
                                "affiliationCode",
                                "Organization: Add Unit Code",
                              ],
                              ["grantProfile", "Access: Add Profile ID"],
                              ["grantScope", "Access: Scope"],
                              ["removeProfile", "Access: Remove Profile ID"],
                              ["lifecycle", "Account: Lifecycle transition"],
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
                                      <option
                                        key={position}
                                        value={position + 1}
                                      >
                                        {hasHeaders
                                          ? column
                                          : "Column " + (position + 1)}
                                      </option>
                                    ),
                                  )}
                                </select>
                              </label>
                            ))}
                          </div>
                        </details>
                      )}
                    </>
                  )}
                </div>
              )}
            </section>
          )}

          {error && <Feedback>{error}</Feedback>}
          <div className="bulk-actions bulk-end">
            <Button
              type="button"
              onClick={() => void handleSaveDraft()}
              disabled={busy}
            >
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
                  (gridMode || fileGridPreview ? !grid.length : !file))
              }
            >
              {busy ? "Validating…" : "Review Records"}
            </Button>
          </div>
        </form>
      </div>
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

function IdentityImpact({
  batchPath,
  number,
  close,
}: {
  batchPath: string;
  number: number;
  close: () => void;
}) {
  const client = useQueryClient();
  const impact = useQuery({
    queryKey: [...bulkKey, batchPath, "identity-impact", number],
    queryFn: ({ signal }) =>
      iamRequest<{
        reference: string;
        changes: {
          field: string;
          before: string | number | boolean | string[] | null;
          after: string | number | boolean | string[] | null;
        }[];
      }>(client, batchPath + "/rows/" + number + "/identity-impact", {
        signal,
      }),
    retry: false,
  });
  const display = (value: string | number | boolean | string[] | null) =>
    value === null
      ? "…"
      : Array.isArray(value)
        ? value.join(", ")
        : String(value);
  return (
    <Dialog
      title="Identity before and after"
      onClose={close}
      className="iam-dialog"
    >
      {impact.isPending && <Loading label="Loading reviewed values…" />}
      {impact.isError && <Feedback>{userError(impact.error)}</Feedback>}
      {impact.data && (
        <>
          <p>
            Reviewed row {number} · {impact.data.reference}
          </p>
          <table className="iam-table">
            <thead>
              <tr>
                <th scope="col">Field</th>
                <th scope="col">Before</th>
                <th scope="col">After</th>
              </tr>
            </thead>
            <tbody>
              {impact.data.changes.map(({ field, before, after }) => (
                <tr key={field}>
                  <th scope="row">{field}</th>
                  <td>{display(before)}</td>
                  <td>{display(after)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}
      <Button type="button" onClick={close}>
        Close comparison
      </Button>
    </Dialog>
  );
}

function BatchDetails({ id }: { id: string }) {
  const client = useQueryClient();
  const navigate = useNavigate();
  const reuseCapabilities = useBulkCapabilities(true);
  const [reuseOperation, setReuseOperation] = useState<BulkOperation | "">("");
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
  const [correctionNumbers, setCorrectionNumbers] = useState<number[]>([]);
  const [cancel, setCancel] = useState(false);
  const [retryNumbers, setRetryNumbers] = useState("");
  const [retryGrid, setRetryGrid] = useState<string[][]>([]);
  const [retryGridMode, setRetryGridMode] = useState(false);
  const [regenerate, setRegenerate] = useState(false);
  const [delivery, setDelivery] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [recordSearch, setRecordSearch] = useState("");
  const [impactSearch, setImpactSearch] = useState("");
  const [impactStatus, setImpactStatus] = useState("all");
  const [identityImpactRow, setIdentityImpactRow] = useState<number>();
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
  const processed = (batch?.succeeded ?? 0) + (batch?.failed ?? 0);
  const elapsedSeconds = batch?.processingStartedAt
    ? Math.max(
        0,
        ((batch.completedAt
          ? new Date(batch.completedAt).getTime()
          : Date.now()) -
          new Date(batch.processingStartedAt).getTime()) /
          1000,
      )
    : undefined;
  const exportCapability = useBulkCapabilities();
  const params = new URLSearchParams({
    page: String(page),
    status,
    code,
    search: recordSearch,
  });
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
      impactStatus,
      impactSearch,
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
          canEditExclusion?: boolean;
          canInspectIdentity?: boolean;
          canInspectAccess: boolean;
        }[];
        page: number;
        pageSize: number;
        total: number;
      }>(
        client,
        path +
          "/impact?" +
          new URLSearchParams({
            page: String(impactPage),
            status: impactStatus,
            search: impactSearch,
          }),
        { signal },
      ),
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
      await Promise.all([
        rows.refetch(),
        client.invalidateQueries({ queryKey: [...bulkKey, id, "impact"] }),
      ]);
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

  async function reuseTargets() {
    if (!reuseOperation || busy) return;
    setBusy(true);
    setError("");
    try {
      const selection = await iamRequest<
        Extract<BulkSelection, { mode: "selected" }>
      >(client, path + "/reuse-targets?operation=" + reuseOperation);
      if (!selection.ids.length) {
        setError(
          "No records from this batch are eligible for the selected operation.",
        );
        return;
      }
      navigate(bulkRoot + "/new/" + reuseOperation, {
        state: { selection, returnTo: path },
      });
    } catch (error) {
      setError(userError(error));
    } finally {
      setBusy(false);
    }
  }

  async function openBatchCorrection() {
    setBusy(true);
    setError("");
    try {
      const invalidPage = await iamRequest<BulkPage<BulkRow>>(
        client,
        path + "/rows?status=invalid&page=1",
      );
      const targets = invalidPage.items
        .filter((r) => r.canCorrect)
        .slice(0, 25);
      if (targets.length) {
        const fetched = await Promise.all(
          targets.map((r) =>
            iamRequest<{ cells: string[] }>(
              client,
              path + "/rows/" + r.number + "/correction",
            ),
          ),
        );
        setCorrectionNumbers(targets.map((r) => r.number));
        setCorrectionRows(fetched.map((item) => item.cells));
      } else {
        setCorrectionNumbers([]);
        setCorrectionRows([]);
      }
      setCorrection(true);
    } catch (err) {
      setError(userError(err));
    } finally {
      setBusy(false);
    }
  }

  async function openRecordCorrection(number: number) {
    setBusy(true);
    setError("");
    try {
      const row = await iamRequest<{ cells: string[] }>(
        client,
        path + "/rows/" + number + "/correction",
      );
      setCorrectionNumbers([number]);
      setCorrectionRows([row.cells]);
      setCorrection(true);
    } catch (error) {
      setError(userError(error));
    } finally {
      setBusy(false);
    }
  }

  async function correct() {
    if (busy || !correctionRows.length) return;
    setBusy(true);
    setError("");
    try {
      if (
        batch?.status === "ready" &&
        correctionNumbers.length > 0 &&
        correctionNumbers.length === correctionRows.length
      ) {
        const updated = await iamRequest<BulkBatch>(
          client,
          path + "/rows/correct",
          {
            method: "POST",
            body: {
              rows: correctionNumbers.map((number, index) => ({
                number,
                cells: correctionRows[index]!,
              })),
            },
          },
        );
        client.setQueryData([...bulkKey, id], updated);
        closeCorrection();
        await Promise.all([
          rows.refetch(),
          client.invalidateQueries({ queryKey: [...bulkKey, id, "impact"] }),
          client.invalidateQueries({ queryKey: [...bulkKey, "batches"] }),
        ]);
        return;
      }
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
    setCorrectionNumbers([]);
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
              reviewRevision: batch?.reviewRevision,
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
  const [savedDraftNotice, setSavedDraftNotice] = useState("");
  async function saveBatchAsDraft() {
    if (!batch || busy) return;
    setBusy(true);
    setError("");
    setSavedDraftNotice("");
    try {
      const draftId = createDraftId();
      await iamRequest<BulkFormDraft>(client, bulkRoot + "/drafts/" + draftId, {
        method: "POST",
        body: {
          name: `${bulkLabels[batch.operation]} (${batch.source})`.slice(0, 80),
          operation: batch.operation,
          data: {
            category: batch.category ?? "",
            sourceName: batch.source,
            gridMode: false,
            columnMode: false,
            grid: [],
          },
        },
      });
      void client.invalidateQueries({ queryKey: [...bulkKey, "drafts"] });
      setSavedDraftNotice("Saved to drafts.");
    } catch (err) {
      setError(userError(err));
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
    batch.invalid === 0 &&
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
  const opMeta = batch ? operationMeta[batch.operation] : undefined;
  const OpIcon = opMeta?.icon;

  return (
    <div className="iam-page bulk-page bulk-studio-page">
      <div className="bulk-studio-topbar">
        <div className="bulk-actions">
          {batch && (
            <Button
              type="button"
              disabled={busy}
              onClick={() => navigate(bulkRoot + "/new/" + batch.operation)}
            >
              <ArrowLeft size={15} strokeWidth={1.75} aria-hidden="true" />
              <span>Back to Configure operation</span>
            </Button>
          )}
          <Link className="button" to={bulkRoot}>
            Bulk Management
          </Link>
        </div>
        {batch && (
          <div className="bulk-studio-actions">
            {batch.status === "ready" && (
              <Button
                type="button"
                disabled={busy}
                onClick={() => void saveBatchAsDraft()}
              >
                Save Draft
              </Button>
            )}
            {exportCapability.data?.exportDirectory && (
              <Button
                type="button"
                onClick={() =>
                  void bulkDownload(
                    client,
                    "/batches/" + id + "/report",
                    "iam-batch-report.xlsx",
                    {},
                  ).catch((error: unknown) => setError(userError(error)))
                }
              >
                <Download size={14} strokeWidth={1.65} aria-hidden="true" />
                <span>Download batch report</span>
              </Button>
            )}
            {batch.invalid + batch.failed > 0 && (
              <Button
                type="button"
                onClick={() => {
                  void bulkDownload(
                    client,
                    "/batches/" + id + "/errors",
                    "iam-record-errors.xlsx",
                  ).catch((error: unknown) => setError(userError(error)));
                }}
              >
                <Download size={14} strokeWidth={1.65} aria-hidden="true" />
                <span>Download Error Report</span>
              </Button>
            )}
            {batch.canControl &&
              batch.status !== "processing" &&
              batch.invalid + batch.failed > 0 && (
                <Button
                  type="button"
                  disabled={busy}
                  onClick={() => void openBatchCorrection()}
                >
                  Correct records
                </Button>
              )}
            {batch.canControl &&
              (batch.status === "processing" || batch.status === "ready") && (
                <Button
                  type="button"
                  onClick={() => {
                    setError("");
                    setCancel(true);
                  }}
                >
                  Cancel batch
                </Button>
              )}
            {batch.generatedCredentialsAvailable && (
              <Button
                type="button"
                variant="primary"
                onClick={() => {
                  setError("");
                  setDelivery(true);
                }}
              >
                Collect generated credentials
              </Button>
            )}
            {canStart && (
              <Button
                type="button"
                variant="primary"
                onClick={() => {
                  setError("");
                  setConfirm(true);
                }}
              >
                Start Processing
              </Button>
            )}
            {canRetry && (
              <Button
                type="button"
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
        )}
      </div>
      {query.isPending && <Loading label="Loading batch…" />}
      {query.isError && <Feedback>{userError(query.error)}</Feedback>}
      {savedDraftNotice && <Feedback tone="info">{savedDraftNotice}</Feedback>}
      {batch && opMeta && OpIcon && (
        <>
          <header className="bulk-studio-header">
            <div className="bulk-studio-header-main">
              <span className={`bulk-op-icon bulk-op-icon-${opMeta.risk}`}>
                <OpIcon size={18} strokeWidth={1.75} aria-hidden="true" />
              </span>
              <div className="bulk-studio-header-text">
                <div className="bulk-studio-title-row">
                  <h1>
                    {batch.status === "ready"
                      ? "Review Records"
                      : bulkLabels[batch.operation]}
                  </h1>
                  <span className={`bulk-risk-pill bulk-risk-${opMeta.risk}`}>
                    {batchLabels[batch.status]}
                  </span>
                </div>
                <p className="bulk-studio-subtitle">
                  {bulkLabels[batch.operation]} · {batch.source}
                  {batch.category ? " · " + categoryLabels[batch.category] : ""}
                </p>
              </div>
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
          {elapsedSeconds !== undefined && (
            <section
              aria-label="Execution progress"
              className="bulk-card bulk-progress-card"
            >
              <dl className="bulk-counts">
                <div>
                  <dt>Processed</dt>
                  <dd>{processed}</dd>
                </div>
                <div>
                  <dt>Unprocessed</dt>
                  <dd>{batch.ready}</dd>
                </div>
                <div>
                  <dt>Elapsed</dt>
                  <dd>{elapsedSeconds.toFixed(1)} s</dd>
                </div>
                <div>
                  <dt>Throughput</dt>
                  <dd>
                    {elapsedSeconds
                      ? (processed / elapsedSeconds).toFixed(1)
                      : "0"}{" "}
                    records/s
                  </dd>
                </div>
              </dl>
            </section>
          )}
          {batch.status !== "ready" && batch.status !== "processing" && (
            <section className="bulk-card bulk-reuse-bar">
              <div className="bulk-reuse-copy">
                <h2>Reuse eligible records</h2>
                <p>Carry successful accounts into another bulk operation.</p>
              </div>
              <div className="bulk-reuse-controls">
                <select
                  aria-label="New operation"
                  value={reuseOperation}
                  onChange={(event) =>
                    setReuseOperation(event.target.value as BulkOperation | "")
                  }
                >
                  <option value="">Choose an operation…</option>
                  {(reuseCapabilities.data?.operations ?? [])
                    .filter((operation) => operation !== "create")
                    .map((operation) => (
                      <option key={operation} value={operation}>
                        {bulkLabels[operation]}
                      </option>
                    ))}
                </select>
                <Button
                  type="button"
                  variant={reuseOperation ? "primary" : undefined}
                  disabled={busy || !reuseOperation}
                  onClick={() => void reuseTargets()}
                >
                  Open with eligible records
                </Button>
              </div>
            </section>
          )}
          {error && !confirm && !retry && !cancel && !delivery && (
            <Feedback>{error}</Feedback>
          )}
          {credentialMissing && batch.status === "ready" && (
            <Feedback tone="info">
              Upload the credential workbook again to review the remaining
              records.
            </Feedback>
          )}
          {batch.status === "ready" && batch.invalid > 0 && (
            <Feedback tone="warning">
              Fix or exclude all {batch.invalid}{" "}
              {batch.invalid === 1 ? "row" : "rows"} with errors before starting
              processing.
            </Feedback>
          )}
          <section className="bulk-card" aria-label="Batch summary">
            <header className="bulk-card-head">
              <div className="bulk-card-head-left">
                <h2>{batchLabels[batch.status]}</h2>
              </div>
              <span className="bulk-card-tag">
                {consequences[batch.operation]}
              </span>
            </header>
            {batch.warnings.map((warning) => (
              <Feedback key={warning.code + warning.rows.join(",")} tone="info">
                The same temporary password is used for rows{" "}
                {warning.rows.join(", ")}. This is allowed; each user must
                change it at first sign-in.
              </Feedback>
            ))}
            <dl className="bulk-counts" aria-live="polite">
              {[
                ["Records", batch.total, ""],
                [
                  batch.status === "ready" ? "Ready" : "Remaining",
                  batch.ready,
                  batch.ready > 0 && batch.status === "ready"
                    ? "bulk-count-ok"
                    : "",
                ],
                [
                  "Fix errors",
                  batch.invalid,
                  batch.invalid > 0 ? "bulk-count-danger" : "",
                ],
                [
                  "Skipped",
                  batch.skipped,
                  batch.skipped > 0 ? "bulk-count-warn" : "",
                ],
                [
                  "Successful",
                  batch.succeeded,
                  batch.succeeded > 0 ? "bulk-count-ok" : "",
                ],
                [
                  "Failed",
                  batch.failed,
                  batch.failed > 0 ? "bulk-count-danger" : "",
                ],
              ].map(([label, value, tone]) => (
                <div key={String(label)} className={String(tone)}>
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
          <section className="bulk-card" aria-labelledby="batch-record-title">
            <header className="bulk-card-head">
              <div className="bulk-card-head-left">
                <h2 id="batch-record-title">
                  {rowTab === "impact"
                    ? "Batch impact review"
                    : batch.status === "ready"
                      ? "Validation results"
                      : "Record results"}
                </h2>
              </div>
              <div className="bulk-op-switcher">
                <button
                  type="button"
                  aria-pressed={rowTab === "records"}
                  className={
                    rowTab === "records"
                      ? "bulk-op-pill is-active"
                      : "bulk-op-pill"
                  }
                  onClick={() => setRowTab("records")}
                >
                  Validation &amp; results
                </button>
                <button
                  type="button"
                  aria-pressed={rowTab === "impact"}
                  className={
                    rowTab === "impact"
                      ? "bulk-op-pill is-active"
                      : "bulk-op-pill"
                  }
                  onClick={() => setRowTab("impact")}
                >
                  Paginated impact review
                </button>
              </div>
            </header>
            {rowTab === "impact" ? (
              <>
                <div className="bulk-review-toolbar">
                  <input
                    type="search"
                    aria-label="Search affected records"
                    placeholder="Search affected records…"
                    value={impactSearch}
                    maxLength={128}
                    onChange={(event) => {
                      setImpactSearch(event.target.value);
                      setImpactPage(1);
                    }}
                  />
                  <select
                    aria-label="Impact record status"
                    value={impactStatus}
                    onChange={(event) => {
                      setImpactStatus(event.target.value);
                      setImpactPage(1);
                    }}
                  >
                    <option value="all">All records</option>
                    {Object.entries(rowLabels).map(([value, label]) => (
                      <option value={value} key={value}>
                        {label}
                      </option>
                    ))}
                  </select>
                </div>
                {batchImpact.isPending && (
                  <Loading label="Loading batch impact…" />
                )}
                {batchImpact.isError && (
                  <Feedback>{userError(batchImpact.error)}</Feedback>
                )}
                {batchImpact.data && !batchImpact.data.total && (
                  <div className="iam-empty">
                    <p>No impact records match these filters.</p>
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
                              <td>
                                <span
                                  className={`iam-status ${rowTone(item.status)}`}
                                >
                                  <span aria-hidden="true" />
                                  {rowLabels[item.status]}
                                </span>
                              </td>
                              <td>
                                <div className="bulk-grid-row-actions">
                                  {item.canInspectIdentity && (
                                    <Button
                                      type="button"
                                      onClick={() =>
                                        setIdentityImpactRow(item.number)
                                      }
                                    >
                                      Compare values
                                    </Button>
                                  )}
                                  {item.canInspectAccess && (
                                    <Button
                                      type="button"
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
                                        type="button"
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
                <div className="bulk-review-toolbar">
                  <input
                    type="search"
                    aria-label="Search validation and results"
                    placeholder="Search validation and results…"
                    value={recordSearch}
                    maxLength={128}
                    onChange={(event) => {
                      setRecordSearch(event.target.value);
                      setPage(1);
                    }}
                  />
                  <select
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
                  {(status || code || recordSearch) && (
                    <Button
                      type="button"
                      onClick={() => {
                        setRecordSearch("");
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
                            <th scope="col">
                              {batch.status === "ready"
                                ? "Reference / ID"
                                : "Institutional ID"}
                            </th>
                            <th scope="col">Record details</th>
                            <th scope="col">Status</th>
                            <th scope="col">Result</th>
                            <th scope="col">Actions</th>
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
                              <td>{row.detail ?? "—"}</td>
                              <td>
                                <span
                                  className={`iam-status ${rowTone(row.status)}`}
                                >
                                  <span aria-hidden="true" />
                                  {rowLabels[row.status]}
                                </span>
                              </td>
                              <td>{row.message ?? "—"}</td>
                              <td>
                                <div className="bulk-grid-row-actions">
                                  {row.canCorrect &&
                                    batch.status !== "processing" && (
                                      <Button
                                        type="button"
                                        disabled={busy}
                                        onClick={() =>
                                          void openRecordCorrection(row.number)
                                        }
                                      >
                                        Correct record
                                      </Button>
                                    )}
                                  {row.canInspectImpact && (
                                    <Button
                                      type="button"
                                      onClick={() => setImpactRow(row.number)}
                                      aria-label={
                                        "Review access impact for row " +
                                        row.number
                                      }
                                    >
                                      Review access impact
                                    </Button>
                                  )}
                                  {batch.canControl &&
                                    batch.status === "ready" &&
                                    (row.status === "ready" ||
                                      row.status === "invalid" ||
                                      row.status === "skipped") && (
                                      <Button
                                        type="button"
                                        disabled={busy}
                                        onClick={() =>
                                          void toggleExclude(
                                            row.number,
                                            row.status !== "skipped",
                                          )
                                        }
                                      >
                                        {row.status === "skipped"
                                          ? "Restore row"
                                          : "Exclude row"}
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
          {identityImpactRow !== undefined && (
            <IdentityImpact
              batchPath={path}
              number={identityImpactRow}
              close={() => setIdentityImpactRow(undefined)}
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
                allowExport={false}
                allowBulkSelect={false}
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
  useEffect(redactLegacyDraftCredentials, []);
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
  const client = useQueryClient();
  const capabilities = useBulkCapabilities(!id);
  const draftList = useQuery({
    queryKey: [...bulkKey, "drafts", "list"],
    queryFn: ({ signal }) =>
      iamRequest<BulkFormDraft[]>(client, bulkRoot + "/drafts", { signal }),
    enabled: !id && Boolean(capabilities.data?.operations.length),
  });
  const draftQuery = useQuery({
    queryKey: [...bulkKey, "drafts", draftId],
    queryFn: ({ signal }) =>
      iamRequest<BulkFormDraft[]>(
        client,
        bulkRoot + "/drafts/" + encodeURIComponent(draftId!),
        { signal },
      ),
    enabled: Boolean(draftId && !id && capabilities.data?.operations.length),
    staleTime: 0,
  });
  const drafts = draftList.data ?? [];
  const [draftListError, setDraftListError] = useState("");
  if (id) return <BatchDetails key={id} id={id} />;
  const operations = capabilities.data?.operations ?? [];
  const combined = routeOp === "combined" && operations.includes("update");
  const validRouteOp = combined
    ? "update"
    : routeOp && operations.includes(routeOp as BulkOperation)
      ? (routeOp as BulkOperation)
      : undefined;
  const showFullForm = Boolean(
    validRouteOp || directory?.selection || startParam,
  );

  if (
    (capabilities.isPending &&
      (routeOp || directory?.selection || startParam)) ||
    (draftId && draftQuery.isFetching)
  ) {
    return (
      <div className="iam-page bulk-page">
        <Loading label="Loading bulk operation form…" />
      </div>
    );
  }

  if (
    draftId &&
    operations.length &&
    (draftQuery.isError || !draftQuery.data?.[0])
  ) {
    return (
      <div className="iam-page">
        <Feedback>
          {draftQuery.isError
            ? userError(draftQuery.error)
            : "The draft is unavailable or expired."}
        </Feedback>
        <Link to={bulkRoot}>Back to Bulk Management</Link>
      </div>
    );
  }
  if (showFullForm && operations.length) {
    return (
      <StartOperation
        key={(validRouteOp ?? "default") + ":" + (draftId ?? "new")}
        operations={operations}
        targetCategories={capabilities.data?.targetCategories}
        selection={directory?.selection ?? draftQuery.data?.[0]?.data.selection}
        initialOperation={validRouteOp}
        lockedOperation={Boolean(validRouteOp)}
        combined={combined || draftQuery.data?.[0]?.data.combined}
        initialDraft={draftQuery.data?.[0]}
        onClose={() => {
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
          <p>
            Run directory or spreadsheet batch operations and track execution
            batches.
          </p>
        </div>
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
                  Choose an operation to configure targets and preview changes.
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
                        <span
                          className={`bulk-op-icon bulk-op-icon-${meta.risk}`}
                        >
                          <Icon size={16} aria-hidden="true" />
                        </span>
                        <strong>{bulkLabels[operation]}</strong>
                      </span>
                      <ChevronRight
                        size={15}
                        className="bulk-op-card-arrow"
                        aria-hidden="true"
                      />
                    </div>
                    <p>{meta.summary}</p>
                    <div className="bulk-op-card-foot">
                      <span className={`bulk-risk-pill bulk-risk-${meta.risk}`}>
                        {meta.riskLabel}
                      </span>
                    </div>
                  </button>
                );
              })}
            </div>
            {operations.includes("update") && (
              <Link
                className="bulk-combined-banner"
                to={bulkRoot + "/new/combined"}
              >
                <div className="bulk-combined-banner-main">
                  <span className="bulk-op-icon">
                    <Layers size={16} aria-hidden="true" />
                  </span>
                  <div className="bulk-combined-banner-text">
                    <div className="bulk-combined-banner-title">
                      <span>Advanced Combined Operations</span>
                      <span className="bulk-op-tag">Multi-step</span>
                    </div>
                    <p>
                      Update identity fields, affiliations, access, and
                      lifecycle state together per record.
                    </p>
                  </div>
                </div>
                <span className="bulk-combined-banner-cta">
                  <span>Open Studio</span>
                  <ChevronRight size={15} aria-hidden="true" />
                </span>
              </Link>
            )}
          </section>
          {drafts.length > 0 && (
            <section
              className="iam-panel bulk-section"
              aria-labelledby="bulk-saved-drafts"
            >
              <div className="iam-panel-heading">
                <div>
                  <h2 id="bulk-saved-drafts">Saved drafts</h2>
                  <p className="iam-muted">
                    Resume an in-progress batch form or remove unused drafts.
                  </p>
                </div>
                <span className="iam-result-count">
                  {drafts.length} {drafts.length === 1 ? "draft" : "drafts"}
                </span>
              </div>
              {draftListError && <Feedback>{draftListError}</Feedback>}
              <div className="bulk-draft-list">
                {drafts.map((draft) => (
                  <div key={draft.id} className="bulk-draft-row">
                    <div className="bulk-draft-meta">
                      <span className="bulk-op-tag">
                        {bulkLabels[draft.operation]}
                      </span>
                      <strong>{draft.name}</strong>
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
                        aria-label={`Delete draft ${draft.name}`}
                        onClick={async () => {
                          try {
                            await iamRequest(
                              client,
                              bulkRoot +
                                "/drafts/" +
                                draft.id +
                                "?revision=" +
                                draft.revision,
                              { method: "DELETE" },
                            );
                            await draftList.refetch();
                            setDraftListError("");
                          } catch (error) {
                            setDraftListError(userError(error));
                          }
                        }}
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
