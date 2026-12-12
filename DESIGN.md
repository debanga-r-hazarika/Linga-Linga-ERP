# The Great ERP Product Design System

[AGENDA.md](AGENDA.md) defines product and engineering direction. This specification governs shared visual and interaction decisions across the ERP. Optimize for the university teams that work in it all day. Give work queues, exceptions, and next actions the most prominent space. Use aligned columns, clear section rules, and compact typography to make a page easy to scan. Take directional cues from Linear's density, Stripe's hierarchy, and Vercel's restraint. Use flat surfaces and reserve brand color for action, focus, and wayfinding.

## Visual foundations

Deep teal is the default reference implementation theme. Configure institutional branding, logos, favicons, and supported theme variations wherever practical. Client branding must preserve accessibility, visual consistency, operational usability, and performance. Reuse the shared components and design system across institutions unless a demonstrated need justifies a divergence. Track deployment requirements in [docs/PRODUCTION_CHECKLIST.md](docs/PRODUCTION_CHECKLIST.md).

Use semantic CSS custom properties with light and dark values. Map them to Tailwind theme utilities and shadcn/ui slots. Components consume semantic names such as `bg-background`, `text-muted-foreground`, and `border-border`. Avoid component-local hex values. Light is the default for users without a saved preference. Offer Light, Dark, and System in My Profile, honor the system preference in System mode, and apply the saved appearance before first paint.

| Token | Light | Dark | Use |
|---|---|---|---|
| `background` | #F5F7F6 | #101817 | Page canvas |
| `foreground` | #172623 | #ECF3F0 | Main text |
| `card`, `popover`, `sidebar` | #FFFFFF | #172321 | Workspace, overlay, navigation surfaces |
| `card-foreground`, `popover-foreground`, `sidebar-foreground` | Alias foreground | Alias foreground | Surface text |
| `muted` | #EEF2F0 | #22302D | Subdued surface |
| `muted-foreground` | #4D615B | #ADC0BA | Secondary text |
| `border` | #D5DFDB | #364844 | Dividers |
| `input` | #6D817A | #829A91 | Control outline |
| `primary` / `primary-foreground` | #005C50 / #FFFFFF | #85DFC6 / #10241D | Deep teal brand and main action |
| `primary-hover` / `primary-pressed` | #004B42 / #003C35 | #A0E8D5 / #67C5AA | Main action interaction |
| `secondary` / `secondary-foreground` | Alias muted / foreground | Alias muted / foreground | Secondary action |
| `accent` / `accent-foreground` | #DDF1EA / #004C41 | #203E37 / #ADEBD9 | Hover or selected surface |
| `ring` | #007665 | #85DFC6 | Focus outline with 2 px surface offset |
| `destructive` / `destructive-foreground` | #A92130 / #FFFFFF | #FFA6AD / #351017 | Destructive action |
| `danger-surface` / `danger-text` | #FDECEF / #981D2B | #41242B / #FFC0C4 | Errors and blocked states |
| `warning-surface` / `warning-text` | #FFF1D6 / #794300 | #392D18 / #FFD18A | Risk and attention |
| `success-surface` / `success-text` | #E3F4E8 / #175A35 | #1C3527 / #A8EAC0 | Confirmed completion |
| `info-surface` / `info-text` | #E8F1FC / #234F86 | #1E3049 / #B4D4FF | Guidance and progress |
| `chart-1`–`chart-5` | #007665, #315EA8, #875500, #754799, #A12B59 | #85DFC6, #9ABEFF, #F1BC65, #D3A6F0, #FF9BBE | Ordered categorical series |

Alias sidebar action, selection, border, and focus slots to their corresponding shared tokens. Use border for decorative dividers and input when a boundary identifies an interactive control. Give hover a surface or fill change, pressed a stronger tonal change, and selection a persistent marker such as a check or active rail. Disabled controls use subdued styling and expose a reason nearby when users can resolve the restriction. Keep pending action labels and layout stable.

| Foundation | Default |
|---|---|
| Typeface | Inter variable with system sans fallback. If bundled, use a subset and allow fallback rendering while it loads. |
| Type scale (size/line height) | Page title 24/32 semibold, section 18/26 semibold, body and controls 14/20, operational rows 13/20, supporting metadata 12/16. Keep required help and errors at body size. |
| Numbers | Tabular numerals for aligned figures. Right-align comparable quantities and currency, left-align identifiers, preserve leading zeros, and label units, currency, and time zone where ambiguous. Format by institution locale. |
| Spacing | 4, 8, 12, 16, 24, 32, 48 px. Use 24 px desktop page gutters, 16 px on small screens, 16 px within panels, and 8–12 px between related controls. |
| Borders and radii | 1 px rules. 6 px controls, 8 px panels, 12 px overlays. Reserve fully rounded shapes for status pills and avatars. |
| Elevation | Flat shell and inline sections. Use borders for separation and a shallow shadow for floating menus and dialogs. Use a scrim for modal layers. |
| Motion | 120–180 ms color, opacity, or short transform transitions. Skip decorative gradients, animated charts by default, and animation that delays input. Honor reduced motion with immediate state changes and static loading indicators. |

