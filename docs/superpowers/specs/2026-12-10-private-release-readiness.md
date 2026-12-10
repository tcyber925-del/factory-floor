# Private Release Readiness — Specification

**Status:** Proposed — awaiting Founder review  
**Date:** 2026-12-10  
**Decision owner:** Founder  
**Scope:** First private, self-hosted release of Factory Floor  
**Canonical architecture:** [Factory — A Local-First Warp Factories Clone](2026-11-11-warp-software-factory-clone-design.md)  
**Related design:** [Live Mode — Design](2026-12-05-live-mode-design.md)

## 1. Problem

Factory Floor has completed the seven numbered implementation phases, and live mode has been added. The repository's own acceptance record nevertheless distinguishes implemented code from capabilities exercised against real services. The 2026-12-09 OpenHands run demonstrates one live implementation path, but does not qualify every harness, the model-backed judge, or the entire private deployment and recovery lifecycle.

The next objective is not another feature phase or more harnesses. It is to establish reproducible, independently inspectable evidence that one private installation can safely run a real task, preserve human approval boundaries, recover from foreseeable failures, and be operated and restored by its owner.

## 2. Outcome and non-goals

### Goal

Produce an evidence-backed release decision for one private self-hosted Factory Floor instance, initially operated with one active coding worker and OpenHands as the qualified live coding harness.

### Non-goals

- Public or multi-tenant service, high availability, multi-node execution, or a fleet of workers.
- Qualifying every optional provider/harness before the first release.
- Automatically merging pull requests or deploying production changes.
- Removing human approval gates.
- Adding features merely because they appear in the feature matrix.
- Selecting or changing the host before its resources, access model, and current exposure are inspected.

## 3. Release assumptions and boundaries

1. The instance is private: administrative access is restricted to Tailscale or an equivalently controlled private network. No public administrative endpoint is intended.
2. OpenHands is the release-critical live coding harness. Other harnesses are optional unless inspection proves the core flow depends on them.
3. Live mode remains opt-in. No failed live call may silently fall back to demo behavior or produce evidence that appears live.
4. Human-only approval and merge invariants remain in force. Security, architecture, production exposure, paid services, and major scope changes require Founder approval.
5. The first release can disclose limitations rather than misrepresenting partial or untested capabilities.
6. A passing unit test or an agent's own report is not sufficient proof of an end-to-end release claim.

## 4. Release acceptance criteria

Each criterion must have a linked evidence record, the tested commit, the command or procedure used, the observed result, and one status from the shared vocabulary: Verified, Partial, Unverified, Failed, Not exercised, or Out of scope. Use **Unverified** when evidence is not yet available; do not introduce additional statuses.

- **PR-01 — Capability truth:** Reconcile the README, master spec, feature matrix, status records, live-mode acceptance, code, and tests. User-facing claims distinguish implemented, simulated, partial, and unverified behavior.
- **PR-02 — End-to-end OpenHands run:** Record a controlled task from intake through execution and captured verification evidence to human review and PR handoff. Record repository, run ID, tested SHA, PR URL, artifacts, and results without secrets.
- **PR-03 — Independent verification:** A run cannot be represented as verified or successful solely because the producing agent says so. Demonstrate the actual configured verification path and a negative case where failed, missing, or unavailable verification remains visibly non-passing.
- **PR-04 — Human authority:** Tests and inspection show agent identities cannot approve specifications or merge PRs, including through inherited or alternate authorization paths. Human approval remains server-enforced.
- **PR-05 — Isolation and untrusted input:** Inspect and test workspace boundaries, path traversal defenses, command timeouts, environment scrubbing, repository restrictions, and the treatment of hostile repository content. Record any limits of the isolation mechanism; do not claim a stronger sandbox than evidence supports.
- **PR-06 — Secrets and audit:** Confirm live credentials are not written to logs, run events, artifacts, audit details, thrown errors, or committed files. Confirm sensitive mutations and relevant run activity remain inspectable in audit/event records.
- **PR-07 — Failure consistency:** Exercise representative timeout, unavailable harness, failed verification, cancellation, duplicate/retried event, and process restart cases where supported. Persisted work-item/run/PR state must remain inspectable and must not falsely indicate success.
- **PR-08 — Private network boundary:** Inspect the actual host, bind addresses, firewall/network rules, reverse-proxy configuration if present, and access path. Demonstrate that administrative routes are not publicly reachable. If this cannot be proven, release is blocked.
- **PR-09 — Persistent storage and recovery:** Identify the actual persistent data and secret-key dependencies. Perform a backup and restore exercise on the selected host or a representative isolated target; check SQLite integrity where applicable and perform a post-restore smoke test. A backup file without a tested restore does not pass.
- **PR-10 — Operability and rollback:** Document and exercise clean installation/startup, health checks, restart behavior, upgrade procedure, and a safe rollback/recovery procedure for the selected deployment method. Commands must be discovered from the actual repository and host, not assumed.
- **PR-11 — Release evidence and decision:** Required automated checks for the selected scope pass on the release candidate; remaining gaps are disclosed. The evidence index supports a human Go/No-Go decision and names the rollback trigger and recovery owner.

