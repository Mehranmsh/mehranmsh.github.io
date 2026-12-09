# Intelligence D1 migration safety

This is a schema-level safety inventory, not a data migration.

The latest GitHub-native tick statically identified 20 Intelligence tables in `worker.js`. Their rows include owner identifiers, memory/chat content, task payloads, execution reports, notifications, patch metadata, and operational state. The static scan does not establish row counts, current usage, or whether every query executes.

## Required destination rules

- Never export these rows in plaintext to the public `mehranmsh.github.io` repository.
- A private GitHub repository is not, by itself, a database or a sufficient confidentiality boundary. Any future export there must use authenticated, owner-scoped encryption before upload.
- Do not migrate chat turns, memory content, task/action payloads, work-package reports, notification payloads, or patch artifacts as plaintext.
- Preserve transactional invariants, uniqueness, idempotency, leases, ordering, and concurrent claim semantics before replacing any D1-backed runtime path.
- Keep the existing D1 data intact until a verified export, restore test, and rollback plan exist.

## Current scope

The 20-table inventory is classified by `scripts/intelligence-d1-migration-policy.mjs`. The policy deliberately denies plaintext export for every classified table and fails closed for unknown tables. It does not connect to D1, read rows, consume D1 quota, consume AI quota, or change runtime storage.

## Migration sequence

1. Obtain a schema and row-count snapshot through an explicitly authorized export path.
2. Design an encrypted private-store adapter with owner scoping, integrity checks, versioning, and conflict handling.
3. Test backup/restore and concurrent updates against representative fixtures.
4. Migrate one low-risk operational record family first; keep a rollback path.
5. Migrate user content only after encryption, access control, retention, and restore behavior are verified.
6. Remove a D1 dependency only after all callers are migrated and runtime tests prove no fallback to D1.

No data has been moved by this change.
