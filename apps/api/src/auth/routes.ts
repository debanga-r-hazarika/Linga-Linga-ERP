import { iamWorkspaceCapabilities } from "../iam/workspace.js";
import type { CurrentIdentity, SessionState } from "@great/shared";
import { randomUUID } from "node:crypto";
import { betterAuth } from "better-auth";
import { username } from "better-auth/plugins";
import { fromNodeHeaders } from "better-auth/node";
import { hashPassword, verifyPassword } from "better-auth/crypto";
import { drizzleAdapter } from "@better-auth/drizzle-adapter";
import {
  account,
  createDatabase,
  type DatabaseTransaction,
  identity,
  protectedAuthority,
  session,
  user,
  verification,
} from "@great/database";
import { and, eq, gt } from "@great/database";
import type { FastifyInstance, FastifyRequest } from "fastify";
import type { authConfig } from "./config.js";
import { loginLimiter } from "./limiter.js";
import {
  builtinAuthorization,
  resolveAccess,
  type EffectiveAccess,
} from "../iam/access.js";
import type { BuiltinEntitlement } from "../iam/catalogue.js";
import { bulkOperations } from "../iam/bulk-input.js";

const day = 86_400;
const path = "/api/auth";
export const usernamePattern = /^[a-z0-9][a-z0-9._-]{2,31}$/;
export function normalizeUsername(value: unknown) {
  if (typeof value !== "string") return "";
  const trimmed = value.trim();
  return /^[A-Za-z0-9._-]+$/.test(trimmed) ? trimmed.toLowerCase() : "";
}
export const validPassword = (value: unknown): value is string =>
  typeof value === "string" && [...value].length >= 8 && value.length <= 256;
export async function hashTemporaryPassword(value: unknown) {
  if (!validPassword(value))
    throw new Error("Temporary password must have 8–256 characters");
  return hashPassword(value);
}
const error = (statusCode: number, message: string) => ({
  statusCode,
  message,
});
const unauthorized = error(401, "Authentication required");
const invalidLogin = error(401, "Invalid username or password");

