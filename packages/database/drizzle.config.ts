import { defineConfig } from "drizzle-kit";
import { config } from "dotenv";
config({ path: "../../.env", quiet: true });
if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is required");
export default defineConfig({
  dialect: "postgresql",
  schema: "./src/schema.ts",
  out: "./migrations",
  dbCredentials: { url: process.env.DATABASE_URL },
});
