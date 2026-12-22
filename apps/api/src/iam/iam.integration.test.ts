import "reflect-metadata";
import { randomUUID } from "node:crypto";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sql } from "drizzle-orm";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { createDatabase, iamHistory, identity } from "@great/database";
import type { IdentityCategory, ProfileDefinition } from "@great/shared";
import { hashPassword } from "better-auth/crypto";
import { config } from "dotenv";
import fastify from "fastify";
import { expect, it } from "vitest";
import { authConfig } from "../auth/config.js";
import {
  grantDevelopmentSuperuser,
  provisionDevelopment,
} from "../auth/provision.js";
import { registerAuthentication, replacePassword } from "../auth/routes.js";
import {
  builtinAuthorization,
  effectiveAccessQuery,
  resolveAccess,
  type AuthorizationRegistry,
  type Principal,
} from "./access.js";
import { AdministrativeAuthority, AuthorizationService } from "./authority.js";
import { categories, systemProfiles, type Entitlement } from "./catalogue.js";

it("migrates legacy credentials and verifies IAM isolation, authority and query performance", async () => {
  const target = new URL(
    config({ path: ".env", quiet: true }).parsed?.DATABASE_URL ?? "",
  );
  if (
    !["127.0.0.1", "localhost", "[::1]"].includes(target.hostname) ||
    target.pathname !== "/linga_great_erp_dev"
  )
    throw new Error(
      "IAM integration test requires the dedicated local development database",
    );
  const schema = "iam_test_" + randomUUID().replaceAll("-", "");
  target.search = "";
  const control = createDatabase(target.href);
  target.searchParams.set("options", "-c search_path=" + schema);
  const database = createDatabase(target.href);
  const { db, pool } = database;
  const query = pool.query.bind(pool);
  const temp = await mkdtemp(join(tmpdir(), "erp-iam-"));
  const migrationFolder = "packages/database/migrations";
  const migrations = { migrationsFolder: temp, migrationsSchema: schema };
  const origin = "http://localhost:5173";
  const env = { DATABASE_URL: target.href, NODE_ENV: "test" };
  const server = fastify();
  const settings = authConfig(
    {
      BETTER_AUTH_URL: origin,
      BETTER_AUTH_SECRET: randomUUID() + randomUUID(),
    },
    origin,
  );
  const auth = registerAuthentication(server, database, settings);
  const authz = new AuthorizationService(db);
  authz.bindAuthentication(auth.authenticate, settings);
  server.post("/verify-iam-mutation", async (request) => {
    const failHistory = request.headers["x-test-rollback"] === "true";
    await authz.mutate(request, "iam.account.update", async (authority, tx) => {
      await authority.assertAccountOperation("iam.account.update", "staff");
      await tx.execute(
        sql`update ${identity} set display_name = ${failHistory ? "Rolled back fixture" : "Updated fixture"} where user_id = 'staff'`,
      );
      return {
        result: null,
        history: {
          targetAccountId: "staff",
          targetProfileId: failHistory ? "missing-profile" : undefined,
          reasonCode: "operator_request",
        },
      };
    });
    return { status: "ok" };
  });
  const home = "workspace.home.view";
  const ordinary = "iam.directory.view";
  const attendance = "fixture.attendance.manage";
  const examination = "fixture.examination.review";
  const fixture = (action: string): Entitlement => ({
    module: action === "manage" ? "fixture-attendance" : "fixture-exam",
    resource: "course",
    action,
    label: action,
    description: "Isolated authorization fixture",
    eligibleCategories: ["staff"],
    scopeTypes: ["programme"],
    assignment: "configurable",
    delegable: true,
    defaultEligible: false,
  });
  const moduleRegistry: AuthorizationRegistry = {
    entitlements: new Map([
      ...builtinAuthorization.entitlements,
      [attendance, fixture("manage")],
      [examination, fixture("review")],
    ]),
    scopes: new Map([
      [
        "fixture-attendance:programme",
        {
          exists: (resourceId) =>
            sql`exists (select 1 from fixture_programme where id = ${resourceId})`,
          where: (resourceId, recordId) =>
            sql`exists (select 1 from fixture_record r where r.id = ${recordId} and r.programme_id = ${resourceId})`,
        },
      ],
      [
        "fixture-exam:programme",
        {
          exists: (resourceId) =>
            sql`exists (select 1 from fixture_programme where id = ${resourceId})`,
          where: (resourceId, recordId) =>
            sql`exists (select 1 from fixture_record r where r.id = ${recordId} and r.programme_id = ${resourceId})`,
        },
      ],
    ]),
  };

  const principal = (accountId: string): Principal => ({
    accountId,
    sessionId: "session-" + accountId,
    development: true,
  });
  const get = (id: string, authorization = moduleRegistry) =>
    resolveAccess(db, principal(id), authorization);
  const custom = async (
    id: string,
    ids: string[],
    eligible: IdentityCategory[] = ["staff"],
    policy = "manager",
  ) => {
    await query(
      "insert into iam_access_profile(id, name, description, kind, eligible_categories, policy) values ($1,$1,$1,'custom',$2,$3)",
      [id, eligible, policy],
    );
    await query(
      "insert into iam_profile_entitlement (profile_id, entitlement_id) select $1, unnest($2::text[])",
      [id, ids],
    );
  };
  const grant = async (
    id: string,
    profile: string,
    options: {
      kind?: string;
      resource?: string;
      targets?: IdentityCategory[];
      grantor?: string;
      source?: string;
      starts?: Date;
      expires?: Date;
      revoked?: Date;
    } = {},
  ) => {
    const { rows } = await query<{ id: string }>(
      `insert into iam_access_assignment (account_id, profile_id, scope_type, resource_id, target_categories, granted_by, source_assignment_id, starts_at, expires_at, revoked_at)
       values ($1,$2,$3,$4,$5,$6,$7,coalesce($8,now() - interval '2 seconds'),$9,$10) returning id`,
      [
        id,
        profile,
        options.kind ?? "institution",
        options.resource,
        options.targets,
        options.grantor ?? "manager",
        options.source,
        options.starts,
        options.expires,
        options.revoked,
      ],
    );
    return rows[0]!.id;
  };
  const signIn = (username: string, password: string) =>
    server.inject({
      method: "POST",
      url: "/api/auth/sign-in/username",
      headers: { origin },
      payload: { username, password, rememberMe: true },
    });
  const cookie = (response: Awaited<ReturnType<typeof signIn>>) =>
    response.cookies.map(({ name, value }) => name + "=" + value).join("; ");
  const withAuthority = async <T>(
    id: string,
    check: (authority: AdministrativeAuthority) => Promise<T>,
  ) => {
    const actor = await get(id);
    expect(actor).toBeDefined();
    return db.transaction((tx) =>
      check(new AdministrativeAuthority(tx, actor!, moduleRegistry)),
    );
  };

  try {
    await control.pool.query(`CREATE SCHEMA "${schema}"`);
    await mkdir(join(temp, "meta"));
    const journal = JSON.parse(
      await readFile(join(migrationFolder, "meta", "_journal.json"), "utf8"),
    ) as {
      entries: { tag: string }[];
    };
    for (const { tag } of journal.entries) {
      const original = await readFile(
        join(migrationFolder, tag + ".sql"),
        "utf8",
      );
      await writeFile(
        join(temp, tag + ".sql"),
        original.replaceAll('"public".', '"' + schema + '".'),
      );
    }
    const journalFile = join(temp, "meta", "_journal.json");
    await writeFile(
      journalFile,
      JSON.stringify({ ...journal, entries: journal.entries.slice(0, 1) }),
    );
    await migrate(db, migrations);
    const password = randomUUID();
    const hash = await hashPassword(password);
    await query(
      "insert into auth_user (id, name, email, username) values ('legacy','Existing User','legacy@identity.invalid','legacy')",
    );
    await query(
      "insert into auth_account (id, account_id, provider_id, user_id, password) values ('creds','legacy','credential','legacy',$1)",
      [hash],
    );
    await query(`insert into institutional_identity (id, user_id, institutional_reference, display_name, category, revision, initial_administrator, must_change_password)
      values ('old-id','legacy','OLD-123','Existing User','executive','old-rev',true,false)`);
    await query(
      "insert into auth_session (id, token, user_id, expires_at) values ('session-legacy','legacy-token','legacy',now() + interval '1 hour')",
    );

    await writeFile(journalFile, JSON.stringify(journal));
    await migrate(db, migrations);
    await migrate(db, migrations);
    expect(
      (await query("select count(*)::int as n from __drizzle_migrations"))
        .rows[0]?.n,
    ).toBe(journal.entries.length);
    expect(
      (
        await query(
          "select id, user_id, institutional_reference, revision, state from institutional_identity where user_id='legacy'",
        )
      ).rows,
    ).toEqual([
      {
        id: "old-id",
        user_id: "legacy",
        institutional_reference: "OLD-123",
        revision: "old-rev",
        state: "active",
      },
    ]);
    expect(
      (await query("select password from auth_account where id='creds'"))
        .rows[0]?.password === hash,
    ).toBe(true);
    expect((await get("legacy"))?.has(home)).toBe(true);
    const legacySession = await signIn("legacy", password);
    expect(legacySession.statusCode).toBe(200);
    const identityResponse = await server.inject({
      url: "/api/auth/identity",
      headers: { cookie: cookie(legacySession) },
    });
    expect(identityResponse.statusCode).toBe(200);
    expect(identityResponse.json()).toMatchObject({
      identityId: "old-id",
      accountId: "legacy",
      institutionalReference: "OLD-123",
    });
    expect(
      (await query("select count(*)::int as n from iam_protected_authority"))
        .rows[0]?.n,
    ).toBe(0);

    await query(`create table fixture_programme (id text primary key);
      create table fixture_record (id text primary key, programme_id text references fixture_programme);
      insert into fixture_programme values ('bca'),('mca');
      insert into fixture_record values ('bca-1','bca'),('mca-1','mca');`);
    const users = [
      "staff",
      "parent",
      "student",
      "faculty",
      "executive",
      "manager",
      "analyst",
      "delegate",
      "chain",
      "future",
      "other",
      "admin",
      "replacement",
    ];
    const accountCategories = users.map(
      (id) => categories.find((cat) => cat === id) ?? "staff",
    );
    await query(
      `insert into auth_user (id, name, email, username)
      select id, id, id || '@identity.invalid', id from unnest($1::text[]) id`,
      [users],
    );
    await query(
      `insert into iam_person (id) select id from unnest($1::text[]) id where id <> 'parent'`,
      [users],
    );
    await query(
      `insert into institutional_identity
      (id, user_id, person_id, institutional_reference, display_name, category, revision, must_change_password, synthetic, initial_administrator)
      select id, id, case when id='parent' then 'staff' else id end, case when id='admin' then 'DEV-admin' else id end,
        id, category, id, false, id='admin', id='admin' from unnest($1::text[], $2::identity_category[]) as f(id, category)`,
      [users, accountCategories],
    );
    await query(
      `insert into auth_session (id, token, expires_at, user_id)
      select 'session-' || id, 'token-' || id, now() + interval '1 hour', id from unnest($1::text[]) id`,
      [users],
    );
    const parentPassword = randomUUID();
    await query(
      `insert into auth_account (id, account_id, provider_id, user_id, password)
      select 'cred-' || id, id, 'credential', id, case when id = 'parent' then $2 else $1 end
      from unnest(array['admin','manager','replacement','staff','parent']) id`,
      [hash, await hashPassword(parentPassword)],
    );

    for (const id of categories) {
      const access = await get(id);
      expect(access).toMatchObject({ category: id, superuser: false });
      expect(access?.grants.map((grant) => grant.entitlementId).sort()).toEqual(
        [...systemProfiles.get("base." + id)!.entitlementIds].sort(),
      );
      expect(access?.has(ordinary)).toBe(false);
    }
    expect(
      (
        await query(
          "select count(distinct person_id)::int as n from institutional_identity where user_id in ('staff','parent')",
        )
      ).rows[0]?.n,
    ).toBe(1);
    expect((await signIn("staff", password)).statusCode).toBe(200);
    expect((await signIn("parent", password)).statusCode).toBe(401);
    expect((await signIn("parent", parentPassword)).statusCode).toBe(200);
    expect(
      await resolveAccess(db, {
        ...principal("staff"),
        sessionId: principal("parent").sessionId,
      }),
    ).toBeUndefined();
    await query(
      "update institutional_identity set state='suspended' where user_id='parent'",
    );
    expect(await get("parent")).toBeUndefined();
    expect((await signIn("parent", parentPassword)).statusCode).toBe(401);
    expect((await get("staff"))?.has(home)).toBe(true);
    await query(
      "update institutional_identity set state='deactivated' where user_id='parent'",
    );
    expect(await get("parent")).toBeUndefined();
    await query(`insert into iam_responsibility (account_id, name, source_module, source_reference)
      values ('staff','Registrar','fixture','registrar'), ('staff','Dean','fixture','dean')`);
    expect(
      (
        await query(
          "select count(*)::int as n from iam_responsibility where account_id='staff'",
        )
      ).rows[0]?.n,
    ).toBe(2);

    await grant("manager", "iam.manager", { targets: [...categories] });
    await grant("analyst", "iam.analyst", { targets: ["staff", "student"] });
    const viewerAssignment = await grant("faculty", "iam.viewer", {
      targets: ["faculty"],
    });
    await grant("student", "iam.manager", { targets: [...categories] });
    await grant("parent", "iam.analyst", { targets: [...categories] });
    await query(
      "update institutional_identity set state='active' where user_id='parent'",
    );
    expect((await get("student"))?.has(ordinary)).toBe(false);
    expect((await get("parent"))?.has(ordinary)).toBe(false);
    const manager = await get("manager");
    expect(manager?.has("iam.account.suspend")).toBe(true);
    expect(manager?.superuser).toBe(false);
    const viewer = (await get("faculty"))!;
    expect(viewer.has("iam.history.view")).toBe(true);
    expect(viewer.has("iam.account.update")).toBe(false);
    await expect(
      withAuthority("manager", (a) => a.assertRevocation(viewerAssignment)),
    ).resolves.toMatchObject({ accountId: "faculty" });
    await expect(
      withAuthority("analyst", (a) => a.assertRevocation(viewerAssignment)),
    ).rejects.toThrow("Access denied");
    expect((await get("analyst"))?.iamCategories(ordinary)).toEqual([
      "staff",
      "student",
    ]);
    const analystView = (await get("analyst"))!.whereIamAccounts(
      ordinary,
      sql`${identity.category}`,
    );
    const visibleCategories = (
      await db.execute<{ category: string }>(sql`
      select distinct ${identity.category} from ${identity} where ${analystView} order by 1
    `)
    ).rows.map(({ category }) => category);
    expect(visibleCategories).toEqual(["staff", "student"]);
    expect((await get("analyst"))?.has("iam.account.suspend")).toBe(false);
    expect(manager?.has("iam.superuser")).toBe(false);
    await custom("analyst-approved", [ordinary], ["staff"], "analyst");
    await custom("forged-eligible", [ordinary], ["staff", "student"]);
    await custom("forged-manager", ["iam.account.suspend"]);
    await custom("unknown-permission", [ordinary, "missing.module.read"]);
    for (const profile of [
      "forged-eligible",
      "forged-manager",
      "unknown-permission",
    ])
      await grant("staff", profile, { targets: ["staff"] });
    expect((await get("staff"))?.has(ordinary)).toBe(false);
    expect((await get("staff"))?.has("iam.account.suspend")).toBe(false);
    await expect(
      withAuthority("analyst", (authority) =>
        authority.assertAssignment("staff", "analyst-approved", {
          type: "institution",
          targetCategories: ["student"],
        }),
      ),
    ).resolves.toMatchObject({ id: "analyst-approved" });
    for (const profile of [
      "iam.manager",
      "iam.analyst",
      "iam.viewer",
      "forged-manager",
    ])
      await expect(
        withAuthority("analyst", (a) =>
          a.assertAssignment("staff", profile, {
            type: "institution",
            targetCategories: ["staff"],
          }),
        ),
      ).rejects.toThrow("Access denied");
    await expect(
      withAuthority("analyst", (a) =>
        a.assertAssignment("staff", "analyst-approved", {
          type: "institution",
          targetCategories: ["faculty"],
        }),
      ),
    ).rejects.toThrow("Access denied");
    await expect(
      withAuthority("manager", (a) =>
        a.assertAssignment("student", "iam.viewer", {
          type: "institution",
          targetCategories: ["staff"],
        }),
      ),
    ).rejects.toThrow("Access denied");
    await expect(
      withAuthority("analyst", (a) =>
        a.assertAccountOperation("iam.account.reset-password", "manager"),
      ),
    ).rejects.toThrow("Access denied");
    const revision = (
      await query(
        "select revision from iam_default_access where category='staff'",
      )
    ).rows[0]?.revision;
    await expect(
      withAuthority("manager", (a) =>
        a.assertDefaultChange("staff", "iam.manager", revision),
      ),
    ).rejects.toThrow("Access denied");
    await query(
      "update iam_default_access set supplemental_profile_id='iam.viewer' where category='staff'",
    );
    expect((await get("staff"))?.has(ordinary)).toBe(false);
    await query(
      "update iam_default_access set supplemental_profile_id=null where category='staff'",
    );

    await custom("self-change", [ordinary]);
    await grant("manager", "self-change", { targets: ["staff"] });
    await withAuthority("manager", async (a) => {
      const self = (await a.loadProfile("self-change"))!;
      await expect(
        a.previewProfileChange(
          { ...self, name: "Revised label" },
          self.revision,
        ),
      ).resolves.toMatchObject({ affectedAccounts: 1, added: [] });
      await expect(
        a.previewProfileChange(
          { ...self, entitlementIds: [ordinary, "iam.profile.view"] },
          self.revision,
        ),
      ).rejects.toThrow("Access denied");
      await expect(a.previewProfileChange(self, randomUUID())).rejects.toThrow(
        "Access profile changed",
      );
      const hypothetical: ProfileDefinition = {
        ...self,
        id: "new",
        entitlementIds: ["iam.assignment.grant"],
      };
      await expect(a.previewProfileChange(hypothetical, null)).rejects.toThrow(
        "Access denied",
      );
    });

    const managerLogin = await signIn("manager", password);
    expect(managerLogin.statusCode).toBe(200);
    expect(
      (
        await server.inject({
          method: "POST",
          url: "/verify-iam-mutation",
          headers: { origin, cookie: cookie(managerLogin) },
        })
      ).statusCode,
    ).toBe(200);
    expect(await db.select().from(iamHistory)).toMatchObject([
      {
        actorId: "manager",
        targetAccountId: "staff",
        operation: "iam.account.update",
        outcome: "succeeded",
        reasonCode: "operator_request",
      },
    ]);
    expect(
      (
        await server.inject({
          method: "POST",
          url: "/verify-iam-mutation",
          headers: {
            origin: "https://untrusted.invalid",
            cookie: cookie(managerLogin),
          },
        })
      ).statusCode,
    ).toBe(403);
    expect(await db.select().from(iamHistory)).toHaveLength(1);
    expect(
      (
        await server.inject({
          method: "POST",
          url: "/verify-iam-mutation",
          headers: {
            origin,
            cookie: cookie(managerLogin),
            "x-test-rollback": "true",
          },
        })
      ).statusCode,
    ).toBe(500);
    expect(
      (
        await query(
          "select display_name from institutional_identity where user_id='staff'",
        )
      ).rows[0]?.display_name,
    ).toBe("Updated fixture");
    expect(await db.select().from(iamHistory)).toHaveLength(1);

    await expect(
      grantDevelopmentSuperuser(database, { ...env, NODE_ENV: "production" }),
    ).rejects.toThrow("disabled");
    await Promise.all([
      grantDevelopmentSuperuser(database, env),
      grantDevelopmentSuperuser(database, env),
    ]);
    expect((await get("admin"))?.superuser).toBe(true);
    const appointmentScope = {
      type: "institution",
      targetCategories: ["staff"],
    } as const;
    for (const profileId of ["iam.manager", "iam.analyst"]) {
      await expect(
        withAuthority("admin", (authority) =>
          authority.assertAssignment("other", profileId, appointmentScope),
        ),
      ).resolves.toMatchObject({ id: profileId });
      await expect(
        withAuthority("manager", (authority) =>
          authority.assertAssignment("other", profileId, appointmentScope),
        ),
      ).rejects.toThrow("Access denied");
      const assignment = await grant("other", profileId, {
        targets: ["staff"],
      });
      await expect(
        withAuthority("admin", (authority) =>
          authority.assertRevocation(assignment),
        ),
      ).resolves.toMatchObject({ profileId });
      await expect(
        withAuthority("manager", (authority) =>
          authority.assertRevocation(assignment),
        ),
      ).rejects.toThrow("Access denied");
      await query(
        "update iam_access_assignment set revoked_at=now() where id=$1",
        [assignment],
      );
    }
    expect((await get("admin"))?.has(examination)).toBe(true);
    expect((await get("admin"))?.has("missing.module.read")).toBe(false);
    expect(
      await resolveAccess(db, { ...principal("admin"), development: false }),
    ).toBeUndefined();
    await expect(
      withAuthority("manager", (a) =>
        a.assertAccountOperation("iam.account.reset-password", "admin"),
      ),
    ).rejects.toThrow("Access denied");
    await expect(
      withAuthority("analyst", (a) =>
        a.assertAccountOperation("iam.account.reset-password", "admin"),
      ),
    ).rejects.toThrow("Access denied");
    await expect(
      replacePassword(
        database,
        { userId: "admin", revision: "admin" },
        hash,
        true,
        undefined,
      ),
    ).resolves.toBe(false);
    await expect(
      query(
        "update institutional_identity set state='deactivated' where user_id='admin'",
      ),
    ).rejects.toMatchObject({ code: "23503" });
    await expect(
      query("update auth_account set password=null where user_id='admin'"),
    ).rejects.toMatchObject({ code: "23503" });
    await expect(query("delete from iam_protected_authority")).rejects.toThrow(
      "cannot be removed",
    );
    await query(
      "insert into iam_protected_authority (environment, account_id, synthetic) values ('production','replacement',false)",
    );
    expect(
      (
        await resolveAccess(db, {
          ...principal("replacement"),
          development: false,
        })
      )?.superuser,
    ).toBe(true);
    await query(
      "update iam_protected_authority set account_id='manager' where environment='production'",
    );
    expect(
      (
        await resolveAccess(db, {
          ...principal("replacement"),
          development: false,
        })
      )?.superuser,
    ).toBe(false);
    expect(
      (await resolveAccess(db, { ...principal("manager"), development: false }))
        ?.superuser,
    ).toBe(true);
    await query(
      "update iam_protected_authority set account_id='replacement' where environment='production'",
    );
    const [reset] = await provisionDevelopment(database, env, "admin");
    expect(reset?.username).toBe("admin");
    expect(await get("admin")).toBeUndefined();
    expect((await signIn("admin", reset!.password)).json()).toMatchObject({
      mustChangePassword: true,
    });

    await custom("attendance", [attendance]);
    await custom("exams", [examination]);
    await custom("source", [examination, attendance]);
    const bca = { kind: "programme", resource: "bca" };
    const mca = { kind: "programme", resource: "mca" };
    await grant("staff", "attendance", bca);
    await grant("staff", "exams", mca);
    await grant("staff", "attendance", {
      ...mca,
      starts: new Date(Date.now() - 60_000),
      expires: new Date(Date.now() - 30_000),
    });
    await grant("staff", "attendance", { ...mca, revoked: new Date() });
    await grant("staff", "attendance", {
      ...mca,
      starts: new Date(Date.now() + 60_000),
    });
    await grant("staff", "exams", { kind: "department", resource: "bca" });
    await grant("staff", "exams", { kind: "programme", resource: "missing" });
    async function visible(accountId: string, entitlement: string) {
      const access = (await get(accountId))!;
      const condition = access.whereResource(entitlement, {
        recordId: sql`record.id`,
      });
      return (
        await db.execute<{ id: string }>(
          sql`select record.id from fixture_record record where ${condition} order by record.id`,
        )
      ).rows.map(({ id }) => id);
    }
    expect(await visible("staff", attendance)).toEqual(["bca-1"]);
    expect(await visible("staff", examination)).toEqual(["mca-1"]);
    const attendanceRecords = (await get("staff"))!.whereResource(attendance, {
      recordId: sql`fixture_record.id`,
    });
    const unauthorizedWrite = await db.execute(sql`
      update fixture_record set programme_id = programme_id where id = 'mca-1' and ${attendanceRecords} returning id
    `);
    expect(unauthorizedWrite.rowCount).toBe(0);
    expect(await visible("parent", attendance)).toEqual([]);
    expect((await get("staff", builtinAuthorization))?.has(attendance)).toBe(
      false,
    );
    await query(
      `insert into iam_assistant_relationship (responsibility_id, assistant_account_id, assignment_id)
      select id, 'other', case source_reference when 'registrar' then $1::uuid else $2::uuid end
      from iam_responsibility where account_id='staff'`,
      [
        await grant("other", "attendance", bca),
        await grant("other", "attendance", mca),
      ],
    );
    expect(await visible("other", attendance)).toEqual(["bca-1", "mca-1"]);
    expect(await visible("other", examination)).toEqual([]);
    const source = await grant("manager", "source", bca);
    const starts = new Date();
    const expires = new Date(Date.now() + 240_000);
    const delegated = await grant("delegate", "attendance", {
      ...bca,
      grantor: "manager",
      source,
      starts,
      expires,
    });
    await grant("delegate", "exams", {
      ...mca,
      grantor: "manager",
      source,
      starts,
      expires,
    });
    await grant("chain", "attendance", {
      ...bca,
      grantor: "delegate",
      source: delegated,
      starts,
      expires,
    });
    await grant("future", "attendance", {
      ...bca,
      grantor: "manager",
      source,
      starts: new Date(starts.getTime() + 60_000),
      expires,
    });
    const narrowSource = await grant("other", "attendance", bca);
    await grant("delegate", "source", {
      ...bca,
      grantor: "other",
      source: narrowSource,
      starts: new Date(),
      expires,
    });
    const superSource = await grant("replacement", "attendance", bca);
    await grant("other", "exams", {
      ...bca,
      grantor: "replacement",
      source: superSource,
      starts: new Date(),
      expires,
    });
    expect(await visible("delegate", attendance)).toEqual(["bca-1"]);
    expect(await visible("delegate", examination)).toEqual([]);
    expect(await visible("chain", attendance)).toEqual([]);
    expect(await visible("future", attendance)).toEqual([]);
    expect(await visible("other", examination)).toEqual([]);
    await withAuthority("manager", async (a) => {
      await expect(
        a.assertDelegation(
          "delegate",
          "attendance",
          source,
          { type: "resource", scopeType: "programme", resourceId: "bca" },
          starts,
          expires,
        ),
      ).resolves.toMatchObject({ id: source });
      await expect(
        a.assertDelegation(
          "delegate",
          "attendance",
          source,
          { type: "resource", scopeType: "programme", resourceId: "mca" },
          starts,
          expires,
        ),
      ).rejects.toThrow("Access denied");
    });

    await query(`insert into auth_user (id, name, email, username)
      select 'bench-' || g, 'Student', 'bench-' || g || '@identity.invalid', 'bench-' || g from generate_series(1,10000) g;
      insert into iam_person (id) select 'bench-' || g from generate_series(1,10000) g;
      insert into institutional_identity (id,user_id,person_id,institutional_reference,display_name,category,revision,must_change_password)
      select id,id,id,id,'Student','student','fixture',false from auth_user where id like 'bench-%';
      insert into auth_session (id,token,user_id,expires_at)
      select 'session-' || id,id,id,now() + interval '1 hour' from auth_user where id like 'bench-%';
      insert into iam_access_profile (id,name,description,kind,eligible_categories,policy)
      values ('student-self','Student Self','Fixture profile','custom',array['student']::identity_category[],'manager');
      insert into iam_profile_entitlement values ('student-self','account.profile.view');
      insert into iam_access_assignment (account_id,profile_id,scope_type,granted_by)
      select id,'student-self','self','manager' from auth_user where id like 'bench-%' and right(id,1) not in ('0','9');
      analyze institutional_identity;
      analyze iam_access_assignment;
      analyze auth_session;`);
    const sample = async (ids: string[], count: number) => {
      const times: number[] = [];
      for (let i = 0; i < count; i++) {
        const start = performance.now();
        const results = await Promise.all(ids.map((id) => get(id)));
        if (results.some((result) => !result?.has(home)))
          throw new Error("Benchmark principal lost baseline access");
        times.push(performance.now() - start);
      }
      times.sort((a, b) => a - b);
      const percentile = (p: number) =>
        Number(times[Math.ceil(p * times.length) - 1]!.toFixed(2));
      return {
        n: times.length,
        medianMs: percentile(0.5),
        p95Ms: percentile(0.95),
        maxMs: percentile(1),
      };
    };
    const cases = {
      baseline: ["bench-10000"],
      multiple: ["manager"],
      scoped: ["staff"],
      delegated: ["delegate"],
      concurrent8: [
        "bench-10000",
        "bench-10",
        "staff",
        "manager",
        "analyst",
        "delegate",
        "other",
        "faculty",
      ],
    };
    const measurements: Record<string, Awaited<ReturnType<typeof sample>>> = {};
    for (const [name, ids] of Object.entries(cases)) {
      await sample(ids, 5);
      measurements[name] = await sample(ids, 60);
    }
    const explain = await db.execute(
      sql`explain (analyze, buffers, format json) ${effectiveAccessQuery(principal("staff"))}`,
    );
    const plan = JSON.stringify(explain.rows);
    expect(plan).toContain("iam_assignment_account");
    expect(plan).toContain("auth_session_pkey");
    expect(plan).toContain(
      "institutional_identity_user_id_state_synthetic_unique",
    );
    // PostgreSQL may prefer a sequential scan for the small profile catalogue.
    // Verify the index exists without requiring a particular planner choice.
    const profileIndex = await query(
      `select indexname from pg_indexes where schemaname = $1 and indexname = $2`,
      [schema, "iam_profile_entitlement_profile_id_entitlement_id_unique"],
    );
    expect(profileIndex.rows).toHaveLength(1);
    console.info(
      "IAM authorization timings (ms)",
      JSON.stringify(measurements),
    );

    await query(
      "update iam_access_assignment set revoked_at=now() where id=$1",
      [source],
    );
    expect(await visible("delegate", attendance)).toEqual([]);
    const expiring = await grant("manager", "attendance", bca);
    const end = new Date(Date.now() + 20_000);
    const expired = await grant("delegate", "attendance", {
      ...bca,
      grantor: "manager",
      source: expiring,
      starts: new Date(),
      expires: end,
    });
    expect(await visible("delegate", attendance)).toEqual(["bca-1"]);
    await query(
      "update institutional_identity set state='suspended' where user_id='manager'",
    );
    expect(await visible("delegate", attendance)).toEqual([]);
    await query(
      "update institutional_identity set state='active' where user_id='manager'",
    );
    await query(
      "update iam_access_assignment set starts_at=now()-interval '3 minutes' where id=$1",
      [expiring],
    );
    await query(
      "update iam_access_assignment set starts_at=now()-interval '2 minutes', expires_at=now()-interval '1 minute' where id=$1",
      [expired],
    );
    expect(await visible("delegate", attendance)).toEqual([]);
  } finally {
    await server.close();
    await database.close();
    await control.pool.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
    await control.close();
    await rm(temp, { recursive: true });
  }
}, 60_000);