Use Lucide icons at 16 px in controls and 20 px in primary navigation. Use a consistent stroke and accessible names for icon-only controls. Pair unfamiliar actions with visible text. Hide decorative icons from assistive technology.

Use Recharts for charts with a clear analytic purpose. Prefer lines for trends and bars for comparisons. Label measures, units, period, and data scope. Use a consistent series order and differentiate series with labels, line styles, or markers as well as color. Supply a text summary and equivalent data table when the chart conveys detailed values. Make values available without requiring hover, reserve chart space, and limit points to a useful resolution.

## Shell and navigation

- Use a 240 px sidebar, a 56 px collapsed rail, and a 56 px header as desktop defaults. Keep module groups in stable order. Highlight the current route, remember collapse preference, and provide names and tooltips in the rail. On narrower screens use a temporary navigation drawer where the rail would consume needed space.
- Keep My Workspace as the universal landing destination. The header hosts global search, notifications, and account controls. My Profile unifies personal and institutional information, account and password management, active sessions, and preferences, with authorized edits where available. There is no separate My Account destination.
- Show a single page title, the current scope when relevant, and a primary action near the title. Use breadcrumbs for deep record paths and local tabs for related views of one record or workspace. Keep shareable views, active tabs, and suitable filters in the URL. Restore list context when returning from a record.
- Base destinations, actions, and dashboard content on assigned access and responsibilities. Keep one shell and component system for Staff, Faculty, Executives, Students, and Parents. Display a responsibility or work scope selector when the same account has multiple applicable contexts. Keep the active scope visible and re-evaluate results and selections when it changes. The API remains authoritative for access.
- Search is reachable by button and an advertised keyboard shortcut, such as Ctrl/Cmd+K. Group permitted results by type with enough context to distinguish records, support arrow keys and Enter, and return focus on dismissal. Keep notifications actionable, with a read state and a direct route to the relevant permitted record or task.

## Operational patterns

| Surface | Standard |
|---|---|
| Dashboard | Lead with the user's tasks, deadlines, exceptions, or next classes. Use a few decision-relevant metrics with period and scope. Link each actionable signal to the prefiltered work view. |
| Directory | Put scoped search, filters, sort, and primary action above the results. Show active filters, clear-all, and result count when available. Give the primary record identifier a visible link. |
| Record detail | Lead with record identity, status, scope, and common actions. Group related facts in sections. Use tabs for substantial related views and a drawer for quick inspection that preserves list context. |
| Operations workspace | Keep context and frequent actions visible. Use a split view only when users repeatedly compare lists with details. Put frequent actions in view and secondary actions in a labeled menu. |
| Tables | Use semantic headers, a predictable default order, visible sort direction, server-side filtering/sorting/pagination, and page size controls. Default to approximately 36 px rows on desktop and allow room for wrapped content. Keep key columns visible in wide tables, use a bounded horizontal scroll region when needed, and distinguish zero, missing, and unavailable values. Use a semantic table for reading and an interactive grid only when cell editing or grid keyboard behavior is needed. |
| Forms | Use persistent labels, useful defaults, related field groups, and clear required indicators. Validate at appropriate field and submit boundaries. Show errors inline and in a focusable summary for multi-field failures. Preserve input on failure, identify the next valid action, and warn before discarding meaningful edits. Use steps when sequence or validation boundaries justify them. |
| Tabs, menus, dialogs and drawers | Tabs switch related sections. Menus group actions. Use dialogs for short decisions and drawers for contextual work. Use full pages for long or complex tasks. Modal overlays contain focus, support Escape where safe, and restore focus when closed. |
| Status and feedback | Use text with semantic color and an icon when useful. Announce status changes to assistive technology. Use transient toasts for brief confirmations and persistent inline feedback for errors, delayed work, and outcomes that require action. |
| Loading and recovery | Preserve dimensions with lightweight placeholders on first load. Keep existing content visible during safe refreshes and mark it as updating. Explain first-use, no-match, access, and failure states distinctly. Offer a relevant next action or retry. On success show the outcome and any next step. |
| Destructive action | Name the action, target, and consequence. Prefer undo when genuinely reversible. Confirm irreversible or material changes, state scope and affected count for bulk actions, and give safe initial focus. Use stronger confirmation only when the impact warrants it. |

### Individual, bulk, and spreadsheet workflows

