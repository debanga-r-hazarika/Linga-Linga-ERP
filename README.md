# The Great ERP

Phase 02 is active. The application includes sign-in, mandatory temporary-password change, My Workspace and My Profile. See [HANDOFF.md](HANDOFF.md) and the [Fusion IAM plan](docs/phases/phase-02/PLAN.md).

## Local prerequisites

Use Node.js 24 LTS, pnpm 12.28.0 and PostgreSQL. The locally provisioned development database is `linga_great_erp_dev`, owned by the dedicated development role `great_erp_dev`. The generated connection settings are in the ignored root `.env`. For another setup, provision a separate database and role without changing unrelated databases, copy `.env.example` to `.env`, and supply a PostgreSQL connection URL, API port and frontend origin. Set `BETTER_AUTH_URL` to the browser-facing origin and generate a unique `BETTER_AUTH_SECRET` of at least 32 random characters. Do not commit credentials.

On this machine, Node 24 is available in the ignored workspace-local `.tools/node` directory. In PowerShell, from the repository root:

```powershell
$env:Path = "$(Resolve-Path .tools/node);$env:Path"
node --version
pnpm install --frozen-lockfile
pnpm db:migrate
pnpm dev
```

Open [the sign-in page](http://localhost:5173/login) and use your institution-issued username. The Vite proxy forwards `/api` to `http://127.0.0.1:3001/api`. API liveness and readiness are `/api/health/live` and `/api/health/ready`. The OpenAPI document is `/api/docs-json`. Stop development servers with Ctrl+C.

`pnpm build`, `pnpm typecheck`, `pnpm lint`, `pnpm format:check`, and `pnpm test` run the corresponding checks. `pnpm db:generate` checks the Drizzle schema and `pnpm db:migrate` applies existing migrations to the configured database. Review migrations and target database before applying them. In production, serve the frontend and `/api` on the same HTTPS origin. Return the application HTML for direct frontend routes and preserve API errors under `/api`.

## Development authentication

Run `pnpm --filter @great/api auth:provision` in an interactive terminal after building the database package (`pnpm --filter @great/database build`). Initial credentials appear once for new synthetic accounts. Repeat runs leave existing credentials alone. For an explicitly selected demo account, run `pnpm --filter @great/api auth:provision --reset admin` (or another demo username). Reset revokes its sessions and requires a password change. The six accounts are already provisioned on the original development database. Use the reset command to obtain a fresh temporary password for an account you want to exercise.

After applying migrations, `pnpm --filter @great/api auth:provision --superuser` explicitly grants development Superuser authority to the existing synthetic `admin`. The command is idempotent and available only on a dedicated loopback development database. Synthetic password recovery still uses `--reset admin`. See the [production checklist](docs/PRODUCTION_CHECKLIST.md) for deploying a production recovery account.

Run `pnpm test` from the root with the dedicated local `linga_great_erp_dev` connection in `.env`. The integration suites create and remove randomly named isolated schemas. The Stage 02.1 suite includes the data migration from a populated Phase 01 schema and a 10,000-student authorization fixture. API operations are under `/api/auth`. Use the same browser origin as `FRONTEND_ORIGIN` for development requests. The session state endpoint reports the password-change requirement, and the identity and session endpoints require a fully active account.

Run `pnpm test:browser` with Microsoft Edge and the dedicated local PostgreSQL connection available. The browser suite checks the production build with an isolated schema and saves credential-free screenshots in the ignored `.tools/stage-01.3/` directory.

Phase 01 was accepted for local development. See [the Stage 01.4 report](docs/phases/phase-01/01.4-COMPLETION.md) for the isolated backup and restore exercise and outstanding deployment checks.

Public branding and institutional defaults are in `apps/web/src/institution.ts`. The sign-in palette is in `apps/web/src/index.css`, and the default favicon is in `apps/web/public`. Appearance and sidebar preferences are browser-local. The API binds to loopback and a production deployment needs a suitable local reverse proxy. See [docs/PRODUCTION_CHECKLIST.md](docs/PRODUCTION_CHECKLIST.md).

See [AGENDA.md](AGENDA.md), [DESIGN.md](DESIGN.md), and [AGENTS.md](AGENTS.md) for product, design and working guidance.
