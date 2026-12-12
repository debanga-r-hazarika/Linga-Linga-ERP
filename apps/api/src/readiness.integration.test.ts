import "reflect-metadata";
import { Module } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import {
  FastifyAdapter,
  type NestFastifyApplication,
} from "@nestjs/platform-fastify";
import { describe, expect, it } from "vitest";
import { DatabaseService, HealthController } from "./module.js";

@Module({
  controllers: [HealthController],
  providers: [
    {
      provide: DatabaseService,
      useValue: {
        check: async () => {
          throw new Error("sensitive database connection detail");
        },
      },
    },
  ],
})
class FailingDatabaseModule {}

describe("readiness HTTP contract", () => {
  it("returns a sanitized 503 when the database dependency fails", async () => {
    const app = await NestFactory.create<NestFastifyApplication>(
      FailingDatabaseModule,
      new FastifyAdapter(),
      { logger: false },
    );
    app.setGlobalPrefix("api");
    await app.init();
    try {
      const response = await app
        .getHttpAdapter()
        .getInstance()
        .inject({ method: "GET", url: "/api/health/ready" });
      expect(response.statusCode).toBe(503);
      expect(response.json()).toEqual({
        statusCode: 503,
        message: "Service unavailable",
        error: "Service Unavailable",
      });
      expect(response.body).not.toContain("sensitive");
    } finally {
      await app.close();
    }
  });
});
