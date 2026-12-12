import "reflect-metadata";
import { randomUUID } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { performance } from "node:perf_hooks";
import { Module } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import {
  FastifyAdapter,
  type NestFastifyApplication,
} from "@nestjs/platform-fastify";
import { createDatabase } from "@great/database";
import { config } from "dotenv";
import { verifyPassword } from "better-auth/crypto";
import { expect, it } from "vitest";
import { authConfig } from "./config.js";
import { changeAccountLifecycle, provisionDevelopment } from "./provision.js";
import { registerAuthentication } from "./routes.js";

@Module({})
class TestModule {}

it("enforces credential, account and session policy over HTTP with PostgreSQL", async () => {
  const target = new URL(
    config({ path: ".env", quiet: true }).parsed?.DATABASE_URL ?? "",
  );
  if (
    !["127.0.0.1", "localhost", "[::1]"].includes(target.hostname) ||
    target.pathname !== "/linga_great_erp_dev"
  )
    throw new Error(
      "Auth integration test requires the dedicated local development database",
    );
  const schema = "auth_test_" + randomUUID().replaceAll("-", "");
  const control = createDatabase(target.href);
  target.search = "";
  target.searchParams.set("options", "-c search_path=" + schema);
  const database = createDatabase(target.href);
  const app = await NestFactory.create<NestFastifyApplication>(
    TestModule,
    new FastifyAdapter(),
    { logger: false },
  );
  const server = app.getHttpAdapter().getInstance();
  const origin = "http://localhost:5173";
  const settings = authConfig(
    {
      BETTER_AUTH_URL: origin,
      BETTER_AUTH_SECRET: randomUUID() + randomUUID(),
    },
    origin,
  );
  let offset = 0;
  registerAuthentication(server, database, settings, () => Date.now() + offset);
  const request = (
    url: string,
    payload?: object,
    cookie?: string,
    remoteAddress = "127.0.0.1",
    requestOrigin = origin,
  ) =>
    server.inject({
      method: payload ? "POST" : "GET",
      url: "/api/auth" + url,
      payload,
      remoteAddress,
      headers: { origin: requestOrigin, ...(cookie ? { cookie } : {}) },
    });
  try {
    await control.pool.query(`CREATE SCHEMA "${schema}"`);
    const migrations = "packages/database/migrations";
    for (const file of readdirSync(migrations)
      .filter((file) => file.endsWith(".sql"))
      .sort()) {
      const ddl = readFileSync(migrations + "/" + file, "utf8");
      await database.pool.query(
        ddl.replaceAll('"public".', '"' + schema + '".'),
      );
    }
    await app.init();
    const env = { DATABASE_URL: target.href, NODE_ENV: "test" };
    await expect(
      provisionDevelopment(database, { ...env, NODE_ENV: "production" }),
    ).rejects.toThrow("disabled");
    const demos = await provisionDevelopment(database, env);
    expect(demos).toHaveLength(6);
    expect(await provisionDevelopment(database, env)).toEqual([]);
    const temp = demos.find((entry) => entry.username === "admin")!.password;
    const peerTemp = demos.find(
      (entry) => entry.username === "staff.demo",
    )!.password;
    const {
      rows: [admin],
    } = await database.pool.query(
      "select id from auth_user where username='admin'",
    );
    const {
      rows: [credential],
    } = await database.pool.query(
      "select password from auth_account where user_id=$1",
      [admin.id],
    );
    expect(credential.password === temp).toBe(false);
    await expect(
      database.pool.query("update auth_user set username='Admin' where id=$1", [
        admin.id,
      ]),
    ).rejects.toMatchObject({ code: "23514" });
    await expect(
      database.pool.query(
        "update auth_user set username='staff.demo' where id=$1",
        [admin.id],
      ),
    ).rejects.toMatchObject({ code: "23505" });
    for (const disabled of [
      "/sign-in/email",
      "/sign-up/email",
      "/request-password-reset",
      "/reset-password",
      "/get-session",
      "/admin/reset-password",
    ])
      expect((await request(disabled, {})).statusCode).toBe(404);
    expect(
      (
        await request(
          "/sign-in/username",
          { username: "admin", password: temp },
          undefined,
          "127.0.0.1",
          "https://other.example",
        )
      ).statusCode,
    ).toBe(403);
    const login = (password: string, rememberMe = false, username = "admin") =>
      request("/sign-in/username", { username, password, rememberMe });
    const cookieFor = (response: Awaited<ReturnType<typeof login>>) => {
      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual({
        mustChangePassword: expect.any(Boolean),
      });
      const cookie = response.cookies.find((value) =>
        value.name.endsWith(".session_token"),
      )!;
      expect(cookie).toMatchObject({
        httpOnly: true,
        path: "/",
        sameSite: "Lax",
      });
      return cookie.name + "=" + cookie.value;
    };
    const first = await login(temp, false, " ADMIN ");
    const initial = cookieFor(first);
    expect(
      first.cookies.find((c) => c.name.endsWith(".session_token"))?.maxAge,
    ).toBeUndefined();
    expect((await request("/identity", undefined, initial)).statusCode).toBe(
      403,
    );
    expect((await request("/sessions", undefined, initial)).statusCode).toBe(
      403,
    );
    expect(
      (
        await request(
          "/password",
          { currentPassword: temp, newPassword: "short" },
          initial,
        )
      ).statusCode,
    ).toBe(400);
    const password = "A".repeat(180) + "1";
    expect(
      (
        await request(
          "/password",
          { currentPassword: temp, newPassword: password },
          initial,
        )
      ).statusCode,
    ).toBe(204);
    expect(
      (await request("/session-state", undefined, initial)).statusCode,
    ).toBe(401);
    const regular = cookieFor(await login(password));
    const rememberedResponse = await login(password, true);
    const remembered = cookieFor(rememberedResponse);
    expect(
      rememberedResponse.cookies.find((c) => c.name.endsWith(".session_token"))
        ?.maxAge,
    ).toBe(2592000);
    const owned = await request("/sessions", undefined, regular);
    expect(owned.statusCode).toBe(200);
    expect(owned.headers["cache-control"]).toBe("private, no-store");
    expect(owned.json()).toHaveLength(2);
    const regularRow = owned
      .json()
      .find((row: { current: boolean }) => row.current);
    const longRow = owned
      .json()
      .find((row: { current: boolean }) => !row.current);
    for (const [row, duration] of [
      [regularRow, 43200000],
      [longRow, 2592000000],
    ]) {
      expect(Object.keys(row).sort()).toEqual([
        "createdAt",
        "current",
        "expiresAt",
        "id",
      ]);
      expect(Date.parse(row.expiresAt) - Date.parse(row.createdAt)).toBe(
        duration,
      );
    }
    offset = 13 * 3600 * 1000;
    expect((await request("/identity", undefined, regular)).statusCode).toBe(
      401,
    );
    expect((await request("/identity", undefined, remembered)).statusCode).toBe(
      200,
    );
    offset = 31 * 86400 * 1000;
    expect((await request("/identity", undefined, remembered)).statusCode).toBe(
      401,
    );
    offset = 0;
    expect((await request("/sessions", undefined, regular)).json()).toEqual(
      owned.json(),
    );
    const otherInitial = cookieFor(await login(peerTemp, false, "staff.demo"));
    const otherPassword = "replacement-demo-password1";
    expect(
      (
        await request(
          "/password",
          { currentPassword: peerTemp, newPassword: otherPassword },
          otherInitial,
        )
      ).statusCode,
    ).toBe(204);
    const other = cookieFor(await login(otherPassword, false, "staff.demo"));
    expect(
      (await request("/sessions/" + longRow.id + "/revoke", {}, other))
        .statusCode,
    ).toBe(404);
    expect(
      (await request("/sessions/" + longRow.id + "/revoke", {}, regular))
        .statusCode,
    ).toBe(204);
    expect((await request("/identity", undefined, remembered)).statusCode).toBe(
      401,
    );

    const samples: Record<string, number[]> = {
      verifyHash: [],
      login: [],
      identity: [],
      session: [],
      owned: [],
      query: [],
      revokeWrite: [],
      concurrentRead: [],
    };
    async function measure(key: string, action: () => Promise<unknown>) {
      const started = performance.now();
      await action();
      samples[key].push(performance.now() - started);
    }
    for (let i = 0; i < 12; i++) {
      await measure("verifyHash", async () => {
        expect(
          await verifyPassword({ hash: credential.password, password: temp }),
        ).toBe(true);
      });
      await measure("login", async () => {
        cookieFor(await login(password));
      });
      await measure("identity", async () => {
        expect(
          (await request("/identity", undefined, regular)).statusCode,
        ).toBe(200);
      });
      await measure("session", async () => {
        expect(
          (await request("/session-state", undefined, regular)).statusCode,
        ).toBe(200);
      });
      await measure("owned", async () => {
        expect(
          (await request("/sessions", undefined, regular)).statusCode,
        ).toBe(200);
      });
      await measure("query", () =>
        database.pool.query(
          "select id from institutional_identity where user_id=$1",
          [admin.id],
        ),
      );
      const transient = cookieFor(await login(password));
      const transientSessions = (
        await request("/sessions", undefined, transient)
      ).json();
      const transientId = transientSessions.find(
        (row: { current: boolean }) => row.current,
      ).id;
      await measure("revokeWrite", async () => {
        expect(
          (await request("/sessions/" + transientId + "/revoke", {}, regular))
            .statusCode,
        ).toBe(204);
      });
      await measure("concurrentRead", async () => {
        const results = await Promise.all(
          Array.from({ length: 4 }, () =>
            request("/identity", undefined, regular),
          ),
        );
        expect(results.every((result) => result.statusCode === 200)).toBe(true);
      });
    }
    console.info(
      "Auth baseline (ms, n=12):",
      Object.fromEntries(
        Object.entries(samples).map(([name, data]) => {
          data.sort((a, b) => a - b);
          return [
            name,
            {
              median: ((data[5] + data[6]) / 2).toFixed(2),
              p95: data[11].toFixed(2),
              max: data[11].toFixed(2),
            },
          ];
        }),
      ),
    );

    expect((await request("/sign-out", {}, regular)).statusCode).toBe(204);
    expect((await request("/identity", undefined, regular)).statusCode).toBe(
      401,
    );
    const newest = cookieFor(await login(password));
    const peerSession = cookieFor(await login(password));
    expect((await request("/sign-out-all", {}, newest)).statusCode).toBe(204);
    expect(
      (await request("/identity", undefined, peerSession)).statusCode,
    ).toBe(401);
    const expiryFixture = cookieFor(await login(password));
    await database.pool.query(
      "update auth_session set expires_at=now()-interval '1 second' where user_id=$1",
      [admin.id],
    );
    expect(
      (await request("/identity", undefined, expiryFixture)).statusCode,
    ).toBe(401);
    const changeSession = cookieFor(await login(password));
    const secondPassword = "another-long-password123";
    expect(
      (
        await request(
          "/password",
          { currentPassword: "wrong", newPassword: secondPassword },
          changeSession,
        )
      ).statusCode,
    ).toBe(400);
    expect(
      (
        await request(
          "/password",
          { currentPassword: password, newPassword: secondPassword },
          changeSession,
        )
      ).statusCode,
    ).toBe(204);
    expect(
      (await request("/identity", undefined, changeSession)).statusCode,
    ).toBe(401);
    const previous = cookieFor(await login(secondPassword));
    const [reset] = await provisionDevelopment(database, env, "admin");
    expect((await request("/identity", undefined, previous)).statusCode).toBe(
      401,
    );
    const afterReset = cookieFor(await login(reset.password));
    await changeAccountLifecycle(database, admin.id, "suspended");
    expect(
      (await request("/session-state", undefined, afterReset)).statusCode,
    ).toBe(401);
    expect((await login(reset.password)).statusCode).toBe(401);
    await changeAccountLifecycle(database, admin.id, "deactivated");
    expect((await login(reset.password)).statusCode).toBe(401);
    const peer = (
      await database.pool.query(
        "select id from auth_user where username='staff.demo'",
      )
    ).rows[0];
    await database.pool.query(
      "delete from institutional_identity where user_id=$1",
      [peer.id],
    );
    expect((await request("/identity", undefined, other)).statusCode).toBe(401);

    const production = await NestFactory.create<NestFastifyApplication>(
      TestModule,
      new FastifyAdapter(),
      { logger: false },
    );
    const productionOrigin = "https://erp.example.test";
    const productionSettings = authConfig(
      {
        NODE_ENV: "production",
        BETTER_AUTH_URL: productionOrigin,
        BETTER_AUTH_SECRET: randomUUID() + randomUUID(),
      },
      productionOrigin,
    );
    const productionServer = production.getHttpAdapter().getInstance();
    registerAuthentication(productionServer, database, productionSettings);
    try {
      await production.init();
      await changeAccountLifecycle(database, admin.id, "active");
      const productionLogin = () =>
        productionServer.inject({
          method: "POST",
          url: "/api/auth/sign-in/username",
          headers: { origin: productionOrigin },
          payload: {
            username: "admin",
            password: reset.password,
            rememberMe: true,
          },
        });
      expect((await productionLogin()).statusCode).toBe(401);
      await database.pool.query(
        "update institutional_identity set synthetic=false where user_id=$1",
        [admin.id],
      );
      const secure = await productionLogin();
      expect(secure.statusCode).toBe(200);
      expect(
        secure.cookies.find((c) => c.name.startsWith("__Secure-")),
      ).toMatchObject({
        secure: true,
        httpOnly: true,
        path: "/",
        sameSite: "Lax",
      });
      await database.pool.query(
        "update institutional_identity set synthetic=true where user_id=$1",
        [admin.id],
      );
    } finally {
      await production.close();
    }

    const attempt = (username: string) =>
      request(
        "/sign-in/username",
        { username, password: "wrong-password" },
        undefined,
        "127.0.0.2",
      );
    const unknown = await attempt("unknown");
    for (let i = 0; i < 5; i++)
      expect((await attempt(" ADMIN ")).json()).toEqual(unknown.json());
    expect((await attempt("admin")).statusCode).toBe(429);
    offset = 61_000;
    expect((await attempt("admin")).statusCode).toBe(401);
    const ipAttempt = (username: string) =>
      request(
        "/sign-in/username",
        { username, password: "wrong-password" },
        undefined,
        "127.0.0.3",
      );
    for (let i = 0; i < 25; i++)
      expect((await ipAttempt("unknown" + i)).statusCode).toBe(401);
    expect((await ipAttempt("new-name")).statusCode).toBe(429);
  } finally {
    await app.close();
    await database.close();
    await control.pool.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
    await control.close();
  }
}, 45_000);
