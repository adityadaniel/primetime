# ORCHESTRATION.md — PRIMETIME agent routing

This file tells Hermes, Claude Code, Codex, and other agent lanes how to work on PRIMETIME without asking which model or role to use each time.

PRIMETIME is the live quiz / word-cloud / Q&A / WonderWall platform for `theprimetime.id`. Preserve the vintage broadcast-graphics product identity and the route/auth invariants documented in `AGENTS.md`, `PRD.md`, `DESIGN.md`, `DECISIONS.md`, and `docs/`.

## Source-of-truth order

Before implementation, read:

1. `AGENTS.md` — operational guide, safety rules, route map, gates.
2. `PRD.md` plus relevant feature PRD in `docs/`.
3. `DESIGN.md` — visual identity and UI constraints.
4. `DECISIONS.md` — durable decisions; append, do not rewrite history.
5. `README.md` and focused docs under `docs/`.

If this file conflicts with `AGENTS.md` on product, routes, safety, or verification, `AGENTS.md` wins. If this file conflicts on model/agent routing, this file wins.

## Role map

| Role | Default lane | Use for | Notes |
|---|---|---|---|
| Orchestrator / verifier | Hermes | planning, repo preflight, handoffs, diff inspection, real command verification, Linear/GitHub status notes | Hermes owns the final claim of done. Never rely on an agent self-report without local evidence. |
| Bulk implementer | Codex CLI / `gpt-5.5` | mechanical edits, migrations, clear-spec implementation, broad refactors, data analysis, cheap extra review | `gpt-5.5` is only reachable through `codex exec` / `codex review`; local `~/.codex/config.toml` defaults to it. |
| High-taste implementer | Claude Code / `fable-5` | hard implementation, UI/UX, API design, architecture, product judgment | Use high effort / ultracode-style prompts. Prefer this for anything user-facing. |
| Review lead | `fable-5` or `opus-4.8` | plan review, implementation review, UX/API/copy judgment, security-sensitive critique | Add `gpt-5.5` as a second cheap independent reviewer when useful. |
| Thin wrapper / router | `sonnet-5` low effort | wrapper agents, prompt writing, calling Codex from a Claude-only workflow | Keep the wrapper dumb: write self-contained Codex prompt, run Codex, return output. |
| Forbidden | Haiku | none | Do not use Haiku for PRIMETIME work. |

## Model-routing policy

- These are defaults, not ceilings. If cheaper output misses the quality bar, rerun or redo with a smarter/tastier model without asking.
- For anything that ships, optimize **intelligence > taste > cost**. Cost is only a tie-breaker.
- Anything user-facing — UI, copy, API shape, interaction design, projection readability, mobile player UX — needs taste >= 7. Prefer `fable-5` or `opus-4.8`.
- Use Codex / `gpt-5.5` aggressively for cheap parallel review, migration-style edits, test expansion, scripts, and data-heavy tasks.
- Use Claude Code / `fable-5` for ambiguous work where product taste, architecture, or UX judgment matters.
- Reviews of plans and implementations should use `fable-5` or `opus-4.8`; optionally add Codex / `gpt-5.5` for a second independent perspective.

## Codex from Claude-only workflows

Some workflow/subagent model parameters only accept Claude models. To still use `gpt-5.5`:

1. Spawn a thin Claude wrapper with `model: sonnet`, low effort.
2. Wrapper writes a self-contained Codex prompt with objective, repo context, files, constraints, expected output, and verification commands.
3. Wrapper runs Codex via Bash, for example:

```bash
codex exec --sandbox danger-full-access "<self-contained prompt>"
```

4. Wrapper returns Codex's result and any changed files/commands.
5. Hermes inspects the diff and runs verification before accepting the result.

Codex may buffer stdout until exit. Empty output preview alone is not a hang.

## Default execution loop

For every non-trivial task:

1. **Preflight**
   - `git status --short --branch`
   - identify current branch and user changes
   - read `AGENTS.md` and relevant product/design docs
   - choose lane from the role map above

2. **Plan**
   - define acceptance criteria
   - list files/routes/sockets/DB surfaces likely affected
   - choose narrow verification commands before editing

3. **Implement**
   - mechanical/clear-spec: Codex / `gpt-5.5`
   - hard/tasteful/user-facing: Claude Code / `fable-5`
   - preserve unrelated user changes
   - update docs when behavior, env vars, routes, or run steps change

