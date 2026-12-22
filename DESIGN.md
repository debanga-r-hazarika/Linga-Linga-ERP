# The Great ERP Product Design System

[AGENDA.md](AGENDA.md) defines product and engineering direction. This document is the authoritative UI/UX specification for the entire ERP, governing the core shell, existing modules, and all future module implementations (Fusion IAM, Academic Management, Admissions CRM, Student Management, Examination Management, Fusion Finance, and institutional portals).

## 1. Design philosophy and visual direction

The Great ERP uses the **Crimson Chancellor** design system, established from the canonical Google Stitch references (project `9416825659416596720`, *Institutional ERP UI/UX Redesign* / *Linga University ERP — Crimson Chancellor*).

- **Calm institutional authority:** Warm alabaster canvases (`#FFF8F7`) and crisp white containers (`#FFFFFF`) create a composed, high-legibility workspace for university staff, faculty, executives, students, and parents who operate in the system daily.
- **Tonal layering over heavy elevation:** Visual hierarchy relies on subtle tonal surface steps (`surface` -> `surface-container-lowest` -> `surface-container-low`) and crisp `1px` `outline-variant` borders rather than heavy drop shadows.
- **Purposeful color restraint:** Deep university crimson (`#640023` / `#881337`) is reserved for primary calls to action, active navigation indicators, institutional branding panels, and focus rings. Pine green (`#006C4E`) communicates verified identities, active operational status, and confirmed requirements.
- **Editorial clarity meets operational precision:** Expressive serif headings (`Instrument Serif`) establish calm page identity on key greetings and headers, paired with compact sans-serif UI controls (`Instrument Sans`) and tabular monospace (`Source Code Pro`) for identifiers, dates, and counts.
- **Direct, calm voice:** Use sentence case for headings and descriptions, concise verb-noun action labels (`Sign in`, `Open My Profile`, `Change password`), and exact institutional terminology (*Institutional identifier*, *Scope*, *Fusion IAM*, *Active session*). Pair every status with a clear next action.

## 2. Canonical design tokens and implementation

All visual tokens are centralized in [`apps/web/src/index.css`](apps/web/src/index.css) under `:root` (Light), `.dark` (Dark), and Tailwind v4 `@theme inline`, with base component rules in [`apps/web/src/application.css`](apps/web/src/application.css) and reusable primitives in [`apps/web/src/components/ui.tsx`](apps/web/src/components/ui.tsx). Components must consume semantic CSS custom properties or Tailwind theme utilities (`bg-surface`, `bg-card`, `text-foreground`, `text-muted-foreground`, `border-border`, `bg-primary`) and avoid component-local hardcoded colors.

### Color system

