# Plan 014: Route quiz CSV exports through owner-gated handlers

> **Executor instructions**: Execute only after plan 011. Read the route privacy section in `AGENTS.md`. Preserve public display/player access and CSV compatibility. Update the index on completion.
>
> **Drift check (run first)**: `git diff --stat ed6f26b..HEAD -- server.ts lib/game.ts app/host tests`
> Plan 011 is expected drift: confirm `GameSession.hostUserId` is non-null and then continue. Stop on other changes to quiz export routing.

## Status

- **Priority**: P1
- **Effort**: M
- **Risk**: MED
- **Depends on**: `plans/011-authenticate-quiz-host-sockets.md`
- **Category**: security
- **Planned at**: commit `ed6f26b`, 2026-07-27

## Why this matters

The custom server intercepts quiz result/answer CSV URLs before Next.js and returns participant data to anyone who knows a PIN. Its path matchers also call `decodeURIComponent` without guarding malformed input, allowing a request-level crash. Moving both exports into route-level owner-gated handlers fixes authorization and lets Next handle malformed paths safely.

## Current state

- `server.ts:257-285` intercepts requests before the Next handler.
- `server.ts:2802-2813` matches `/host/:pin/results.csv` and `answers.csv` with unguarded `decodeURIComponent`.
- `server.ts:2816-2870` emits CSV without session or owner checks.
- `lib/game.ts:555-610` generates final-only quiz CSV content; preserve its quoting, headers, 404/409 behavior, and filenames.
- Model authorization after `app/host/wordcloud/[pin]/answers.csv/route.ts:1-63`: call `auth()`, find state, compare `hostUserId`, then respond.
- Middleware excludes `.csv`; authorization must remain inside each route.

## Commands you will need

| Purpose | Command | Expected |
|---|---|---|
| Route tests | `npm test -- app/host` | exit 0 |
| Smoke | `npm run smoke` | exit 0 |
| E2E | `npm run test:e2e -- tests/e2e/quiz-lifecycle.spec.ts` | exit 0 |
| Full gate | `npm run lint && npx tsc --noEmit && npm test && npm run build` | all exit 0 |

## Scope

**In scope**: `server.ts`, `app/host/[pin]/results.csv/route.ts` (create), `app/host/[pin]/answers.csv/route.ts` (create), colocated route tests, `scripts/smoke.ts`, `tests/e2e/quiz-lifecycle.spec.ts`, minimal export helpers in `lib/game.ts` only if required.

**Out of scope**: CSV column/schema changes, persistent historical exports, public route middleware, non-quiz exports, host ownership design (plan 011).

## Git workflow

- Branch: `codex/014-owner-gate-quiz-exports`
- Suggested commit: `fix: authorize quiz csv exports`
- Do not push or open a PR unless instructed.

## Steps

### Step 1: Add authenticated Next route handlers

Create handlers at the existing URLs. Each must require `auth()?.user?.id`, parse/normalize the PIN, obtain the in-process game, compare the session user with `game.hostUserId`, and fail closed for ownerless state. Preserve current success headers/body and final-only conflict response. Return 401 for no session, 403 for wrong owner, 404 for missing game.

**Verify**: focused route tests → owner succeeds; anonymous, wrong owner, missing game, and unfinished game return the expected statuses.

### Step 2: Remove the raw HTTP interception

Delete both matcher/handler branches from `server.ts` so Next owns these URLs. Do not leave dead functions. Confirm malformed percent-encoding receives a normal 4xx response and does not terminate the server.

**Verify**: `rg -n "matchResultsCsvPath|matchAnswersCsvPath|handleResultsCsv|handleAnswersCsv" server.ts` → no matches; `npx tsc --noEmit` exits 0.

### Step 3: Upgrade lifecycle regressions

Update smoke/E2E coverage to request both CSVs with the host cookie, assert anonymous and second-user denial, and send one malformed encoded path followed by a health/lifecycle request proving the server remains alive.

**Verify**: `npm run smoke && npm run test:e2e -- tests/e2e/quiz-lifecycle.spec.ts` → both exit 0.

### Step 4: Run the full gate

**Verify**: `npm run lint && npx tsc --noEmit && npm test && npm run build` → all exit 0.

## Test plan

- Both export types: owner success and exact CSV content/header compatibility.
- Anonymous 401; authenticated non-owner 403; nonexistent PIN 404; unfinished session 409.
- Malformed URI does not crash the custom server.

## Done criteria

- [ ] Raw intercept and unsafe decoders are gone.
- [ ] Both exports enforce authenticated ownership in-route.
- [ ] Existing URLs and CSV schemas remain unchanged.
- [ ] Server-survival regression exists and all gates pass.

## STOP conditions

- Plan 011 has not landed or quiz ownership is nullable.
- Next route handlers cannot access the same in-memory game registry in the custom-server process.
- Compatibility requires exposing exports publicly.
- Persistent historical export is required to preserve current behavior.

## Maintenance notes

Never add these `.csv` paths to blanket middleware; public siblings must stay public. Reviewer focus: same-process registry access, owner comparison before data generation, and exact output compatibility.
