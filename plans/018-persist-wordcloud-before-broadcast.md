# Plan 018: Persist Word Cloud host mutations before broadcasting success

> **Executor instructions**: Execute after plan 017 when practical. Preserve current event names and make acknowledgements optional for old clients. Never broadcast a state the database rejected. Update the index when done.
>
> **Drift check (run first)**: `git diff --stat ed6f26b..HEAD -- server.ts lib/wordcloud.ts lib/wordcloud-repo.ts app/host/wordcloud/'[pin]'/control lib/wordcloud*.test.ts scripts/smoke.ts tests/e2e/wordcloud-lifecycle.spec.ts`
> Test-only drift from plan 017 is expected. Stop if mutation events or repository methods changed.

## Status

- **Priority**: P2
- **Effort**: M
- **Risk**: MED
- **Depends on**: `plans/017-add-wordcloud-verification.md` (soft)
- **Category**: correctness
- **Planned at**: commit `ed6f26b`, 2026-07-27

## Why this matters

Word removal and status changes currently mutate memory and broadcast success before fire-and-forget database writes finish. A database failure makes host, participants, and persistence disagree, and can resurrect removed content after restart. Serializing mutations, awaiting durable writes, and acknowledging failures keeps the server authoritative.

## Current state

- `server.ts:1158-1187` mutates/removes and broadcasts before calling two persistence writes without awaiting them.
- `server.ts:1204-1230` broadcasts status before fire-and-forget `repoSetStatus`.
- `lib/wordcloud-repo.ts:113-169` performs remove/status/audit writes separately.
- `server.ts:1907-2013` is the Q&A exemplar: mutate, await repository, roll back/ack on failure, then broadcast.
- `app/host/wordcloud/[pin]/control/page.tsx:159-177` emits removal/status without acknowledgement.
- Removal must continue blocking late submissions through `trashedNormalized`.

## Commands you will need

| Purpose | Command | Expected |
|---|---|---|
| Unit | `npm test -- lib/wordcloud.test.ts lib/wordcloud-repo.test.ts` | exit 0 |
| Smoke | `npm run smoke` | exit 0 |
| E2E | `npm run test:e2e -- tests/e2e/wordcloud-lifecycle.spec.ts` | exit 0 |
| Full gate | `npm run lint && npx tsc --noEmit && npm test && npm run build` | all exit 0 |

## Scope

**In scope**: `server.ts`, `lib/wordcloud-repo.ts`, `lib/wordcloud-repo.test.ts`, `lib/wordcloud.test.ts`, `app/host/wordcloud/[pin]/control/page.tsx`, `scripts/smoke.ts`, `tests/e2e/wordcloud-lifecycle.spec.ts`.

**Out of scope**: schema migrations, shared distributed queue, participant event redesign, Q&A/WonderWall behavior, visual redesign.

## Git workflow

- Branch: `codex/018-durable-wordcloud-mutations`
- Suggested commit: `fix: persist word cloud mutations before broadcast`
- Do not push or open a PR unless instructed.

## Steps

### Step 1: Make removal one repository transaction

Add a repository operation that marks matching submissions removed and writes the moderation event in one `prisma.$transaction`. Return enough information to distinguish success/no-op/failure. Unit-test rollback behavior through mocked transaction boundaries.

**Verify**: `npm test -- lib/wordcloud-repo.test.ts` → transaction success and failure cases pass.

### Step 2: Serialize and persist server mutations

Introduce a per-PIN Word Cloud host-mutation promise queue, following the existing Q&A queue pattern. For removal: validate and snapshot, add `trashedNormalized` before awaiting so concurrent submissions are persisted as removed, run the transaction, then mutate visible in-memory words and broadcast. On failure, remove the temporary trash marker, preserve the visible word/submissions, emit no success broadcast, and return `{ error }`.

For status: validate transition, persist it, then mutate/broadcast. Queueing must prevent two requests validating against the same stale status. Accept an optional acknowledgement callback and return `{ ok: true }` or `{ error: string }`.

**Verify**: `npm test -- lib/wordcloud.test.ts lib/wordcloud-repo.test.ts && npx tsc --noEmit` → exit 0.

### Step 3: Surface host errors

Update the control page to supply acknowledgements for remove/status events. Show the existing error/toast UI on failure; do not optimistically display success. Keep compatibility with server broadcasts as the source of displayed state.

**Verify**: `npm run lint && npx tsc --noEmit` → exit 0.

### Step 4: Test success ordering and failure invariants

Update smoke/E2E for acknowledgement success. Add focused failure tests proving repository rejection causes no broadcast/state transition and a subsequent queued operation still runs. If server failure injection requires a production-only hook, stop; prefer extracted unit-testable orchestration.

**Verify**: `npm run smoke && npm run test:e2e -- tests/e2e/wordcloud-lifecycle.spec.ts` → exit 0.

### Step 5: Run the full gate

**Verify**: `npm run lint && npx tsc --noEmit && npm test && npm run build` → all exit 0.

## Test plan

- Repository transaction commits/rolls back removal plus audit together.
- Failed remove/status: error ack, no success broadcast, unchanged visible state.
- Concurrent status operations run in order; late submissions to a pending removal remain removed.
- Existing lifecycle succeeds.

## Done criteria

- [ ] No Word Cloud host mutation uses `void repo...` fire-and-forget.
- [ ] Database success precedes visible success broadcast.
- [ ] Failure is acknowledged and cannot poison the per-PIN queue.
- [ ] All gates pass.

## STOP conditions

- Atomic removal requires a schema migration.
- Existing clients require a contradictory optimistic protocol.
- Correct concurrent removal cannot be expressed without a distributed lock under the current single-process architecture.
- Failure testing requires shipping a production backdoor.

## Maintenance notes

Queue cleanup must not leak PIN entries after fulfillment/rejection. Reviewer focus: `trashedNormalized` rollback, transaction atomicity, and broadcasts occurring strictly after persistence.
