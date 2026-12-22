import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { SetupService } from "./setup.service.js";

function createFakeDb(state: {
  bootstrapClosed?: boolean;
  hasProductionAnchor?: boolean;
  hasNonSynthetic?: boolean;
  existingUsername?: boolean;
}) {
  const insertedTables: string[] = [];
  const makeSelectChain = (rows: unknown[]) => ({
    from: () => ({
      where: () => {
        const arr = rows as unknown[];
        return Object.assign(Promise.resolve(arr), {
          limit: () => Promise.resolve(arr),
        });
      },
    }),
  });

  let selectIndex = 0;
  const selectResults = () => {
    const idx = selectIndex++;
    if (idx % 4 === 0)
      return state.bootstrapClosed ? [{ bootstrapClosed: true }] : [];
    if (idx % 4 === 1)
      return state.hasProductionAnchor ? [{ accountId: "u1" }] : [];
    if (idx % 4 === 2) return state.hasNonSynthetic ? [{ userId: "u2" }] : [];
    return state.existingUsername ? [{ id: "u3" }] : [];
  };

  const tx = {
    execute: async () => undefined,
    select: () => makeSelectChain(selectResults()),
    insert: () => ({
      values: () => {
        insertedTables.push("insert");
        return {
          onConflictDoUpdate: async () => undefined,
          then: (resolve: (v: unknown) => void) => resolve(undefined),
        };
      },
    }),
  };

  const db = {
    select: () => makeSelectChain(selectResults()),
    transaction: async <T>(fn: (t: typeof tx) => Promise<T>) => fn(tx),
  };

  return { db: db as never, insertedTables };
}

describe("SetupService", () => {
  const token = "test-setup-token-1234567890";
  const tokenHash = createHash("sha256").update(token, "utf8").digest("hex");

  it("reports unavailable when setup token hash is not configured", async () => {
    const { db } = createFakeDb({});
    const svc = new SetupService(db, {}, () => 1000);
    const status = await svc.getStatus();
    expect(status.available).toBe(false);
    expect(status.databaseReady).toBe(true);
  });

  it("reports available when database is uninitialized and token is active", async () => {
    const { db } = createFakeDb({});
    const svc = new SetupService(
      db,
      {
        SETUP_BOOTSTRAP_TOKEN_HASH: tokenHash,
        SETUP_BOOTSTRAP_EXPIRES_AT: "2000",
      },
      () => 1000,
    );
    const status = await svc.getStatus();
    expect(status.available).toBe(true);
  });

  it("rejects non-loopback bootstrap requests", async () => {
    const { db } = createFakeDb({});
    const svc = new SetupService(
      db,
      {
        SETUP_BOOTSTRAP_TOKEN_HASH: tokenHash,
        SETUP_BOOTSTRAP_EXPIRES_AT: "2000",
      },
      () => 1000,
    );
    await expect(
      svc.bootstrap(
        {
          bootstrapToken: token,
          username: "sysadmin",
          displayName: "System Admin",
          password: "StrongPassword!123",
        },
        "203.0.113.10",
      ),
    ).rejects.toMatchObject({ status: 403 });
  });

  it("rejects invalid or expired tokens", async () => {
    const { db } = createFakeDb({});
    const svc = new SetupService(
      db,
      {
        SETUP_BOOTSTRAP_TOKEN_HASH: tokenHash,
        SETUP_BOOTSTRAP_EXPIRES_AT: "2000",
      },
      () => 1000,
    );
    await expect(
      svc.bootstrap(
        {
          bootstrapToken: "wrong-token",
          username: "sysadmin",
          displayName: "System Admin",
          password: "StrongPassword!123",
        },
        "127.0.0.1",
      ),
    ).rejects.toMatchObject({ status: 403 });

    const expiredSvc = new SetupService(
      db,
      {
        SETUP_BOOTSTRAP_TOKEN_HASH: tokenHash,
        SETUP_BOOTSTRAP_EXPIRES_AT: "500",
      },
      () => 1000,
    );
    await expect(
      expiredSvc.bootstrap(
        {
          bootstrapToken: token,
          username: "sysadmin",
          displayName: "System Admin",
          password: "StrongPassword!123",
        },
        "127.0.0.1",
      ),
    ).rejects.toMatchObject({ status: 403 });
  });

  it("creates SuperAdmin once and permanently rejects duplicate attempts", async () => {
    const { db, insertedTables } = createFakeDb({});
    const svc = new SetupService(
      db,
      {
        SETUP_BOOTSTRAP_TOKEN_HASH: tokenHash,
        SETUP_BOOTSTRAP_EXPIRES_AT: "2000",
      },
      () => 1000,
    );
    const res = await svc.bootstrap(
      {
        bootstrapToken: token,
        username: "SysAdmin",
        displayName: "University Administrator",
        password: "StrongPassword!123",
      },
      "127.0.0.1",
    );
    expect(res).toEqual({ ok: true, username: "sysadmin" });
    expect(insertedTables.length).toBe(7);

    await expect(
      svc.bootstrap(
        {
          bootstrapToken: token,
          username: "sysadmin2",
          displayName: "Second Admin",
          password: "StrongPassword!123",
        },
        "127.0.0.1",
      ),
    ).rejects.toMatchObject({ status: 409 });
  });
});
