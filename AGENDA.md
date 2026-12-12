# The Great ERP — Product and Engineering Direction

## Product vision

The Great ERP is a premium, fast, lean university management system for approximately 30–40 university clients, with 10,000+ students per institution. Each university has an independent deployment and database. Exceptional UI/UX, responsiveness, and practical university workflows are core requirements. Fusion IAM supports identity and access management. Keep IGA, access recertification, compliance campaigns, and complex governance outside the approved scope.

Develop a reusable reference implementation using synthetic institutional data. Prefer a shared maintainable codebase with institution-specific configuration, branding, data, integrations, and environment settings. Client-specific UI, workflow, or source changes are permitted when genuinely necessary. Track production requirements throughout development in [docs/PRODUCTION_CHECKLIST.md](docs/PRODUCTION_CHECKLIST.md).

The five identity categories are Staff, Faculty, Executives, Students, and Parents. Identity category is distinct from role, access profile, entitlement, and institutional responsibility. One person may hold multiple responsibilities under one account.

## Confirmed product requirements

The product-level module map and module boundaries are in [docs/modules/OVERVIEW.md](docs/modules/OVERVIEW.md). It includes My Workspace, Fusion IAM, Academic Management, Admissions CRM, Student Management, Faculty and HOD Workspaces, Examination Management, Fusion Finance, Student and Parent Portals, Institutional Operations, and Reports, Analytics and Institutional Settings. Detailed functional specifications are planned only when their phase becomes active.

Deliver usable end-to-end features and reuse domain data across modules instead of duplicating entities. Support individual and bulk workflows where operationally relevant, including groups of 100–200+ students and institution-wide operations. Applicable spreadsheet workflows should include import/export, selection, validation previews, batch processing, and row-level errors. Avoid hundreds of individual HTTP requests for bulk work.

The [Phase 01 plan](docs/phases/phase-01/PLAN.md) records the application and authentication foundation. The [active Fusion IAM plan](docs/phases/phase-02/PLAN.md) records the approved identity and authorization direction. Institutional configuration is developer-managed without a settings interface.

## Technology direction

- Frontend: React, Vite, TypeScript, Tailwind CSS, shadcn/ui, React Router, TanStack Query/Table/Virtual, React Hook Form, Zod, Recharts, and Lucide.
- Backend: Node.js LTS, NestJS with Fastify, REST APIs, and OpenAPI.
- Data: PostgreSQL, Drizzle ORM, and node-postgres.
- Authentication: Better Auth.
- Workspace and tooling: pnpm workspaces, ExcelJS when required, Vitest, Playwright, ESLint, and Prettier.

Use stable, mutually compatible versions. Verify exact versions and integration compatibility during the relevant implementation phase, before installation.

## Architectural principles

Use a modular monolith with separate frontend and backend applications in one monorepo. Proposed structure: `apps/web`, `apps/api`, `packages/database`, and `packages/shared`. Keep domain boundaries clear and share domain data across modules. Avoid microservices, Kubernetes, Redis, event brokers, and extra infrastructure unless a real requirement justifies them. See [docs/architecture/OVERVIEW.md](docs/architecture/OVERVIEW.md).

## Performance and usability

Treat performance as a product requirement: efficient SQL, appropriate indexes, connection pooling, no avoidable N+1 queries or API requests, server-side pagination/filtering/sorting for large datasets, route-level lazy loading, targeted caching, virtualization where useful, and set-based bulk database operations. Avoid premature optimization and unnecessary abstractions.

Initial engineering targets (not guaranteed service levels): cached navigation under 150 ms; standard read API p95 under 200 ms; standard write API p95 under 400 ms; search under 300 ms; LCP under 2.5 seconds; INP under 200 ms. Establish realistic measurement conditions during implementation.

Use desktop-first operational workspaces with suitable tablet and mobile support. Follow [DESIGN.md](DESIGN.md) for visual and interaction standards, accessibility, responsive behavior, and frontend performance measurement.

## Development flexibility

Support local-first development, demo accounts, synthetic data, generated temporary password display, and database resets. Keep development-only capabilities separate from production configuration. Retain password hashing, basic server-side authorization, input validation, database integrity, and protection of real secrets. Do not impose advanced compliance, MFA, complex approvals, or governance controls without a functional requirement. Defer production hardening until client deployment preparation.

## Progressive planning policy

Follow the provisional roadmap in [docs/ROADMAP.md](docs/ROADMAP.md). Begin each new phase with a project-owner requirements discussion. Clarify business requirements, dependencies, scope, and unresolved decisions and obtain the owner's agreement before generating implementation prompts or beginning implementation. Only the active phase receives a detailed plan.

UI/UX quality and measured performance are mandatory acceptance criteria. Applicable implementation phases require functional, visual, interaction, responsive, and performance verification using representative workloads, including large datasets and bulk operations. Record workload, environment, and measurement conditions. Resolve significant UI/UX defects and performance regressions before closure. Update `HANDOFF.md`, close the phase, and wait for the project owner's direction before planning or starting the next phase. See [DESIGN.md](DESIGN.md#performance-and-acceptance) for measurement guidance and [AGENTS.md](AGENTS.md) for working conventions.
