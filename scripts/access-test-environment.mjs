import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { readdir, readFile } from "node:fs/promises";
import { userManagementTest } from "./iam-test-environment.mjs";
import { hashTemporaryPassword } from "../apps/api/dist/auth/routes.js";
const req = createRequire(resolve("apps/api/package.json"));
const { sql } = req("drizzle-orm");

export const testPermissions = {
  baseline: "fixture.self.read",
  attendance: "fixture.attendance.manage",
  exam: "fixture.exam.review",
};

export async function seedEligibleWard(fixture, reference) {
  const id = randomUUID();
  await fixture.query(
    "insert into auth_user(id,name,email,username) values ($1,'Ward Fixture',$1||'@identity.invalid',$2)",
    [id, "ward-" + id.slice(0, 16)],
  );
  await fixture.query("insert into iam_person(id) values ($1)", [id]);
  await fixture.query(
    "insert into institutional_identity (id,user_id,person_id,institutional_reference,display_name,category,revision,must_change_password) values ($1,$1,$1,$2,'Ward Fixture','student',$1,false)",
    [id, reference],
  );
  return { id, reference, kind: "guardian" };
}

export async function accessTest(port) {
  const fixture = await userManagementTest(port, (original) => {
    const modules = new Map(original.entitlements);
    for (const [id, module, label, action] of [
      [
        testPermissions.attendance,
        "fixture-attendance",
        "Fixture Attendance",
        "manage",
      ],
      [testPermissions.exam, "fixture-exam", "Fixture Examination", "review"],
    ])
      modules.set(id, {
        module,
        resource: "course",
        action,
        label,
        description: "Isolated programme test permission.",
        eligibleCategories: ["staff", "faculty"],
        scopeTypes: ["programme"],
        assignment: "configurable",
        delegable: true,
        defaultEligible: false,
      });
    modules.set(testPermissions.baseline, {
      module: "fixture",
      resource: "account",
      action: "read",
      label: "Fixture Student Access",
      description: "Isolated default access test permission.",
      eligibleCategories: ["student"],
      scopeTypes: ["self"],
      assignment: "configurable",
      delegable: false,
      defaultEligible: true,
    });
    const scopes = new Map(original.scopes);
    for (const module of ["fixture-attendance", "fixture-exam"])
      scopes.set(module + ":programme", {
        exists: (id) =>
          sql`exists (select 1 from stage_programme where id=${id})`,
        where: (scope, recordId) =>
          sql`exists (select 1 from stage_record as r where r.id=${recordId} and r.programme=${scope})`,
      });
    return { entitlements: modules, scopes };
  });
  const { query } = fixture;
  await query(
    "create table stage_programme (id text primary key); insert into stage_programme values ('bca'),('mca'); create table stage_record (id text primary key, programme text references stage_programme); insert into stage_record values ('a1','bca'),('b1','mca')",
  );
  const people = [
    ["access-holder", "Ananya Rao"],
    ["access-aide", "Ishaan Kumar"],
    ["access-aide-two", "Sara Patel"],
    ["access-peer", "Mira Nair"],
    ["access-peer-two", "Ravi Menon"],
  ];
  for (const [id, name] of people) {
    const password = randomUUID();
    await query(
      "insert into auth_user(id,name,email,username) values ($1,$2,$1||'@identity.invalid',$1)",
      [id, name],
    );
    await query("insert into iam_person(id) values ($1)", [id]);
    await query(
      "insert into institutional_identity (id,user_id,person_id,institutional_reference,display_name,category,revision,must_change_password) values ($1,$1,$1,$1,$2,'staff','fixture',false)",
      [id, name],
    );
    await query(
      "insert into auth_account(id,account_id,provider_id,user_id,password) values ($1,$1,'credential',$1,$2)",
      [id, await hashTemporaryPassword(password)],
    );
    fixture.passwords.set(id, password);
    fixture.ids.set(id, id);
  }
  return fixture;
}

export function requestHarness(fixture) {
  const { origin, server, passwords } = fixture;
  const request = (method, path, cookie, payload) =>
    server.inject({
      method,
      url: path,
      ...(payload ? { payload } : {}),
      headers: { origin, ...(cookie ? { cookie } : {}) },
    });
  const login = async (username) => {
    const response = await request("POST", "/api/auth/sign-in/username", null, {
      username,
      password: passwords.get(username),
    });
    assert.equal(response.statusCode, 200);
    return response.cookies
      .map(({ name, value }) => name + "=" + value)
      .join("; ");
  };
  const api = (method, path, cookie, payload) =>
    request(method, "/api/iam/access" + path, cookie, payload);
  return { request, login, api };
}

export async function serveWeb(server) {
  const dist = resolve("apps/web/dist");
  const types = {
    js: "text/javascript",
    css: "text/css",
    woff2: "font/woff2",
    svg: "image/svg+xml",
  };
  for (const name of await readdir(resolve(dist, "assets"))) {
    const data = await readFile(resolve(dist, "assets", name));
    server.get("/assets/" + name, async (_request, reply) =>
      reply
        .type(types[name.split(".").pop()] ?? "application/octet-stream")
        .send(data),
    );
  }
  const root = await readFile(resolve(dist, "index.html"));
  const favicon = await readFile(resolve(dist, "favicon.svg"));
  server.get("/favicon.svg", async (_request, reply) =>
    reply.type(types.svg).send(favicon),
  );
  server.get("/*", async (request, reply) =>
    request.url.startsWith("/api/")
      ? reply.code(404).send({ statusCode: 404 })
      : reply.type("text/html").send(root),
  );
}