Provide a visible row or record action for individual work. For batch work show checkboxes, a selection count, and a contextual action bar. Distinguish “select this page” from “select all matching records”. Make cross-page selection explicit, show the active filter scope and exclusions, and clear or require reconfirmation when the scope changes. Preview affected records or counts before applying consequential changes.

For imports, offer a template and accepted format. Validate uploaded rows before applying changes. Preview counts for valid, invalid, duplicate, and skipped rows, with source row number, record identifier, field, reason, and suggested correction. State whether valid rows may proceed or the entire batch must pass. Show progress and the final applied, skipped, and failed counts. Allow download of row errors and retry of eligible failures without duplicating successful changes.

For exports, identify the scope, columns, and format before launch. Give users persistent access to progress and completion for work that outlasts the current page, where the workflow requires it. Use server batch operations for imports and group changes, and refresh affected views when outcomes are known.

## Responsive behavior

| Width | Shell and content |
|---|---|
| 1024 px and up | Desktop workspace with expanded or collapsed sidebar, contextual toolbars, and optional split views where space permits. Give tables and forms priority for horizontal space. |
| 768–1023 px | Compact rail or drawer. Allow toolbars to wrap, put secondary filters in a visible filter control with active count, and use a full-width detail view when a split view constrains either pane. |
| Below 768 px | Single column, navigation drawer, compact header, and prominent daily actions. Use full-screen detail and filter views when needed. Keep Student and Parent Portals, account/profile, essential dashboards, and suitable daily tasks fully usable by touch. |

Let content fit determine when each pattern changes. Use labeled record summaries for simple lists. Keep comparable data in scrollable semantic tables with the key identifier visible where practical. Preserve filters and selection context when switching layouts. For complex administrative grids, spreadsheets, or large batches that require a wider workspace, explain the desktop requirement and provide useful viewing or progress on small screens where possible.

## Accessibility

Target [WCAG 2.2 AA](https://www.w3.org/TR/WCAG22/). Provide landmarks, a skip link, ordered headings, logical focus, and a persistent visible focus outline. Keep sticky headers and action bars clear of focused controls. All essential actions work by keyboard and have alternatives to drag or hover. Use accessible names, native semantics where possible, and announced state changes. Preserve form labels and associate guidance and errors with their fields.

Check both themes and interactive states for at least 4.5:1 contrast for normal text, 3:1 for large text, and 3:1 where required for meaningful control boundaries and graphics. Use 24 × 24 CSS px minimum targets as the product default and aim for 44 × 44 on touch surfaces. Check text resizing, 320 CSS px reflow with bounded scrolling for inherently two-dimensional content, screen reader reading order, and reduced-motion behavior. Phase acceptance includes manual keyboard and representative screen reader checks alongside automated accessibility checks.

## Performance and acceptance

- Keep the initial shell small. Split by route and defer secondary panels, Recharts, and spreadsheet features to the routes or actions that need them. Review compressed initial and route JavaScript sizes against the prior baseline. Investigate growth and justify new dependencies.
- Use TanStack Query keys scoped to the authorized session and relevant context, including filters, sort, and page. Set freshness by data volatility, prefetch likely routes selectively, and invalidate affected keys after writes. Clear or isolate session data on account or access-context changes. Keep prior results across safe page changes, cancel superseded search requests, deduplicate fetches, and start independent requests in parallel. Prefetch only where it avoids visible delay without creating routine waste.
- Use indexed server queries and stable ordering for large lists. Virtualize when profiling shows a benefit and preserve focus and semantics. Keep transient state local, use stable keys and props where measured, and profile unnecessary renders before adding memoization. Reserve dimensions during loading, avoid main-thread transformations on large payloads, and use batch requests for large operations.
- Keep [AGENDA.md](AGENDA.md#performance-and-usability) as the source of the six engineering targets. During implementation, record scenarios, data volume, device/browser, network, build, cache condition, sample count, and results. Use production builds and representative datasets, including 10,000+ students and realistic bulk cohorts where applicable. Include a typical campus desktop and representative mobile and network conditions for supported workflows.
- Measure cached navigation from activation to usable destination with warm route and data caches. Measure read and write API p95 from server request receipt through response completion over repeated representative requests, with environment and concurrency recorded. Measure search from committed input or query dispatch as separately labeled timings through visible results, including debounce in the user-facing timing. Capture cold-load LCP and representative interactive INP with browser performance tooling. Identify lab measurements and use field percentiles when data is available.
- Apply the mandatory phase acceptance requirements in [AGENDA.md](AGENDA.md#progressive-planning-policy). Review complete workflows, visual and interaction behavior, keyboard and responsive behavior, measured performance against relevant targets, and bundle changes. Record evidence and any missed target or unmeasured scenario in the handoff. Documentation and token checks alone do not establish application accessibility or performance compliance.