| Token | Light | Dark | Semantic Role |
|---|---|---|---|
| `surface` / `background` | `#FFF8F7` | `#1B1012` | Page canvas |
| `on-surface` / `foreground` | `#24181A` | `#F3DDDF` | Primary text |
| `surface-container-lowest` / `card` | `#FFFFFF` | `#160B0D` (canvas cards `#24181A` dark) | Primary elevated card, sidebar, and header surface |
| `surface-container-low` / `muted` | `#FFF0F1` | `#24181A` (inset `#291C1E` dark) | Inset metadata strips, active nav surface, muted containers |
| `surface-container` | `#FFE9EA` | `#291C1E` | Interactive tonal containers and skeleton placeholders |
| `surface-container-high` | `#F9E3E5` | `#342728` | Avatar fills and emphasized tonal surfaces |
| `surface-container-highest` | `#F3DDDF` | `#3F3133` | Highest tonal step |
| `on-surface-variant` / `muted-foreground` | `#574144` | `#DEBFC2` | Secondary text, metadata labels, helper copy |
| `outline-variant` / `border` | `#DEBFC2` | `#574144` | `1px` card borders and structural dividers |
| `outline` / `input` | `#8A7174` | `#A58A8D` | Interactive control borders (>= 3:1 contrast) |
| `primary` / `primary-foreground` | `#640023` / `#FFFFFF` | `#FFB2BD` / `#670024` | Primary CTA fill, active nav ink, focus ring |
| `primary-container` / `on-primary-container` | `#881337` / `#FFECEE` | `#881337` / `#FFECEE` | Primary hover fill, auth brand panel, numeric badges |
| `secondary-brand` / `on-secondary-brand` | `#006C4E` / `#FFFFFF` | `#7BD8B1` / `#003827` | Pine accent for verified/met indicators |
| `secondary-container` / `on-secondary-container` | `#97F5CC` / `#00513A` | `#017756` / `#BDFFDF` | Active/verified status badges and success feedback |
| `tertiary` / `tertiary-container` | `#003720` / `#005031` | `#91D5AC` / `#005031` | Deep botanical contrast accents |
| `destructive` / `destructive-foreground` | `#BA1A1A` / `#FFFFFF` | `#FFB4AB` / `#690005` | Destructive actions and invalid field outlines |
| `danger-surface` / `danger-text` | `#FFDAD6` / `#93000A` | `#93000A` / `#FFDAD6` | Error alerts and revoked/deactivated badges |
| `warning-surface` / `warning-text` *(derived)* | `#FFF1D6` / `#743E00` | `#3E2C12` / `#FFD699` | Suspended states and advisory warnings |
| `info-surface` / `info-text` *(derived)* | `#EEF3FA` / `#24487A` | `#1D2E47` / `#C2DCFF` | Neutral informational banners |
| `ring` | `#640023` | `#FFB2BD` | `2px` solid focus outline with `2px` offset |
| `chart-1`–`chart-5` | `#640023`, `#006C4E`, `#875500`, `#24487A`, `#754799` | `#FFB2BD`, `#7BD8B1`, `#F1BC65`, `#9ABEFF`, `#D3A6F0` | Ordered categorical data series |

*Derived design decision:* Stitch defined `primary`, `secondary` (pine green/success), `tertiary`, `error` (danger), and surfaces; `warning-*` and `info-*` semantic slots are derived to preserve warm-alabaster harmony and >= 4.5:1 WCAG contrast for IAM lifecycle states (`suspended`) and operational notices.

### Typography system

Fonts are self-hosted in `apps/web` via `@fontsource-variable/instrument-sans`, `@fontsource/instrument-serif`, and `@fontsource-variable/source-code-pro` (imported in [`apps/web/src/main.tsx`](apps/web/src/main.tsx)) to ensure offline/campus reliability and zero external font CDN latency.

| Role | Font Family | Size / Line Height | Weight / Tracking | Usage |
|---|---|---|---|---|
| `display-lg` | `Instrument Serif` | `28px–32px / 34px–38px` (`26px` mobile) | `400` / `-0.4px` | Auth headings, Workspace greeting, unboxed Profile header |
| `headline-lg` | `Instrument Serif` | `26px–28px / 32px` | `400` / `-0.25px` | Secondary module/standalone page titles |
| `headline-md` | `Instrument Sans` | `16px–18px / 24px` | `600` / `-0.15px` | Section headings (`University Modules`, `Active sessions`) |
| `title-md` | `Instrument Sans` | `14px / 20px` | `600` / `0px` | Card titles, top-bar title, brand lockup title |
| `body-md` | `Instrument Sans` | `13.5px / 20px` | `400` / `0px` | Standard prose, descriptions, form inputs |
| `body-sm` | `Instrument Sans` | `12.5px / 18px` | `400` / `0px` | Subtitles, operational table rows, helper text |
| `label-lg` | `Instrument Sans` | `13px / 18px` | `600` / `0px` | Button labels, field labels, active nav items |
| `label-sm` | `Instrument Sans` | `11px / 15px` | `600` / `0.4px` | Uppercase metadata labels, eyebrow tags, badges |
| `mono-md` | `Source Code Pro` | `13px / 18px` | `500` / `0px` | Usernames, institutional IDs, dates, timestamps (`tabular-nums`) |

