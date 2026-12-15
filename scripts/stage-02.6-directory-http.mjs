import assert from "node:assert/strict";
import { userManagementTest } from "./iam-test-environment.mjs";

const fixture = await userManagementTest(4204);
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
    const result = await request("POST", "auth/sign-in/username", undefined, {
      username,
      password: fixture.passwords.get(username),
    });
    assert.equal(result.statusCode, 200, result.body);
    return result.cookies
      .map(({ name, value }) => name + "=" + value)
      .join("; ");
  };
  const admin = await login("admin");
  const viewer = await login("executive.demo");
  const analyst = await login("faculty.demo");
  const users = "iam/users";
  const units = "iam/configuration/organization";
  const create = await request("POST", users, admin, {
    username: "directory.parent",
    fullName: "Directory Parent",
    category: "parent",
    password: "test-password-124",
    confirmPassword: "test-password-124",
    profile: {
      preferredName: "Directory",
      institutionalEmail: "directory@example.edu",
      personalEmail: "private@example.net",
    },
  });
  assert.equal(create.statusCode, 201, create.body);
  const path = users + "/" + create.json().accountId;
  let response = await request("GET", path, admin);
  assert.equal(response.statusCode, 200, response.body);
  const first = response.json();
  assert.equal(first.profile.personalEmail, "private@example.net");
  assert.ok(first.onboardingDate);
  response = await request("GET", path, viewer);
  assert.equal(response.statusCode, 200, response.body);
  assert.deepEqual(response.json().profile, {
    preferredName: "Directory",
    institutionalEmail: "directory@example.edu",
  });
  assert.equal(
    (
      await request("PATCH", path, viewer, {
        fullName: first.fullName,
        revision: first.revision,
        profile: { birthDate: "2002-01-02" },
      })
    ).statusCode,
    403,
  );
  assert.equal((await request("GET", path, analyst)).statusCode, 404);
  const staffPath = users + "/" + fixture.ids.get("staff.demo");
  const staff = (await request("GET", staffPath, admin)).json();
  const institution = await request("POST", units, admin, {
    name: "Directory University",
    code: "DIR-U",
    shortName: "University",
    description: "",
    unitType: "institution",
    applicableCategories: ["staff", "parent"],
  });
  assert.equal(institution.statusCode, 201, institution.body);
  const parentId = institution.json().id;
  const plainStaff = await request("POST", units, admin, {
    name: "Computing Office",
    code: "DIR-OFFICE",
    shortName: "Computing",
    description: "",
    unitType: "administrative_department",
    applicableCategories: ["staff"],
    parentId,
  });
  assert.equal(plainStaff.statusCode, 201, plainStaff.body);
  const newStaff = await request("POST", users, admin, {
    username: "directory.staff",
    fullName: "Directory Staff",
    category: "staff",
    organizationId: plainStaff.json().id,
    originalYear: 2026,
    password: "test-password-124",
    confirmPassword: "test-password-124",
  });
  assert.equal(newStaff.statusCode, 201, newStaff.body);
  const analystTarget = users + "/" + newStaff.json().accountId;
  const analystRow = (await request("GET", analystTarget, analyst)).json();
  assert.ok(analystRow.actions.includes("edit"));
  assert.equal(
    (
      await request("PATCH", analystTarget, analyst, {
        fullName: analystRow.fullName,
        revision: analystRow.revision,
        profile: { personalEmail: "protected@example.net" },
      })
    ).statusCode,
    403,
  );
  assert.equal(
    (
      await request("PATCH", staffPath, admin, {
        fullName: staff.fullName,
        revision: staff.revision,
        profile: { birthDate: "1900-02-29" },
      })
    ).statusCode,
    400,
  );
  response = await request("PATCH", path, admin, {
    fullName: first.fullName,
    revision: first.revision,
    profile: { personalEmail: "", communicationPreferences: "Email only" },
  });
  assert.equal(response.statusCode, 204, response.body);
  assert.equal(
    (
      await request("PATCH", path, admin, {
        fullName: first.fullName,
        revision: first.revision,
        profile: { preferredName: "Stale" },
      })
    ).statusCode,
    409,
  );
  const edited = (await request("GET", path, admin)).json();
  assert.equal(edited.profile.personalEmail, undefined);
  assert.equal(edited.profile.communicationPreferences, "Email only");
  assert.equal(edited.profile.institutionalEmail, "directory@example.edu");

  const unit = await request("POST", units, admin, {
    name: "Parent Services",
    code: "PARENTS",
    shortName: "Parents",
    description: "",
    unitType: "administrative_unit",
    applicableCategories: ["parent"],
    parentId,
  });
  assert.equal(unit.statusCode, 201, unit.body);
  const unitId = unit.json().id;
  const unitPath = units + "/" + unitId;
  const unitList = await request(
    "GET",
    units + "?category=parent&status=active",
    admin,
  );
  assert.equal(unitList.statusCode, 200, unitList.body);
  const unitRevision = unitList
    .json()
    .units.find((unit) => unit.id === unitId).revision;
  response = await request("POST", path + "/affiliations", admin, {
    unitId,
    revision: edited.revision,
    action: "add",
  });
  assert.equal(response.statusCode, 204, response.body);
  const affiliated = (await request("GET", path, admin)).json();
  assert.equal(affiliated.affiliations[0].unitId, unitId);
  assert.equal(
    (await request("GET", unitPath + "/impact", admin)).json()
      .activeAffiliations,
    1,
  );
  const deptUnits = (
    await request("GET", units + "?unitType=administrative_department", admin)
  ).json();
  const officeUnit = deptUnits.units.find(
    (entry) => entry.code === "DIR-OFFICE",
  );
  assert.equal(officeUnit.parentName, "Directory University");
  assert.equal(officeUnit.parentCode, "DIR-U");
  const adminSummary = await request("GET", users + "/summary", admin);
  assert.equal(adminSummary.statusCode, 200, adminSummary.body);
  assert.ok(adminSummary.json().totalAccounts >= 2);
  assert.ok(adminSummary.json().organizations.length >= 1);
  const analystSummary = await request("GET", users + "/summary", analyst);
  assert.equal(analystSummary.statusCode, 200, analystSummary.body);
  assert.ok(
    analystSummary
      .json()
      .categories.every((item) => ["staff", "student"].includes(item.category)),
  );
  const staffRows = (
    await request(
      "GET",
      users + "?category=staff&search=directory.staff",
      admin,
    )
  ).json();
  assert.equal(staffRows.users[0].affiliation, "Computing Office");
  assert.equal(staffRows.users[0].originalYear, 2026);
  assert.equal(
    (await request("GET", users + "?search=directory.parent", viewer)).json()
      .users[0].wardCount,
    undefined,
  );
  assert.equal(
    (
      await request("POST", unitPath + "/archive", admin, {
        revision: unitRevision,
      })
    ).statusCode,
    409,
  );
  const end = await request("POST", path + "/affiliations", admin, {
    unitId,
    revision: affiliated.revision,
    action: "end",
  });
  assert.equal(end.statusCode, 204, end.body);
  const prior = (await request("GET", path, admin)).json().affiliations[0];
  assert.ok(prior.endedAt);
  assert.equal(
    (await request("GET", unitPath + "/impact", admin)).json()
      .activeAffiliations,
    0,
  );
  assert.equal(
    (
      await request("POST", unitPath + "/archive", admin, {
        revision: unitRevision,
      })
    ).statusCode,
    201,
  );
  const history = (await request("GET", path + "/activity", admin)).body;
  assert.ok(history.includes("iam.account.update"));
  assert.ok(
    !history.includes("private@example.net") && !history.includes("Email only"),
  );
  console.log(
    "Directory field persistence, sensitive read and write authorization, stale revision, affiliation lifecycle, organizational dependencies and audit passed.",
  );
} finally {
  await fixture.close();
}
