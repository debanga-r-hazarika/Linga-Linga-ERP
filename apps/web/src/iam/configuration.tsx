import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
} from "react";
import { useQueryClient } from "@tanstack/react-query";
import {
  ArrowLeft,
  ArrowRight,
  Building2,
  GitBranch,
  GraduationCap,
  Landmark,
  Layers,
  Search,
  ShieldCheck,
  SlidersHorizontal,
  Users,
  X,
} from "lucide-react";
import type { IdentityCategory, OrganizationTreeNode } from "@great/shared";
import { Button, Dialog, Feedback } from "../components/ui";
import { useBulkCapabilities } from "./bulk-api";
import { useIdentity } from "../auth";
import { AttributeConfiguration } from "./attribute-configuration";
import { categoryLabels, iamRequest, userError } from "./api";
import {
  GraphZoomControls,
  InteractiveGraphCanvas,
  type GraphCanvasEdge,
  type GraphCanvasNode,
} from "./graph-canvas";
import { DiffMetricStrip } from "./charts";
import {
  IamHeading,
  QueryState,
  useIamWorkspace,
} from "./workspace-components";

type Unit = {
  id: string;
  name: string;
  code: string;
  shortName: string;
  unitType: string;
  customType?: string | null;
  parentId: string | null;
  parentName?: string | null;
  parentCode?: string | null;
  description: string;
  applicableCategories: IdentityCategory[];
  archivedAt: string | null;
  revision: string;
  children: number;
};

type Directory = {
  units: Unit[];
  canManage: boolean;
  page: number;
  pageSize: number;
  count: number;
};

type TreePayload = {
  nodes: OrganizationTreeNode[];
  ancestors: { id: string; name: string; code: string; unitType: string }[];
  canManage: boolean;
};

const types: Record<string, string> = {
  institution: "Institution (Super head)",
  administrative_department: "Administrative department",
  school: "School / Faculty / Education Dept",
  programme: "Programme",
  executive_office: "Executive office",
  other: "Other",
};

function unitTypeLabel(unitType: string, customType?: string | null) {
  if (unitType === "other" && customType?.trim()) {
    return `Other (${customType.trim()})`;
  }
  return types[unitType] ?? unitType;
}

const unitTones: Record<
  string,
  "primary" | "success" | "warning" | "danger" | "neutral"
> = {
  institution: "primary",
  school: "success",
  programme: "warning",
  administrative_department: "neutral",
  executive_office: "primary",
  other: "neutral",
};

function unitIcon(unitType: string) {
  switch (unitType) {
    case "institution":
      return <Landmark size={14} aria-hidden="true" />;
    case "school":
      return <Building2 size={14} aria-hidden="true" />;
    case "programme":
      return <GraduationCap size={14} aria-hidden="true" />;
    case "executive_office":
      return <ShieldCheck size={14} aria-hidden="true" />;
    default:
      return <Layers size={14} aria-hidden="true" />;
  }
}

type IdRule = {
  category: IdentityCategory;
  prefix: string;
  separator: string;
  includeYear: boolean;
  segmentOrder: string[];
  sequenceCount: number;
  organizationType: string | null;
  serialLength: number;
  startingSerial: number;
  active: boolean;
  revision: string;
};

const idSegments = {
  prefix: "Prefix",
  year: "Year",
  organization: "Affiliation",
  serial: "Serial",
};

function segmentOrders(parts: string[]): string[][] {
  if (!parts.length) return [[]];
  return parts.flatMap((part) =>
    segmentOrders(parts.filter((item) => item !== part)).map((suffix) => [
      part,
      ...suffix,
    ]),
  );
}
const idOrders = segmentOrders(Object.keys(idSegments));
const exampleSerial = (start: number, width: number) =>
  String(start).padStart(Math.max(0, Math.min(9, width)), "0");

function formatRulePreview(
  rule: Pick<
    IdRule,
    | "prefix"
    | "separator"
    | "includeYear"
    | "segmentOrder"
    | "organizationType"
    | "serialLength"
    | "startingSerial"
  >,
  unitCode = "UNIT",
  year = String(new Date().getFullYear()),
) {
  const parts: Record<string, string> = {
    prefix: rule.prefix,
    year: rule.includeYear ? year : "",
    organization: rule.organizationType ? unitCode : "",
    serial: exampleSerial(rule.startingSerial, rule.serialLength),
  };
  return rule.segmentOrder
    .map((segment) => parts[segment])
    .filter(Boolean)
    .join(rule.separator);
}

