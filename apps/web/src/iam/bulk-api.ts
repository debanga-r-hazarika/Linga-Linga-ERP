import {
  useQuery,
  useQueryClient,
  type QueryClient,
} from "@tanstack/react-query";
import type {
  BulkCapabilities,
  BulkOperation,
  BulkStatus,
} from "@great/shared";
import { iamRequest } from "./api";

export const bulkRoot = "/iam/bulk";
export const bulkKey = ["iam", "bulk"];
export const bulkLabels: Record<BulkOperation, string> = {
  create: "Create Users",
  update: "Update Users",
  grant: "Assign Access",
  revoke: "Remove Access",
  reset: "Reset Passwords",
  suspend: "Suspend Users",
  reactivate: "Reactivate Users",
  deactivate: "Deactivate Users",
};
export const consequences: Record<BulkOperation, string> = {
  create:
    "Create accounts with Default Access for their category. Each user changes their temporary password at first sign-in.",
  update: "Update users’ full names.",
  grant:
    "Give users the permissions in the selected profile within the chosen scope and validity period.",
  revoke:
    "Remove the specified direct assignments. Temporary access based on those assignments also ends.",
  reset:
    "Replace passwords, end existing sessions and require users to change their temporary passwords.",
  suspend:
    "Block sign-in and end existing sessions. Access assignments are retained.",
  reactivate: "Restore sign-in for eligible suspended or deactivated accounts.",
  deactivate:
    "Block sign-in, end existing sessions and revoke current and scheduled access assignments.",
};
export const batchLabels: Record<BulkStatus, string> = {
  ready: "Ready to process",
  processing: "Processing",
  completed: "Completed",
  completed_with_errors: "Completed with errors",
  interrupted: "Interrupted",
  canceled: "Canceled",
};

export function useBulkCapabilities(enabled = true) {
  const client = useQueryClient();
  return useQuery({
    queryKey: [...bulkKey, "operations"],
    queryFn: ({ signal }) =>
      iamRequest<BulkCapabilities>(client, bulkRoot + "/operations", {
        signal,
      }),
    staleTime: 30_000,
    enabled,
    retry: false,
  });
}

export async function bulkDownload(
  client: QueryClient,
  path: string,
  name: string,
  body?: object,
) {
  const blob = await iamRequest<Blob>(client, bulkRoot + path, {
    download: true,
    method: body ? "POST" : undefined,
    body,
  });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1_000);
}

export function encodeWorkbook(file: File, allowCsv = false) {
  if (
    !(allowCsv ? /\.(xlsx|csv)$/iu : /\.xlsx$/iu).test(file.name) ||
    file.size > 1_500_000
  )
    return Promise.reject(
      new Error(
        allowCsv
          ? "Choose an Excel or CSV file up to 1.5 MB."
          : "Choose an .xlsx workbook up to 1.5 MB.",
      ),
    );
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(",", 2)[1]!);
    reader.onerror = () =>
      reject(new Error("The workbook could not be read. Choose it again."));
    reader.readAsDataURL(file);
  });
}