Numbers use `tabular-nums`. Align comparable numeric quantities right, left-align identifiers, preserve leading zeros, and format dates/times with `institution.locale` and `institution.timeZone`.

### Spacing, borders, elevation, iconography, and motion

- **Spacing scale:** `4px` (`gutter-xs`), `8px` (`gutter-sm`), `16px` (`gutter-md`), `24px` (`gutter-lg` / desktop page margin), `32px` (`gutter-xl` / section gap). Use `16px` page padding on mobile and `24px` on desktop (`>= 768px`).
- **Corner radii:** `6px` (`sm`) for small badges/checkboxes/menu items, `8px` (`DEFAULT`) for buttons, inputs, nav items, and inset strips, `12px` (`md`) for cards, banners, and modal dialogs, `16px` (`lg`) for large containers, and `9999px` (`full`) for status pills and avatars.
- **Elevation:** Flat page canvas and `1px` `border` cards. Floating popovers use shallow shadows; modal dialogs use a dark scrim (`--scrim`).
- **Iconography:** Self-hosted `lucide-react` icons (`14–16px` in buttons/controls/nav, `16–18px` in card headers, `strokeWidth` `1.65–1.75`). Hide decorative icons with `aria-hidden="true"` and require explicit `aria-label` on icon-only controls.
- **Motion:** Functional transitions only (`120ms ease-out` for color/border/opacity state changes; `220ms cubic-bezier(0.2, 0, 0, 1)` for surface entrance). Honor `prefers-reduced-motion: reduce` with immediate transitions and static states.

## 3. Component design standards

Shared components live in [`apps/web/src/components/ui.tsx`](apps/web/src/components/ui.tsx), [`apps/web/src/components/brand.tsx`](apps/web/src/components/brand.tsx), and [`apps/web/src/components/password-form.tsx`](apps/web/src/components/password-form.tsx):

- **Buttons (`Button`, `IconButton`):**
  - `primary`: Solid `--primary` fill (`#640023` light / `#FFB2BD` dark), `--primary-hover` (`#881337` light) on hover, `--primary-pressed` on active.
  - `secondary`: `--card` fill with `1px` `--border`, subtle `--surface-container-low` hover.
  - `danger`: `--destructive` fill for irreversible confirmations; destructive-tinted outline/hover (`hover:bg-danger-surface hover:text-danger-text`) for secondary session/account sign-out triggers.
  - `quiet`: Transparent surface with `--surface-container-low` hover.
  - Minimum height `34px` (`32px` icon button) on desktop and `44px` on touch viewports (`< 768px`). Disabled buttons use `0.55` opacity with `not-allowed` cursor and stable layout labels during async pending states.
