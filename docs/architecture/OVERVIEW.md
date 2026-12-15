# Architecture Overview

## Direction

Use a modular monolith in a single pnpm monorepo, with separately built frontend and backend applications. Confirm dependencies in the relevant implementation phase.

## Boundaries

- **Web (`apps/web`)**: React and Vite client, TypeScript UI, routing, data fetching, forms, and operational workspaces. It consumes backend REST APIs.
- **API (`apps/api`)**: Node.js LTS with NestJS and Fastify. It owns request validation, basic server-side authorization, application workflows, and OpenAPI-described REST endpoints.
- **Database (`packages/database`)**: PostgreSQL access and schema using Drizzle ORM with node-postgres. Use relational integrity, efficient queries, appropriate indexes, and connection pooling.
- **Shared (`packages/shared`)**: Shared types and contracts where useful; avoid turning it into a catch-all domain layer.

Proposed monorepo layout:

```text
apps/
  web/
  api/
packages/
  database/
  shared/
```

## Institutional deployment model

Each university receives an independent deployment and database. Design domain boundaries and configuration around that model. The expected client count is approximately 30–40 universities, each supporting 10,000+ students; implementation should validate operational and performance assumptions against measured workloads.

## Architecture constraints

Prefer a modular monolith and clear module ownership. Reuse domain entities across workflows rather than duplicating them. Avoid microservices, Kubernetes, Redis, event brokers, and other infrastructure unless a demonstrated requirement justifies the added operational cost. Authentication direction is Better Auth; detailed identity and access behavior belongs to its active product phase.

## Authorization integration

- Better Auth resolves the signed-in account and session. Backend modules use the exported Nest `AuthorizationService.authorize` to check a registered capability. Apply the returned entitlement-specific `whereIamAccounts` or `whereResource` predicate inside record retrieval and mutation queries. Join to authoritative account categories for IAM resources.
- Register future module capabilities and resource predicates in backend composition. A module scope resolver supplies an existence check and record predicate backed by that module's own authoritative data. Scope identifiers come from server-validated records. Use the portable scope types in shared contracts or namespace module-specific kinds. Self queries use the record owner's account column. Modules remain responsible for their own business rules.
- Use `AuthorizationService.mutate` for IAM writes. Run the applicable target, assignment, revision and scope checks in its transaction. Load revocations by their stored assignment ID, use the approved revision in the final profile write, and advance it in the same commit. The transaction commits operational history with successful changes. Reuse the in-transaction Better Auth credential and lifecycle helpers for Stage 02.2. Keep bulk validation and effects bounded.
- Reconcile entitlement changes through reviewed catalogue and data migrations. Invalid or unknown entitlements close the affected profile. Access resolution reads current data without a cross-request cache, with safety limits of 256 active assignments per account and 256 entitlements per profile. The IAM write checks prevent exceeding the assignment limit. Schedule grants, expiration, revocation and delegated source checks use database time.
- Modules may register optional self-scoped Default Access capabilities and explicitly delegable capabilities. Scope integration supplies an authoritative resolver and a domain-specific selector before that scope is offered to operators. Temporary grants inherit the source assignment's existing scope. Profile and baseline applications recompute reviewed impact against current state before committing changes and history. Access Intelligence visualizations (interactive relationship graph, effective permission-by-scope matrix, identity/profile comparisons, timeline, and non-mutating what-if impact simulations) read directly from `AuthorizationService` without independent frontend permission inference.

## Institutional identity operations

- Institutional accounts retain stable internal keys. Issued University IDs bind to their original organizational record, year and rule revision. Current affiliations and relationships have separate histories and confer institutional permissions only through an explicit, registered access assignment.
- Identity field values use validated category-specific records and governed attribute definitions. The API reapplies current category, sensitive-field and operation permissions when reading details, saving views, filtering, browsing hierarchical organizational trees, running Audit Log analytics, applying bulk records, or preparing exports.
- Bulk reviews persist sanitized input and operation settings. Credential input and generated outputs use bounded process memory. IAM mutations, account or assignment revision checks, row outcomes and associated history share the same per-record transaction. A worker lease prevents stale workers from committing further rows after cancellation or recovery.
- Workbook parsing bounds the upload, expanded XML and row and column counts. Review uses validated operation settings and explicit mappings. Reporting streams worksheet rows through the workbook writer, with CSV-like text values written as text cells.