## 5. Release decision rule

A release is eligible for Founder Go/No-Go only when PR-01 through PR-10 pass for the agreed scope, or an explicit documented exception is approved by the Founder. PR-08 (private exposure), PR-04 (human authority), and PR-06 (secret handling) are release blockers; they cannot be waived by an agent or by green general-purpose CI. PR-11 is the decision record, not an automatic release action.

Do not remove a human gate unless independent verification evidence justifies the change and the Founder approves it. Any unexpected security, architecture, production, or major-scope issue stops the affected work and becomes a Change Request for Founder Decision.

## 6. Delivery approach

Use the companion [implementation plan](../plans/2026-12-10-private-release-readiness.md). The first phase is evidence reconciliation only. Do not begin broad implementation or deployment changes until the current baseline, missing proof, and target host are understood.

## 7. Consistency check

- **Checked against:** Master design spec §§10.3, 11.6, 17, 21, 22, and 24; Live Mode design; Live Mode acceptance record; Feature Matrix; agent status record; existing private-release discussion; GitHub issue #152 and merged PR #153.
- **Conflicts:** No conflict with the human-gated lifecycle or live-mode opt-in rules found in the inspected material. The live acceptance record is partial, not proof of all live harnesses or model-backed judging. Issue #152 is closed and PR #153 is merged; the on-demand GitHub check-run refresh is implemented. F0 must verify the current endpoint and its evidence integration, but must not duplicate the feature or imply a background poller exists.
- **Affected:** In `docs/superpowers/plans/2026-12-10-private-release-readiness.md`, F0 steps 3–5 must use this specification's status vocabulary and verify the merged check-run refresh; in `docs/PRIVATE_RELEASE_EVIDENCE.md`, the status definitions and initial inventory must use the same vocabulary and record PR #153 as implemented. Update README, feature matrix, or acceptance records only if F0 evidence identifies a concrete discrepancy.
- **Not checked:** Latest CI run status, a fresh checkout and full test run, target host/resources, current public exposure, and a restore test on the target host. These are explicit F0/F3 tasks, not assumed passes.

## Open questions

1. Which machine will host the first private instance, and what are its CPU/RAM/disk and current network exposure?
2. Is the initial access boundary Tailscale-only, or is another private-network arrangement required?
3. Which verification commands are configured for the first target repository, and what evidence must be visible before a PR is review-ready?

## Assumptions

- One private instance and one active coding worker are sufficient for the first release.
- OpenHands is the only release-critical live coding harness at this stage.
- Existing architecture and source-of-truth boundaries should be preserved; implementation follows evidence, not a desire to expand scope.
- This document is Proposed until the Founder reviews and decides otherwise.