4. **Review**
   - run `fable-5` or `opus-4.8` for blocker-focused review on meaningful diffs
   - add Codex / `gpt-5.5` as cheap second reviewer when the risk surface is broad
   - treat review findings as fixes, not footnotes

5. **Hermes gate**
   - inspect `git diff`
   - run the narrowest meaningful commands locally
   - run domain smoke/manual QA when automated tests do not cover the flow
   - report exact commands and results

6. **Project status**
   - if tied to Linear/GitHub, update the relevant issue/PR with branch, evidence, and remaining risk
   - do not mark tracker tickets Done until merge/shipping evidence exists

## PRIMETIME-specific risk gates

Use these gates in addition to normal lint/test/build checks.

### Socket.IO / live-room changes

Check reconnects, host disconnect grace, room membership, stale room pointers, HMR/dev-server behavior, fanout, and server-authoritative state.

Recommended gates:

```bash
npm run lint
npm test
npm run smoke
npm run qa:stress
npm run build
```

Use browser/manual QA for host/display/player flows when the change affects live gameplay or projection behavior.

### Auth / route privacy / host ownership

Protect host-only surfaces while preserving public-by-PIN participant/display routes. Do not add blanket middleware matchers that break public room access.

Recommended gates:

```bash
npm run lint
npm test
npm run test:e2e
npm run build
```

Also inspect middleware and route handlers manually for ownership checks.

### UI / projection / player UX

Preserve the PRIMETIME broadcast identity from `DESIGN.md`. Avoid generic SaaS chrome, stock gradient filler, or Kahoot-like purple visuals.

Required checks:

- visual inspection in browser or Playwright/DevTools
- projection readability across a room
- player mobile tap target sanity
- answer options distinguishable by shape, not color alone

Suggested commands:

```bash
npm run lint
npm test
npm run build
```

Run `npm run qa` or a local dev server when visual verification is needed.

### Prisma / persistence changes

Recommended gates:

```bash
npm run db:up
npm run db:migrate
npm test
npm run build
```

If migrations affect existing data, document rollback/forward behavior and validate against a local database.

### CSV/export/download routes

Check auth, ownership, headers, filename, content type, escaping, and CSV formula-injection defenses.

Recommended gates:

```bash
npm run lint
npm test
npm run test:e2e
npm run build
```

Use authenticated browser-context `fetch()` or Playwright to verify downloads without relying on OS download prompts.

### Docs-only changes

Docs-only edits do not need the full product gate, but Hermes must still inspect the diff.

Recommended gate:

```bash
git diff --check
```

## Canonical commands

```bash
npm install
npm run db:up
npm run db:migrate
npm run dev          # custom Next.js + Socket.IO server on :4321
npm run qa           # Next dev server on :4322 for UI QA
npm run lint         # Biome
npm test             # Vitest, TZ=UTC
npm run smoke        # Socket/gameplay smoke
npm run qa:stress    # stress harness
npm run test:e2e     # Playwright
npm run build        # prisma generate && next build
```

## Handoff format for agents

Every implementation/review prompt should include:

```markdown
## Objective
<one precise outcome>

## Repo context
- Project: PRIMETIME (`~/Developer/primetime`)
- Stack: Next.js 15 App Router, React 19, TypeScript, Tailwind, Prisma/Postgres, Auth.js v5, Socket.IO
- Read first: AGENTS.md, ORCHESTRATION.md, relevant PRD/docs

## Constraints
- Preserve existing uncommitted work.
- Preserve PRIMETIME broadcast identity.
- Do not edit secrets or `.env*`.
- Do not change AASA bundle IDs/bytes under `landing-techcanteen/.well-known/` unless explicitly asked.
- Do not use destructive git operations.

## Acceptance criteria
- <specific behavior/tests>

## Verification
- Run: <commands>
- Report exact output and changed files.
```

## Branching and safety

- Check `git status` before edits.
- Preserve known-good state with a branch instead of destructive resets.
- Keep PRs focused: one bug/feature/doc finding per branch unless directed otherwise.
- Never commit secrets, tokens, real `.env*`, database dumps, or local upload artifacts.
- For regressions, create a branch from the known-good commit instead of `git reset --hard`.

## Definition of done

A task is Done only when:

- implementation satisfies the stated acceptance criteria
- Hermes inspected the diff
- relevant gates passed with real local output
- UI/live flows were visually or manually checked when automated tests are insufficient
- docs were updated if behavior/routes/env/run steps changed
- Linear/GitHub status is accurate, if applicable

If any gate is skipped, blocked, or not applicable, say so explicitly and explain why.
