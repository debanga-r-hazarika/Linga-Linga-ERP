import assert from "node:assert/strict";
import { userManagementTest } from "./iam-test-environment.mjs";
const fixture = await userManagementTest(4197);
try {
  await fixture.app.init();
  const request = (method, path, cookie, payload) =>
    fixture.server.inject({
      method,
      url: "/api/" + path,
      payload,
      headers: { origin: fixture.origin, ...(cookie ? { cookie } : {}) },
    });
  const login = async (username) => {
    const response = await request("POST", "auth/sign-in/username", undefined, {
      username,
      password: fixture.passwords.get(username),
    });
    assert.equal(response.statusCode, 200);
    return response.cookies
      .map(({ name, value }) => name + "=" + value)
      .join("; ");
  };
  const [admin, manager, viewer, student] = await Promise.all(
    ["admin", "staff.demo", "executive.demo", "student.demo"].map(login),
  );
  const path = "iam/configuration/organization";
  const body = {
    name: "University",
    code: "UNI",
    shortName: "University",
    unitType: "institution",
    description: "",
    applicableCategories: ["staff", "student"],
  };
  assert.equal((await request("GET", path, student)).statusCode, 403);
  assert.equal((await request("POST", path, viewer, body)).statusCode, 403);
  let response = await request("POST", path, manager, body);
  assert.equal(response.statusCode, 201, response.body);
  const root = response.json().id;
  response = await request("GET", path, admin);
  assert.equal(response.statusCode, 200, response.body);
  assert.equal(response.headers["cache-control"], "private, no-store");
  const rootUnit = response.json().units.find((unit) => unit.id === root);
  assert.ok(rootUnit);
  assert.equal((await request("POST", path, admin, body)).statusCode, 409);
  response = await request("POST", path, admin, {
    ...body,
    name: "School",
    code: "SCH",
    unitType: "school",
    parentId: root,
  });
  assert.equal(response.statusCode, 201, response.body);
  const child = response.json().id;
  response = await request("PATCH", path + "/" + root, admin, {
    ...body,
    unitType: "other",
    parentId: child,
    revision: rootUnit.revision,
  });
  assert.equal(response.statusCode, 400, response.body);
  response = await request("PATCH", path + "/" + root, admin, {
    ...body,
    name: "New name",
    revision: rootUnit.revision,
  });
  assert.equal(response.statusCode, 200, response.body);
  response = await request("PATCH", path + "/" + root, admin, {
    ...body,
    revision: rootUnit.revision,
  });
  assert.equal(response.statusCode, 409, response.body);
  response = await request("POST", path + "/" + root + "/archive", admin, {
    revision: rootUnit.revision,
  });
  assert.equal(response.statusCode, 409, response.body);
  const all = (await request("GET", path + "?pageSize=1", admin)).json();
  assert.equal(all.count, 2);
  assert.equal(all.units.length, 1);
  const children = (
    await request("GET", path + "?parentId=" + root, admin)
  ).json();
  assert.equal(children.count, 1);
  const childUnit = children.units[0];
  response = await request("POST", path + "/" + child + "/archive", admin, {
    revision: childUnit.revision,
  });
  assert.equal(response.statusCode, 201, response.body);
  const archived = (
    await request("GET", path + "?status=archived", admin)
  ).json().units[0];
  response = await request("POST", path + "/" + child + "/reactivate", admin, {
    revision: archived.revision,
  });
  assert.equal(response.statusCode, 201, response.body);
  const history = await fixture.query(
    "select count(*)::int as n from iam_history where operation='iam.organization.manage'",
  );
  assert.equal(history.rows[0].n, 5);
  console.log(
    "Organizational management authorization, hierarchy, revisions and audit passed.",
  );
} finally {
  await fixture.close();
}
