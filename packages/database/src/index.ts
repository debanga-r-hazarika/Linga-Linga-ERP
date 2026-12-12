import { Pool } from "pg";
import { drizzle } from "drizzle-orm/node-postgres";
export * from "./schema.js";
export function createDatabase(connectionString: string) {
  const pool = new Pool({
    connectionString,
    max: 10,
    connectionTimeoutMillis: 3000,
  });
  return { pool, db: drizzle(pool), close: () => pool.end() };
}

export type DatabaseTransaction = Parameters<
  Parameters<ReturnType<typeof createDatabase>["db"]["transaction"]>[0]
>[0];

export { and, eq, gt } from "drizzle-orm";
