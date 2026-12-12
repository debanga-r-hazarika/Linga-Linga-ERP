import { config } from "dotenv";
import { createDatabase } from "@great/database";
import {
  grantDevelopmentSuperuser,
  provisionDevelopment,
} from "./provision.js";

config({ path: "../../.env", quiet: true });
const args = process.argv.slice(2);
if (
  !process.stdout.isTTY ||
  process.env.NODE_ENV === "production" ||
  !process.env.DATABASE_URL ||
  (args.length !== 0 &&
    !(args.length === 1 && args[0] === "--superuser") &&
    (args.length !== 2 || args[0] !== "--reset"))
) {
  console.error(
    "Use an interactive local development terminal with optional --reset <demo-username> or --superuser.",
  );
  process.exitCode = 1;
} else {
  const database = createDatabase(process.env.DATABASE_URL);
  try {
    if (args[0] === "--superuser") {
      await grantDevelopmentSuperuser(database, process.env);
      console.log(
        "Synthetic administrator holds development Superuser authority.",
      );
    } else {
      const results = await provisionDevelopment(
        database,
        process.env,
        args[1],
      );
      for (const result of results)
        console.log(result.username + ": " + result.password);
      if (!results.length)
        console.log("Synthetic accounts already exist. No passwords changed.");
    }
  } catch {
    console.error(
      "Development provisioning failed. Check the dedicated database and migrations.",
    );
    process.exitCode = 1;
  } finally {
    await database.close();
  }
}
