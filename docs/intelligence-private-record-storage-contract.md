# Private Intelligence record storage contract

This stage defines validation and concurrency semantics only. The included test adapter is in-memory and exists solely to exercise the contract.

- Every address is scoped by both owner ID and record ID.
- Writes require a versioned AES-GCM envelope; plaintext records are rejected.
- Create uses `expectedRevision: null`; updates require the exact current positive revision.
- Stale writes fail with a revision conflict; adapters must never silently overwrite.
- Deletes require the exact current revision.
- Production adapters must enforce authorization independently of caller-supplied owner IDs.
- Production adapters must use atomic compare-and-swap semantics, bounded record sizes, backups, retention/deletion policy, audit logs without plaintext, and tested restore procedures.

## Not implemented

No GitHub Contents API or D1 adapter is present. No network requests, secret access, live record reads/writes, data migration, or AI inference occur. GitHub Contents API is versioned file storage and is not automatically transactional; a future adapter must prove conflict-safe writes and recovery under concurrent updates before use.
