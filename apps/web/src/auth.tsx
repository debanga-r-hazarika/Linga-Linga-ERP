import {
  useMutation,
  useIsMutating,
  useQuery,
  useQueryClient,
  type QueryClient,
} from "@tanstack/react-query";
import { useEffect } from "react";
import type { CurrentIdentity, SessionState } from "@great/shared";

const sessionKey = ["auth", "session"];
const transitionKey = ["auth", "transition"];
export const identityKey = ["account", "identity"];
export const sessionsKey = ["account", "sessions"];
const noticeKey = ["auth", "notice"];
const updates =
  typeof BroadcastChannel === "function"
    ? new BroadcastChannel("great-erp.auth-change")
    : null;

export type OwnedSession = {
  id: string;
  createdAt: string;
  expiresAt: string;
  current: boolean;
};
export class AuthError extends Error {
  constructor(
    readonly status: number,
    readonly retryAfter: number,
  ) {
    super("Authentication request failed");
  }
}
async function request<T>(
  path: string,
  options: { body?: object; post?: boolean; signal?: AbortSignal } = {},
): Promise<T> {
  const result = await fetch("/api/auth/" + path, {
    method: options.body || options.post ? "POST" : "GET",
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
  if (!result.ok)
    throw new AuthError(
      result.status,
      Number(result.headers.get("retry-after")) || 60,
    );
  return result.status === 204
    ? (undefined as T)
    : ((await result.json()) as T);
}
function clearAccount(client: QueryClient) {
  client.removeQueries({ predicate: (query) => query.queryKey[0] !== "auth" });
}
export function observeFailure(client: QueryClient, error: unknown) {
  if (error instanceof AuthError && error.status === 401) {
    clearAccount(client);
    client.setQueryData(sessionKey, null);
  } else if (error instanceof AuthError && error.status === 403) {
    void client.invalidateQueries({ queryKey: sessionKey });
  }
}
export function useSessionEvents() {
  const client = useQueryClient();
  useEffect(() => {
    function refresh() {
      clearAccount(client);
      void client.invalidateQueries({ queryKey: sessionKey });
    }
    updates?.addEventListener("message", refresh);
    return () => updates?.removeEventListener("message", refresh);
  }, [client]);
}
export function useAuthentication() {
  const client = useQueryClient();
  const state = useQuery({
    queryKey: sessionKey,
    staleTime: 30_000,
    retry: false,
    refetchOnWindowFocus: "always",
    queryFn: async ({ signal }) => {
      try {
        return await request<SessionState>("session-state", { signal });
      } catch (error) {
        if (error instanceof AuthError && error.status === 401) {
          clearAccount(client);
          return null;
        }
        throw error;
      }
    },
  });
  const mutation = useMutation({
    mutationKey: transitionKey,
    gcTime: 0,
    scope: { id: "authentication" },
    mutationFn: async (action: () => Promise<SessionState | null>) => {
      await client.cancelQueries();
      try {
        const data = await action();
        clearAccount(client);
        client.setQueryData(sessionKey, data);
        updates?.postMessage("changed");
        return data;
      } catch (error) {
        observeFailure(client, error);
        throw error;
      }
    },
  });
  const transitioning = useIsMutating({ mutationKey: transitionKey }) > 0;
  async function transition(action: () => Promise<SessionState | null>) {
    try {
      return await mutation.mutateAsync(action);
    } finally {
      mutation.reset();
    }
  }
  return {
    state,
    transitioning,
    passwordChanged: client.getQueryData<boolean>(noticeKey),
    signIn: (username: string, password: string, rememberMe: boolean) =>
      transition(() => {
        client.removeQueries({ queryKey: noticeKey });
        return request<SessionState>("sign-in/username", {
          body: { username, password, rememberMe },
        });
      }),
    signOut: (all = false) =>
      transition(async () => {
        try {
          await request(all ? "sign-out-all" : "sign-out", { post: true });
        } catch (error) {
          if (!(error instanceof AuthError && error.status === 401))
            throw error;
        }
        return null;
      }),
    changePassword: (currentPassword: string, newPassword: string) =>
      transition(async () => {
        await request("password", { body: { currentPassword, newPassword } });
        client.setQueryData(noticeKey, true);
        return null;
      }),
    revokeSession: (session: OwnedSession) => {
      const revoke = () =>
        request<void>(
          "sessions/" + encodeURIComponent(session.id) + "/revoke",
          { post: true },
        );
      if (session.current)
        return transition(async () => {
          await revoke();
          return null;
        });
      return revoke().then(
        () => client.invalidateQueries({ queryKey: sessionsKey }),
        (error) => {
          observeFailure(client, error);
          if (error instanceof AuthError && error.status === 404)
            void client.invalidateQueries({ queryKey: sessionsKey });
          throw error;
        },
      );
    },
  };
}
export function useIdentity() {
  const client = useQueryClient();
  return useQuery({
    queryKey: identityKey,
    queryFn: ({ signal }) =>
      request<CurrentIdentity>("identity", { signal }).catch((error) => {
        observeFailure(client, error);
        throw error;
      }),
  });
}
export function useOwnedSessions(accountId: string) {
  const client = useQueryClient();
  return useQuery({
    queryKey: [...sessionsKey, accountId],
    queryFn: ({ signal }) =>
      request<OwnedSession[]>("sessions", { signal }).catch((error) => {
        observeFailure(client, error);
        throw error;
      }),
  });
}
