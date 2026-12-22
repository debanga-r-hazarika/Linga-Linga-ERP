import {
  Controller,
  Get,
  Inject,
  Injectable,
  Module,
  OnApplicationShutdown,
  ServiceUnavailableException,
} from "@nestjs/common";
import { createDatabase } from "@great/database";
import { AuthorizationService } from "./iam/authority.js";
import { UserManagementController } from "./iam/user-management.controller.js";
import { UserManagementService } from "./iam/user-management.js";
import { AccessManagementController } from "./iam/access-management.controller.js";
import { AccessProfilesService } from "./iam/access-profiles.js";
import { AccessAssignmentsService } from "./iam/access-assignments.js";
import { BulkController } from "./iam/bulk.controller.js";
import { IamWorkspaceController } from "./iam/workspace.controller.js";
import { IamWorkspaceService } from "./iam/workspace.js";
import {
  IdentityAttributeController,
  OrganizationController,
  UniversityIdController,
  OrganizationService,
} from "./iam/organization.js";
import { BulkService } from "./iam/bulk.js";
import { SetupController } from "./setup/setup.controller.js";
import { SetupService } from "./setup/setup.service.js";
@Injectable()
export class DatabaseService implements OnApplicationShutdown {
  readonly connection = createDatabase(process.env.DATABASE_URL!);
  async check() {
    await this.connection.pool.query("SELECT 1");
  }
  async onApplicationShutdown() {
    await this.connection.close();
  }
}
@Controller("health")
export class HealthController {
  constructor(
    @Inject(DatabaseService) private readonly database: DatabaseService,
  ) {}
  @Get("live") live() {
    return { status: "ok" };
  }
  @Get("ready") async ready() {
    try {
      await this.database.check();
      return { status: "ok" };
    } catch {
      throw new ServiceUnavailableException("Service unavailable");
    }
  }
}
@Module({
  controllers: [
    HealthController,
    UserManagementController,
    AccessManagementController,
    BulkController,
    IamWorkspaceController,
    IdentityAttributeController,
    OrganizationController,
    UniversityIdController,
    SetupController,
  ],
  providers: [
    DatabaseService,
    {
      provide: OrganizationService,
      inject: [DatabaseService, AuthorizationService, AccessAssignmentsService],
      useFactory: (
        db: DatabaseService,
        auth: AuthorizationService,
        assignments: AccessAssignmentsService,
      ) => new OrganizationService(db.connection.db, auth, assignments),
    },
    {
      provide: IamWorkspaceService,
      inject: [DatabaseService, AuthorizationService],
      useFactory: (db: DatabaseService, auth: AuthorizationService) =>
        new IamWorkspaceService(db.connection.db, auth),
    },
    {
      provide: BulkService,
      inject: [
        DatabaseService,
        AuthorizationService,
        UserManagementService,
        AccessAssignmentsService,
      ],
      useFactory: (
        database: DatabaseService,
        authorization: AuthorizationService,
        users: UserManagementService,
        assignments: AccessAssignmentsService,
      ) =>
        new BulkService(
          database.connection.db,
          authorization,
          users,
          assignments,
        ),
    },
    {
      provide: AuthorizationService,
      inject: [DatabaseService],
      useFactory: (database: DatabaseService) =>
        new AuthorizationService(database.connection.db),
    },
    {
      provide: UserManagementService,
      inject: [DatabaseService, AuthorizationService, AccessAssignmentsService],
      useFactory: (
        database: DatabaseService,
        authorization: AuthorizationService,
        assignments: AccessAssignmentsService,
      ) =>
        new UserManagementService(
          database.connection.db,
          authorization,
          assignments,
        ),
    },
    {
      provide: AccessProfilesService,
      inject: [DatabaseService, AuthorizationService],
      useFactory: (
        database: DatabaseService,
        authorization: AuthorizationService,
      ) => new AccessProfilesService(database.connection.db, authorization),
    },
    {
      provide: AccessAssignmentsService,
      inject: [DatabaseService, AuthorizationService],
      useFactory: (
        database: DatabaseService,
        authorization: AuthorizationService,
      ) => new AccessAssignmentsService(database.connection.db, authorization),
    },
    {
      provide: SetupService,
      inject: [DatabaseService],
      useFactory: (database: DatabaseService) =>
        new SetupService(database.connection.db),
    },
  ],
  exports: [AuthorizationService],
})
export class AppModule {}
