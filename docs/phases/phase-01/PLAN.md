# Phase 01 — Application Foundation & My Workspace

Phase 01 is ready for project-owner acceptance for local development. Stages 01.1, 01.2 and 01.3 are accepted. Stage 01.4 is complete.

## Stages

1. **01.1 — Application & Database Foundation** — complete and accepted. See [01.1-COMPLETION.md](01.1-COMPLETION.md) for evidence and limitations.
2. **01.2 — Authentication & Account Foundation** — accepted for local development. See [01.2-COMPLETION.md](01.2-COMPLETION.md).
3. **01.3 — Application Shell, My Workspace & My Profile** — accepted. See [01.3-COMPLETION.md](01.3-COMPLETION.md).
4. **01.4 — Operational Verification & Closure** — complete, awaiting owner review. See [01.4-COMPLETION.md](01.4-COMPLETION.md).

## Owner-approved application scope

Local development uses Node.js, pnpm and PostgreSQL without Docker. A premium responsive split-screen login leads to one shared shell for Staff, Faculty, Executives, Students and Parents. My Workspace is the access-aware central landing page; show only implemented, authorized modules and no fabricated metrics or non-functional placeholders. My Profile unifies personal and institutional information, account and password management, active sessions and preferences; there is no separate My Account destination. Institutional branding and configuration are developer-managed, without a settings interface. Exceptional UI/UX and measured performance are mandatory.

## Authentication requirements for 01.2

Use Better Auth with username and password only; disable public registration, email login, public password recovery and MFA. Passwords require at least eight characters and secure hashing. Support temporary passwords with mandatory first-login change, authenticated password change, and administrative recovery restricted to authorized IAM personnel; management interfaces belong to Phase 02. Password changes and administrative resets revoke existing sessions; suspension invalidates access. Support current-session and all-session sign-out.

Use HttpOnly cookies, never LocalStorage authentication tokens. Server-validate, expire and revoke sessions; maximum absolute duration is 12 hours normally or 30 days with remember me, without silent extension by refresh or a separate inactivity timeout. Initially limit failed login attempts to five per minute per username/IP combination with additional IP protection; do not permanently lock accounts solely for failed attempts.

The six proposed synthetic development identities are `admin` (Staff, initial administrator), `staff.demo` (Staff), `faculty.demo` (Faculty), `executive.demo` (Executive), `student.demo` (Student), and `parent.demo` (Parent). Identity categories remain distinct from roles, access profiles, entitlements and institutional responsibilities. Do not provision them in 01.1.

## Current prerequisite and next action

Wait for owner review and acceptance. Profile photographs and contact editing remain deferred.
