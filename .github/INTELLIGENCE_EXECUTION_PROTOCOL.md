# Intelligence Execution Protocol

This document defines the acceptance boundary for the GitHub-native diagnostic and repair lanes.

## Routine diagnostic lane

- Routine diagnosis runs from a checked-out repository snapshot and does not call Cloudflare D1, Cloudflare Workers, or an AI inference provider.
- Repository inspection must report a complete, non-truncated source inventory, successful syntax checks, and successful relative-import resolution.
- Repository quality checks must report successful syntax, import, workflow-policy, isolation, and AI-budget-policy checks.
- The static source security audit is bounded to the exact checked-out Worker source, the legacy runner workflow source, and this protocol document. It is not a penetration test and cannot establish runtime security.
- An action may be marked successful only when the executor records the corresponding evidence object and all required evidence fields pass validation.
- Unknown actions, missing evidence, truncated scans, incomplete counts, and failed checks must fail closed.

## Repository test lane

- A repository test action may be successful only when a test command actually ran against the same immutable base commit and produced a machine-verifiable successful result.
- File existence, test discovery, or a separate workflow's uncorrelated green status is not proof that this mission's tests passed.

## Bounded repair lane

- Repair proposals must use an explicit schema-validated action plan and allowlisted target paths; never infer edits from free-form objective text.
- Changes must be generated in an isolated, network-disabled, read-only workspace, tested, and submitted as a proposal for independent GitHub checks.
- Production source writes, direct deployment, secret disclosure, wallet/financial operations, and arbitrary shell execution remain prohibited in the repair executor.
- Merge and deployment require their independent repository gates and must never be implied by proposal creation.

## End-to-end acceptance

- A successful static audit is only one precondition; it does not activate the protocol.
- End-to-end acceptance requires a real GitHub Actions run against the intended commit, verified mission ingestion, verified action dispatch with evidence, persisted outcome, and a separate review of any proposed patch.
- Failures and missing evidence must remain visible and retryable without consuming D1 or routine AI quota.

Do not describe the protocol as active until the acceptance criteria have passed in an end-to-end test.
