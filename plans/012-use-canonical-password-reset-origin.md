# Plan 012: Build password-reset links from a trusted canonical origin

> **Executor instructions**: Follow this plan exactly, including negative tests. Read `AGENTS.md` and `docs/live-origin-auth.md`. Update `plans/README.md` when complete.
>
> **Drift check (run first)**: `git diff --stat ed6f26b..HEAD -- app/api/auth/reset/route.ts lib/public-origin.ts lib/public-origin.test.ts lib/auth-flows.test.ts README.md .env.example`
> Stop if reset-link generation or public-origin precedence has materially changed.

## Status

- **Priority**: P1
- **Effort**: S
- **Risk**: LOW
- **Depends on**: none
- **Category**: security
- **Planned at**: commit `ed6f26b`, 2026-07-27

## Why this matters

`POST /api/auth/reset` currently places attacker-controlled `Origin`, `Host`, and forwarding headers into an emailed bearer-token URL. A valid token sent to an attacker domain compromises the account. Reset links must use deployment configuration in production, with request-derived fallback allowed only for local development.

## Current state

- `app/api/auth/reset/route.ts:15-23` prefers `Origin`, then constructs an origin from `x-forwarded-proto` and `Host`.
- `app/api/auth/reset/route.ts:45-56` creates the token before emailing that URL.
- `lib/public-origin.ts:1-20` already normalizes `NEXT_PUBLIC_SITE_URL` and exposes `publicUrl(path, fallbackOrigin)`.
- `lib/auth-flows.test.ts:345-384` is the reset-request test area; `lib/public-origin.test.ts` defines URL-helper conventions.
- Public URLs leaving the browser must use the configured reachable origin. For server-generated secrets, untrusted request headers are not a production fallback.

## Commands you will need

| Purpose | Command | Expected |
|---|---|---|
| Focused tests | `npm test -- lib/public-origin.test.ts lib/auth-flows.test.ts` | exit 0 |
| Full gate | `npm run lint && npx tsc --noEmit && npm test && npm run build` | all exit 0 |

## Scope

**In scope**: `app/api/auth/reset/route.ts`, `lib/public-origin.ts`, `lib/public-origin.test.ts`, `lib/auth-flows.test.ts`, `README.md`, `.env.example`.

**Out of scope**: token lifetime/storage, reset throttling (plan 015), token consumption (plan 016), proxy trust for unrelated routes, auth-provider setup.

## Git workflow

- Branch: `codex/012-canonical-reset-origin`
- Suggested commit: `fix: use trusted origin for reset links`
- Do not push or open a PR unless instructed.

## Steps

### Step 1: Add a server-safe canonical-origin helper

Extend `lib/public-origin.ts` with a server-oriented helper that normalizes and prefers `NEXT_PUBLIC_SITE_URL`, then `NEXTAUTH_URL`. In production, throw a clear configuration error if neither is a valid HTTP(S) origin. In non-production only, accept an explicit request URL origin/local fallback. Do not read `Origin`, `Host`, or `x-forwarded-*` in this helper.

**Verify**: `npm test -- lib/public-origin.test.ts` → tests cover precedence, trailing slashes, invalid values, and production missing-config failure.

### Step 2: Use the trusted helper in reset requests

Remove `buildResetUrl(req, token)` and construct `/reset/<token>` through the new helper. Handle missing production configuration without emailing a token or returning header-derived content. Keep development `devUrl` behavior.

**Verify**: `npm test -- lib/auth-flows.test.ts` → existing tests and new malicious-header cases pass.

### Step 3: Document the invariant

Ensure `README.md`/`.env.example` state that production reset links require `NEXT_PUBLIC_SITE_URL` or `NEXTAUTH_URL`; do not add real domains or secrets.

**Verify**: `rg -n "NEXT_PUBLIC_SITE_URL|NEXTAUTH_URL" README.md .env.example` → the production requirement is discoverable.

### Step 4: Run the full gate

**Verify**: `npm run lint && npx tsc --noEmit && npm test && npm run build` → all exit 0.

## Test plan

- Configured site URL wins over malicious `Origin`, `Host`, and forwarding headers.
- `NEXTAUTH_URL` is the documented fallback.
- Production with neither trusted origin fails closed and sends no email.
- Development can still produce a usable local `devUrl`.

## Done criteria

- [ ] No reset URL is derived from request headers in production.
- [ ] Malicious-header regression tests assert the emailed host.
- [ ] Configuration behavior is documented.
- [ ] Full gate passes; only in-scope files plus the index changed.

## STOP conditions

- A newer deployment contract identifies a different trusted server-side origin variable.
- `lib/public-origin.ts` changed to intentionally trust proxy headers for secret-bearing URLs.
- The change requires altering token semantics or email-provider behavior.

## Maintenance notes

Keep browser-share URL fallbacks separate from secret-bearing server URLs. A reviewer should verify that error logging never includes the raw reset token.
