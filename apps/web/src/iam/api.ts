import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { QueryClient } from "@tanstack/react-query";
import type {
  AccountStatus,
  IdentityCategory,
  UserAction,
  UserDetail,
  UserDirectory,
} from "@great/shared";
import { AuthError, observeFailure } from "../auth";

export const categoryLabels: Record<IdentityCategory, string> = {
  staff: "Staff",
  faculty: "Faculty",
  executive: "Executive",
  student: "Student",
  parent: "Parent",
};
export const categoryTabs: Record<IdentityCategory, string> = {
  staff: "Staff",
  faculty: "Faculty",
  executive: "Executives",
  student: "Students",
  parent: "Parents",
};
export const statusLabels: Record<AccountStatus, string> = {
  active: "Active",
  suspended: "Suspended",
  deactivated: "Deactivated",
};
export const actionLabels: Record<UserAction, string> = {
  edit: "Edit User",
  reset: "Reset Password",
  suspend: "Suspend User",
  reactivate: "Reactivate User",
  deactivate: "Deactivate User",
  hide: "Hide from directory",
  unhide: "Unhide from directory",
};
export const userRoot = "/iam/users";
export const userHref = (id: string) => userRoot + "/" + encodeURIComponent(id);
export const directoryKey = ["iam", "users"];

export class UserRequestError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly field?: string,
  ) {
    super(message);
  }
}

export async function usersRequest<T>(
  client: QueryClient,
  path = "",
  options: {
    method?: "POST" | "PATCH";
    body?: object;
    signal?: AbortSignal;
  } = {},
): Promise<T> {
  return iamRequest<T>(client, userRoot + path, options);
}

export async function iamRequest<T>(
  client: QueryClient,
  path: string,
  options: {
    method?: "POST" | "PATCH" | "DELETE";
    body?: object;
    signal?: AbortSignal;
    download?: boolean;
  } = {},
): Promise<T> {
  const response = await fetch("/api" + path, {
    method: options.method ?? "GET",
    credentials: "same-origin",
    cache: "no-store",
    signal: options.signal,
    ...(options.body
      ? {
          headers: { "content-type": "application/json" },
          body: JSON.stringify(options.body),
        }
      : {}),
  });
  if (!response.ok) {
    if (response.status === 401 || response.status === 403)
      observeFailure(client, new AuthError(response.status, 0));
    const payload =
      response.status < 500 ? await response.json().catch(() => null) : null;
    const message =
      typeof payload?.message === "string" ? payload.message : undefined;
    throw new UserRequestError(
      response.status,
      message ?? "We couldn’t complete the request. Try again.",
      payload?.field,
    );
  }
  return response.status === 204
    ? (undefined as T)
    : ((await (options.download ? response.blob() : response.json())) as T);
}
export function useDirectory(params = "", enabled = true) {
  const client = useQueryClient();
  return useQuery({
    queryKey: [...directoryKey, params],
    queryFn: ({ signal }) =>
      usersRequest<UserDirectory>(client, params ? "?" + params : "", {
        signal,
      }),
    enabled,
    staleTime: 30_000,
    retry: false,
    placeholderData: (previous) => previous,
  });
}
export function useUser(id: string, enabled = true) {
  const client = useQueryClient();
  return useQuery({
    queryKey: ["iam", "user", id],
    queryFn: ({ signal }) =>
      usersRequest<UserDetail>(client, "/" + encodeURIComponent(id), {
        signal,
      }),
    enabled,
    staleTime: 30_000,
    retry: false,
  });
}
export function userError(error: unknown) {
  return error instanceof UserRequestError
    ? error.message
    : "We couldn’t complete the request. Try again.";
}
