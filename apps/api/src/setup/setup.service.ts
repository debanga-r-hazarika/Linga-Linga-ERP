import { createHash, randomUUID, timingSafeEqual } from "node:crypto";
import {
  ConflictException,
  ForbiddenException,
  Injectable,
  BadRequestException,
} from "@nestjs/common";
import { sql, eq } from "drizzle-orm";
import {
  account,
  iamHistory,
  identity,
  person,
  protectedAuthority,
  systemInstallation,
  user,
  type createDatabase,
} from "@great/database";
import {
  hashTemporaryPassword,
  normalizeUsername,
  usernamePattern,
  validPassword,
} from "../auth/routes.js";

type Database = ReturnType<typeof createDatabase>["db"];

export type BootstrapInput = {
  bootstrapToken: string;
  username: string;
  displayName: string;
  password: string;
  institutionName?: string;
  institutionShortName?: string;
  timeZone?: string;
  locale?: string;
};

export type SetupStatus = {
  available: boolean;
  reason?: string;
  databaseReady: boolean;
  bootstrapClosed: boolean;
  hasProductionAnchor: boolean;
};

const SETUP_ADVISORY_LOCK_ID = 16273505;

function isLoopbackAddress(ip: string | undefined): boolean {
  if (!ip) return false;
  return ip === "127.0.0.1" || ip === "::1" || ip === "::ffff:127.0.0.1";
}

function verifyBootstrapToken(
  providedToken: string,
  env: NodeJS.ProcessEnv,
  nowMs: number,
): boolean {
  const expectedHash = env.SETUP_BOOTSTRAP_TOKEN_HASH?.trim().toLowerCase();
  const expiresAtRaw = env.SETUP_BOOTSTRAP_EXPIRES_AT?.trim();
  if (!expectedHash || !/^[0-9a-f]{64}$/.test(expectedHash)) {
    return false;
  }
  if (expiresAtRaw) {
    const expiresAt = Number(expiresAtRaw);
    if (!Number.isFinite(expiresAt) || nowMs > expiresAt) {
      return false;
    }
  }
  const actualHash = createHash("sha256")
    .update(providedToken, "utf8")
    .digest("hex");
  const expectedBuf = Buffer.from(expectedHash, "hex");
  const actualBuf = Buffer.from(actualHash, "hex");
  if (expectedBuf.length !== actualBuf.length) return false;
  return timingSafeEqual(expectedBuf, actualBuf);
}

@Injectable()
export class SetupService {
  private consumed = false;

  constructor(
    private readonly db: Database,
    private readonly env: NodeJS.ProcessEnv = process.env,
    private readonly now: () => number = Date.now,
  ) {}

  private hasActiveBootstrapWindow(): boolean {
    if (this.consumed) return false;
    const expectedHash =
      this.env.SETUP_BOOTSTRAP_TOKEN_HASH?.trim().toLowerCase();
    if (!expectedHash || !/^[0-9a-f]{64}$/.test(expectedHash)) return false;
    const expiresAtRaw = this.env.SETUP_BOOTSTRAP_EXPIRES_AT?.trim();
    if (expiresAtRaw) {
      const expiresAt = Number(expiresAtRaw);
      if (!Number.isFinite(expiresAt) || this.now() > expiresAt) return false;
    }
    return true;
  }

  async getStatus(): Promise<SetupStatus> {
    try {
      const [installation] = await this.db
        .select({ bootstrapClosed: systemInstallation.bootstrapClosed })
        .from(systemInstallation)
        .where(eq(systemInstallation.id, true));

      const [prodAnchor] = await this.db
        .select({ accountId: protectedAuthority.accountId })
        .from(protectedAuthority)
        .where(eq(protectedAuthority.environment, "production"));

      const [existingNonSynthetic] = await this.db
        .select({ userId: identity.userId })
        .from(identity)
        .where(eq(identity.synthetic, false))
        .limit(1);

      const bootstrapClosed = Boolean(installation?.bootstrapClosed);
      const hasProductionAnchor = Boolean(prodAnchor);

      if (bootstrapClosed || hasProductionAnchor || existingNonSynthetic) {
        return {
          available: false,
          reason:
            "This installation is already initialized. Sign in with your administrator account.",
          databaseReady: true,
          bootstrapClosed: true,
          hasProductionAnchor,
        };
      }

      if (!this.hasActiveBootstrapWindow()) {
        return {
          available: false,
          reason:
            "First-time setup mode is not active. Launch SETUP.ps1 to generate a one-time setup token.",
          databaseReady: true,
          bootstrapClosed: false,
          hasProductionAnchor: false,
        };
      }

      return {
        available: true,
        databaseReady: true,
        bootstrapClosed: false,
        hasProductionAnchor: false,
      };
    } catch {
      return {
        available: false,
        reason:
          "Database schema is not ready. Run database migrations before starting setup.",
        databaseReady: false,
        bootstrapClosed: false,
        hasProductionAnchor: false,
      };
    }
  }

