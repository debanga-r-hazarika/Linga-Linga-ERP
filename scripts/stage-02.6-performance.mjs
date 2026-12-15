import assert from "node:assert/strict";
import { accessTest, requestHarness } from "./access-test-environment.mjs";

const fixture = await accessTest(4206);
try {
  await fixture.app.init();
  const { login, request } = requestHarness(fixture);
  const admin = await login("admin");
  const write = await fixture.query(`
    insert into iam_person (id) values ('stage-load-person');
    insert into auth_user (id,name,email,username)
      select 'stage-load-'||n, 'Cohort Student '||n, 'stage-load-'||n||'@identity.invalid', 'stage-load-'||n
      from generate_series(1,12000) n;
    insert into institutional_identity (id,user_id,person_id,institutional_reference,display_name,category,revision,original_year,attributes)
      select id,id,'stage-load-person','PERF-'||lpad(substring(id from 12),6,'0'),name,'student','fixture',2020 + (substring(id from 12)::int % 6),
        jsonb_build_object('project_cohort', case when substring(id from 12)::int % 2 = 0 then 'even' else 'odd' end)
      from auth_user where username like 'stage-load-%';
    analyze institutional_identity;
    analyze auth_user;
  `);
  assert.ok(write);
  const create = await request(
    "PATCH",
    "/api/iam/configuration/identity-attributes/project_cohort",
    admin,
    {
      applicableCategories: ["student"],
      type: "select",
      label: "Project cohort",
      help: "",
      archived: false,
      sensitive: false,
      required: false,
      importable: false,
      exportable: true,
      filterable: true,
      options: ["odd", "even"],
      section: "institutional",
      displayOrder: 0,
    },
  );
  assert.equal(create.statusCode, 200, create.body);

  async function sample(name, count, operation) {
    const times = [];
    for (let i = -2; i < count; i++) {
      const start = performance.now();
      await operation();
      if (i >= 0) times.push(performance.now() - start);
    }
    times.sort((left, right) => left - right);
    const percentile = (p) =>
      Number(times[Math.ceil(times.length * p) - 1].toFixed(2));
    console.log(
      JSON.stringify({
        name,
        count,
        medianMs: percentile(0.5),
        p95Ms: percentile(0.95),
        maxMs: percentile(1),
      }),
    );
  }

  const scoped =
    "/api/iam/users?category=student&attributeKey=project_cohort&attributeValue=even&pageSize=50";
  await sample(
    "Directory typed filter and count over 12000 accounts",
    20,
    async () => {
      const res = await request("GET", scoped, admin);
      assert.equal(res.statusCode, 200, res.body);
      assert.equal(res.json().count, 6000);
      assert.equal(res.json().users.length, 50);
    },
  );
  await sample("User detail over 12000 accounts", 20, async () => {
    const res = await request("GET", "/api/iam/users/stage-load-10000", admin);
    assert.equal(res.statusCode, 200, res.body);
    assert.equal(res.json().customAttributes.values.project_cohort, "even");
  });
  const selection = {
    mode: "filtered",
    filters: {
      category: "student",
      attributeKey: "project_cohort",
      attributeValue: "even",
    },
  };
  await sample("Authorized 6000-row lifecycle preview", 5, async () => {
    const res = await request("POST", "/api/iam/bulk/preview", admin, {
      operation: "suspend",
      selection,
    });
    assert.equal(res.statusCode, 201, res.body);
    assert.equal(res.json().ready, 6000);
  });
  await sample("Authorized 6000-row extended XLSX export", 5, async () => {
    const res = await request("POST", "/api/iam/bulk/export", admin, {
      selection,
      includeIdentityFields: true,
    });
    assert.equal(res.statusCode, 200);
    assert.ok(res.rawPayload.length > 100_000);
  });
} finally {
  await fixture.close();
}