function UniversityIdRules() {
  const client = useQueryClient();
  const query = useIamWorkspace<{
    rules: IdRule[];
    canManage: boolean;
    sequenceCategories: IdentityCategory[];
  }>("configuration/university-ids");
  const [selected, setSelected] = useState<IdRule>();
  const [orderState, setOrderState] = useState<string[]>([
    "prefix",
    "year",
    "organization",
    "serial",
  ]);
  const [inspection, setInspection] = useState<{
    category: IdentityCategory;
    page: number;
  }>();
  const sequences = useIamWorkspace<{
    items: { partition: string; lastSerial: number }[];
    page: number;
    hasNext: boolean;
  }>(
    "configuration/university-ids/" +
      inspection?.category +
      "/sequences?page=" +
      inspection?.page,
    Boolean(inspection),
  );
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [preview, setPreview] = useState("");
  const [previewParts, setPreviewParts] = useState<
    { key: string; label: string; value: string }[]
  >([]);
  const form = useRef<HTMLFormElement>(null);
  const [exampleType, setExampleType] = useState("");
  const [exampleSearch, setExampleSearch] = useState("");
  const [examplePage, setExamplePage] = useState(1);
  const [exampleUnit, setExampleUnit] = useState<{
    code: string;
    name: string;
  }>();
  const exampleParams = new URLSearchParams({
    unitType: exampleType,
    search: exampleSearch.trim(),
    page: String(examplePage),
    status: "active",
    ...(selected ? { category: selected.category } : {}),
  });
  const examples = useIamWorkspace<Directory>(
    "configuration/organization?" + exampleParams,
    Boolean(selected && exampleType),
  );

  function computePreviewFromForm(
    formEl: HTMLFormElement,
    orderOverride?: string[],
  ) {
    const data = new FormData(formEl);
    const segments: Record<string, string> = {
      prefix: String(data.get("prefix") ?? "").toUpperCase(),
      year: data.has("includeYear")
        ? String(data.get("exampleYear") ?? new Date().getFullYear())
        : "",
      organization: data.get("organizationType")
        ? String(data.get("exampleCode") ?? "UNIT")
        : "",
      serial: exampleSerial(
        Number(data.get("startingSerial") || 1),
        Number(data.get("serialLength") || 4),
      ),
    };
    const order =
      orderOverride ??
      String(data.get("segmentOrder") ?? "")
        .split(",")
        .filter(Boolean);
    const activeParts = order
      .filter((part) => segments[part])
      .map((part) => ({
        key: part,
        label: idSegments[part as keyof typeof idSegments] ?? part,
        value: segments[part],
      }));
    setPreviewParts(activeParts);
    setPreview(
      activeParts
        .map((part) => part.value)
        .join(String(data.get("separator") ?? "/")),
    );
  }

  function moveSegment(index: number, delta: -1 | 1) {
    const target = index + delta;
    if (target < 0 || target >= orderState.length) return;
    const next = [...orderState];
    const [moved] = next.splice(index, 1);
    next.splice(target, 0, moved);
    setOrderState(next);
    if (form.current) computePreviewFromForm(form.current, next);
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selected) return;
    const fields = new FormData(event.currentTarget);
    setBusy(true);
    setError("");
    try {
      await iamRequest(
        client,
        "/iam/configuration/university-ids/" + selected.category,
        {
          method: "PATCH",
          body: {
            revision: selected.revision,
            prefix: String(fields.get("prefix")).toUpperCase(),
            separator: String(fields.get("separator")),
            includeYear: fields.has("includeYear"),
            segmentOrder: String(fields.get("segmentOrder")).split(","),
            organizationType: String(fields.get("organizationType")) || null,
            serialLength: Number(fields.get("serialLength")),
            startingSerial: Number(fields.get("startingSerial")),
            active: fields.has("active"),
          },
        },
      );
      setSelected(undefined);
      await query.refetch();
    } catch (error) {
      setError(userError(error));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="iam-panel iam-section">
      <h2>University ID conventions</h2>
      <p className="iam-muted">
        Visual format designer for future University ID issuance. Changes apply
        only to newly created accounts; existing issued IDs remain permanent.
      </p>
      <QueryState
        pending={query.isPending}
        error={query.error}
        retry={() => void query.refetch()}
      >
        <div className="iam-workspace-scroll">
          <table className="iam-table">
            <thead>
              <tr>
                <th>Category</th>
                <th>Format preview</th>
                <th>Prefix</th>
                <th>Year</th>
                <th>Affiliation type</th>
                <th>Serial digits</th>
                <th>Sequences</th>
                <th>Status</th>
                <th>Action</th>
              </tr>
            </thead>
            <tbody>
              {query.data?.rules.map((rule) => (
                <tr key={rule.category}>
                  <th scope="row">{categoryLabels[rule.category]}</th>
                  <td>
                    <code className="iam-id-preview-pill">
                      {formatRulePreview(rule)}
                    </code>
                  </td>
                  <td>{rule.prefix}</td>
                  <td>{rule.includeYear ? "Included" : "None"}</td>
                  <td>
                    {rule.organizationType
                      ? types[rule.organizationType]
                      : "None"}
                  </td>
                  <td>{rule.serialLength}</td>
                  <td>
                    {query.data?.sequenceCategories.includes(rule.category) ? (
                      <Button
                        onClick={() =>
                          setInspection({ category: rule.category, page: 1 })
                        }
                        aria-label={
                          "Inspect " +
                          categoryLabels[rule.category] +
                          " sequences"
                        }
                      >
                        {rule.sequenceCount}
                      </Button>
                    ) : (
                      rule.sequenceCount
                    )}
                  </td>
                  <td>
                    <span
                      className={
                        rule.active
                          ? "iam-chip iam-chip-ok"
                          : "iam-chip iam-chip-muted"
                      }
                    >
                      {rule.active ? "Active" : "Inactive"}
                    </span>
                  </td>
                  <td>
                    {query.data?.canManage && (
                      <Button
                        onClick={() => {
                          setError("");
                          setSelected(rule);
                          setOrderState(rule.segmentOrder);
                          setExampleType(rule.organizationType ?? "");
                          setExampleSearch("");
                          setExamplePage(1);
                          setExampleUnit(undefined);
                          const initialParts = rule.segmentOrder
                            .map((part) => {
                              const value =
                                part === "prefix"
                                  ? rule.prefix
                                  : part === "year"
                                    ? rule.includeYear
                                      ? String(new Date().getFullYear())
                                      : ""
                                    : part === "organization"
                                      ? rule.organizationType
                                        ? "UNIT"
                                        : ""
                                      : exampleSerial(
                                          rule.startingSerial,
                                          rule.serialLength,
                                        );
                              return value
                                ? {
                                    key: part,
                                    label:
                                      idSegments[
                                        part as keyof typeof idSegments
                                      ] ?? part,
                                    value,
                                  }
                                : null;
                            })
                            .filter(Boolean) as {
                            key: string;
                            label: string;
                            value: string;
                          }[];
                          setPreviewParts(initialParts);
                          setPreview(formatRulePreview(rule));
                        }}
                      >
                        Edit
                      </Button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </QueryState>
      {inspection && (
        <section
          className="iam-section iam-subpanel"
          aria-label="University ID sequence inspection"
        >
          <div className="iam-panel-heading">
            <h3>{categoryLabels[inspection.category]} sequence partitions</h3>
            <Button onClick={() => setInspection(undefined)}>
              Close inspection
            </Button>
          </div>
          <QueryState
            pending={sequences.isPending}
            error={sequences.error}
            retry={() => void sequences.refetch()}
          >
            {sequences.data?.items.length ? (
              <table className="iam-table">
                <thead>
                  <tr>
                    <th>Partition</th>
                    <th>Last allocated serial</th>
                  </tr>
                </thead>
                <tbody>
                  {sequences.data.items.map((row) => (
                    <tr key={row.partition}>
                      <td>
                        <code>{row.partition}</code>
                      </td>
                      <td>{row.lastSerial}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : (
              <p>No serials have been issued for this category.</p>
            )}
            <div className="iam-form-actions">
              <Button
                disabled={inspection.page <= 1}
                onClick={() =>
                  setInspection({ ...inspection, page: inspection.page - 1 })
                }
              >
                Previous
              </Button>
              <span>Page {inspection.page}</span>
              <Button
                disabled={!sequences.data?.hasNext}
                onClick={() =>
                  setInspection({ ...inspection, page: inspection.page + 1 })
                }
              >
                Next
              </Button>
            </div>
          </QueryState>
        </section>
      )}
      {selected && (
        <form
          key={selected.category}
          ref={form}
          className="access-stack iam-subpanel"
          onSubmit={(event) => void save(event)}
          onChange={(event) => computePreviewFromForm(event.currentTarget)}
        >
          <h3>Edit {categoryLabels[selected.category]} convention</h3>
          <div className="iam-id-designer-banner" aria-live="polite">
            <span className="iam-muted">Live template output</span>
            <div className="iam-id-pipeline">
              {previewParts.length ? (
                previewParts.map((part) => (
                  <span key={part.key} className="iam-segment-pill">
                    <small>{part.label}</small>
                    <strong>{part.value}</strong>
                  </span>
                ))
              ) : (
                <span className="iam-muted">
                  Change a field to preview segments
                </span>
              )}
            </div>
            <p className="iam-id-output-line">
              Format preview:{" "}
              <strong>
                {preview || "Change a field to preview the format"}
              </strong>
            </p>
          </div>
          <div
            className="iam-segment-reorder"
            role="group"
            aria-label="Reorder ID segments"
          >
            {orderState.map((segment, index) => (
              <div key={segment} className="iam-segment-card">
                <span>
                  {index + 1}.{" "}
                  {idSegments[segment as keyof typeof idSegments] ?? segment}
                </span>
                <div className="iam-inline-chips">
                  <Button
                    type="button"
                    disabled={index === 0}
                    aria-label={
                      "Move " +
                      idSegments[segment as keyof typeof idSegments] +
                      " earlier"
                    }
                    onClick={() => moveSegment(index, -1)}
                  >
                    <ArrowLeft size={14} aria-hidden="true" />
                  </Button>
                  <Button
                    type="button"
                    disabled={index === orderState.length - 1}
                    aria-label={
                      "Move " +
                      idSegments[segment as keyof typeof idSegments] +
                      " later"
                    }
                    onClick={() => moveSegment(index, 1)}
                  >
                    <ArrowRight size={14} aria-hidden="true" />
                  </Button>
                </div>
              </div>
            ))}
          </div>
          <div className="iam-details-grid">
            <label className="field">
              Prefix
              <input
                name="prefix"
                defaultValue={selected.prefix}
                pattern="[A-Za-z][A-Za-z0-9]{0,15}"
                required
              />
            </label>
            <label className="field">
              Separator
              <select name="separator" defaultValue={selected.separator}>
                <option value="/">/</option>
                <option value="-">-</option>
                <option value=".">.</option>
              </select>
            </label>
            <label className="field">
              Segment order
              <select
                name="segmentOrder"
                value={orderState.join(",")}
                onChange={(event) => {
                  const next = event.target.value.split(",").filter(Boolean);
                  setOrderState(next);
                  if (form.current) computePreviewFromForm(form.current, next);
                }}
              >
                {idOrders.map((order) => (
                  <option key={order.join(",")} value={order.join(",")}>
                    {order
                      .map(
                        (segment) =>
                          idSegments[segment as keyof typeof idSegments],
                      )
                      .join(" / ")}
                  </option>
                ))}
              </select>
            </label>
            <label className="field">
              Affiliation type
              <select
                name="organizationType"
                defaultValue={selected.organizationType ?? ""}
                onChange={(event) => {
                  setExampleType(event.target.value);
                  setExampleUnit(undefined);
                  setExamplePage(1);
                  const control =
                    form.current?.elements.namedItem("exampleCode");
                  if (control instanceof HTMLSelectElement)
                    control.value = "UNIT";
                }}
              >
                <option value="">None</option>
                {Object.entries(types).map(([id, label]) => (
                  <option key={id} value={id}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
            <label className="field">
              Serial digits
              <input
                name="serialLength"
                type="number"
                min="3"
                max="9"
                defaultValue={selected.serialLength}
                required
              />
            </label>
            <label className="field">
              Starting serial for new sequences
              <input
                name="startingSerial"
                type="number"
                min="1"
                max="999999999"
                defaultValue={selected.startingSerial}
                required
              />
            </label>
            <label className="field">
              Example year
              <input
                name="exampleYear"
                type="number"
                min="1900"
                max="9999"
                defaultValue={new Date().getFullYear()}
              />
            </label>
          </div>
          <label className="access-choice">
            <input
              type="checkbox"
              name="includeYear"
              defaultChecked={selected.includeYear}
            />
            Include original year
          </label>
          {exampleType && (
            <div className="form-stack">
              <label className="field">
                Search example affiliations
                <input
                  value={exampleSearch}
                  onChange={(event) => {
                    setExampleSearch(event.target.value);
                    setExamplePage(1);
                  }}
                />
              </label>
              <label className="field">
                Example affiliation
                <select
                  name="exampleCode"
                  value={exampleUnit?.code ?? "UNIT"}
                  onChange={(event) => {
                    const example = examples.data?.units.find(
                      (unit) => unit.code === event.target.value,
                    );
                    setExampleUnit(
                      example
                        ? { code: example.code, name: example.name }
                        : undefined,
                    );
                  }}
                >
                  <option value="UNIT">Illustrative code UNIT</option>
                  {exampleUnit &&
                    !examples.data?.units.some(
                      (unit) => unit.code === exampleUnit.code,
                    ) && (
                      <option value={exampleUnit.code}>
                        {exampleUnit.name} · {exampleUnit.code}
                      </option>
                    )}
                  {examples.data?.units
                    .filter((unit) => unit.code !== "UNIT")
                    .map((unit) => (
                      <option key={unit.id} value={unit.code}>
                        {unit.name} · {unit.code}
                      </option>
                    ))}
                </select>
              </label>
              {examples.isError && (
                <Feedback>{userError(examples.error)}</Feedback>
              )}
              {examples.data && (
                <div className="bulk-actions">
                  <Button
                    disabled={examplePage === 1}
                    onClick={() => setExamplePage(examplePage - 1)}
                  >
                    Previous examples
                  </Button>
                  <Button
                    disabled={
                      examplePage * examples.data.pageSize >=
                      examples.data.count
                    }
                    onClick={() => setExamplePage(examplePage + 1)}
                  >
                    Next examples
                  </Button>
                </div>
              )}
            </div>
          )}
          <p className="iam-muted">
            The serial is allocated atomically per partition when an account is
            created.
          </p>
          <label className="access-choice">
            <input
              type="checkbox"
              name="active"
              defaultChecked={selected.active}
            />
            Active
          </label>
          {error && <Feedback>{error}</Feedback>}
          <div className="bulk-actions">
            <Button type="submit" variant="primary" disabled={busy}>
              Save convention
            </Button>
            <Button disabled={busy} onClick={() => setSelected(undefined)}>
              Cancel
            </Button>
          </div>
        </form>
      )}
    </section>
  );
}

type UnitImpact = {
  activeChildren: number;
  descendants: number;
  visibleIdentities: number;
  activeAffiliations: number;
  scheduledOrActiveScopes: number;
  applicableIdRules: number;
};

function UnitImpactDetails({
  impact,
  compact = false,
}: {
  impact: UnitImpact;
  compact?: boolean;
}) {
  const items: [string, number][] = [
    [
      compact ? "Direct children" : "Active direct child units",
      impact.activeChildren,
    ],
    [compact ? "Descendants" : "Visible descendant units", impact.descendants],
    [
      compact ? "Original IDs" : "Original University ID affiliations",
      impact.visibleIdentities,
    ],
    [
      compact ? "Active affiliations" : "Active identity affiliations",
      impact.activeAffiliations,
    ],
    [
      compact
        ? "Access assignments"
        : "Current or scheduled access assignments",
      impact.scheduledOrActiveScopes,
    ],
    [
      compact ? "ID rules" : "Applicable active University ID rules",
      impact.applicableIdRules,
    ],
  ];
  return (
    <dl className={compact ? "org-impact-grid" : "iam-data-list"}>
      {items.map(([name, count]) => (
        <div key={name}>
          <dt>{name}</dt>
          <dd>{count}</dd>
        </div>
      ))}
    </dl>
  );
}

export default function Configuration() {
  const identity = useIdentity();
  const client = useQueryClient();
  const [page, setPage] = useState(1);
  const [unitType, setUnitType] = useState("");
  const [status, setStatus] = useState("");
  const [parent, setParent] = useState("");
  const [editing, setEditing] = useState<Unit | null | undefined>();
  const [formUnitType, setFormUnitType] = useState("institution");
  const [search, setSearch] = useState("");
  const [parentSearch, setParentSearch] = useState("");
  const [parentPage, setParentPage] = useState(1);
  const [selectedParent, setSelectedParent] = useState<{
    id: string;
    name: string;
  } | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [chartZoom, setChartZoom] = useState(1);
  const [chartFullscreen, setChartFullscreen] = useState(false);
  const [chartFitSignal, setChartFitSignal] = useState(0);
  const [lifecycleReview, setLifecycleReview] = useState<{
    unit: Unit;
    action: "archive" | "reactivate";
    impact: UnitImpact;
  }>();
  const [lifecycleBusy, setLifecycleBusy] = useState(false);

  const capabilities = useBulkCapabilities();
  const [materialReview, setMaterialReview] = useState<{
    unit: Unit;
    body: {
      name: string;
      code: string;
      shortName: string;
      unitType: string;
      customType?: string;
      parentId?: string;
      description: string;
      applicableCategories: string[];
    };
    impact: UnitImpact;
  }>();
  const [exporting, setExporting] = useState(false);
  const [applicable, setApplicable] = useState("");
  const [viewMode, setViewMode] = useState<"chart" | "table" | "tree">("chart");
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [expandedChildren, setExpandedChildren] = useState<
    Record<string, Unit[]>
  >({});
  const [treeChildren, setTreeChildren] = useState<
    Record<string, OrganizationTreeNode[]>
  >({});
  const [loadingChildren, setLoadingChildren] = useState<
    Record<string, boolean>
  >({});
  const [selectedUnitId, setSelectedUnitId] = useState<string>();
  const [selectedUnitImpact, setSelectedUnitImpact] = useState<UnitImpact>();
  const [inspecting, setInspecting] = useState<{
    unit: Unit;
    impact: UnitImpact;
  }>();

  const params = new URLSearchParams({
    page: String(viewMode === "tree" ? 1 : page),
    pageSize: viewMode === "tree" ? "100" : "25",
  });
  if (search.trim()) params.set("search", search.trim());
  if (unitType) params.set("unitType", unitType);
  if (status) params.set("status", status);
  if (parent) params.set("parentId", parent);
  if (applicable) params.set("category", applicable);
  const query = useIamWorkspace<Directory>(
    "configuration/organization?" + params,
  );

  const treeParams = new URLSearchParams();
  if (search.trim()) treeParams.set("search", search.trim());
  if (unitType) treeParams.set("unitType", unitType);
  if (status) treeParams.set("status", status);
  if (parent) treeParams.set("parentId", parent);
  if (applicable) treeParams.set("category", applicable);
  const treeQuery = useIamWorkspace<TreePayload>(
    "configuration/organization/tree" +
      (treeParams.toString() ? "?" + treeParams.toString() : ""),
    viewMode === "chart",
  );

  const parentParams = new URLSearchParams({
    pageSize: "25",
    page: String(parentPage),
    status: "active",
  });
  if (parentSearch.trim()) parentParams.set("search", parentSearch.trim());
  const parents = useIamWorkspace<Directory>(
    "configuration/organization?" + parentParams,
    editing !== undefined,
  );

  const units = query.data?.units ?? [];
  const treeRoots =
    search.trim() || unitType || status || parent || applicable
      ? units
      : units.filter(
          (unit) =>
            !unit.parentId ||
            !units.some((candidate) => candidate.id === unit.parentId),
        );

  const mergedTreeNodes = useMemo(() => {
    const map = new Map<string, OrganizationTreeNode>();
    for (const node of treeQuery.data?.nodes ?? []) map.set(node.id, node);
    for (const parentId of Object.keys(treeChildren)) {
      if (!expanded[parentId]) continue;
      for (const child of treeChildren[parentId] ?? []) {
        map.set(child.id, child);
      }
    }
    return [...map.values()];
  }, [treeQuery.data?.nodes, treeChildren, expanded]);

  useEffect(() => {
    if (!selectedUnitId && mergedTreeNodes.length) {
      setSelectedUnitId(mergedTreeNodes[0].id);
    }
  }, [mergedTreeNodes, selectedUnitId]);

  const selectedTreeNode = mergedTreeNodes.find(
    (node) => node.id === selectedUnitId,
  );

  useEffect(() => {
    if (!selectedUnitId || viewMode !== "chart") {
      setSelectedUnitImpact(undefined);
      return;
    }
    let active = true;
    iamRequest<UnitImpact>(
      client,
      "/iam/configuration/organization/" + selectedUnitId + "/impact",
    )
      .then((impact) => {
        if (active) setSelectedUnitImpact(impact);
      })
      .catch(() => {
        if (active) setSelectedUnitImpact(undefined);
      });
    return () => {
      active = false;
    };
  }, [client, selectedUnitId, viewMode]);

  async function toggleChartBranch(node: OrganizationTreeNode) {
    const next = !expanded[node.id];
    setExpanded((current) => ({ ...current, [node.id]: next }));
    if (next && !treeChildren[node.id] && node.activeChildren > 0) {
      setLoadingChildren((current) => ({ ...current, [node.id]: true }));
      try {
        const childParams = new URLSearchParams({ parentId: node.id });
        if (applicable) childParams.set("category", applicable);
        if (status) childParams.set("status", status);
        const result = await iamRequest<TreePayload>(
          client,
          "/iam/configuration/organization/tree?" + childParams,
        );
        setTreeChildren((current) => ({
          ...current,
          [node.id]: result.nodes,
        }));
      } catch (err) {
        setError(userError(err));
      } finally {
        setLoadingChildren((current) => ({ ...current, [node.id]: false }));
      }
    }
  }

  const graphData = useMemo(() => {
    const idSet = new Set(mergedTreeNodes.map((n) => n.id));
    const depthById = new Map<string, number>();
    const resolveDepth = (
      node: OrganizationTreeNode,
      seen = new Set<string>(),
    ): number => {
      if (depthById.has(node.id)) return depthById.get(node.id)!;
      if (
        !node.parentId ||
        !idSet.has(node.parentId) ||
        seen.has(node.parentId)
      ) {
        depthById.set(node.id, 0);
        return 0;
      }
      seen.add(node.id);
      const parentNode = mergedTreeNodes.find((n) => n.id === node.parentId);
      const d = parentNode ? resolveDepth(parentNode, seen) + 1 : 0;
      depthById.set(node.id, d);
      return d;
    };
    const canvasNodes: GraphCanvasNode[] = mergedTreeNodes.map((node) => ({
      id: node.id,
      label: node.name,
      subtitle: `${node.code} · ${unitTypeLabel(node.unitType, node.customType)} · ${node.identityCount} identities`,
      badge: node.archivedAt ? "Archived" : `${node.activeChildren} sub`,
      tone: node.archivedAt
        ? "danger"
        : (unitTones[node.unitType] ?? "neutral"),
      column: resolveDepth(node),
      icon: unitIcon(node.unitType),
      expandable: node.activeChildren > 0,
      expanded: Boolean(expanded[node.id]),
      onToggleExpand: () => void toggleChartBranch(node),
    }));
    const canvasEdges: GraphCanvasEdge[] = mergedTreeNodes
      .filter((node) => node.parentId && idSet.has(node.parentId))
      .map((node) => ({
        id: `${node.parentId}->${node.id}`,
        from: node.parentId!,
        to: node.id,
        active: !node.archivedAt,
      }));
    return { canvasNodes, canvasEdges };
  }, [mergedTreeNodes, expanded]);

  async function toggleNode(unit: Unit) {
    const next = !expanded[unit.id];
    setExpanded((current) => ({ ...current, [unit.id]: next }));
    if (next && !expandedChildren[unit.id] && unit.children > 0) {
      setLoadingChildren((current) => ({ ...current, [unit.id]: true }));
      try {
        const childParams = new URLSearchParams({
          page: "1",
          pageSize: "100",
          parentId: unit.id,
        });
        if (applicable) childParams.set("category", applicable);
        if (status) childParams.set("status", status);
        const result = await iamRequest<Directory>(
          client,
          "/iam/configuration/organization?" + childParams,
        );
        setExpandedChildren((current) => ({
          ...current,
          [unit.id]: result.units,
        }));
      } catch (error) {
        setError(userError(error));
      } finally {
        setLoadingChildren((current) => ({ ...current, [unit.id]: false }));
      }
    }
  }

  async function inspectUnit(unit: Unit) {
    setError("");
    try {
      const impact = await iamRequest<UnitImpact>(
        client,
        "/iam/configuration/organization/" + unit.id + "/impact",
      );
      setInspecting({ unit, impact });
    } catch (error) {
      setError(userError(error));
    }
  }

  function openEditUnit(unit: Unit) {
    setError("");
    setSelectedParent(
      unit.parentId
        ? {
            id: unit.parentId,
            name:
              unit.parentName ??
              units.find((candidate) => candidate.id === unit.parentId)?.name ??
              "Current parent",
          }
        : null,
    );
    setParentSearch("");
    setParentPage(1);
    setFormUnitType(unit.unitType);
    setEditing(unit);
  }

  function openEditFromTreeNode(node: OrganizationTreeNode) {
    openEditUnit({
      id: node.id,
      name: node.name,
      code: node.code,
      shortName: node.shortName,
      unitType: node.unitType,
      customType: node.customType ?? null,
      parentId: node.parentId,
      parentName:
        mergedTreeNodes.find((n) => n.id === node.parentId)?.name ?? null,
      description: node.description,
      applicableCategories: node.applicableCategories,
      archivedAt: node.archivedAt,
      revision: node.revision,
      children: node.activeChildren,
    });
  }

  function openCreateChildFromNode(node: OrganizationTreeNode) {
    setError("");
    setSelectedParent({ id: node.id, name: node.name });
    setParentSearch("");
    setParentPage(1);
    setFormUnitType("administrative_department");
    setEditing(null);
  }

  function renderTreeBranch(branch: Unit[], depth = 0): ReactNode {
    return (
      <ul className="iam-org-tree" role={depth === 0 ? "tree" : "group"}>
        {branch.map((unit) => {
          const isOpen = Boolean(expanded[unit.id]);
          const loadedKids =
            expandedChildren[unit.id] ??
            units.filter((candidate) => candidate.parentId === unit.id);
          return (
            <li
              key={unit.id}
              className="iam-org-tree-item"
              role="treeitem"
              aria-expanded={unit.children > 0 ? isOpen : undefined}
            >
              <div className="iam-org-tree-row">
                <div className="iam-org-tree-main">
                  {unit.children > 0 ? (
                    <Button
                      aria-label={
                        (isOpen ? "Collapse " : "Expand ") + unit.name
                      }
                      onClick={() => void toggleNode(unit)}
                    >
                      {isOpen ? "−" : "+"}
                    </Button>
                  ) : (
                    <span className="iam-org-tree-leaf" aria-hidden="true">
                      •
                    </span>
                  )}
                  <strong>{unit.name}</strong>
                  <span className="iam-muted">
                    {unit.code} ·{" "}
                    {unitTypeLabel(unit.unitType, unit.customType)} ·{" "}
                    {unit.archivedAt ? "Archived" : "Active"}
                  </span>
                </div>
                <div className="bulk-actions">
                  <Button onClick={() => void inspectUnit(unit)}>
                    Details
                  </Button>
                  {query.data?.canManage && !unit.archivedAt && (
                    <Button onClick={() => openEditUnit(unit)}>Edit</Button>
                  )}
                  {query.data?.canManage && (
                    <Button onClick={() => void reviewStatus(unit)}>
                      {unit.archivedAt ? "Reactivate" : "Archive"}
                    </Button>
                  )}
                </div>
              </div>
              {isOpen &&
                (loadingChildren[unit.id] ? (
                  <p className="iam-muted">Loading child units…</p>
                ) : loadedKids.length ? (
                  renderTreeBranch(loadedKids, depth + 1)
                ) : (
                  <p className="iam-muted">No child units in this view.</p>
                ))}
            </li>
          );
        })}
      </ul>
    );
  }

  async function reviewStatus(unit: Unit) {
    setError("");
    try {
      const impact = await iamRequest<
        NonNullable<typeof lifecycleReview>["impact"]
      >(client, "/iam/configuration/organization/" + unit.id + "/impact");
      setLifecycleReview({
        unit,
        action: unit.archivedAt ? "reactivate" : "archive",
        impact,
      });
    } catch (error) {
      setError(userError(error));
    }
  }

  async function changeStatus() {
    if (!lifecycleReview || lifecycleBusy) return;
    const { unit, action } = lifecycleReview;
    setError("");
    setLifecycleBusy(true);
    try {
      await iamRequest(
        client,
        "/iam/configuration/organization/" + unit.id + "/" + action,
        { method: "POST", body: { revision: unit.revision } },
      );
      setLifecycleReview(undefined);
      setTreeChildren({});
      setExpandedChildren({});
      await Promise.all([query.refetch(), treeQuery.refetch()]);
    } catch (error) {
      setError(userError(error));
    } finally {
      setLifecycleBusy(false);
    }
  }

  async function persistUnit(body: object, unit?: Unit | null) {
    setBusy(true);
    setError("");
    try {
      await iamRequest(
        client,
        "/iam/configuration/organization" + (unit ? "/" + unit.id : ""),
        {
          method: unit ? "PATCH" : "POST",
          body,
        },
      );
      setMaterialReview(undefined);
      setEditing(undefined);
      setTreeChildren({});
      setExpandedChildren({});
      await Promise.all([query.refetch(), treeQuery.refetch()]);
    } catch (error) {
      setError(userError(error));
    } finally {
      setBusy(false);
    }
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    const unitTypeValue = String(fields.get("unitType"));
    const customTypeValue =
      unitTypeValue === "other"
        ? String(fields.get("customType") ?? "").trim()
        : undefined;
    if (unitTypeValue === "other" && !customTypeValue) {
      setError("Specify the organizational unit type.");
      return;
    }
    const body = {
      name: String(fields.get("name")),
      code: String(fields.get("code")).toUpperCase(),
      shortName: String(fields.get("shortName")),
      unitType: unitTypeValue,
      ...(customTypeValue ? { customType: customTypeValue } : {}),
      parentId: String(fields.get("parentId")) || undefined,
      description: String(fields.get("description")),
      applicableCategories: fields.getAll("categories").map(String),
      ...(editing ? { revision: editing.revision } : {}),
    };
    if (
      editing &&
      (body.code !== editing.code ||
        body.unitType !== editing.unitType ||
        (body.parentId ?? null) !== editing.parentId ||
        [...body.applicableCategories].sort().join(",") !==
          [...editing.applicableCategories].sort().join(","))
    ) {
      setBusy(true);
      setError("");
      try {
        const impact = await iamRequest<UnitImpact>(
          client,
          "/iam/configuration/organization/" + editing.id + "/impact",
        );
        setMaterialReview({ unit: editing, body, impact });
      } catch (error) {
        setError(userError(error));
      } finally {
        setBusy(false);
      }
      return;
    }
    await persistUnit(body, editing);
  }

  async function exportOrganization() {
    setExporting(true);
    setError("");
    try {
      const blob = await iamRequest<Blob>(
        client,
        "/iam/configuration/organization/export?" + params,
        { method: "POST", download: true },
      );
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = "iam-organizational-structure.xlsx";
      link.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (error) {
      setError(userError(error));
    } finally {
      setExporting(false);
    }
  }

  const orgStats = useMemo(() => {
    const active = units.filter((u) => !u.archivedAt).length;
    const roots = units.filter((u) => !u.parentId).length;
    const totalCount = query.data?.count ?? units.length;
    return [
      { label: "Total units", value: totalCount, tone: "neutral" as const },
      { label: "Active visible", value: active, tone: "gain" as const },
      { label: "Top-level roots", value: roots, tone: "neutral" as const },
    ];
  }, [units, query.data?.count]);

  return (
    <div className="iam-page">
      <IamHeading
        title="Configuration"
        description="Manage institutional organizational hierarchy, permanent University ID conventions, and custom identity attributes."
        actions={
          query.data?.canManage && (
            <Button
              variant="primary"
              onClick={() => {
                setError("");
                setSelectedParent(null);
                setParentSearch("");
                setParentPage(1);
                setFormUnitType("institution");
                setEditing(null);
              }}
            >
              Create Unit
            </Button>
          )
        }
      />

      <section className="iam-panel iam-section">
        <div className="iam-panel-heading">
          <div>
            <h2>Organizational Structure</h2>
            <p className="iam-muted">
              Explore institutional schools, faculties, departments, and
              executive offices. Affiliations place identities structurally;
              authorization scopes are granted separately in Access Assignments.
            </p>
          </div>
          <div className="bulk-actions">
            <Button
              variant={viewMode === "chart" ? "primary" : undefined}
              onClick={() => setViewMode("chart")}
            >
              Hierarchy chart
            </Button>
            <Button
              variant={viewMode === "tree" ? "primary" : undefined}
              onClick={() => setViewMode("tree")}
            >
              Tree view
            </Button>
            <Button
              variant={viewMode === "table" ? "primary" : undefined}
              onClick={() => setViewMode("table")}
            >
              Table view
            </Button>
            {capabilities.data?.exportDirectory && (
              <Button
                disabled={exporting}
                onClick={() => void exportOrganization()}
              >
                {exporting ? "Preparing Excel…" : "Export filtered units"}
              </Button>
            )}
          </div>
        </div>

        <DiffMetricStrip items={orgStats} />

        {(() => {
          const activeFilterCount =
            (applicable ? 1 : 0) + (unitType ? 1 : 0) + (status ? 1 : 0);
          return (
            <>
              <div className="iam-toolbar iam-toolbar-directory org-toolbar">
                <label className="iam-search">
                  <Search size={15} strokeWidth={1.75} aria-hidden="true" />
                  <span className="sr-only">Search units</span>
                  <input
                    type="search"
                    placeholder="Search name, code, or short name"
                    value={search}
                    onChange={(event) => {
                      setSearch(event.target.value);
                      setPage(1);
                    }}
                  />
                </label>
                <div className="iam-toolbar-end">
                  {viewMode === "chart" && (
                    <GraphZoomControls
                      zoom={chartZoom}
                      onZoomChange={setChartZoom}
                      onFit={() => setChartFitSignal((n) => n + 1)}
                      fullscreen={chartFullscreen}
                      onToggleFullscreen={() =>
                        setChartFullscreen((value) => !value)
                      }
                    />
                  )}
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
                  aria-label="Filter organizational units"
                >
                  <header className="iam-sn-filter-header">
                    <div>
                      <strong>Filter units</strong>
                      <span className="iam-sn-filter-subtitle">
                        Narrow by identity category, unit type, or lifecycle
                        status
                      </span>
                    </div>
                    <button
                      type="button"
                      className="iam-close-btn"
                      aria-label="Close organizational filters"
                      onClick={() => setFiltersOpen(false)}
                    >
                      <X size={16} aria-hidden="true" />
                    </button>
                  </header>
                  <div className="iam-sn-form">
                    <div className="iam-details-grid">
                      <label className="field">
                        Applicable identity category
                        <select
                          value={applicable}
                          onChange={(event) => {
                            setApplicable(event.target.value);
                            setPage(1);
                          }}
                        >
                          <option value="">All authorized categories</option>
                          {Object.entries(categoryLabels).map(([id, label]) => (
                            <option key={id} value={id}>
                              {label}
                            </option>
                          ))}
                        </select>
                      </label>
                      <label className="field">
                        Type
                        <select
                          value={unitType}
                          onChange={(event) => {
                            setUnitType(event.target.value);
                            setPage(1);
                          }}
                        >
                          <option value="">All types</option>
                          {Object.entries(types).map(([id, label]) => (
                            <option key={id} value={id}>
                              {label}
                            </option>
                          ))}
                        </select>
                      </label>
                      <label className="field">
                        Status
                        <select
                          value={status}
                          onChange={(event) => {
                            setStatus(event.target.value);
                            setPage(1);
                          }}
                        >
                          <option value="">All statuses</option>
                          <option value="active">Active</option>
                          <option value="archived">Archived</option>
                        </select>
                      </label>
                    </div>
                    {activeFilterCount > 0 && (
                      <div className="iam-sn-footer">
                        <span className="iam-sn-limit-note">
                          {activeFilterCount} active{" "}
                          {activeFilterCount === 1 ? "filter" : "filters"}
                        </span>
                        <Button
                          type="button"
                          onClick={() => {
                            setApplicable("");
                            setUnitType("");
                            setStatus("");
                            setPage(1);
                          }}
                        >
                          Clear filters
                        </Button>
                      </div>
                    )}
                  </div>
                </section>
              )}
            </>
          );
        })()}

        {(parent || (treeQuery.data?.ancestors?.length ?? 0) > 0) && (
          <nav
            className="iam-breadcrumbs"
            aria-label="Organizational breadcrumbs"
          >
            <Button
              onClick={() => {
                setParent("");
                setPage(1);
              }}
            >
              All top-level units
            </Button>
            {treeQuery.data?.ancestors.map((crumb) => (
              <Button
                key={crumb.id}
                onClick={() => {
                  setParent(crumb.id);
                  setPage(1);
                }}
              >
                {crumb.name} ({crumb.code})
              </Button>
            ))}
          </nav>
        )}

        {error && editing === undefined && <Feedback>{error}</Feedback>}

        {viewMode === "chart" ? (
          <QueryState
            pending={treeQuery.isPending}
            error={treeQuery.error}
            retry={() => void treeQuery.refetch()}
          >
            <div className="iam-master-detail org-master-detail">
              <div className="org-chart-column">
                <InteractiveGraphCanvas
                  nodes={graphData.canvasNodes}
                  edges={graphData.canvasEdges}
                  direction="tb"
                  selectedId={selectedUnitId}
                  onSelect={(id) => setSelectedUnitId(id)}
                  showToolbar={false}
                  zoom={chartZoom}
                  onZoomChange={setChartZoom}
                  fullscreen={chartFullscreen}
                  onFullscreenChange={setChartFullscreen}
                  fitSignal={chartFitSignal}
                  ariaLabel="Interactive organizational hierarchy chart"
                  emptyLabel="No organizational units match this search."
                />
              </div>
              <aside
                className="iam-subpanel org-inspector-panel"
                aria-label="Selected organizational unit inspector"
              >
                {selectedTreeNode ? (
                  <div className="access-stack">
                    <div className="iam-panel-heading">
                      <div>
                        <small className="iam-muted">
                          {unitTypeLabel(
                            selectedTreeNode.unitType,
                            selectedTreeNode.customType,
                          )}
                        </small>
                        <h3>{selectedTreeNode.name}</h3>
                      </div>
                      <span
                        className={
                          selectedTreeNode.archivedAt
                            ? "iam-chip iam-chip-muted"
                            : "iam-chip iam-chip-ok"
                        }
                      >
                        {selectedTreeNode.archivedAt ? "Archived" : "Active"}
                      </span>
                    </div>
                    <dl className="org-inspector-facts">
                      <div>
                        <dt>Code / Short</dt>
                        <dd>
                          <code>{selectedTreeNode.code}</code> ·{" "}
                          {selectedTreeNode.shortName || "—"}
                        </dd>
                      </div>
                      <div>
                        <dt>Identities</dt>
                        <dd>
                          <Users size={13} aria-hidden="true" />{" "}
                          {selectedTreeNode.identityCount} primary ·{" "}
                          {selectedTreeNode.activeAffiliations} active
                        </dd>
                      </div>
                      <div>
                        <dt>Child units</dt>
                        <dd>
                          <GitBranch size={13} aria-hidden="true" />{" "}
                          {selectedTreeNode.activeChildren} active
                        </dd>
                      </div>
                      <div>
                        <dt>Categories</dt>
                        <dd>
                          {selectedTreeNode.applicableCategories
                            .map((category) => categoryLabels[category])
                            .join(", ")}
                        </dd>
                      </div>
                    </dl>
                    {selectedUnitImpact && (
                      <div className="org-inspector-deps">
                        <h4>Dependency summary</h4>
                        <UnitImpactDetails
                          impact={selectedUnitImpact}
                          compact
                        />
                      </div>
                    )}
                    <div className="bulk-actions">
                      {selectedTreeNode.activeChildren > 0 && (
                        <Button
                          onClick={() => {
                            setParent(selectedTreeNode.id);
                            setPage(1);
                          }}
                        >
                          Focus branch
                        </Button>
                      )}
                      {treeQuery.data?.canManage &&
                        !selectedTreeNode.archivedAt && (
                          <Button
                            onClick={() =>
                              openCreateChildFromNode(selectedTreeNode)
                            }
                          >
                            Add child unit
                          </Button>
                        )}
                      {treeQuery.data?.canManage &&
                        !selectedTreeNode.archivedAt && (
                          <Button
                            onClick={() =>
                              openEditFromTreeNode(selectedTreeNode)
                            }
                          >
                            Edit unit
                          </Button>
                        )}
                      {treeQuery.data?.canManage && (
                        <Button
                          onClick={() =>
                            void reviewStatus({
                              id: selectedTreeNode.id,
                              name: selectedTreeNode.name,
                              code: selectedTreeNode.code,
                              shortName: selectedTreeNode.shortName,
                              unitType: selectedTreeNode.unitType,
                              parentId: selectedTreeNode.parentId,
                              description: selectedTreeNode.description,
                              applicableCategories:
                                selectedTreeNode.applicableCategories,
                              archivedAt: selectedTreeNode.archivedAt,
                              revision: selectedTreeNode.revision,
                              children: selectedTreeNode.activeChildren,
                            })
                          }
                        >
                          {selectedTreeNode.archivedAt
                            ? "Reactivate"
                            : "Archive"}
                        </Button>
                      )}
                    </div>
                  </div>
                ) : (
                  <p className="iam-muted">
                    Select any node in the chart to inspect affiliations,
                    dependencies, and hierarchy controls.
                  </p>
                )}
              </aside>
            </div>
          </QueryState>
        ) : (
          <QueryState
            pending={query.isPending}
            error={query.error}
            retry={() => void query.refetch()}
          >
            {units.length ? (
              viewMode === "tree" ? (
                renderTreeBranch(treeRoots)
              ) : (
                <div className="iam-workspace-scroll">
                  <table className="iam-table">
                    <thead>
                      <tr>
                        <th>Name</th>
                        <th>Code</th>
                        <th>Type</th>
                        <th>Parent</th>
                        <th>Child units</th>
                        <th>Status</th>
                        <th>Actions</th>
                      </tr>
                    </thead>
                    <tbody>
                      {units.map((unit) => (
                        <tr key={unit.id}>
                          <th scope="row">{unit.name}</th>
                          <td>
                            <code>{unit.code}</code>
                          </td>
                          <td>
                            {unitTypeLabel(unit.unitType, unit.customType)}
                          </td>
                          <td>
                            {unit.parentName ??
                              units.find(
                                (candidate) => candidate.id === unit.parentId,
                              )?.name ??
                              "—"}
                          </td>
                          <td>
                            {unit.children > 0 ? (
                              <Button
                                onClick={() => {
                                  setParent(unit.id);
                                  setPage(1);
                                }}
                              >
                                {unit.children} children
                              </Button>
                            ) : (
                              "0"
                            )}
                          </td>
                          <td>{unit.archivedAt ? "Archived" : "Active"}</td>
                          <td>
                            <div className="bulk-actions">
                              <Button onClick={() => void inspectUnit(unit)}>
                                Details
                              </Button>
                              {query.data?.canManage && !unit.archivedAt && (
                                <Button onClick={() => openEditUnit(unit)}>
                                  Edit
                                </Button>
                              )}
                              {query.data?.canManage && (
                                <Button onClick={() => void reviewStatus(unit)}>
                                  {unit.archivedAt ? "Reactivate" : "Archive"}
                                </Button>
                              )}
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )
            ) : (
              <p>No organizational units match this search.</p>
            )}
            {query.data && viewMode === "table" && (
              <div className="iam-pagination">
                <span>
                  {query.data.count} units · Page {page} of{" "}
                  {Math.max(
                    1,
                    Math.ceil(query.data.count / query.data.pageSize),
                  )}
                </span>
                <Button disabled={page <= 1} onClick={() => setPage(page - 1)}>
                  Previous
                </Button>
                <Button
                  disabled={page * query.data.pageSize >= query.data.count}
                  onClick={() => setPage(page + 1)}
                >
                  Next
                </Button>
              </div>
            )}
          </QueryState>
        )}
      </section>

      <UniversityIdRules />
      <AttributeConfiguration
        enabled={Boolean(identity.data?.manageIdentityAttributes)}
      />

      {editing !== undefined && (
        <Dialog
          title={
            editing ? "Edit organizational unit" : "Create organizational unit"
          }
          className="iam-dialog org-unit-dialog"
          onClose={() => {
            if (!busy) setEditing(undefined);
          }}
        >
          <form
            key={editing?.id ?? selectedParent?.id ?? "create"}
            onSubmit={(event) => void save(event)}
            className="access-stack"
          >
            <div className="iam-details-grid">
              <label className="field">
                Name
                <input
                  name="name"
                  required
                  maxLength={120}
                  defaultValue={editing?.name}
                />
              </label>
              <label className="field">
                Code
                <input
                  name="code"
                  required
                  maxLength={32}
                  pattern="[A-Za-z0-9][A-Za-z0-9_-]*"
                  defaultValue={editing?.code}
                />
              </label>
              <label className="field">
                Short name
                <input
                  name="shortName"
                  required
                  maxLength={32}
                  defaultValue={editing?.shortName}
                />
              </label>
              <label className="field">
                Type
                <select
                  name="unitType"
                  value={formUnitType}
                  onChange={(event) => setFormUnitType(event.target.value)}
                >
                  {Object.entries(types).map(([id, label]) => (
                    <option key={id} value={id}>
                      {label}
                    </option>
                  ))}
                </select>
              </label>
              {formUnitType === "other" && (
                <label className="field">
                  Specify type
                  <input
                    name="customType"
                    required
                    maxLength={80}
                    placeholder="e.g. Research center, Hostel, Library"
                    defaultValue={editing?.customType ?? ""}
                  />
                </label>
              )}
              <label className="field">
                Search parent units
                <input
                  type="search"
                  value={parentSearch}
                  maxLength={120}
                  onChange={(event) => {
                    setParentSearch(event.target.value);
                    setParentPage(1);
                  }}
                />
              </label>
              <label className="field">
                Parent
                <select
                  name="parentId"
                  value={selectedParent?.id ?? ""}
                  onChange={(event) => {
                    const id = event.target.value;
                    const found = parents.data?.units.find(
                      (unit) => unit.id === id,
                    );
                    setSelectedParent(
                      id
                        ? {
                            id,
                            name:
                              found?.name ??
                              selectedParent?.name ??
                              "Selected parent",
                          }
                        : null,
                    );
                  }}
                >
                  <option value="">No parent</option>
                  {selectedParent &&
                    !parents.data?.units.some(
                      (unit) => unit.id === selectedParent.id,
                    ) && (
                      <option value={selectedParent.id}>
                        {selectedParent.name}
                      </option>
                    )}
                  {(parents.data?.units ?? [])
                    .filter(
                      (unit) => !unit.archivedAt && unit.id !== editing?.id,
                    )
                    .map((unit) => (
                      <option key={unit.id} value={unit.id}>
                        {unit.name} · {unit.code}
                      </option>
                    ))}
                </select>
              </label>
            </div>
            {parents.data && parents.data.count > parents.data.pageSize && (
              <div className="bulk-actions">
                <span>
                  {parents.data.count} matching units · Page {parentPage}
                </span>
                <Button
                  disabled={parentPage <= 1}
                  onClick={() => setParentPage(parentPage - 1)}
                >
                  Previous parents
                </Button>
                <Button
                  disabled={
                    parentPage * parents.data.pageSize >= parents.data.count
                  }
                  onClick={() => setParentPage(parentPage + 1)}
                >
                  Next parents
                </Button>
              </div>
            )}
            {parents.isError && <Feedback>{userError(parents.error)}</Feedback>}
            <label className="field">
              Description
              <input
                name="description"
                maxLength={500}
                defaultValue={editing?.description ?? ""}
              />
            </label>
            <fieldset>
              <legend>Applicable identity categories</legend>
              <div className="iam-inline-chips">
                {Object.entries(categoryLabels).map(([id, label]) => (
                  <label key={id} className="access-choice">
                    <input
                      type="checkbox"
                      name="categories"
                      value={id}
                      defaultChecked={editing?.applicableCategories.includes(
                        id as IdentityCategory,
                      )}
                    />{" "}
                    {label}
                  </label>
                ))}
              </div>
            </fieldset>
            {error && <Feedback>{error}</Feedback>}
            <div className="iam-form-actions">
              <Button disabled={busy} onClick={() => setEditing(undefined)}>
                Cancel
              </Button>
              <Button type="submit" variant="primary" disabled={busy}>
                {busy ? "Saving…" : editing ? "Save Unit" : "Create Unit"}
              </Button>
            </div>
          </form>
        </Dialog>
      )}
      {materialReview && (
        <Dialog
          title={"Review changes to " + materialReview.unit.name}
          className="iam-dialog"
          onClose={() => {
            if (!busy) setMaterialReview(undefined);
          }}
        >
          <p>University IDs already issued keep their original values.</p>
          <div className="iam-workspace-scroll">
            <table className="iam-table">
              <thead>
                <tr>
                  <th>Field</th>
                  <th>Before</th>
                  <th>After</th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <th scope="row">Code</th>
                  <td>{materialReview.unit.code}</td>
                  <td>{materialReview.body.code}</td>
                </tr>
                <tr>
                  <th scope="row">Type</th>
                  <td>
                    {unitTypeLabel(
                      materialReview.unit.unitType,
                      materialReview.unit.customType,
                    )}
                  </td>
                  <td>
                    {unitTypeLabel(
                      materialReview.body.unitType,
                      materialReview.body.customType,
                    )}
                  </td>
                </tr>
                <tr>
                  <th scope="row">Parent</th>
                  <td>
                    {materialReview.unit.parentName ??
                      materialReview.unit.parentId ??
                      "Top-level unit"}
                  </td>
                  <td>
                    {selectedParent?.name ??
                      materialReview.body.parentId ??
                      "Top-level unit"}
                  </td>
                </tr>
                <tr>
                  <th scope="row">Categories</th>
                  <td>
                    {materialReview.unit.applicableCategories
                      .map((c) => categoryLabels[c])
                      .join(", ")}
                  </td>
                  <td>
                    {materialReview.body.applicableCategories
                      .map((c) => categoryLabels[c as IdentityCategory] ?? c)
                      .join(", ")}
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
          <UnitImpactDetails impact={materialReview.impact} />
          {error && <Feedback>{error}</Feedback>}
          <div className="iam-form-actions">
            <Button
              disabled={busy}
              onClick={() => setMaterialReview(undefined)}
            >
              Back to edit
            </Button>
            <Button
              disabled={busy}
              variant="primary"
              onClick={() =>
                void persistUnit(materialReview.body, materialReview.unit)
              }
            >
              Apply changes
            </Button>
          </div>
        </Dialog>
      )}
      {lifecycleReview && (
        <Dialog
          className="iam-dialog"
          title={
            (lifecycleReview.action === "archive"
              ? "Archive "
              : "Reactivate ") + lifecycleReview.unit.name
          }
          onClose={() => {
            if (!lifecycleBusy) setLifecycleReview(undefined);
          }}
        >
          <p>Dependency counts reflect your authorized scope.</p>
          <UnitImpactDetails impact={lifecycleReview.impact} />
          {error && <Feedback>{error}</Feedback>}
          <div className="iam-form-actions">
            <Button
              disabled={lifecycleBusy}
              onClick={() => setLifecycleReview(undefined)}
            >
              Cancel
            </Button>
            <Button
              disabled={lifecycleBusy}
              variant="primary"
              onClick={() => void changeStatus()}
            >
              {lifecycleReview.action === "archive"
                ? "Archive unit"
                : "Reactivate unit"}
            </Button>
          </div>
        </Dialog>
      )}
      {inspecting && (
        <Dialog
          className="iam-dialog"
          title={inspecting.unit.name + " · Unit details"}
          onClose={() => setInspecting(undefined)}
        >
          <dl className="iam-data-list">
            <div>
              <dt>Code</dt>
              <dd>{inspecting.unit.code}</dd>
            </div>
            <div>
              <dt>Short name</dt>
              <dd>{inspecting.unit.shortName || "—"}</dd>
            </div>
            <div>
              <dt>Type</dt>
              <dd>
                {unitTypeLabel(
                  inspecting.unit.unitType,
                  inspecting.unit.customType,
                )}
              </dd>
            </div>
            <div>
              <dt>Parent unit</dt>
              <dd>{inspecting.unit.parentName ?? "Top-level unit"}</dd>
            </div>
            <div>
              <dt>Applicable categories</dt>
              <dd>
                {inspecting.unit.applicableCategories
                  .map((category) => categoryLabels[category])
                  .join(", ")}
              </dd>
            </div>
            <div>
              <dt>Status</dt>
              <dd>{inspecting.unit.archivedAt ? "Archived" : "Active"}</dd>
            </div>
            {inspecting.unit.description && (
              <div>
                <dt>Description</dt>
                <dd>{inspecting.unit.description}</dd>
              </div>
            )}
          </dl>
          <h3>Dependencies in authorized scope</h3>
          <UnitImpactDetails impact={inspecting.impact} />
          <div className="iam-form-actions">
            <Button variant="primary" onClick={() => setInspecting(undefined)}>
              Close
            </Button>
          </div>
        </Dialog>
      )}
    </div>
  );
}
