# Malikat Salon — B08 Work-in-Progress Checkpoint

Date: 2026-11-30
Branch: feat/hr-attendance-exemption-policy
Previous checkpoint: adeb6a8d6f6e60892eec920844f4dbe93c8b63a4

## Status

WIP — NOT PRODUCTION READY.

Latest B08-D5 regression:
- Passed: 418
- Failed: 2
- Skipped: 0
- Cancelled: 0
- TypeScript: passed
- Git diff check: passed

## Implemented

- Canonical D1 employee identity resolution.
- Removal of operational Firestore attendance fallbacks.
- Attendance ownership and tenant protections.
- Payroll self-service fixture corrections.
- Attendance pagination integrity and bounded reads.
- Frontend authentication session isolation.
- Removal of unscoped request and shift caches.
- Resolved shift response validation.
- Attendance calendar status palette.
- Booking lifecycle receipt and replay integrity.
- Durable booking reconciliation completion evidence.
- Removal of financial reconciliation fallback paths.
- Financial HTTP reconciliation response integration.

## Resume here

B08-D5-R1.

Two failing tests in workers/payment-concurrency-d1.test.mjs:

1. B04 F43 actual HTTP payment commits and replays exact result
2. B04 F452 actual refund HTTP commits and replays exact response

Inspect full test logs and actual HTTP handlers.
Separate immutable financial commit evidence from the mutable
HTTP reconciliation envelope.

Do not weaken financial snapshot assertions, authorization,
tenant isolation, execution fencing or idempotency protections.

## Remaining work

- Resolve both payment/refund HTTP contract failures.
- Bind reconciliation completion to the specific financial operation.
- Verify durable job creation for all relevant financial mutations.
- Verify missing-job recovery and scheduled recovery coverage.
- Unify booking lifecycle reconciliation status reads.
- Complete worker-level attendance ownership and pagination tests.
- Verify actual resolved shift response contracts.
- Complete H2 remaining regression suites.
- Regenerate local attendance preview wrapper.
- Complete local browser runtime validation.
- Perform final security and production readiness review.

## Safety constraints

- No production deployment.
- No production database mutations.
- No remote migrations.
- No main branch merge.
- No force push.
- No destructive cleanup.
- No operational Firestore fallback.
- Firebase Authentication remains separate from operational data.
- Use synthetic test fixtures.
- Local network guard is not full OS-level isolation.

## Local environment

The source code is transferable through GitHub.

Local D1 preview state, Firebase emulator credentials,
environment files, secrets, dependencies and machine-specific
configuration are intentionally excluded from Git.

Rebuild or securely restore the isolated local preview environment
on the next workstation before browser testing.