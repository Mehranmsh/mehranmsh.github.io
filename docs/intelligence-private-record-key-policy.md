# Private Intelligence record key lifecycle policy

This is a deterministic metadata policy only. It does not create, fetch, derive, store, rotate, revoke, or recover cryptographic key material.

- Key metadata is owner-scoped; a key registered to one owner cannot authorize another owner.
- Each owner may have at most one `active` key for new encryption.
- A `decrypt_only` key remains eligible to decrypt existing envelopes during a controlled rotation, but cannot encrypt new records.
- A `revoked` key is denied for both encryption and decryption.
- Unknown, malformed, duplicate, or ambiguous manifests fail closed.
- The manifest must never contain key bytes, passphrases, recovery codes, or secret-manager credentials.

## Rotation sequence (design contract)

1. Provision a new 32-byte key in an external secret manager; do not put its bytes in Git, D1, manifests, logs, or workflow artifacts.
2. Register its non-secret key ID as the sole active key for that owner; mark the previous key decrypt-only.
3. Encrypt new records with the new active key.
4. Re-encrypt existing records only in a separately authorized, verified migration with compare-and-swap writes and tested backups.
5. Verify restore and record counts before revoking the old key. Revocation is irreversible at this policy layer.
6. Retain only the minimum metadata needed for audit and recovery.

This module is not wired into the envelope codec, storage, D1, GitHub API, or AI. No live keys or user records were accessed. GitHub repository files are not a secret manager or transactional database.
