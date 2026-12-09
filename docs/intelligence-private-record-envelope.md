# Private Intelligence record envelope (codec-only stage)

This module is a cryptographic building block, not a database adapter or migration.

- Uses AES-256-GCM with a fresh 96-bit random IV per record.
- Authenticates the expected owner ID and record ID as additional authenticated data. Decryption under another owner or record ID fails.
- Requires the caller to supply 32-byte key material and an expected key ID. Key material must come from a secret manager; it must never be committed to either repository, logs, workflow artifacts, or source.
- Rejects unknown envelope versions/algorithms and oversized payloads.
- Does not store, upload, read, export, or migrate any data. It has no D1, GitHub API, network, or AI integration.

## Not yet production-ready as a storage adapter

Before any live use, separately implement and review key provisioning/rotation/revocation, owner authorization at the call site, atomic writes and compare-and-swap conflict handling, schema validation, retention/deletion, backup/restore, audit logging without plaintext, and recovery procedures. A private GitHub repository remains a versioned file store, not a transactional database. Do not replace existing D1 paths based on this codec alone.
