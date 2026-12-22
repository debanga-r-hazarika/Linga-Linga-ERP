import { randomBytes, randomUUID } from "node:crypto";
import {
  account,
  identity,
  person,
  protectedAuthority,
  session,
  user,
  universityIdHistory,
  type createDatabase,
  type DatabaseTransaction,
} from "@great/database";
import { eq } from "@great/database";
import { hashTemporaryPassword, replacePassword } from "./routes.js";

type Database = ReturnType<typeof createDatabase>;
const demos = [
  ["admin", "staff", "Demo Administrator"],
  ["staff.demo", "staff", "Demo Staff"],
  ["faculty.demo", "faculty", "Demo Faculty"],
  ["executive.demo", "executive", "Demo Executive"],
  ["student.demo", "student", "Demo Student"],
  ["parent.demo", "parent", "Demo Parent"],
] as const;
const temporaryPassword = () => randomBytes(24).toString("base64url");

export function changeAccountLifecycle(
  database: Database,
  userId: string,
  state: typeof identity.$inferSelect.state,
) {
  return database.db.transaction((tx) =>
    changeAccountLifecycleInTransaction(tx, userId, state),
  );
}

export async function changeAccountLifecycleInTransaction(
  tx: DatabaseTransaction,
  userId: string,
  state: typeof identity.$inferSelect.state,
) {
  const [changed] = await tx
    .update(identity)
    .set({ state, revision: randomUUID() })
    .where(eq(identity.userId, userId))
    .returning({ id: identity.id });
  if (!changed) return false;
  await tx.delete(session).where(eq(session.userId, userId));
  return true;
}

function requireDevelopmentDatabase(env: NodeJS.ProcessEnv) {
  if (env.NODE_ENV === "production" || !env.DATABASE_URL)
    throw new Error("Development provisioning is disabled");
  const target = new URL(env.DATABASE_URL);
  if (
    !["127.0.0.1", "localhost", "[::1]"].includes(target.hostname) ||
    !["/linga_great_erp_dev", "/linga_great_erp_auth_test"].includes(
      target.pathname,
    )
  )
    throw new Error(
      "Development provisioning requires a dedicated local database",
    );
}

export async function grantDevelopmentSuperuser(
  database: Database,
  env: NodeJS.ProcessEnv,
) {
  requireDevelopmentDatabase(env);
  await database.db.transaction(async (tx) => {
    const [candidate] = await tx
      .select({
        accountId: identity.userId,
        reference: identity.institutionalReference,
        synthetic: identity.synthetic,
        initial: identity.initialAdministrator,
      })
      .from(identity)
      .innerJoin(user, eq(identity.userId, user.id))
      .where(eq(user.username, "admin"))
      .for("update", { of: identity });
    const [mapping] =
      candidate && candidate.reference !== "DEV-admin"
        ? await tx
            .select()
            .from(universityIdHistory)
            .where(eq(universityIdHistory.accountId, candidate.accountId))
        : [];
    if (
      !candidate?.synthetic ||
      !candidate.initial ||
      (candidate.reference !== "DEV-admin" &&
        !(
          mapping?.previousId === "DEV-admin" &&
          mapping.universityId === candidate.reference
        ))
    )
      throw new Error(
        "The synthetic development administrator must already exist",
      );
    await tx
      .insert(protectedAuthority)
      .values({
        accountId: candidate.accountId,
        environment: "development",
        synthetic: true,
      })
      .onConflictDoNothing({ target: protectedAuthority.environment });
    const [anchor] = await tx
      .select()
      .from(protectedAuthority)
      .where(eq(protectedAuthority.environment, "development"))
      .for("update");
    if (anchor?.accountId !== candidate.accountId)
      throw new Error("A different development recovery anchor already exists");
    await tx
      .update(identity)
      .set({ hiddenFromDirectory: true })
      .where(eq(identity.userId, candidate.accountId));
  });
}

export async function provisionDevelopment(
  database: Database,
  env: NodeJS.ProcessEnv,
  reset?: string,
) {
  requireDevelopmentDatabase(env);
  if (reset && !demos.some(([name]) => name === reset))
    throw new Error("Select a synthetic development username to reset");
  const results: { username: string; password: string }[] = [];
  for (const [name, category, displayName] of demos) {
    if (reset && name !== reset) continue;
    const existing = (
      await database.db
        .select({ userId: user.id, profile: identity })
        .from(user)
        .leftJoin(identity, eq(user.id, identity.userId))
        .where(eq(user.username, name))
    )[0];
    if (existing) {
      if (!existing.profile?.synthetic)
        throw new Error(
          "Development username belongs to a non-synthetic account",
        );
      if (reset) {
        const password = temporaryPassword();
        const changed = await replacePassword(
          database,
          existing.profile,
          await hashTemporaryPassword(password),
          true,
          { developmentRecovery: true },
        );
        if (!changed) throw new Error("Account changed during reset");
        results.push({
          username: name,
          password,
        });
      }
      continue;
    }
    if (reset) throw new Error("Provision account before resetting it");
    const password = temporaryPassword();
    const hash = await hashTemporaryPassword(password);
    const created = await database.db.transaction(async (tx) => {
      const id = randomUUID();
      const inserted = await tx
        .insert(user)
        .values({
          id,
          name: displayName,
          username: name,
          displayUsername: name,
          email: id + "@identity.invalid",
        })
        .onConflictDoNothing({ target: user.username })
        .returning({ id: user.id });
      if (!inserted.length) return false;
      const [individual] = await tx
        .insert(person)
        .values({})
        .returning({ id: person.id });
      if (!individual) throw new Error("Person could not be created");
      await tx.insert(account).values({
        id: randomUUID(),
        userId: id,
        accountId: id,
        providerId: "credential",
        password: hash,
      });
      await tx.insert(identity).values({
        id: randomUUID(),
        userId: id,
        personId: individual.id,
        institutionalReference: "DEV-" + name,
        displayName,
        category,
        revision: randomUUID(),
        synthetic: true,
        initialAdministrator: name === "admin",
      });
      return true;
    });
    if (created) results.push({ username: name, password });
  }
  return results;
}
