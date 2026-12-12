export type AppConfig = {
  databaseUrl: string;
  port: number;
  frontendOrigin: string;
};
export function validateConfig(env: NodeJS.ProcessEnv): AppConfig {
  const databaseUrl = env.DATABASE_URL;
  if (!databaseUrl) throw new Error("DATABASE_URL is required");
  try {
    const url = new URL(databaseUrl);
    if (
      !["postgres:", "postgresql:"].includes(url.protocol) ||
      !url.hostname ||
      url.pathname === "/"
    )
      throw new Error();
  } catch {
    throw new Error(
      "DATABASE_URL must be a PostgreSQL URL with a database name",
    );
  }
  const port = Number(env.PORT ?? "3001");
  if (!Number.isInteger(port) || port < 1 || port > 65535)
    throw new Error("PORT must be an integer between 1 and 65535");
  const frontendOrigin = env.FRONTEND_ORIGIN;
  try {
    if (
      !frontendOrigin ||
      new URL(frontendOrigin).origin !== frontendOrigin ||
      !["http:", "https:"].includes(new URL(frontendOrigin).protocol)
    )
      throw new Error();
  } catch {
    throw new Error("FRONTEND_ORIGIN must be an HTTP(S) origin");
  }
  return { databaseUrl, port, frontendOrigin };
}
