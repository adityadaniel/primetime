# Plan 020: Reconcile the root and Word Cloud PRDs with shipped behavior

> **Executor instructions**: This is documentation-only. Read `AGENTS.md`, `README.md`, `DECISIONS.md`, both target PRDs, and the cited source before editing. Preserve durable intent and clearly label deferred work. Update `plans/README.md` when complete.
>
> **Drift check (run first)**: `git diff --stat ed6f26b..HEAD -- PRD.md docs/wordcloud-prd.md README.md DECISIONS.md lib/constants.ts server.ts app/host/wordcloud`
> Source drift is evidence to re-check, not permission to edit source. Stop if product decisions conflict.

## Status

- **Priority**: P3
- **Effort**: M
- **Risk**: LOW
- **Depends on**: none
- **Category**: docs
- **Planned at**: commit `ed6f26b`, 2026-07-27

## Why this matters

The two primary PRDs mix historical branding, proposed behavior, and shipped behavior. Examples include “BROADCAST,” Google OAuth, tier caps, an absent profanity-filter file, and obsolete Word Cloud socket events/routes. Executors using them as the source of truth can implement the wrong product, so the documents need an explicit current/deferred split.

## Current state

- `PRD.md:2,26` uses older product naming; `PRD.md:49-66` mixes anonymous/autosave/duplicate/delete requirements; `PRD.md:124-141` conflicts with README on auth providers and deferred tier gating.
- `docs/wordcloud-prd.md:3-5` is marked draft/old brand; lines 20/94 cite nonexistent `lib/profanity-filter.ts`; lines 103-106 specify tier caps inconsistent with `lib/constants.ts`; lines 182-209 list obsolete socket events; line 223 promises a host history surface not present in the app.
- `AGENTS.md` makes `PRD.md`, focused PRDs, `DESIGN.md`, `DECISIONS.md`, then `README.md` the precedence order. Reconciliation must not silently redefine unresolved product intent.
- Current truth must be verified from routes under `app/`, events in `server.ts`, caps in `lib/constants.ts`, and setup/auth in `README.md`.

## Commands you will need

| Purpose | Command | Expected |
|---|---|---|
| Inspect references | `rg -n "BROADCAST|Google|profanity-filter|tier|wordcloud:" PRD.md docs/wordcloud-prd.md README.md DECISIONS.md lib/constants.ts server.ts` | discrepancies explicitly accounted for |
| Links/paths | `rg -o '\`[^`]+\`' PRD.md docs/wordcloud-prd.md` | every code/path reference manually verified |
| Docs gate | `npm run lint && git diff --check -- PRD.md docs/wordcloud-prd.md plans/README.md` | exit 0 |

## Scope

**In scope**: `PRD.md`, `docs/wordcloud-prd.md`.

**Out of scope**: all source/config, `README.md`, `DECISIONS.md`, route/event changes, implementing deferred features, rewriting design language.

## Git workflow

- Branch: `codex/020-reconcile-product-prds`
- Suggested commit: `docs: reconcile product requirements with shipped behavior`
- Do not push or open a PR unless instructed.

## Steps

### Step 1: Build a discrepancy checklist

Read the required sources and list every claim in the two PRDs about brand, auth providers, hosting ownership, autosave/history, tier gates/caps, profanity handling, routes, socket events, and exports. For each, classify `shipped`, `deferred`, or `superseded`, citing the live file/decision that proves it.

**Verify**: every discrepancy named in “Current state” has a classification before prose changes begin.

### Step 2: Reconcile `PRD.md`

Use PRIMETIME terminology. Separate current product behavior from future requirements. Correct auth-provider and tier-gating claims to match README/decisions; preserve valid aspirations as explicitly deferred rather than deleting them. Ensure route privacy and authenticated host ownership agree with `AGENTS.md`.

**Verify**: `rg -n "BROADCAST|Google OAuth" PRD.md` → no unqualified obsolete product/auth claims.

### Step 3: Reconcile the Word Cloud PRD

Mark its implementation status accurately; replace nonexistent file references with actual modules; document current caps and actual event/route semantics from source. Move unshipped history, tier, and profanity behavior into a clearly labeled deferred section. Preserve projection/mobile/broadcast design requirements.

**Verify**: every backticked repository path in `docs/wordcloud-prd.md` exists; event names match `server.ts`.

### Step 4: Inspect the documentation diff

Confirm the edit states what exists without introducing new behavior. Do not edit `README.md` or `DECISIONS.md`; if they conflict irreconcilably, stop and report.

**Verify**: `npm run lint && git diff --check -- PRD.md docs/wordcloud-prd.md plans/README.md` → exit 0.

## Test plan

- Documentation assertions: obsolete terms are qualified/removed, referenced paths exist, route/event names match code, shipped/deferred sections are explicit.
- No runtime test or build is required because production files are out of scope.

## Done criteria

- [ ] Both PRDs distinguish shipped, deferred, and superseded requirements.
- [ ] Branding, auth, caps, files, routes, and events match current evidence.
- [ ] No source/config file changed.
- [ ] Lint and diff checks pass.

## STOP conditions

- `PRD.md`, `DECISIONS.md`, and shipped code express irreconcilable active requirements.
- A claim cannot be classified from repository evidence.
- Reconciliation would require choosing a new product direction.
- Any edit outside the two PRDs is needed.

## Maintenance notes

When behavior changes, update the focused PRD in the same change and append durable architecture/product choices to `DECISIONS.md`. Reviewers should distinguish correction from new requirements.