- **Form inputs (`Field`) and validation:** Persistent `<label>` above the input, `1px` `--input` outline, `8px` radius, integrated password visibility toggle (`Show ...` / `Hide ...`), `aria-invalid="true"` with `--destructive` border on failure, and `aria-describedby` linking inline helper text or error messages.
- **Cards (`Card`):** `elevated` (`bg-card border border-border rounded-md`), `interactive` (links with `hover:border-primary`), and `inset` (`bg-surface-container-low border border-border rounded-DEFAULT`).
- **Badges (`Badge`):** `status` (pine green pill with optional status dot), `neutral`, `warning`, `danger`, `info`, and `numeric` (`primary-container` pill with `tabular-nums`).
- **Feedback, Empty, and Loading states (`Feedback`, `EmptyState`, `Loading`, `Skeleton`):** `Feedback` pairs semantic color, border, icon, and `role="alert"` (`error`) or `role="status"` (`info`, `success`, `warning`). `Skeleton` preserves layout dimensions on initial load; `EmptyState` explains zero-result or empty contexts and offers a clear recovery action (`Clear filter`).
- **Dialogs, Drawers, and Menus (`Dialog`):** Native modal `<dialog>` with focus trapping, `Escape` dismissal, backdrop click dismissal, and focus restoration to the triggering control. Account dropdown menus support outside-click, blur, and `Escape` dismissal.
- **Tables and Data Visualization:** Semantic `<table>` with sticky/clear headers (`11px` uppercase `0.04em` on `surface-container-low`), `42–44px` row density, `tabular-nums` right-aligned figures, bounded horizontal scroll on narrow screens, contextual overflow row popovers, and lightweight lazy-loaded native SVG data visualizations (`charts.tsx`: `DonutSummary`, `HorizontalBarList`, `TrendBarChart`, `DiffMetricStrip`) and interactive pan/zoom/fullscreen connected node-link graphs (`graph-canvas.tsx`) with `>= 40px` control targets and non-hover accessible data-table/list alternatives.
- **Enterprise Module Patterns:**
  - *Unified Directory Toolbar & Bulk Selection Bar:* Tabbed category/mode bar + inline search/select filters + active filter clear links + `tabular-nums` result count + conditional rose-tinted cross-page selection bar.
  - *Tabbed Detail Workspaces:* Structured record summary header + contextual action menu above segmented detail tabs (e.g., Identity Details, User Access inspection).
  - *Grouped Entitlement Selector & Impact Confirmation:* Searchable module-grouped capability checklist (`Selected only` toggle, scope indicators) paired with before/after impact review and explicit high-risk confirmation guards.

## 4. Application shell, navigation, and themes

Implemented in [`apps/web/src/routes/shell.tsx`](apps/web/src/routes/shell.tsx) and [`apps/web/src/appearance.tsx`](apps/web/src/appearance.tsx):

- **Desktop (`>= 1024px`):** Fixed-height sticky left Focus Rail (`224px` expanded, `56px` collapsed module-only rail persisted in `great-erp.sidebar`), matching `52px` brand header, collapsible module rows with module icon, chevron dropdown toggle, and nested vertical guide rail (expanded by default and auto-expanded when active; collapsed `56px` rail shows only core destinations plus top-level module icons with a floating flyout submenu), `52px` sticky top utility bar with quiet sidebar toggle, `{institution.shortName} > {Page}` breadcrumb context, and interactive account menu (`{DisplayName}`, `{Category} Scope`, `My Profile`, `Sign out`). Sidebar footer displays institutional metadata (`Academic Year`, compact year code when collapsed). My Workspace avoids duplicating profile or single-module primary CTAs, and My Profile uses an unboxed serif page header above compact cards.
- **Tablet & Mobile (`< 1024px`):** Single-column layout with `52px` frosted sticky top bar that auto-hides on scroll-down and reappears on scroll-up, top of page, or focus/overlay activation; quiet `44px` hamburger menu trigger opening the full-height modal navigation drawer (`role="dialog"`, `aria-label="Navigation"`, auto-closing on route change, Escape, outside click, and desktop resize) with collapsible module groups; compact brand mark + two-line page/institution context; and `44px` avatar account trigger.
- **Authentication Shell ([`apps/web/src/routes/auth-layout.tsx`](apps/web/src/routes/auth-layout.tsx)):** Split 12-column desktop layout (`5` columns Crimson Chancellor brand panel with centered institutional emblem watermark and subtle architectural arches; `7` columns warm alabaster card canvas + footer) collapsing on `< 1024px` to a compact crimson top banner above a centered form card.
- **Universal Landing & Unified Account:** `/workspace` is the universal post-login landing page across all five identity categories (`Staff`, `Faculty`, `Executive`, `Student`, `Parent`), dynamically rendering authorized modules without hardcoded demo identities or placeholder actions. `/profile` unifies Profile details, Account security (password + Temporary Access), Active sessions, and Preferences.
- **Light & Dark Themes:** Light is the default when no local preference is stored (`great-erp.appearance`). `Light`, `Dark`, and `System` are selectable in `My Profile` and applied before first paint by the bootstrap script in [`apps/web/index.html`](apps/web/index.html).

