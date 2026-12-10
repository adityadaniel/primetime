# Plan 015: Rate-limit password-reset requests without account enumeration

> **Executor instructions**: Follow the response-invariance requirements exactly. This plan intentionally retains the current single-process limiter architecture. Update `plans/README.md` when complete.
>
> **Drift check (run first)**: `git diff --stat ed6f26b..HEAD -- app/api/auth/reset/route.ts lib/rate-limit.ts lib/auth-flows.test.ts`
> Plan 012 may change reset URL construction; preserve it. Stop if the response contract or limiter storage model changed.

## Status

- **Priority**: P2
- **Effort**: S
- **Risk**: LOW
- **Depends on**: `plans/012-use-canonical-password-reset-origin.md` (soft)
- **Category**: security
- **Planned at**: commit `ed6f26b`, 2026-07-27

## Why this matters

Reset requests can currently create unlimited database rows and send unlimited email to a target address. Bounded IP and normalized-email buckets reduce abuse and provider cost. Applying both checks before user lookup and keeping responses account-invariant avoids turning the control into an enumeration oracle.

## Current state

- `app/api/auth/reset/route.ts:26-56` parses, looks up the user, creates a token, and sends mail without throttling.
- `lib/rate-limit.ts:1-55` is the accepted in-memory fixed-window implementation for the single-process deployment.
- `app/api/auth/signup/route.ts:54-91` demonstrates `clientIp` extraction and `checkRateLimit`.
- `lib/auth-flows.test.ts:258-343` contains rate-limit test conventions.

## Commands you will need

| Purpose | Command | Expected |
|---|---|---|
| Focused | `npm test -- lib/auth-flows.test.ts` | exit 0 |
| Full gate | `npm run lint && npx tsc --noEmit && npm test && npm run build` | all exit 0 |

## Scope

**In scope**: `app/api/auth/reset/route.ts`, `lib/auth-flows.test.ts`, `lib/rate-limit.ts` only if a small reusable reset helper is justified.

**Out of scope**: Redis/shared storage, signup limits, email-provider retry policy, token consumption, CAPTCHA, UI changes.

## Git workflow

- Branch: `codex/015-reset-rate-limit`
- Suggested commit: `fix: rate limit password reset requests`
- Do not push or open a PR unless instructed.

## Steps

### Step 1: Define two explicit reset buckets

Before database lookup, derive the client IP using the existing signup convention and a SHA-256 digest of the normalized email (never use raw email as a limiter key). Apply named constants for a 15-minute window: a conservative per-email limit and a larger per-IP limit. Use distinct prefixes from signup.

Return 429 with `Retry-After` when either bucket is exhausted. Apply the same decision to syntactically valid existing and nonexistent addresses; do not reveal which bucket or account triggered it.

**Verify**: focused tests prove limits are independent across IP/email and keys/logs contain no raw address.

### Step 2: Preserve enumeration-resistant behavior

Invalid JSON/email and nonexistent users must keep their generic success behavior before a limit is reached. Repeated existing and nonexistent emails must cross the same email threshold and yield indistinguishable status/body/header shapes. Limited requests must create no token and send no email.

**Verify**: `npm test -- lib/auth-flows.test.ts` → all reset and limiter cases pass with fake timers/state reset.

### Step 3: Run the full gate

**Verify**: `npm run lint && npx tsc --noEmit && npm test && npm run build` → all exit 0.

## Test plan

- Existing and nonexistent normalized emails share identical pre-limit and limited responses.
- Case variants hit the same email bucket.
- Same email across IPs hits email limit; many emails from one IP hit IP limit.
- A different IP/email remains allowed; limited attempts cause zero DB/email side effects.

## Done criteria

- [ ] IP and hashed-email reset limits execute before user lookup.
- [ ] Raw email is absent from keys/log messages.
- [ ] Rate-limited account existence cannot be inferred from response shape.
- [ ] Focused and full gates pass.

## STOP conditions

- Deployment is now multi-instance and the in-memory limiter is no longer accepted.
- Proxy/IP trust rules differ from signup and require architecture-wide correction.
- Product requires always-200 throttling instead of the planned 429 contract.

## Maintenance notes

Move all auth buckets to shared storage together when horizontal scaling begins. Reviewer focus: response equivalence and no work after a denied check.
