# Private Release Readiness — Evidence Matrix

**Status:** Initial baseline; all entries require F0 reconciliation before release  
**Date prepared:** 2026-12-10  
**Specification:** [Private Release Readiness](superpowers/specs/2026-12-10-private-release-readiness.md)  
**Plan:** [Private Release Readiness Plan](superpowers/plans/2026-12-10-private-release-readiness.md)

This matrix is an evidence index, not a declaration that the release is ready. A source document's claim, a feature-matrix status, or an agent's report is not equivalent to a fresh live acceptance result. Update the tested commit, command/procedure, observed result, evidence link, and reviewer for each final status.

## Status vocabulary

- **Verified:** Direct, inspectable evidence exists for the specific claim and the tested version.
- **Partial:** Some evidence exists, but a material part of the claim is unproven.
- **Unverified:** Evidence has not yet been collected for the release candidate.
- **Failed:** A test or observation found the criterion does not hold.
- **Out of scope:** Explicitly excluded from this release, with rationale.
- **Not exercised:** The capability was not run; do not infer a pass.

## Initial evidence inventory

| Criterion | Initial status | Existing evidence / source | Remaining proof required |
|---|---|---|---|
| PR-01 Capability claims are truthful | Partial | [Feature Matrix](FEATURE_MATRIX.md), [agent status](agents/status.md), [Live Mode Acceptance](LIVE_MODE_ACCEPTANCE.md) | Reconcile claims against current main, code/tests, and actual live evidence; identify stale statements. |
| PR-02 End-to-end OpenHands run | Partial | [Live Mode Acceptance](LIVE_MODE_ACCEPTANCE.md) records a 2026-12-09 OpenHands IMPLEMENT run against tcyber925-del/pm-pilot-todo, with commit and open PR references. | Reproduce on the agreed release candidate; verify artifacts, tested SHA, verification results, PR handoff, and current behavior. |
| PR-03 Independent verification | Unverified | Master spec §10.5 and §21 describe evidence expectations; live acceptance does not establish all release-path verification behavior. | Demonstrate the configured verification path and a negative case with failed/missing evidence remaining non-passing. |
| PR-04 Human-only approval and merge | Unverified for release candidate | Master spec §17.1 states agent identities are rejected by merge/approval endpoints; tests and implementation are the expected proof. | Inspect current server enforcement and test agent identities, inherited roles, direct API paths, and relevant alternate paths. |
| PR-05 Isolation and untrusted input | Unverified for release candidate | Master spec §10.3 and §17.4 define intended workspace, command, timeout, environment, path, and repository restrictions. | Verify actual implementation and limitations; test path traversal, command boundary, hostile repo content, timeout, and environment scrubbing. |
| PR-06 Secret handling and audit | Partial | Master spec §17.2–17.5 defines secret and audit invariants; Live Mode plan calls for inspecting persisted output on failures. | Inspect current code and persisted failure artifacts with test secrets; confirm no leakage into logs, events, artifacts, audit rows, errors, or commits. |
| PR-07 Failure consistency | Unverified for release candidate | Master spec §21 includes lifecycle, cancellation, stale-run, and queue tests. | Exercise supported timeout, cancellation, retry/duplicate, unavailable dependency, and restart cases; inspect persisted state. |
| PR-08 Private network boundary | Unverified | No target host or network observation is recorded in this matrix. | Confirm target host, bind addresses, firewall/proxy, Tailscale/private access, and lack of public administrative reachability. |
| PR-09 Backup and restore | Unverified | Target host and restore test have not been inspected for this readiness effort. | Identify persistent data/key dependencies; perform restore, integrity check, and smoke test on target or isolated representative host. |
| PR-10 Install, operation, upgrade, rollback | Unverified | Master spec §24 includes clean install/start; no host-specific operational proof is indexed here. | Discover actual deployment method; exercise startup, health, restart, upgrade, and rollback with a runbook. |
| PR-11 Evidence-backed Go/No-Go | Unverified | This matrix and the companion plan define the evidence record. | Complete criteria, link proof, list exceptions/risks, and record the Founder's explicit decision. |

## Live-mode capability caveats to preserve

The repository's live acceptance record says it does **not** claim live mode is fully proven. It records an OpenHands run and GitHub outbound success/failure evidence, while the other live harnesses and model-backed judge were not exercised in that record. F0 must re-check the record against the current release candidate before making a release claim.

The Feature Matrix's “Implemented” status describes code plus tests according to its own definitions; it must not be used as a substitute for the private installation, restore, network-boundary, or end-to-end proof in this matrix.

Issue [#152](https://github.com/tcyber925-del/factory-floor/issues/152) is closed and [PR #153](https://github.com/tcyber925-del/factory-floor/pull/153) is merged, implementing on-demand GitHub check-run refresh via `refreshForgeChecks` and `POST /api/app/work-items/:uid/pull-requests/:prUid/checks`. This is not evidence of a background poller. F0 should verify the shipped endpoint and how its results support release evidence; do not duplicate or silently expand the feature.

## Evidence record template

For every criterion, record:

| Field | Value |
|---|---|
| Criterion | PR-xx |
| Tested commit SHA | Pending |
| Environment / host | Pending; do not include secrets |
| Command or procedure | Pending |
| Expected result | Pending |
| Observed result | Pending |
| Status | Unverified |
| Evidence links / artifact IDs | Pending |
| Independent reviewer | Pending |
| Known limitations / follow-up | Pending |

## Consistency check

- **Checked against:** Master design spec §§10.3, 10.5, 17, 21, and 24; Live Mode design and acceptance record; Feature Matrix; agent status record; issue #152 and merged PR #153.
- **Conflicts:** None found in what was read. The initial statuses deliberately distinguish recorded OpenHands evidence from the unverified private deployment and recovery lifecycle.
- **Affected:** In `docs/superpowers/specs/2026-12-10-private-release-readiness.md`, update criterion status or scope only if F0 evidence changes the acceptance assessment; in `docs/superpowers/plans/2026-12-10-private-release-readiness.md`, record the concrete F0 evidence and adjust downstream phase steps only when findings require it. Keep this matrix's statuses, evidence links, and observed PR #153 behavior synchronized with those changes.
- **Not checked:** Latest CI, fresh checkout tests, target host/network exposure, backup restore, and current release-candidate behavior.

## Open questions

1. Which host and private access boundary will be used?
2. Which evidence artifact format is easiest for the operator to retain securely (CI links, redacted logs, test output, and restore records)?
3. Who will independently review the release evidence before Go/No-Go?

## Assumptions

- The matrix is a working record and will change as measured evidence is collected.
- No criterion is considered passed until evidence is attached for the release candidate.
- Secret values and sensitive user data must never be included in this document.
- Statuses above are provisional, not a release verdict.