export function registerAuthentication(
  server: FastifyInstance,
  database: ReturnType<typeof createDatabase>,
  settings: ReturnType<typeof authConfig>,
  now = Date.now,
  authorization = builtinAuthorization,
) {
  const { db } = database;
  const reserve = loginLimiter(now);
  const cookieName = settings.secure
    ? "__Secure-great-erp.session_token"
    : "great-erp.session_token";
  const auth = betterAuth({
    baseURL: settings.baseURL,
    basePath: path,
    secret: settings.secret,
    trustedOrigins: settings.trustedOrigins,
    database: drizzleAdapter(db, {
      provider: "pg",
      schema: { user, session, account, verification },
    }),
    emailAndPassword: {
      enabled: true,
      disableSignUp: true,
      minPasswordLength: 8,
      maxPasswordLength: 256,
    },
    disabledPaths: [
      "/sign-in/email",
      "/sign-up/email",
      "/request-password-reset",
      "/reset-password",
    ],
    plugins: [
      username({
        maxUsernameLength: 32,
        usernameValidator: (value) => usernamePattern.test(value),
      }),
    ],
    session: {
      expiresIn: 30 * day,
      disableSessionRefresh: true,
      cookieCache: { enabled: false },
    },
    rateLimit: { enabled: false },
    telemetry: { enabled: false },
    logger: { disabled: true },
    advanced: {
      cookiePrefix: "great-erp",
      useSecureCookies: settings.secure,
      defaultCookieAttributes: { httpOnly: true, sameSite: "lax", path: "/" },
      ipAddress: { disableIpTracking: true },
    },
    databaseHooks: {
      session: {
        create: {
          before: async (value, context) => ({
            data: {
              ...value,
              expiresAt: new Date(
                value.createdAt.getTime() +
                  (context?.body?.rememberMe === true ? 30 * day : day / 2) *
                    1000,
              ),
            },
          }),
        },
      },
    },
  });
  const identityFor = async (id: string) =>
    (await db.select().from(identity).where(eq(identity.userId, id)))[0];
  const clearCookie = () =>
    `${cookieName}=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax${settings.secure ? "; Secure" : ""}`;
  function headers(request: FastifyRequest) {
    const result = fromNodeHeaders(request.headers);
    for (const key of [
      "x-forwarded-for",
      "x-forwarded-host",
      "x-forwarded-proto",
      "authorization",
      "content-length",
    ])
      result.delete(key);
    return result;
  }
  // Reusable boundary for future account and ERP routes. Its default forbids
  // restricted sessions, and each call verifies current database state.
  async function authenticate(
    request: FastifyRequest,
    allowRestricted = false,
  ) {
    const current = await auth.api.getSession({ headers: headers(request) });
    if (
      !current ||
      !current.user.username ||
      current.session.expiresAt.getTime() <= now() ||
      current.session.createdAt.getTime() + 30 * day * 1000 <= now()
    )
      return { failure: unauthorized } as const;
    const profile = (
      await db
        .select({ profile: identity })
        .from(identity)
        .innerJoin(session, eq(session.userId, identity.userId))
        .where(
          and(
            eq(identity.userId, current.user.id),
            eq(session.id, current.session.id),
            gt(session.expiresAt, new Date(now())),
          ),
        )
    )[0]?.profile;
    if (
      !profile ||
      profile.state !== "active" ||
      (profile.synthetic && !settings.development)
    )
      return { failure: unauthorized } as const;
    if (profile.mustChangePassword && !allowRestricted)
      return { failure: error(403, "Password change required") } as const;
    return { current, profile } as const;
  }
  function endpoint(
    method: "GET" | "POST",
    suffix: string,
    handler: (
      request: FastifyRequest,
      reply: import("fastify").FastifyReply,
    ) => unknown,
  ) {
    server.route({
      method,
      url: path + suffix,
      bodyLimit: 4096,
      errorHandler(failure, _request, reply) {
        const code =
          failure.statusCode && failure.statusCode < 500
            ? failure.statusCode
            : 500;
        return reply
          .header("cache-control", "private, no-store")
          .code(code)
          .send(error(code, "Authentication request failed"));
      },
      async handler(request, reply) {
        reply.header("cache-control", "private, no-store");
        if (
          method === "POST" &&
          (!request.headers.origin ||
            !settings.trustedOrigins.includes(request.headers.origin))
        )
          return reply.code(403).send(error(403, "Untrusted origin"));
        try {
          return await handler(request, reply);
        } catch {
          request.log.error({ event: "auth.internal_failure" });
          return reply
            .code(500)
            .send(error(500, "Authentication service error"));
        }
      },
    });
  }
  endpoint("POST", "/sign-in/username", async (request, reply) => {
    const body = request.body as {
      username?: unknown;
      password?: unknown;
      rememberMe?: unknown;
    } | null;
    const name = normalizeUsername(body?.username);
    const release = reserve(request.ip, usernamePattern.test(name) ? name : "");
    if (!release)
      return reply
        .header("retry-after", "60")
        .code(429)
        .send(error(429, "Try again later"));
    let failed = true;
    try {
      if (
        !usernamePattern.test(name) ||
        typeof body?.password !== "string" ||
        body.password.length > 256 ||
        (body.rememberMe !== undefined && typeof body.rememberMe !== "boolean")
      )
        return reply.code(401).send(invalidLogin);
      const before = (
        await db
          .select({ revision: identity.revision })
          .from(user)
          .innerJoin(identity, eq(user.id, identity.userId))
          .where(eq(user.username, name))
      )[0];
      const authHeaders = headers(request);
      authHeaders.set("content-type", "application/json");
      const response = await auth.handler(
        new Request(new URL(path + "/sign-in/username", settings.baseURL), {
          method: "POST",
          headers: authHeaders,
          body: JSON.stringify({
            username: name,
            password: body.password,
            rememberMe: body.rememberMe === true,
          }),
        }),
      );
      if (response.status >= 500)
        throw new Error("Credential provider unavailable");
      if (!response.ok) return reply.code(401).send(invalidLogin);
      const signed = (await response.json()) as {
        token?: string;
        user?: { id: string };
      };
      if (!signed.token || !signed.user) throw new Error("Missing session");
      const profile = await identityFor(signed.user.id);
      if (
        !profile ||
        profile.revision !== before?.revision ||
        profile.state !== "active" ||
        (profile.synthetic && !settings.development)
      ) {
        await db.delete(session).where(eq(session.token, signed.token));
        return reply.code(401).send(invalidLogin);
      }
      const cookies = response.headers.getSetCookie();
      if (!cookies.some((cookie) => cookie.startsWith(cookieName + "=")))
        throw new Error("Missing session cookie");
      failed = false;
      return reply
        .header("set-cookie", cookies)
        .send({ mustChangePassword: profile.mustChangePassword });
    } finally {
      release(failed);
    }
  });
  function protectedEndpoint(
    method: "GET" | "POST",
    suffix: string,
    allowRestricted: boolean,
    handler: (
      access: Extract<
        Awaited<ReturnType<typeof authenticate>>,
        { current: object }
      >,
      request: FastifyRequest,
      reply: import("fastify").FastifyReply,
      effective?: EffectiveAccess,
    ) => unknown,
    entitlement?: BuiltinEntitlement,
  ) {
    endpoint(method, suffix, async (request, reply) => {
      const access = await authenticate(request, allowRestricted);
      if (access.failure)
        return reply.code(access.failure.statusCode).send(access.failure);
      let effective;
      if (entitlement && !access.profile.mustChangePassword) {
        effective = await resolveAccess(
          db,
          {
            accountId: access.current.user.id,
            sessionId: access.current.session.id,
            development: settings.development,
          },
          authorization,
        );
        if (!effective?.has(entitlement))
          return reply.code(403).send(error(403, "Access denied"));
      }
      return handler(access, request, reply, effective);
    });
  }
  protectedEndpoint(
    "GET",
    "/identity",
    false,
    ({ current, profile }, _request, _reply, effective): CurrentIdentity => ({
      accountId: current.user.id,
      username: current.user.username!,
      identityId: profile.id,
      institutionalReference: profile.institutionalReference,
      displayName: profile.displayName,
      category: profile.category,
      state: profile.state,
      ...iamWorkspaceCapabilities(effective),
      ...(effective?.has("iam.identity-attributes.manage")
        ? { manageIdentityAttributes: true }
        : {}),
      ...(effective?.has("iam.organization.view")
        ? { configuration: true }
        : {}),
      ...(effective?.has("iam.directory.view") ? { userManagement: true } : {}),
      ...(effective?.has("iam.profile.view") ? { accessProfiles: true } : {}),
      ...(effective &&
      Object.values(bulkOperations).some((permissions) =>
        permissions.every((permission) => effective.has(permission)),
      )
        ? { bulkOperations: true }
        : {}),
      ...(effective?.has("iam.directory.view") &&
      [
        "iam.user-access.view",
        "iam.assignment.grant",
        "iam.assignment.revoke",
        "iam.assistant.manage",
      ].some((entitlement) => effective.has(entitlement))
        ? { accessAssignments: true }
        : {}),
    }),
    "account.profile.view",
  );
  protectedEndpoint(
    "GET",
    "/session-state",
    true,
    ({ profile }): SessionState => ({
      mustChangePassword: profile.mustChangePassword,
    }),
  );
  protectedEndpoint(
    "GET",
    "/sessions",
    false,
    async ({ current }) => {
      const rows = await db
        .select({
          id: session.id,
          createdAt: session.createdAt,
          expiresAt: session.expiresAt,
        })
        .from(session)
        .where(
          and(
            eq(session.userId, current.user.id),
            gt(session.expiresAt, new Date(now())),
          ),
        );
      return rows.map((row) => ({
        ...row,
        current: row.id === current.session.id,
      }));
    },
    "account.session.view",
  );
  protectedEndpoint(
    "POST",
    "/sessions/:id/revoke",
    false,
    async ({ current }, request, reply) => {
      const { id } = request.params as { id: string };
      const rows = await db
        .delete(session)
        .where(and(eq(session.userId, current.user.id), eq(session.id, id)))
        .returning({ id: session.id });
      if (!rows.length)
        return reply.code(404).send(error(404, "Session not found"));
      if (id === current.session.id) reply.header("set-cookie", clearCookie());
      return reply.code(204).send();
    },
    "account.session.revoke",
  );
  protectedEndpoint(
    "POST",
    "/sign-out",
    true,
    async ({ current }, _request, reply) => {
      await db
        .delete(session)
        .where(
          and(
            eq(session.userId, current.user.id),
            eq(session.id, current.session.id),
          ),
        );
      return reply.header("set-cookie", clearCookie()).code(204).send();
    },
  );
  protectedEndpoint(
    "POST",
    "/sign-out-all",
    false,
    async ({ current }, _request, reply) => {
      await db.delete(session).where(eq(session.userId, current.user.id));
      return reply.header("set-cookie", clearCookie()).code(204).send();
    },
    "account.session.revoke",
  );
  protectedEndpoint(
    "POST",
    "/password",
    true,
    async ({ current, profile }, request, reply) => {
      const body = request.body as {
        currentPassword?: unknown;
        newPassword?: unknown;
      } | null;
      if (
        !validPassword(body?.newPassword) ||
        typeof body?.currentPassword !== "string" ||
        body.currentPassword.length > 256 ||
        body.currentPassword === body.newPassword
      )
        return reply
          .code(400)
          .send(
            error(
              400,
              "Provide the current password and a different password of 8–256 characters",
            ),
          );
      const credential = (
        await db
          .select({ hash: account.password })
          .from(account)
          .where(
            and(
              eq(account.userId, current.user.id),
              eq(account.providerId, "credential"),
            ),
          )
      )[0];
      if (
        !credential?.hash ||
        !(await verifyPassword({
          hash: credential.hash,
          password: body.currentPassword,
        }))
      )
        return reply
          .code(400)
          .send(error(400, "Current password is incorrect"));
      const changed = await replacePassword(
        database,
        profile,
        await hashPassword(body.newPassword),
        false,
        { sessionId: current.session.id },
      );
      if (!changed) return reply.code(401).send(unauthorized);
      return reply.header("set-cookie", clearCookie()).code(204).send();
    },
    "account.password.change",
  );
  server.route({
    method: ["GET", "POST"],
    url: path + "/*",
    handler(_request, reply) {
      return reply
        .header("cache-control", "private, no-store")
        .code(404)
        .send(error(404, "Not found"));
    },
  });
  return { authenticate };
}

