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
  controllers: [HealthController],
  providers: [
    DatabaseService,
    {
      provide: AuthorizationService,
      inject: [DatabaseService],
      useFactory: (database: DatabaseService) =>
        new AuthorizationService(database.connection.db),
    },
  ],
  exports: [AuthorizationService],
})
export class AppModule {}
