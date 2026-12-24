# 3. Append-only, hash-chained audit trail

Date: 2026-12-05. Status: accepted.

## Context
Ganesh asked for an accountability system: who did what, when, why, with
values before and after, that nobody can alter.

## Decision
- `audit_log` rejects UPDATE, DELETE and TRUNCATE with triggers, for every role,
  including the table owner.
- Each row stores a SHA-256 over the previous row's hash and its own content.
  `audit_verify_chain(client)` finds the first broken link.
- `occurred_at` is set by the database clock. Ship devices' own times are kept
  separately in `device_time`.
- Entries are written in the same transaction as the change they describe.
- Passwords and tokens are redacted before storing.

## Consequences
History cannot be fixed by editing it: a mistake is corrected by a new entry.
A database superuser could still disable the triggers; the daily copy to S3
Object Lock (Phase 1, AWS) covers that.
