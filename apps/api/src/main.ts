import "reflect-metadata";
import { config } from "dotenv";
import { resolve } from "node:path";
import { NestFactory } from "@nestjs/core";
import {
  FastifyAdapter,
  type NestFastifyApplication,
} from "@nestjs/platform-fastify";
import { ValidationPipe } from "@nestjs/common";
import { DocumentBuilder, SwaggerModule } from "@nestjs/swagger";
import { AppModule, DatabaseService } from "./module.js";
import { validateConfig } from "./config.js";
import { randomUUID } from "node:crypto";
import { SafeNestLogger } from "./logger.js";
import { LogController } from "fastify";
import { authConfig } from "./auth/config.js";
import { registerAuthentication } from "./auth/routes.js";
import { AuthorizationService } from "./iam/authority.js";
config({ path: resolve(process.cwd(), "../../.env") });
async function bootstrap() {
  let settings;
  let authentication;
  try {
    settings = validateConfig(process.env);
    authentication = authConfig(process.env, settings.frontendOrigin);
  } catch (error) {
    console.error(
      error instanceof Error ? error.message : "Invalid configuration",
    );
    process.exitCode = 1;
    return;
  }
  const app = await NestFactory.create<NestFastifyApplication>(
    AppModule,
    new FastifyAdapter({
      trustProxy: false,
      logger: {
        level: process.env.NODE_ENV === "production" ? "info" : "debug",
        serializers: {
          err: () => ({ type: "Error", message: "Internal error", stack: "" }),
        },
      },
      logController: new LogController({ disableRequestLogging: true }),
      genReqId: () => randomUUID(),
    }),
    { logger: new SafeNestLogger() },
  );
  const server = app.getHttpAdapter().getInstance();
  const authDatabase = app.get(DatabaseService).connection;
  server.addHook("onRoute", (route) => {
    if (route.method === "POST" && route.url.startsWith("/api/iam/bulk/"))
      route.bodyLimit = 2_500_000;
  });
  server.addHook("onRequest", (request, reply, done) => {
    reply.header("x-request-id", request.id);
    done();
  });
  server.addHook("onResponse", (request, reply, done) => {
    request.log.info(
      {
        event: "http.completed",
        requestId: request.id,
        method: request.method,
        route: request.routeOptions.url ?? "unmatched",
        status: reply.statusCode,
        durationMs: Math.round(reply.elapsedTime * 100) / 100,
      },
      "request completed",
    );
    done();
  });
  app.setGlobalPrefix("api");
  app.enableCors({ origin: settings.frontendOrigin, credentials: true });
  const authorization = app.get(AuthorizationService);
  const { authenticate } = registerAuthentication(
    server,
    authDatabase,
    authentication,
    Date.now,
    authorization.config,
  );
  authorization.bindAuthentication(authenticate, authentication);
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
    }),
  );
  app.enableShutdownHooks();
  const document = SwaggerModule.createDocument(
    app,
    new DocumentBuilder().setTitle("Great ERP API").setVersion("0.1").build(),
  );
  SwaggerModule.setup("api/docs", app, document, { ui: false });
  await app.listen(settings.port, "127.0.0.1");
}
bootstrap().catch(() => {
  console.error(
    "Application startup failed. Check runtime configuration and service availability.",
  );
  process.exitCode = 1;
});
