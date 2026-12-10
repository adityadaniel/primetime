# Plan 013: Clear current production dependency advisories and gate both CI paths

> **Executor instructions**: Dependency data is time-sensitive. Capture a fresh audit before editing and use current official package release notes. Never use `npm audit fix --force`. Update `plans/README.md` when complete.
>
> **Drift check (run first)**: `git diff --stat ed6f26b..HEAD -- package.json package-lock.json .github/workflows/pr.yml .github/workflows/main.yml`
> Re-baseline if dependencies changed; stop if resolution requires a major framework migration.

## Status

- **Priority**: P1
- **Effort**: S–M
- **Risk**: MED
- **Depends on**: none
- **Category**: security
- **Planned at**: commit `ed6f26b`, 2026-07-27

## Why this matters

At planning time, `npm audit --omit=dev --audit-level=high` reports six production-tree vulnerabilities (two critical, four high) through Auth.js, Next.js, Sharp/libvips, and nested PostCSS. An earlier advisory plan was completed against an older tree; this is new advisory drift. Updating within compatible release lines and enforcing the audit on both PR and main CI prevents silent regression.

## Current state

- Resolved tree at `ed6f26b`: `next@15.5.18`, `next-auth@5.0.0-beta.31`, `@auth/core@0.41.2`, `sharp@0.34.5`, and nested `postcss@8.4.31`.
- `package.json:33-46` holds direct runtime dependencies.
- `.github/workflows/pr.yml` already runs `npm audit --omit=dev --audit-level=high`.
- `.github/workflows/main.yml` lacks the equivalent audit gate.
- The app is Next.js 15/App Router/Auth.js v5. Do not downgrade Auth.js or cross to Next.js 16 in this plan.

## Commands you will need

| Purpose | Command | Expected |
|---|---|---|
| Baseline | `npm audit --omit=dev --audit-level=high` | initially nonzero; save package/advisory names, never secrets |
| Inspect tree | `npm ls next next-auth @auth/core sharp postcss` | resolved versions, no invalid tree |
| Audit gate | `npm audit --omit=dev --audit-level=high` | exit 0 |
| Full gate | `npm run lint && npx tsc --noEmit && npm test && npm run build && npm run smoke` | all exit 0 |

## Scope

**In scope**: `package.json`, `package-lock.json`, `.github/workflows/pr.yml`, `.github/workflows/main.yml`.

**Out of scope**: application source, Prisma 7, Next.js 16, Auth.js v4/GA migration, dev-only advisories below the gate, broad package refresh.

## Git workflow

- Branch: `codex/013-runtime-advisories`
- Suggested commit: `fix: patch production dependency advisories`
- Do not push or open a PR unless instructed.

## Steps

### Step 1: Reproduce and classify the live advisories

Run the baseline commands. Record which installed path is vulnerable and the lowest compatible fixed version. Confirm fixes from official advisories/release notes; lockfile text alone is insufficient.

**Verify**: `npm ls next next-auth @auth/core sharp postcss` → exit 0 and every vulnerable path has a documented target.

### Step 2: Apply compatible upgrades

Run `npm audit fix` without `--force`. If needed, update only the direct dependencies that select the vulnerable transitives, staying within Next 15 and Auth.js v5. Review `git diff -- package.json package-lock.json`; reject unrelated major churn.

**Verify**: `npm audit --omit=dev --audit-level=high && npm ls next next-auth @auth/core sharp postcss` → both exit 0.

### Step 3: Align CI

Keep the PR audit command and add the same command to `.github/workflows/main.yml` after install/generation and before expensive runtime checks. Do not combine this with the build-gate work in plan 019.

**Verify**: `rg -n "npm audit --omit=dev --audit-level=high" .github/workflows/{pr,main}.yml` → exactly one active gate in each workflow.

### Step 4: Run compatibility gates

**Verify**: `npm run lint && npx tsc --noEmit && npm test && npm run build && npm run smoke` → all exit 0.

## Test plan

- Audit command is the regression test.
- Existing unit/build/smoke suites prove framework, auth, image, and custom-server compatibility.
- No new product test is required because source changes are forbidden.

## Done criteria

- [ ] Runtime high/critical audit exits 0.
- [ ] Dependency tree has no invalid/duplicate surprise relevant to the advisories.
- [ ] PR and main workflows run the same audit gate.
- [ ] Full compatibility gate passes.

## STOP conditions

- A fix requires `--force`, Next 16, Auth.js downgrade, or application-code changes.
- Official guidance has no patched version compatible with the current major.
- Lockfile changes include unrelated major upgrades.
- Tests expose a framework behavior change that needs source changes.

## Maintenance notes

Reviewers should compare the final installed versions, not only direct constraints. Keep plan 005 as historical evidence; do not mark this finding rejected merely because that older plan once passed.
