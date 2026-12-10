# Plan 019: Run the production build in pull-request and main CI

> **Executor instructions**: This is workflow-only. Preserve existing service setup, environment, and test ordering. Update `plans/README.md` when complete.
>
> **Drift check (run first)**: `git diff --stat ed6f26b..HEAD -- .github/workflows/pr.yml .github/workflows/main.yml package.json`
> Plan 013 may add an audit step; preserve it. Stop if CI has moved to another system.

## Status

- **Priority**: P2
- **Effort**: S
- **Risk**: LOW
- **Depends on**: `plans/013-clear-current-runtime-advisories.md` (soft)
- **Category**: dx
- **Planned at**: commit `ed6f26b`, 2026-07-27

## Why this matters

Local quality guidance requires `npm run build`, but neither PR nor main CI executes it. Type checking and unit tests do not catch App Router static-generation, server/client boundary, or production bundling failures. Making the build a required step closes that deployment gap.

## Current state

- `package.json` defines `"build": "prisma generate && next build"`.
- `.github/workflows/pr.yml:53-77` runs quality/runtime checks without a production build.
- `.github/workflows/main.yml:43-67` likewise omits it.
- Both workflows already provide install, Prisma generation/database environment, and should retain any audit gate from plan 013.

## Commands you will need

| Purpose | Command | Expected |
|---|---|---|
| Local build | `npm run build` | exit 0 |
| Workflow diff | `git diff --check -- .github/workflows` | exit 0 |
| Gate | `npm run lint && npx tsc --noEmit && npm test && npm run build` | all exit 0 |

## Scope

**In scope**: `.github/workflows/pr.yml`, `.github/workflows/main.yml`.

**Out of scope**: package scripts, source, caching redesign, job splitting, deployment workflow, audit policy.

## Git workflow

- Branch: `codex/019-ci-production-build`
- Suggested commit: `ci: run production build in quality gates`
- Do not push or open a PR unless instructed.

## Steps

### Step 1: Add the build to both workflows

Add a clearly named `Build production app` step running `npm run build` after lint/typecheck/tests and before starting the custom server. Preserve environment variables and PostgreSQL setup. Do not use `continue-on-error`.

**Verify**: `rg -n -B2 -A2 "npm run build" .github/workflows/{pr,main}.yml` → exactly one enabled build step in each workflow.

### Step 2: Validate locally

Run the same command and inspect YAML whitespace/diff.

**Verify**: `git diff --check -- .github/workflows && npm run lint && npx tsc --noEmit && npm test && npm run build` → all exit 0.

## Test plan

- The CI step itself is the regression gate.
- Local production build proves required environment/config exists before publishing workflow changes.

## Done criteria

- [ ] PR and main workflows each run exactly one non-optional production build.
- [ ] Existing audit/test/smoke steps remain enabled.
- [ ] Only the two workflow files and index changed.
- [ ] Local full gate passes.

## STOP conditions

- A build requires real production secrets rather than safe CI placeholders.
- CI has a separate reusable workflow already providing a required build.
- Fixing a build failure requires source changes.

## Maintenance notes

If CI duration becomes excessive, optimize caching or split jobs in a separate plan; do not weaken the required build.
