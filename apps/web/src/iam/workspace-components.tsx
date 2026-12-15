import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, ChevronLeft, ChevronRight, Search } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { Link, useSearchParams } from "react-router";
import { Button, Feedback, Loading } from "../components/ui";
import { iamRequest, userError } from "./api";
import "./users.css";
import "./workspace.css";

export function useIamWorkspace<T>(
  path: string,
  enabled = true,
  staleTime = 0,
) {
  const client = useQueryClient();
  return useQuery({
    queryKey: ["iam", "workspace", path],
    enabled,
    retry: false,
    staleTime,
    queryFn: ({ signal }) => iamRequest<T>(client, "/iam/" + path, { signal }),
  });
}

export function IamHeading({
  title,
  description,
  actions,
  back,
}: {
  title: string;
  description?: string;
  actions?: ReactNode;
  back?: { to: string; label: string };
}) {
  return (
    <header className="iam-header iam-workspace-header">
      <div>
        {back ? (
          <Link className="iam-back" to={back.to}>
            <ArrowLeft size={15} strokeWidth={1.75} aria-hidden="true" />{" "}
            {back.label}
          </Link>
        ) : (
          <p className="iam-module">Fusion IAM</p>
        )}
        <h1>{title}</h1>
        {description && <p>{description}</p>}
      </div>
      {actions}
    </header>
  );
}

export function QueryState({
  pending,
  error,
  retry,
  children,
}: {
  pending: boolean;
  error: Error | null;
  retry: () => void;
  children: ReactNode;
}) {
  if (error)
    return (
      <div className="iam-panel iam-section">
        <Feedback>{userError(error)}</Feedback>
        <Button onClick={retry}>Try again</Button>
      </div>
    );
  if (pending) return <Loading />;
  return children;
}

export function useWorkspaceFilters(keys: readonly string[]) {
  const [params, setParams] = useSearchParams();
  const page = Math.max(
    1,
    Math.min(10000, Math.trunc(Number(params.get("page"))) || 1),
  );
  const request = new URLSearchParams();
  for (const key of keys) {
    const value = params.get(key);
    if (value) request.set(key, value);
  }
  if (page > 1) request.set("page", String(page));
  function update(values: Record<string, string>, replace = false) {
    setParams(
      (previous) => {
        const next = new URLSearchParams(previous);
        if (!("page" in values)) next.delete("page");
        for (const [key, value] of Object.entries(values)) {
          if (value) next.set(key, value);
          else next.delete(key);
        }
        return next;
      },
      { replace },
    );
  }
  return { params, page, request, update };
}

export function SearchBox({
  label,
  value,
  onChange,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
}) {
  const [draft, setDraft] = useState(value);
  useEffect(() => setDraft(value), [value]);
  useEffect(() => {
    if (draft === value) return;
    const timer = window.setTimeout(() => onChange(draft), 110);
    return () => window.clearTimeout(timer);
  }, [draft, value, onChange]);
  return (
    <label className="field">
      <span>{label}</span>
      <div className="relative flex items-center w-full min-w-0">
        <Search
          size={14}
          strokeWidth={1.75}
          aria-hidden="true"
          className="text-muted-foreground absolute left-2.5 pointer-events-none"
        />
        <input
          type="search"
          value={draft}
          maxLength={120}
          className="pl-8 pr-2.5 w-full"
          onChange={(event) => setDraft(event.currentTarget.value)}
        />
      </div>
    </label>
  );
}

export function SelectFilter({
  label,
  value,
  onChange,
  children,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  children: ReactNode;
}) {
  return (
    <label className="field">
      <span>{label}</span>
      <select
        aria-label={label}
        value={value}
        onChange={(event) => onChange(event.currentTarget.value)}
      >
        {children}
      </select>
    </label>
  );
}

export function WorkspacePager({
  count,
  page,
  pageSize,
  onPage,
  onPageSize,
  pageSizeOptions = [10, 25, 50],
  noun,
}: {
  count: number;
  page: number;
  pageSize: number;
  onPage: (page: number) => void;
  onPageSize?: (pageSize: number) => void;
  pageSizeOptions?: readonly number[];
  noun: string;
}) {
  const pages = Math.max(1, Math.ceil(count / pageSize));
  return (
    <nav
      className="iam-pagination iam-workspace-pager"
      aria-label={noun + " pagination"}
    >
      <div className="flex flex-wrap items-center gap-3">
        <span role="status">
          {count.toLocaleString()} {count === 1 ? noun.replace(/s$/, "") : noun}
        </span>
        {onPageSize && (
          <label className="iam-select">
            <span>Rows</span>
            <select
              aria-label={noun + " rows per page"}
              value={String(pageSize)}
              onChange={(event) =>
                onPageSize(Number(event.currentTarget.value))
              }
            >
              {pageSizeOptions.map((option) => (
                <option key={option} value={String(option)}>
                  {option}
                </option>
              ))}
            </select>
          </label>
        )}
      </div>
      <div>
        <Button
          disabled={page <= 1}
          onClick={() => onPage(page - 1)}
          aria-label="Previous page"
        >
          <ChevronLeft size={15} strokeWidth={1.75} aria-hidden="true" />
        </Button>
        <span>
          Page {page} of {pages}
        </span>
        <Button
          disabled={page >= Math.min(pages, 10000)}
          onClick={() => onPage(page + 1)}
          aria-label="Next page"
        >
          <ChevronRight size={15} strokeWidth={1.75} aria-hidden="true" />
        </Button>
      </div>
    </nav>
  );
}

export function ScrollTable({
  label,
  children,
}: {
  label: string;
  children: ReactNode;
}) {
  return (
    <div
      className="iam-workspace-scroll"
      role="region"
      aria-label={label}
      tabIndex={0}
    >
      <table className="iam-table" aria-label={label}>
        {children}
      </table>
    </div>
  );
}

export function WorkflowSteps({
  steps,
}: {
  steps: {
    label: string;
    state: "done" | "current" | "pending";
    jump?: () => void;
  }[];
}) {
  return (
    <ol className="iam-workflow-steps" aria-label="Workflow progress">
      {steps.map(({ label, state, jump }, position) => (
        <li
          key={label}
          data-state={state}
          aria-current={state === "current" ? "step" : undefined}
        >
          {position > 0 && <ChevronRight size={14} aria-hidden="true" />}
          {jump ? (
            <button type="button" onClick={jump}>
              {label}
            </button>
          ) : (
            <span>{label}</span>
          )}
        </li>
      ))}
    </ol>
  );
}
