# Product Module Map

This is a product-level map, not a detailed functional specification. Detailed requirements are planned when the relevant phase becomes active.

## Modules and responsibilities

| Module | Responsibility |
|---|---|
| **My Workspace** | Universal authenticated workspace with access-aware content, unified My Profile, tasks, notifications, quick actions, and content based on identity category and assigned access. |
| **Fusion IAM** | Overview, Central Directory, Bulk Management, Access Profiles, Access Assignments, User Access (Access Intelligence), Audit Logs, and Configuration (Organizational Hierarchy, University IDs, Custom Identity Attributes). Owns onboarding, credentials, account lifecycle, Default Access, delegated access, batch governance, access intelligence, and authorization contracts. See the [Phase 02 plan](../phases/phase-02/PLAN.md). |
| **Academic Management** | Academic years, calendars, terms, schools, departments, programmes, curriculum, course catalogue, batches, cohorts, sections, course offerings, teaching allocations, timetables, and academic regulations. |
| **Admissions CRM** | Leads, counsellors, follow-ups, applications, intakes, seats, merit, admission processing, and handover to enrollment. |
| **Student Management** | Enrollment and student records; cohort/section assignment; semester registration; progression, promotion, and retention; backlogs, transfers, withdrawals, and graduation. |
| **Faculty and HOD Workspaces** | Teaching schedules, rosters, attendance, assessment, grading, departmental management, faculty allocation, and academic oversight. HOD is a role, not an identity category. |
| **Examination Management** | Examination sessions and eligibility; schedules, hall tickets, seating; marks, grading, SGPA/CGPA; results, supplementary examinations, revaluation, backlogs, progression outcomes, and transcripts. |
| **Fusion Finance** | Fee structures, invoices, collections, cashiers, shifts, departmental collection points, multiple bank accounts, receipts, concessions, installments, online payments, and future bank reconciliation. |
| **Student and Parent Portals** | Academic information, attendance, results, timetables, fees and payments, student services, and parent access to ward information. |
| **Institutional Operations** | Hostel, library, transport, and administrative services. |
| **Reports, Analytics and Institutional Settings** | Operational reporting, dashboards, and exports; institutional configuration is developer-managed without a settings interface. |

## Cross-module relationships

- Admissions hands accepted applicants to Student Management for enrollment; academic structures and intake/seats inform this flow.
- Academic Management provides shared years, terms, programmes, courses, cohorts, sections, offerings, and timetables used by admissions, student records, faculty, and examinations.
- Faculty and HOD workflows operate on academic offerings and enrolled student rosters; teaching and assessment data feed Examination Management.
- Examination outcomes inform student progression, backlogs, graduation, and transcripts.
- Fusion Finance connects fee obligations and collections to student records and exposes payment information through student and parent portals.
- My Workspace brings together tasks, notifications, quick actions, and dashboards from modules according to a person's assigned access.
- Institutional Operations and reporting use relevant institutional and student records while remaining operationally focused.

These relationships identify shared concepts; they do not prescribe detailed integration mechanisms or schemas.

## Identity and workspace distinctions

The five institutional account categories are **Staff, Faculty, Executive, Student and Parent**. One person can hold multiple institutional responsibilities or access profiles under one professional account and can have separate accounts where needed. Each account has its own credentials, lifecycle, sessions and effective access. HOD is an institutional responsibility. Workspace content depends on the signed-in account's category and assigned access.

Bulk Operations Studio uses the existing IAM entitlement, batch and credential services. Its [future identity source contract](IAM_IDENTITY_SOURCE_ADAPTER.md) defines the integration boundary for Admissions CRM and ASR Portal.
