import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const apiRequire = createRequire(resolve("apps/api/package.json"));
apiRequire("reflect-metadata");
const { config } = apiRequire("dotenv");
const { NestFactory } = apiRequire("@nestjs/core");
const { ValidationPipe } = apiRequire("@nestjs/common");
const { FastifyAdapter } = apiRequire("@nestjs/platform-fastify");
const { SwaggerModule, DocumentBuilder } = apiRequire("@nestjs/swagger");
const load = (path) => import(pathToFileURL(resolve(path)).href);
const { AppModule } = await load("apps/api/dist/module.js");
const { AuthorizationService } = await load("apps/api/dist/iam/authority.js");
const { grantDevelopmentSuperuser, provisionDevelopment } = await load(
  "apps/api/dist/auth/provision.js",
);
const { authConfig } = await load("apps/api/dist/auth/config.js");
const { registerAuthentication } = await load("apps/api/dist/auth/routes.js");
const { createDatabase } = await load(apiRequire.resolve("@great/database"));

export async function userManagementTest(port, configureAuthorization) {
  const target = new URL(
    config({ path: ".env", quiet: true }).parsed?.DATABASE_URL ?? "",
  );
  assert.ok(["localhost", "127.0.0.1", "[::1]"].includes(target.hostname));
  assert.equal(target.pathname, "/linga_great_erp_dev");
  target.search = "";
  const schema = "user_management_test_" + randomUUID().replaceAll("-", "");
  const control = createDatabase(target.href);
  target.searchParams.set("options", "-c search_path=" + schema);
  const database = createDatabase(target.href);
  const origin = "http://127.0.0.1:" + port;
  const query = database.pool.query.bind(database.pool);
  let app;

  async function close() {
    if (app) await app.close();
    await database.close();
    await control.pool.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
    await control.close();
  }
  try {
    await control.pool.query(`CREATE SCHEMA "${schema}"`);
    const migrations = "packages/database/migrations";
    for (const file of (await readdir(migrations))
      .filter((file) => file.endsWith(".sql"))
      .sort()) {
      const ddl = await readFile(resolve(migrations, file), "utf8");
      await query(ddl.replaceAll('"public".', '"' + schema + '".'));
    }
    const env = { DATABASE_URL: target.href, NODE_ENV: "test" };
    const fixtures = await provisionDevelopment(database, env);
    const passwords = new Map(
      fixtures.map((fixture) => [fixture.username, fixture.password]),
    );
    await grantDevelopmentSuperuser(database, env);
    await query(`update institutional_identity set must_change_password=false
      where user_id in (select id from auth_user where username in ('admin','staff.demo','faculty.demo','executive.demo','student.demo','parent.demo'))`);
    const { rows } = await query("select id, username from auth_user");
    const ids = new Map(rows.map(({ id, username }) => [username, id]));
    await query(
      `insert into iam_access_assignment (account_id,profile_id,scope_type,target_categories,granted_by)
      values ($1,'iam.manager','institution',array['staff','faculty','executive','student','parent']::identity_category[],$4),
      ($2,'iam.analyst','institution',array['staff','student']::identity_category[],$4),
      ($3,'iam.viewer','institution',array['student','parent','staff']::identity_category[],$4)`,
      [
        ids.get("staff.demo"),
        ids.get("faculty.demo"),
        ids.get("executive.demo"),
        ids.get("admin"),
      ],
    );
    process.env.DATABASE_URL = target.href;
    app = await NestFactory.create(AppModule, new FastifyAdapter(), {
      logger: false,
    });
    app.setGlobalPrefix("api");
    const server = app.getHttpAdapter().getInstance();
    const settings = authConfig(
      {
        NODE_ENV: "test",
        BETTER_AUTH_URL: origin,
        BETTER_AUTH_SECRET: randomUUID() + randomUUID(),
      },
      origin,
    );
    const authorization = app.get(AuthorizationService);
    if (configureAuthorization)
      authorization.config = configureAuthorization(authorization.config);
    const { authenticate } = registerAuthentication(
      server,
      database,
      settings,
      Date.now,
      authorization.config,
    );
    authorization.bindAuthentication(authenticate, settings);
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
      }),
    );
    const openapi = SwaggerModule.createDocument(
      app,
      new DocumentBuilder().setTitle("Great ERP test").build(),
    );
    assert.equal(
      Object.keys(openapi.paths).filter((key) =>
        key.startsWith("/api/iam/users"),
      ).length,
      12,
    );
    return {
      app,
      server,
      database,
      authorization,
      query,
      origin,
      passwords,
      ids,
      close,
    };
  } catch (error) {
    await close();
    throw error;
  }
}