  async bootstrap(input: BootstrapInput, clientIp: string | undefined) {
    if (!isLoopbackAddress(clientIp)) {
      throw new ForbiddenException(
        "First-time setup is restricted to the local machine.",
      );
    }

    if (this.consumed) {
      throw new ConflictException(
        "First-time setup has already been completed.",
      );
    }

    const token =
      typeof input.bootstrapToken === "string"
        ? input.bootstrapToken.trim()
        : "";
    if (!token || !verifyBootstrapToken(token, this.env, this.now())) {
      throw new ForbiddenException(
        "Invalid or expired one-time setup token. Relaunch SETUP.ps1 to generate a new token.",
      );
    }

    const username = normalizeUsername(input.username);
    if (!username || !usernamePattern.test(username)) {
      throw new BadRequestException(
        "Username must be 3–32 characters using lowercase letters, numbers, dots, underscores, or hyphens.",
      );
    }

    const displayName =
      typeof input.displayName === "string" ? input.displayName.trim() : "";
    if (displayName.length < 2 || displayName.length > 120) {
      throw new BadRequestException(
        "Administrator display name must be between 2 and 120 characters.",
      );
    }

    if (!validPassword(input.password)) {
      throw new BadRequestException(
        "Password must be between 8 and 256 characters.",
      );
    }

    const passwordHash = await hashTemporaryPassword(input.password);
    const userId = randomUUID();
    const personId = randomUUID();
    const accountRowId = randomUUID();
    const identityId = randomUUID();
    const revision = randomUUID();

    const result = await this.db.transaction(async (tx) => {
      await tx.execute(
        sql`select pg_advisory_xact_lock(${SETUP_ADVISORY_LOCK_ID})`,
      );

      if (this.consumed) {
        throw new ConflictException(
          "First-time setup has already been completed.",
        );
      }

      const [installation] = await tx
        .select({ bootstrapClosed: systemInstallation.bootstrapClosed })
        .from(systemInstallation)
        .where(eq(systemInstallation.id, true));

      if (installation?.bootstrapClosed) {
        throw new ConflictException(
          "First-time setup has already been completed.",
        );
      }

      const [prodAnchor] = await tx
        .select({ accountId: protectedAuthority.accountId })
        .from(protectedAuthority)
        .where(eq(protectedAuthority.environment, "production"));

      if (prodAnchor) {
        throw new ConflictException(
          "A production SuperAdmin anchor already exists.",
        );
      }

      const [existingNonSynthetic] = await tx
        .select({ userId: identity.userId })
        .from(identity)
        .where(eq(identity.synthetic, false))
        .limit(1);

      if (existingNonSynthetic) {
        throw new ConflictException(
          "An existing institutional account already exists in this database.",
        );
      }

      const [existingUser] = await tx
        .select({ id: user.id })
        .from(user)
        .where(eq(user.username, username));

      if (existingUser) {
        throw new ConflictException("That username is already in use.");
      }

      await tx.insert(user).values({
        id: userId,
        name: displayName,
        email: `${username}@institution.local`,
        emailVerified: true,
        username,
        displayUsername: username,
      });

      await tx.insert(account).values({
        id: accountRowId,
        accountId: userId,
        providerId: "credential",
        userId,
        password: passwordHash,
      });

      await tx.insert(person).values({
        id: personId,
      });

      await tx.insert(identity).values({
        id: identityId,
        userId,
        institutionalReference: "ADMIN-0001",
        personId,
        displayName,
        category: "staff",
        state: "active",
        mustChangePassword: false,
        revision,
        initialAdministrator: true,
        synthetic: false,
        hiddenFromDirectory: true,
      });

      await tx.insert(protectedAuthority).values({
        environment: "production",
        accountId: userId,
        state: "active",
        synthetic: false,
        provider: "credential",
        credentialReady: true,
      });

      await tx.insert(iamHistory).values({
        actorId: userId,
        targetAccountId: userId,
        operation: "system.bootstrap",
        outcome: "succeeded",
        reasonCode: "institutional_change",
        context: "First-time SuperAdmin bootstrap completed",
      });

      await tx
        .insert(systemInstallation)
        .values({
          id: true,
          bootstrapClosed: true,
          initializedByAccountId: userId,
          institutionName: input.institutionName?.trim() || null,
          institutionShortName: input.institutionShortName?.trim() || null,
          timeZone: input.timeZone?.trim() || null,
          locale: input.locale?.trim() || null,
        })
        .onConflictDoUpdate({
          target: systemInstallation.id,
          set: {
            bootstrapClosed: true,
            initializedByAccountId: userId,
            institutionName: input.institutionName?.trim() || null,
            institutionShortName: input.institutionShortName?.trim() || null,
            timeZone: input.timeZone?.trim() || null,
            locale: input.locale?.trim() || null,
          },
        });

      return { ok: true as const, username };
    });

    this.consumed = true;
    return result;
  }
}