type PasswordTarget = Pick<typeof identity.$inferSelect, "userId" | "revision">;
type PasswordOptions =
  { sessionId: string } | { developmentRecovery: true } | undefined;

export function replacePassword(
  database: ReturnType<typeof createDatabase>,
  profile: PasswordTarget,
  hash: string,
  temporary: boolean,
  options: PasswordOptions,
) {
  return database.db.transaction((tx) =>
    replacePasswordInTransaction(tx, profile, hash, temporary, options),
  );
}

export async function replacePasswordInTransaction(
  tx: DatabaseTransaction,
  profile: PasswordTarget,
  hash: string,
  temporary: boolean,
  options?: PasswordOptions,
) {
  const sessionId =
    options && "sessionId" in options ? options.sessionId : undefined;
  const current = (
    await tx
      .select()
      .from(identity)
      .where(
        and(
          eq(identity.userId, profile.userId),
          eq(identity.revision, profile.revision),
        ),
      )
      .for("update")
  )[0];
  if (!current || (sessionId && current.state !== "active")) return false;
  if (!sessionId) {
    const [authority] = await tx
      .select()
      .from(protectedAuthority)
      .where(eq(protectedAuthority.accountId, profile.userId));
    if (
      authority &&
      !(
        options &&
        "developmentRecovery" in options &&
        authority.environment === "development"
      )
    )
      return false;
  }
  if (
    sessionId &&
    !(
      await tx
        .select({ id: session.id })
        .from(session)
        .where(
          and(
            eq(session.id, sessionId),
            eq(session.userId, profile.userId),
            gt(session.expiresAt, new Date()),
          ),
        )
        .for("update")
    )[0]
  )
    return false;
  const changed = await tx
    .update(account)
    .set({ password: hash, updatedAt: new Date() })
    .where(
      and(
        eq(account.userId, profile.userId),
        eq(account.providerId, "credential"),
      ),
    )
    .returning({ id: account.id });
  if (!changed.length) return false;
  await tx
    .update(identity)
    .set({ revision: randomUUID(), mustChangePassword: temporary })
    .where(eq(identity.userId, profile.userId));
  await tx.delete(session).where(eq(session.userId, profile.userId));
  return true;
}
