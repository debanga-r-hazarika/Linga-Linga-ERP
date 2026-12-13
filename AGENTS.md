# Repository Working Instructions

## Before work

- Read `AGENTS.md` and `HANDOFF.md` before every task, regardless of coding agent.
- Consult relevant sections of `AGENDA.md` and `DESIGN.md`, then only the applicable module and active-phase documentation.
- Inspect relevant source files; do not repeatedly scan the full repository.
- Preserve unrelated changes and implement only the approved scope.
- Follow the phase discussion and owner agreement process in [AGENDA.md](AGENDA.md#progressive-planning-policy) before preparing implementation prompts.

## Working conventions

- Build usable end-to-end functionality when implementation is authorized; keep database, backend, and UI changes coordinated where practical.
- Reuse domain data. Avoid unnecessary dependencies, abstractions, infrastructure, and duplicated requirements.
- Respect the active phase boundary. Do not make detailed plans for future phases or begin work outside the approved scope.
- Keep development-only capabilities separate from production configuration and protect real secrets.
- Use the minimum practical number of implementation prompts. Group related end-to-end work and split only when scope, dependencies, or a meaningful review boundary warrant it.
- Apply [DESIGN.md](DESIGN.md) (the authoritative Crimson Chancellor UI/UX and design-system specification) throughout implementation. Treat usability and responsiveness as acceptance criteria for each user-facing change.
- Every implementation task checks whether production deployment requirements were introduced, changed, or removed and updates existing entries in [docs/PRODUCTION_CHECKLIST.md](docs/PRODUCTION_CHECKLIST.md) when needed.
- Preserve unrelated changes and avoid conflicting concurrent edits. If interrupted, record enough evidence for another agent to resume safely.
- This file is canonical across coding agents. Any necessary agent-specific instruction file should be minimal and reference it.

## Context efficiency

- Keep governing documents concise. Link to authoritative requirements instead of copying them.
- Read only applicable documentation and relevant source. Prefer focused edits over full rewrites.
- Keep handoffs factual and short; do not retain verbose historical reports.
- Reduce repetition without omitting necessary design context or verification.
- Do not routinely load historical completion reports. Update existing information rather than accumulating repetitive documentation. Minimize unnecessary prompts, repeated analysis, context consumption, and verbose execution reports.

## Verification and handoff

- Perform targeted verification appropriate to the change. Do not claim verification without evidence; report commands and actual results.
- Report blockers, assumptions, unresolved decisions, and material limitations.
- At meaningful checkpoints, keep `HANDOFF.md` as a current-state snapshot with completed and remaining work, blockers, verification status, and exact next action.
- For implementation phase closure, record evidence for the reviews required by [AGENDA.md](AGENDA.md#progressive-planning-policy). Use the measurement guidance in [DESIGN.md](DESIGN.md#performance-and-acceptance).
- For each implementation prompt, save a concise completion report in `docs/phases/phase-XX/XX.X-COMPLETION.md` and return its contents as the final execution response. Include phase/stage, scope and actual status, completed work, significant files and purposes, decisions and deviations, verification commands and actual functional, UI/UX and performance results where applicable, production checklist changes or why none were needed, blockers and limitations, and exact next action and handoff status. Partial or blocked work must be reported accurately. Reports are historical evidence, not governing instructions.
- Store the active phase plan at `docs/phases/phase-XX/PLAN.md`. Create future phase directories and detailed plans only when authorized.

## Scope boundaries

- `AGENDA.md` governs product and engineering direction; `docs/ROADMAP.md` is indicative. Only the active phase may have a detailed plan.
- Do not scaffold, install, initialize, or implement unless the active phase explicitly authorizes it.
- Use [HANDOFF.md](HANDOFF.md) to determine the current stage and next proposed action. Phase 00 is documentation only.
