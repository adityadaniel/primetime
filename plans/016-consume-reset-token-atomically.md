# Plan 016: Consume password-reset tokens atomically

> **Executor instructions**: Follow the transaction and concurrency test exactly. Run the database integration test; mocked unit tests alone cannot prove this fix. Update `plans/README.md` when complete.
>
> **Drift check (run first)**: `git diff --stat ed6f26b..HEAD -- app/api/auth/reset/'[token]'/route.ts lib/auth-flows.test.ts lib/__tests__ prisma/schema.prisma`
> Stop if token schema or consumption semantics changed.

## Status

- **Priority**: P1
- **Effort**: M
- **Risk**: LOW
- **Depends on**: none
- **Category**: correctness
- **Planned at**: commit `ed6f26b`, 2026-07-27

## Why this matters

The confirm route reads `used=false`, then later updates the user and token without an atomic claim. Two concurrent requests can both pass the precheck and reset the password, violating single-use semantics. A conditional claim inside one transaction makes exactly one request succeed.

## Current state

- `app/api/auth/reset/[token]/route.ts:31-50` performs `findUnique`, validates `used/expires`, then uses an unconditional token update alongside the password update.
- `prisma/schema.prisma:75-81` defines `PasswordResetToken` with unique `tokenHash`, `used`, and `expires`.
- `lib/auth-flows.test.ts` mocks reset confirmation and currently models an array-style transaction.
- `lib/__tests__/session-persistence.integration.ts` shows the opt-in disposable-Postgres convention: `INTEGRATION_DB=true`, `createdb`, migrations, cleanup.
- Do not change the public invalid/expired/used response shape.

## Commands you will need

| Purpose | Command | Expected |
|---|---|---|
| Unit | `npm test -- lib/auth-flows.test.ts` | exit 0 |
| DB setup | `npm run db:up` | healthy Postgres |
| Integration | `INTEGRATION_DB=true npm test -- lib/__tests__/password-reset.integration.ts` | exit 0 |
| Full gate | `npm run lint && npx tsc --noEmit && npm test && npm run build` | all exit 0 |

## Scope

**In scope**: `app/api/auth/reset/[token]/route.ts`, `lib/auth-flows.test.ts`, `lib/__tests__/password-reset.integration.ts` (create).

**Out of scope**: request throttling, URL generation, password policy changes, schema migrations, token revocation policy.

## Git workflow

- Branch: `codex/016-atomic-reset-token`
- Suggested commit: `fix: consume reset tokens atomically`
- Do not push or open a PR unless instructed.

## Steps

### Step 1: Atomically claim and update

Keep the initial lookup only to identify the target and provide the generic failure response. Hash the new password, then run an interactive `prisma.$transaction(async tx => ...)`. Inside it:

1. `updateMany` the token by its ID with `used: false` and `expires: { gt: now }`, setting `used: true`.
2. If `count !== 1`, throw a private sentinel error.
3. Update the referenced user's password.

Catch only the sentinel and return the existing invalid/expired/used response. Let unexpected database errors follow the route's normal server-error behavior. Do not log raw tokens or passwords.

**Verify**: `npm test -- lib/auth-flows.test.ts` → happy, expired, used, and lost-race unit cases pass.

### Step 2: Add a real concurrency regression

Create `lib/__tests__/password-reset.integration.ts` using the existing disposable database pattern. Create one user/token, submit two confirmation requests concurrently with different valid passwords, and assert exactly one success, one generic failure, `used=true`, and that only the winner's password verifies.

Avoid timing sleeps; release both calls from a shared barrier if necessary.

**Verify**: `npm run db:up && INTEGRATION_DB=true npm test -- lib/__tests__/password-reset.integration.ts` → exit 0 consistently on three runs.

### Step 3: Run the full gate

**Verify**: `npm run lint && npx tsc --noEmit && npm test && npm run build` → all exit 0; normal `npm test` may skip opt-in DB tests.

## Test plan

- Unit: successful claim, already used, expired, malformed token, conditional claim loses race.
- Integration: two simultaneous resets yield exactly one password winner and one consumed token.

## Done criteria

- [ ] Claim predicate and password update share one database transaction.
- [ ] No unconditional token consumption remains.
- [ ] Real Postgres concurrency regression passes three times.
- [ ] Full gate passes.

## STOP conditions

- Prisma/Postgres cannot express the conditional claim in the existing schema.
- Transaction isolation permits both conditional updates to report success.
- The route moved to an external auth service.
- A migration becomes necessary.

## Maintenance notes

The conditional write is the correctness boundary; the pre-read is never authorization to proceed. Reviewer focus: sentinel handling must not swallow operational failures.