## 5. Responsive breakpoints and viewport standards

Target viewports: `1920px`, `1440px`, `1280px`, `1024px`, `768px`, `430px`, `390px`, `360px`, and `320px` reflow.

| Breakpoint | Shell & Layout Behavior |
|---|---|
| `>= 1024px` (`lg`) | Persistent sidebar (`224px` / `56px`), `max-w-[1200px]` canvas, `20px` gutters, multi-column module (`8/4`) and profile (`3/9`) grids, 12-column split auth view. |
| `768px–1023px` (`md`) | Mobile/tablet top utility bar + modal navigation drawer, `24px` gutters, 2-column module cards, single-column stacked profile with scrollable anchor pills. |
| `< 768px` | Single-column layout, `16px` gutters, `44px` minimum touch targets, compact crimson auth header, full-width primary actions, zero horizontal page overflow. |

## 6. Institutional branding and client customization

Institutional identity is strictly decoupled from core ERP tokens in [`apps/web/src/institution.ts`](apps/web/src/institution.ts):

- **Configurable properties:** `name`, `shortName`, `productName`, `logo`, `favicon` (`apps/web/public/favicon.svg`), `emblem` (sign-in watermark image), `academicYear`, optional `websiteUrl`, `locale`, `timeZone`, `appearance` default, `copy`, and `themeOverrides` (`light` / `dark` CSS custom property map applied by `AppearanceProvider`).
- **Multi-university rule:** Future client deployments customize `institution.ts` and `public/favicon.svg` without modifying individual screens or duplicating the design system. Custom `themeOverrides` must maintain WCAG 2.2 AA contrast.

## 7. Operational workflow & future module standards

Preserve and apply these operational standards across Fusion IAM and all future modules (Academic Management, Admissions CRM, Student Management, Examination Management, Fusion Finance, and Portals):

- **Dashboard:** Lead with actionable tasks, deadlines, exceptions, and role-scoped module shortcuts.
- **Directory & Tables:** Scoped search, active filter chips, clear-all, server-side pagination/sorting/filtering, semantic `<table>` with `36px+` row density, and bounded horizontal scroll or card lists on mobile.
- **Record Detail:** Lead with identity, status badge, scope, and common actions; use local tabs for related views and drawers for contextual inspection.
- **Forms & Destructive Actions:** Persistent labels, field/submit validation, focus management on error, and explicit consequence confirmation dialogs with safe initial focus.
- **Individual, Bulk & Spreadsheet Workflows:** Distinguish page selection from filtered-population selection, preview valid/invalid/duplicate counts before batch execution, and provide downloadable row-level errors and retry without duplicating committed records.

## 8. Accessibility

