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

User Management is available under Fusion IAM for authorized accounts. Apply `pnpm db:migrate` for the directory indexes. Use `pnpm test:iam` for scoped HTTP workflows and the representative directory benchmark. `pnpm test:browser` also exercises the production-build User Management interface and stores its screenshots in the ignored `.tools/stage-02.2/` directory.

Authorized operators can use Access Profiles, Default Access and Access Assignments. Temporary Access is available in My Profile. The live catalogue reserves the existing account permissions and currently has no delegable permissions. The test harness registers optional baseline and programme permissions only in isolated fixtures. Stage 02.3 browser screenshots are saved in `.tools/stage-02.3/`.

Bulk Management accepts an authorized Directory selection, a versioned Excel template, a safe Excel workbook with mapped columns, or an editable grid. Operators can review changes, choose a validation policy and monitor batches. The Central Directory supports saved views, typed filters, configurable columns and authorized exports. Apply `pnpm db:migrate` before using the updated IAM workspaces.

Workbook uploads are limited to 700 KB compressed, 12 MiB expanded, three worksheets, 26 input columns and 10,000 records. Directory export supports up to 25,000 authorized records per request. Securely handle operator-supplied workbooks and collect generated passwords once during the 15-minute delivery window.

Successful row outcomes and IAM mutations commit together. A batch that loses its worker is shown as interrupted when its lease expires. Use its retry action to review eligible unfinished records again. Password-bearing retries require secure resubmission or explicitly selected generation. Run `pnpm test:iam` for the compiled API suites and `pnpm test:browser` for browser checks. Stage 02.4 screenshots are saved in `.tools/stage-02.4/`.

Phase 01 was accepted for local development. See [the Stage 01.4 report](docs/phases/phase-01/01.4-COMPLETION.md) for the isolated backup and restore exercise and outstanding deployment checks.

Public branding, institutional defaults, sign-in emblem, and optional `themeOverrides` are in `apps/web/src/institution.ts`. Canonical Crimson Chancellor tokens and Tailwind theme definitions are in `apps/web/src/index.css`, and the default favicon is in `apps/web/public/favicon.svg`. Appearance and sidebar preferences are browser-local. The API binds to loopback and a production deployment needs a suitable local reverse proxy. See [docs/PRODUCTION_CHECKLIST.md](docs/PRODUCTION_CHECKLIST.md).

See [AGENDA.md](AGENDA.md), [DESIGN.md](DESIGN.md), and [AGENTS.md](AGENTS.md) for product, design and working guidance.

### Fusion IAM workspace

Open `/iam` to reach the first authorized Fusion IAM destination, with Overview preferred (`Institutional Command Centre`). All eight Fusion IAM workspaces — Overview, Central Directory, Bulk Management, Access Profiles, Access Assignments, User Access (Access Intelligence), Audit Logs (`/iam/activity` and `/iam/audit-logs`), and Configuration (Interactive Organizational Hierarchy Explorer, Visual University ID Format Designer, Custom Identity Attributes) — share authorized analytics, interactive graphs/matrices, non-mutating impact simulations backed by `AuthorizationService`, and streaming `.xlsx` reports/exports.

Use unique temporary passwords in bulk workbooks. Reusing one is allowed with a warning, and each recipient must change it at first sign-in. Interrupted batches with successful rows or linked retries are retained, and operators can exclude or restore individual ready/skipped rows prior to execution. Eligible incomplete batch deletions appear in Audit Logs.

Run `node scripts/stage-02.5-http.mjs`, `node scripts/stage-02.7-http.mjs`, and `node scripts/stage-02.7-browser.mjs` after `pnpm build` to verify the workspaces and Access Intelligence flows with isolated local fixtures. Browser screenshots and WCAG 2.2 AA verification reports are saved to `.tools/stage-02.7/` (alongside earlier `.tools/stage-01.3/`–`.tools/stage-02.6/` artifacts).

The Stage 02.6 local synthetic-ID migration maps the six known development accounts to generated IDs. It uses DEV-IT, DEV-CSE, DEV-VC and DEV-BCA as development-only organizational references, with 2026 as the synthetic student enrollment year. Historical IDs remain in `iam_university_id_history`. The migration is restricted to known synthetic accounts in dedicated local development databases.

### Bulk Operations Studio

Stage 02.8 extends bulk onboarding, existing account operations and batch review. Operators can prepare mapped Excel or CSV records, save work in owner-scoped drafts and review ward relationships for Parent bulk onboarding. Drafts require the current operator authorization and expire after 30 days. Supply any required credentials or original import files again after resuming. See the [Stage 02.8 specification](docs/phases/phase-02/02.8-SPECIFICATION.md) and [current verification ledger](docs/phases/phase-02/02.8-COMPLETION.md).
