# Plan 011: Require authenticated ownership for quiz host sockets

> **Executor instructions**: Follow every step and verification gate. Read `AGENTS.md`, `PRD.md`, and `docs/live-origin-auth.md` first. Stop on any condition below; do not invent a compatibility bypass. When done, update this plan's row in `plans/README.md`.
>
> **Drift check (run first)**: `git diff --stat ed6f26b..HEAD -- server.ts lib/game.ts lib/game.test.ts scripts/smoke.ts tests/e2e/helpers tests/e2e/quiz-lifecycle.spec.ts`
> If these files changed, compare the current code with the facts below. Stop if the ownership model or event names no longer match.

## Status

- **Priority**: P1
- **Effort**: M
- **Risk**: MED
- **Depends on**: none
- **Category**: security
- **Planned at**: commit `ed6f26b`, 2026-07-27

## Why this matters

Quiz hosting is currently anonymous: any socket can create a room, attach to a known PIN, replace the active host socket, and then invoke host-only mutations. The persistence row also receives no owner. Binding creation and attachment to the authenticated Auth.js user makes quiz control consistent with Q&A and prevents room takeover.

## Current state

- `server.ts:740-758` handles `host:create` without checking `socket.data.userId`.
- `server.ts:766-781` handles `host:attach` by PIN and assigns `game.hostSocketId = socket.id` without checking the persisted owner.
- `server.ts:784-807` authorizes later quiz commands only by the replaceable socket ID.
- `lib/game.ts:36-63` has no `hostUserId` on `GameSession`; `createGame` accepts an owner for persistence but does not retain it in memory.
- Match the Q&A authorization pattern in `server.ts:1240-1294`: require a socket user, compare it with state ownership, and also validate the restored session ID.
- Socket authentication is populated by the middleware at `server.ts:313-367`.
- The production rule is server-authoritative host state; do not add an anonymous production escape hatch.

## Commands you will need

| Purpose | Command | Expected |
|---|---|---|
| Unit tests | `npm test -- lib/game.test.ts` | exit 0 |
| Smoke | `npm run smoke` | exit 0 |
| Quiz browser test | `npm run test:e2e -- tests/e2e/quiz-lifecycle.spec.ts` | exit 0 |
| Full gate | `npm run lint && npx tsc --noEmit && npm test && npm run build` | all exit 0 |

## Scope

**In scope**: `server.ts`, `lib/game.ts`, `lib/game.test.ts`, `scripts/smoke.ts`, `tests/e2e/helpers/socket.ts`, auth helpers under `tests/e2e/helpers/`, `tests/e2e/quiz-lifecycle.spec.ts`.

**Out of scope**: public player/display authentication, route middleware expansion, Q&A/Word Cloud/WonderWall authorization, auth-provider changes, guest-host mode.

## Git workflow

- Branch: `codex/011-authenticate-quiz-host-sockets`
- Conventional commits; suggested final commit: `fix: enforce quiz host ownership`
- Do not push or open a PR unless instructed.

## Steps

### Step 1: Retain quiz ownership in memory

Add `hostUserId: string` to `GameSession`. Make `createGame` require that value, store it, and pass the same value to session persistence. Update direct constructors/tests; do not make it nullable to preserve anonymous hosting.

**Verify**: `npm test -- lib/game.test.ts` → all tests pass and a new assertion proves the owner is retained.

### Step 2: Gate creation and attachment

In `server.ts`, reject `host:create` unless `socket.data.userId` exists. Pass it into `createGame`. For `host:attach`, reject missing auth and owner mismatch before changing `hostSocketId`; preserve the existing owner and session identity. Return the existing protocol error shape so clients receive an actionable failure.

Keep later host commands protected by both the active host socket slot and the authenticated owner. If changing shared `isHostAuthorized`, prove Q&A/Word Cloud/WonderWall behavior is unchanged.

**Verify**: `npm test && npx tsc --noEmit` → exit 0.

### Step 3: Authenticate automation and add takeover regressions

Reuse the forged Auth.js session-cookie pattern already present in `scripts/smoke.ts` near the Q&A ownership scenarios. Update quiz smoke clients to send a valid owner cookie. Add cases proving unauthenticated creation fails and a different authenticated user cannot attach to or mutate an owner's PIN.

Extend `tests/e2e/helpers/socket.ts` to accept browser cookies in the Socket.IO handshake. Update the quiz lifecycle to authenticate its host and add one cross-user attach denial.

**Verify**: `npm run smoke && npm run test:e2e -- tests/e2e/quiz-lifecycle.spec.ts` → both exit 0.

### Step 4: Run the production gate

**Verify**: `npm run lint && npx tsc --noEmit && npm test && npm run build` → all exit 0.

## Test plan

- Unit: created game retains exactly the supplied owner.
- Smoke: authenticated owner can create/attach/control; anonymous create is denied; second user cannot seize the host slot; denial leaves the legitimate host operational.
- Browser: the normal authenticated quiz lifecycle still completes; a second account cannot attach.

## Done criteria

- [ ] No production `host:create` or `host:attach` succeeds without an authenticated owner.
- [ ] A non-owner cannot replace `hostSocketId` or issue host mutations.
- [ ] Persisted and in-memory quiz ownership agree.
- [ ] All four verification commands pass.
- [ ] Only in-scope files and `plans/README.md` changed.

## STOP conditions

- Existing clients are intentionally required to host anonymously by a newer product decision.
- Correct ownership cannot be established from `socket.data.userId`.
- The fix requires changing public player/display access.
- A verification fails twice after one focused repair.

## Maintenance notes

Quiz host recovery must validate both owner and session identity. Reviewers should scrutinize denial ordering: an attacker must not replace the host slot before authorization. Plan 014 relies on the non-null owner introduced here.
