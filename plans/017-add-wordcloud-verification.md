# Plan 017: Add measured Word Cloud coverage and an end-to-end lifecycle

> **Executor instructions**: This is a tests-only plan. If the tests reveal a production bug, stop and report it; do not fix source here. Update `plans/README.md` when complete.
>
> **Drift check (run first)**: `git diff --stat ed6f26b..HEAD -- vitest.config.ts lib/wordcloud.ts lib/wordcloud-repo.ts lib/wordcloud*.test.ts tests/e2e`
> Stop if the Word Cloud routes/events or coverage policy changed materially.

## Status

- **Priority**: P2
- **Effort**: M
- **Risk**: LOW
- **Depends on**: none
- **Category**: tests
- **Planned at**: commit `ed6f26b`, 2026-07-27

## Why this matters

Word Cloud is a shipped live-session surface, but its core state/repository files are omitted from coverage measurement and it has no browser lifecycle test. This leaves authentication, public-route behavior, socket transitions, moderation, and export integration vulnerable to regressions. Measured unit coverage plus one browser-driven journey establishes a reliable safety net for plan 018.

## Current state

- `vitest.config.ts:15-21` measures selected `lib/**` files but omits `lib/wordcloud.ts` and `lib/wordcloud-repo.ts`.
- Existing `lib/wordcloud*.test.ts` files provide state/repository unit patterns.
- Model the browser structure after `tests/e2e/wonderwall-lifecycle.spec.ts`; use its separate authenticated host and anonymous participant/display contexts.
- Word Cloud routes are `/host/wordcloud/new`, `/host/wordcloud/[pin]/control`, `/host/wordcloud/[pin]/display`, and `/play/[pin]/wordcloud`.
- Use event/UI assertions, not fixed sleeps.

## Commands you will need

| Purpose | Command | Expected |
|---|---|---|
| Baseline | `npm run test:coverage` | record current aggregate and Word Cloud gaps |
| E2E | `npm run test:e2e -- tests/e2e/wordcloud-lifecycle.spec.ts` | exit 0 |
| Full | `npm run lint && npx tsc --noEmit && npm test && npm run test:coverage` | all exit 0 |

## Scope

**In scope**: `vitest.config.ts`, existing/new `lib/wordcloud*.test.ts`, `tests/e2e/wordcloud-lifecycle.spec.ts` (create), test helpers under `tests/e2e/helpers/`.

**Out of scope**: all production code, CI workflow changes, Socket.IO behavior changes, visual redesign, generic E2E helper refactors.

## Git workflow

- Branch: `codex/017-wordcloud-verification`
- Suggested commit: `test: cover word cloud lifecycle`
- Do not push or open a PR unless instructed.

## Steps

### Step 1: Baseline and measure core files

Run coverage first and record aggregate thresholds/results in the PR description. Add `lib/wordcloud.ts` and `lib/wordcloud-repo.ts` to coverage include. Add focused tests only for uncovered meaningful branches; never add no-op assertions or exclude hard code. Do not lower an existing threshold.

**Verify**: `npm run test:coverage` → exit 0 with both files listed in the report and aggregate coverage no lower than baseline.

### Step 2: Build one browser-driven lifecycle

Create an authenticated host through the UI, create a Word Cloud, open public display and participant contexts without host cookies, join through the supported flow, go live, submit a word, observe it on display/control, pause and verify rejection, resume, remove the word, end, and download the owner-only CSV. Also assert an anonymous CSV request is denied.

Prefer semantic locators and explicit socket/UI state. Do not seed the live state directly in memory.

**Verify**: `npm run test:e2e -- tests/e2e/wordcloud-lifecycle.spec.ts` → exit 0 twice consecutively.

### Step 3: Run all test gates

**Verify**: `npm run lint && npx tsc --noEmit && npm test && npm run test:coverage` → all exit 0.

## Test plan

- Coverage: normalization/counting, removed-word behavior, status rules, repository failure paths.
- E2E: authenticated creation/control/export; anonymous display/player; live/pause/resume/end; submit/remove projection behavior.

## Done criteria

- [ ] Both Word Cloud core files appear in coverage.
- [ ] Aggregate coverage is not reduced.
- [ ] Lifecycle test passes twice without fixed sleeps.
- [ ] No production file changed.

## STOP conditions

- A lifecycle assertion exposes a production defect.
- Stable setup requires bypassing the actual auth/create flows.
- Coverage can pass only by lowering thresholds or excluding code.
- E2E needs a product-specific test hook in production source.

## Maintenance notes

Keep the journey broad but singular; detailed edge cases belong in unit tests. Plan 018 should extend these tests for failure acknowledgements rather than creating a parallel harness.
