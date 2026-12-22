import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { BulkOperation } from "@great/shared";
import { useState } from "react";
import { Button, Dialog, Feedback, Loading } from "../components/ui";
import { iamRequest, userError } from "./api";
import { bulkKey, bulkRoot } from "./bulk-api";
import { BulkInputGrid } from "./bulk-input-grid";

type DraftRecordPage = {
  items: string[][];
  fields: string[];
  excludedRows: number[];
  total: number;
  pageSize: number;
  revision: string;
};

export function DraftRecordEditor({
  id,
  operation,
  close,
  sync,
}: {
  id: string;
  operation: BulkOperation;
  close: () => void;
  sync: () => Promise<void>;
}) {
  const client = useQueryClient();
  const [page, setPage] = useState(1);
  const [edited, setEdited] = useState<string[][]>();
  const [excluded, setExcluded] = useState<number[]>();
  const [saved, setSaved] = useState<DraftRecordPage>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const path = bulkRoot + "/drafts/" + id + "/records";
  const current = useQuery({
    queryKey: [...bulkKey, "draft-records", id, page],
    queryFn: ({ signal }) =>
      iamRequest<DraftRecordPage>(client, path + "?page=" + page, { signal }),
    retry: false,
    staleTime: 0,
  });
  const records = saved ?? current.data;

  function move(next: number) {
    setSaved(undefined);
    setPage(next);
  }

  async function save() {
    if (!records || (!edited && !excluded)) return;
    setBusy(true);
    setError("");
    try {
      const response = await iamRequest<DraftRecordPage>(client, path, {
        method: "PATCH",
        body: {
          page,
          revision: records.revision,
          grid: edited ?? records.items,
          excludedRows: excluded ?? records.excludedRows,
        },
      });
      setSaved(response);
      setEdited(undefined);
      setExcluded(undefined);
      void client.invalidateQueries({
        queryKey: [...bulkKey, "draft-records", id],
      });
    } catch (error) {
      setError(userError(error));
    } finally {
      setBusy(false);
    }
  }

  async function finish() {
    if (busy || edited || excluded) return;
    setBusy(true);
    try {
      await sync();
      close();
    } catch (error) {
      setError(userError(error));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog
      title="Saved draft records"
      onClose={() => void finish()}
      className="bulk-grid-dialog"
    >
      {current.isPending && <Loading label="Loading the draft page…" />}
      {(error || current.isError) && (
        <Feedback>{error || userError(current.error)}</Feedback>
      )}
      {records && (
        <>
          <BulkInputGrid
            key={page}
            rows={edited ?? records.items}
            operation={operation}
            extraHeadings={records.fields}
            change={setEdited}
            expand={false}
            excludedRows={excluded ?? records.excludedRows}
            setExcludedRows={setExcluded}
          />
          {edited || excluded ? (
            <div className="bulk-actions">
              <Button
                type="button"
                disabled={busy || (edited?.length ?? 0) > records.pageSize}
                onClick={() => void save()}
              >
                Save this page
              </Button>
              <Button
                type="button"
                disabled={busy}
                onClick={() => {
                  setEdited(undefined);
                  setExcluded(undefined);
                }}
              >
                Discard page edits
              </Button>
              {(edited?.length ?? 0) > records.pageSize && (
                <Feedback>Keep up to 100 records per draft page.</Feedback>
              )}
            </div>
          ) : (
            <div className="bulk-actions">
              <Button
                type="button"
                disabled={page === 1}
                onClick={() => move(page - 1)}
              >
                Previous draft page
              </Button>
              <span>
                Draft page {page} of{" "}
                {Math.max(1, Math.ceil(records.total / records.pageSize))}
              </span>
              <Button
                type="button"
                disabled={page * records.pageSize >= records.total}
                onClick={() => move(page + 1)}
              >
                Next draft page
              </Button>
            </div>
          )}
        </>
      )}
      <Button
        type="button"
        disabled={busy || Boolean(edited || excluded)}
        onClick={() => void finish()}
      >
        Return to operation
      </Button>
      {(edited || excluded) && (
        <p>Save or discard page edits before returning to the operation.</p>
      )}
    </Dialog>
  );
}
