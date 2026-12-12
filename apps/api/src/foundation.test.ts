import { describe, expect, it } from "vitest";
import { validateConfig } from "./config.js";
import { HealthController, type DatabaseService } from "./module.js";
describe("configuration", () => {
  it("rejects missing or malformed settings", () => {
    expect(() => validateConfig({})).toThrow("DATABASE_URL");
    expect(() =>
      validateConfig({
        DATABASE_URL: "bad",
        FRONTEND_ORIGIN: "http://localhost:5173",
      }),
    ).toThrow("DATABASE_URL");
    expect(() =>
      validateConfig({
        DATABASE_URL: "postgresql://localhost/test",
        FRONTEND_ORIGIN: "http://localhost:5173",
        PORT: "70000",
      }),
    ).toThrow("PORT");
  });
  it("accepts valid settings", () => {
    expect(
      validateConfig({
        DATABASE_URL: "postgresql://localhost/test",
        FRONTEND_ORIGIN: "http://localhost:5173",
      }).port,
    ).toBe(3001);
  });
});
describe("health", () => {
  it("reports liveness and database readiness", async () => {
    const h = new HealthController({
      check: async () => {},
    } as unknown as DatabaseService);
    expect(h.live()).toEqual({ status: "ok" });
    expect(await h.ready()).toEqual({ status: "ok" });
  });
  it("returns unavailable on database failure", async () => {
    const h = new HealthController({
      check: async () => {
        throw new Error("secret");
      },
    } as unknown as DatabaseService);
    await expect(h.ready()).rejects.toMatchObject({
      status: 503,
      message: "Service unavailable",
    });
  });
});
