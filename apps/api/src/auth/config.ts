export function authConfig(env: NodeJS.ProcessEnv, frontendOrigin: string) {
  const baseURL = env.BETTER_AUTH_URL;
  const secret = env.BETTER_AUTH_SECRET;
  if (!secret || secret.length < 32)
    throw new Error("BETTER_AUTH_SECRET must have at least 32 characters");
  if (!baseURL) throw new Error("BETTER_AUTH_URL is required");
  const url = new URL(baseURL);
  const loopback = (value: URL) =>
    ["localhost", "127.0.0.1", "[::1]"].includes(value.hostname);
  const frontend = new URL(frontendOrigin);
  const development =
    env.NODE_ENV !== "production" && loopback(url) && loopback(frontend);
  if (
    url.origin !== baseURL ||
    (url.protocol !== "https:" && !(development && url.protocol === "http:")) ||
    (frontend.protocol !== "https:" &&
      !(development && frontend.protocol === "http:"))
  ) {
    throw new Error(
      "Authentication requires explicit HTTPS origins outside loopback development",
    );
  }
  return {
    baseURL,
    secret,
    trustedOrigins: [frontendOrigin, baseURL],
    secure: url.protocol === "https:",
    development,
  };
}
