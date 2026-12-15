import { eq, sql } from "drizzle-orm";
import {
  identity,
  iamHistory,
  organizationalUnit,
  protectedAuthority,
  universityIdHistory,
  user,
  type createDatabase,
} from "@great/database";
import { allocateUniversityId } from "./university-id.js";

type Database = ReturnType<typeof createDatabase>;
const demos = [
  { username: "admin", category: "staff", organization: "DEV-IT" },
  { username: "staff.demo", category: "staff", organization: "DEV-IT" },
  { username: "faculty.demo", category: "faculty", organization: "DEV-CSE" },
  { username: "executive.demo", category: "executive", organization: "DEV-VC" },
  {
    username: "student.demo",
    category: "student",
    organization: "DEV-BCA",
    year: 2026,
  },
  { username: "parent.demo", category: "parent" },
] as const;
const units = [
  {
    code: "DEV-ROOT",
    name: "Synthetic Institution",
    type: "institution",
    categories: ["staff", "faculty", "executive", "student", "parent"],
  },
  {
    code: "DEV-IT",
    name: "Synthetic Information Technology",
    type: "administrative_department",
    categories: ["staff"],
  },
  {
    code: "DEV-CSE",
    name: "Synthetic Computer Science",
    type: "academic_department",
    categories: ["faculty"],
  },
  {
    code: "DEV-VC",
    name: "Synthetic Executive Office",
    type: "executive_office",
    categories: ["executive"],
  },
  {
    code: "DEV-BCA",
    name: "Synthetic Computing Programme",
    type: "programme",
    categories: ["student"],
  },
] as const;

/** Explicit fixtures only. The caller must supply a local development database URL. */
export async function migrateSyntheticUniversityIds(
  database: Database,
  env: NodeJS.ProcessEnv,
) {
  if (env.NODE_ENV === "production" || !env.DATABASE_URL)
    throw new Error("Synthetic ID migration is disabled");
  const target = new URL(env.DATABASE_URL);
  if (
    !["localhost", "127.0.0.1", "[::1]"].includes(target.hostname) ||
    !["/linga_great_erp_dev", "/linga_great_erp_auth_test"].includes(
      target.pathname,
    )
  )
    throw new Error(
      "Synthetic ID migration requires the dedicated local development database",
    );
  return database.db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(16273504)`);
    const [anchor] = await tx
      .select()
      .from(protectedAuthority)
      .where(eq(protectedAuthority.environment, "development"))
      .for("update");
    if (!anchor) throw new Error("Development recovery anchor is required");
    const [admin] = await tx
      .select({ id: user.id })
      .from(user)
      .where(eq(user.username, "admin"));
    if (!admin || anchor.accountId !== admin.id)
      throw new Error(
        "Development recovery anchor does not match the synthetic administrator",
      );
    const actors = await tx
      .select({
        username: user.username,
        accountId: identity.userId,
        category: identity.category,
        synthetic: identity.synthetic,
        reference: identity.institutionalReference,
        originalOrganizationId: identity.originalOrganizationId,
        originalYear: identity.originalYear,
      })
      .from(user)
      .innerJoin(identity, eq(user.id, identity.userId))
      .where(
        sql`${user.username} in (${sql.join(
          demos.map((demo) => sql`${demo.username}`),
          sql`, `,
        )})`,
      )
      .for("update", { of: identity });
    if (actors.length !== demos.length)
      throw new Error("The six known synthetic accounts are required");
    for (const demo of demos) {
      const actor = actors.find((item) => item.username === demo.username);
      if (!actor || !actor.synthetic || actor.category !== demo.category)
        throw new Error(
          "A development account does not match its synthetic category",
        );
      const [history] = await tx
        .select()
        .from(universityIdHistory)
        .where(eq(universityIdHistory.accountId, actor.accountId));
      if (history) {
        if (
          history.previousId !== "DEV-" + demo.username ||
          history.universityId !== actor.reference
        )
          throw new Error(
            "Synthetic ID mapping no longer matches the current account",
          );
      } else if (
        actor.reference !== "DEV-" + demo.username ||
        actor.originalOrganizationId ||
        actor.originalYear
      )
        throw new Error(
          "Synthetic account has an unexpected reference or affiliation",
        );
    }
    const known = new Map<string, string>();
    for (const unit of units) {
      const parentId = unit.code === "DEV-ROOT" ? null : known.get("DEV-ROOT")!;
      const [existing] = await tx
        .select()
        .from(organizationalUnit)
        .where(eq(organizationalUnit.code, unit.code))
        .for("update");
      if (existing) {
        if (
          existing.name !== unit.name ||
          existing.unitType !== unit.type ||
          existing.parentId !== parentId ||
          existing.archivedAt ||
          existing.applicableCategories.length !== unit.categories.length ||
          !unit.categories.every((category) =>
            existing.applicableCategories.includes(
              category as (typeof existing.applicableCategories)[number],
            ),
          )
        )
          throw new Error(
            "A synthetic organizational code is already used by an incompatible unit",
          );
        known.set(unit.code, existing.id);
      } else {
        const [created] = await tx
          .insert(organizationalUnit)
          .values({
            name: unit.name,
            shortName: unit.name,
            code: unit.code,
            unitType: unit.type,
            parentId,
            applicableCategories: [...unit.categories],
            createdBy: anchor.accountId,
            updatedBy: anchor.accountId,
            description: "Development-only synthetic reference data",
          })
          .returning({ id: organizationalUnit.id });
        known.set(unit.code, created!.id);
      }
    }
    let migrated = 0;
    for (const demo of demos) {
      const actor = actors.find((item) => item.username === demo.username)!;
      if (actor.reference !== "DEV-" + demo.username) continue;
      const organizationId =
        "organization" in demo ? known.get(demo.organization) : undefined;
      const year = "year" in demo ? demo.year : undefined;
      const generated = await allocateUniversityId(tx, {
        category: demo.category,
        year,
        organizationId,
      });
      await tx.insert(universityIdHistory).values({
        accountId: actor.accountId,
        previousId: actor.reference,
        universityId: generated.universityId,
        ruleRevision: generated.ruleRevision,
      });
      await tx
        .update(identity)
        .set({
          institutionalReference: generated.universityId,
          originalOrganizationId: organizationId,
          originalYear: year,
          universityIdRuleRevision: generated.ruleRevision,
          revision: crypto.randomUUID(),
        })
        .where(eq(identity.userId, actor.accountId));
      await tx.insert(iamHistory).values({
        actorId: anchor.accountId,
        targetAccountId: actor.accountId,
        operation: "iam.synthetic-id.migrate",
        outcome: "succeeded",
        context: JSON.stringify({
          previousReference: actor.reference,
          currentReference: generated.universityId,
        }),
      });
      migrated++;
    }
    return { migrated };
  });
}