- **Target ([WCAG 2.2 AA](https://www.w3.org/TR/WCAG22/)):** Semantic landmarks (`header`, `nav`, `main`, `aside`, `footer`), skip link, strict heading hierarchy (`h1` -> `h2` -> `h3`), visible `2px` solid focus outlines, >= `4.5:1` text contrast and >= `3:1` UI boundary contrast in both Light and Dark themes, `24x24px` minimum (`44x44px` touch) targets, `320px` reflow without horizontal overflow, live region announcements, and `prefers-reduced-motion` support.
- **Verification:** Phase acceptance includes automated `axe-core` checks alongside manual keyboard and representative screen reader checks.

## Fusion IAM operational workflows

- Use `IamHeading`, `ChartCard`, `DiffMetricStrip`, `InteractiveGraphCanvas`, and the existing toolbar, table, status and feedback patterns across all eight Fusion IAM workspaces (Overview, Central Directory, Bulk Management, Access Profiles, Access Assignments, User Access / Access Intelligence, Audit Logs, Configuration). Keep current selection and scope visible next to batch actions, and provide explicit empty states and table alternatives alongside charts/graphs.
- Use account initials, University ID, identity category and lifecycle in the identity header. Keep personal, contact, academic or professional, affiliation, relationship and account sections separate. Display permission-dependent fields only after the API authorizes them.
- Use `WorkflowSteps` to connect adaptive multi-stage builders (6-stage Bulk Operation Builder and 6-stage Access Assignment Builder), editable settings, input, validation, before-and-after impact review, execution, and results. Record-changing workflows retain the original revision and show effective-access gains/losses/retained permissions alongside dependency reviews.
- Use the existing modal focus and dismissal behavior for sensitive confirmations and one-time delivery. Narrow layouts reflow master-detail panels (`>= 1024px` split; single-column below), page actions, and detail sections. Tables and graphs may scroll or pan within their own bounded containers while maintaining `>= 24x24px` interactive targets even under auto-fit zoom (`>= 0.65x`). Keep labels, errors, keyboard navigation and focus visible in both institution themes.
- Keep branding in `institution.ts` and use Crimson Chancellor surface, border and typography tokens. Excel exports use matching header color, frozen rows, explicit formats and readable worksheet names while retaining authorized institutional identifiers as text.

## Performance and acceptance

- **Targets ([AGENDA.md](AGENDA.md#performance-and-usability)):** Route-level lazy loading, small initial JS/CSS shell, TanStack Query session-scoped keys, server-side pagination, and zero avoidable network fetches on warm navigation. Engineering targets: cached navigation < `150ms`, read API p95 < `200ms`, write API p95 < `400ms`, search < `300ms`, cold LCP < `2.5s`, INP < `200ms`. Measure against production builds with representative datasets (including 10,000+ students) and record scenarios, sample counts, and results at phase checkpoints.

## 9. Reference Stitch designs & unreferenced design decisions

- **Stitch Project:** `projects/9416825659416596720` (*Institutional ERP UI/UX Redesign*), Design System `Linga University ERP — Crimson Chancellor`.
- **Reference Screens:** `Sign In` (`node_10692059455522514119` desktop, `node_10092047867341922258` mobile), `Reset Temporary Password` (`node_13325503017515358747` desktop, `node_13127352144868523545` mobile), `My Workspace` (`node_16562831851133762721` desktop, `node_4416990789905078104` mobile), `My Profile` (`node_17247965320924185106` desktop, `node_10004153505894357156` mobile).
- **Decisions made without explicit Stitch mockups:**
  - *Icons:* Converted Stitch's external CDN Material Symbols to self-hosted `lucide-react` SVG icons for zero external network dependency and bundle tree-shaking.
  - *Fonts:* Self-hosted via `@fontsource*` instead of Google Fonts CDN links to satisfy offline/CSP deployment requirements.
  - *Non-functional & placeholder exclusions:* Omitted Stitch's placeholder `"Forgot password?"` link, fabricated `"3 pending requests"` badge, unimplemented module cards (`Academics`, `Examinations`, `Finances`, `Fees`, `Transport`), and hardcoded external URL (`lingauniversity.edu`), rendering only authorized functional routes (`Fusion IAM`, `My Profile`, `Temporary Access`) and optional `institution.websiteUrl`.
  - *Password policy checklist:* Aligned the Reset Temporary Password checklist with actual backend validation (`8–256` characters, different from current/temporary password, confirmation match) rather than unverified complexity rules.
  - *Account menu & mobile drawer:* Kept the interactive account dropdown on the Stitch user pill (for `My Profile` / `Sign out`) and a modal `<dialog>` mobile drawer (for keyboard focus trapping and Escape restoration).

Stage 02.8 operation routes use operation-specific workflow navigation, a persistent operation summary and an expandable keyboard-operated data grid. Keep draft naming, validation feedback and consequence confirmation close to the relevant actions. Keep spreadsheet text, including leading zeros, intact through import and review. The form displays draft revisions and asks for a fresh review after configuration changes.
