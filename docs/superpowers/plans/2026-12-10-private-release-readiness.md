# Private Release Readiness — Implementation Plan

> **Status:** Proposed — plan only; no implementation tasks are authorized by this document alone.  
> **Date:** 2026-12-10  
> **Spec:** [Private Release Readiness](../specs/2026-12-10-private-release-readiness.md)  
> **Master design:** [Factory — A Local-First Warp Factories Clone](../specs/2026-11-11-warp-software-factory-clone-design.md)

## Goal

Prove that one private self-hosted Factory Floor instance can safely run a real OpenHands task, preserve human review and merge authority, and be installed, operated, recovered, and rolled back with inspectable evidence.

## Execution rules

- Work in small, bounded increments. F0 is read-only except for recording evidence and approved documentation updates.
- Do not change the default branch directly. Use a dedicated branch and PR for implementation.
- Before any code or host changes, inspect the existing implementation, deployment method, target host, and applicable tests.
- Do not invent deployment commands. Discover and verify them from repository files and the selected host.
- Never put tokens, secret values, private user data, or unredacted provider errors in the evidence pack.
- An agent cannot be the sole verifier of its own output. Use independent tests, host observations, or reviewer inspection.
- Security, architecture, network exposure, secret handling, paid services, and production changes are approval-tier.
- If a gate fails unexpectedly or reveals a scope/security conflict: stop, write a Change Request with options and recommendation, and wait for Founder Decision.
- Issue #152 is closed and PR #153 is merged; on-demand GitHub check-run refresh is implemented. Verify the shipped endpoint and how its results appear in release evidence; do not duplicate the feature or imply a background poller exists.

## F0 — Reconcile baseline and scope (read-only first)

**Purpose:** Establish what is true on the current default branch and what must be proven before implementation.

### Steps

1. Record the default branch name, current commit SHA, and latest CI run/results for that SHA.
2. Inspect the current repository tree and reconcile README claims, the master spec, feature matrix, phase acceptance records, live-mode design, and live-mode acceptance.
3. Classify each release-relevant capability using the shared vocabulary **Verified**, **Partial**, **Unverified**, **Failed**, **Not exercised**, or **Out of scope**. Cite code/tests and existing recorded evidence; do not equate a feature-matrix status with live operational proof.
4. Reconcile the OpenHands live run: repository, run ID, tested commit, PR URL, artifacts, and whether the current implementation still matches the recorded environment.
5. Verify the merged PR #153 implementation of issue #152's on-demand check-run refresh, including the endpoint and how refreshed results are recorded/displayed. Distinguish local forge/test results from actual GitHub check-run status; do not assume a background poller.
6. Inspect deployment-related files and runtime configuration without modifying them. Identify the likely deployment mechanism, data directory, secret-key dependencies, exposed ports, health check, and any gaps.
7. Ask the Founder to nominate/authorize a candidate host for read-only inspection and state the desired private-access constraints. This is permission to inspect only, not final host selection or permission to modify it. After F0 inspection, present host/resource/exposure findings and options for the Founder's explicit selection and access-boundary decision.

### Evidence

- Baseline commit and latest CI run URL/status.
- Capability/evidence matrix with source paths, test names or recorded run identifiers, and limitations.
- Current known-gap register with severity and phase assignment.
- Candidate host may be identified for read-only inspection; final host and access-boundary decision remain pending until inspection findings are reviewed.

### Exit criteria

- All release acceptance criteria PR-01 through PR-11 have an initial evidence status.
- No claim is labeled verified without an inspectable source of proof.
- The weakest gate and release blockers are named.
- Candidate host/access constraints are recorded for inspection, and final host/access-boundary approval remains pending until the Founder reviews the inspection findings.
- No implementation or host mutation occurred during F0.

## F1 — Prove the critical end-to-end flow

**Purpose:** Verify the real user path before deployment hardening.

### Steps

1. From the agreed clean baseline, create or select a controlled, low-risk test task in a disposable repository/workspace.
2. Run it using OpenHands with live mode explicitly enabled and record the exact tested commit, run identifiers, logs/artifact references, diff, verification results, and PR.
3. Inspect whether independent verification actually ran and whether its evidence matches the tested SHA.
4. Exercise at least one negative path: missing/unavailable harness, failing verification, or missing required evidence. The system must not label it verified/successful or silently fall back to demo.
5. Inspect the resulting work-item, run, PR, and audit/event records for consistency and secret redaction.
6. Repeat the critical path once if practical to assess reproducibility; document differences rather than hiding them.

### Verification

Use the repository's actual documented gates after confirming them in package scripts and CI. The known candidate commands from the existing live-mode plan are:

```sh
npm run typecheck
npm run lint
npm test
npm run build
```

Run the E2E command only after confirming its exact script name and required environment from the current repository. These commands are not substitutes for the live OpenHands run.

### Exit criteria

- A human can independently inspect the recorded live run and its PR.
- The negative path remains non-passing.
- Run/PR/evidence records are consistent and secrets are not exposed.
- Any core-flow defect is fixed in a separate approved implementation work unit before moving on.

## F2 — Security, authorization, and failure behavior

**Purpose:** Test the invariants that protect the private release.

### Steps

1. Inspect server-side authorization for specification approval and PR merge; test direct API attempts by agent identities and relevant role/inheritance paths.
2. Inspect command execution boundaries, worktree/repository selection, path traversal rejection, timeout behavior, scrubbed environment, and disabled-command behavior.
3. Use safe test fixtures to probe hostile repository content and ensure it cannot change the governing instructions, bypass approval, or gain access beyond the configured workspace. Record the actual limits of process/container isolation.
4. Exercise secret redaction across logs, events, artifacts, audit records, and thrown errors using non-production test secrets.
5. Exercise supported cancellation, duplicate/retry, timeout, unavailable dependency, and restart paths; check persisted state and auditability.
6. Review webhook verification/deduplication and outbound allowlist behavior if those capabilities are enabled in the chosen release.

### Verification

- Add or run focused negative tests for any uncovered invariant.
- Run the applicable typecheck, lint, unit/API tests, build, and relevant E2E tests.
- Review persisted test outputs and audit records independently of the producing run.
- Record each check with tested SHA, command/procedure, result, and evidence reference.

### Exit criteria

- No unresolved release-blocking defect in human-only authority, secret handling, or workspace/network boundaries.
- Failures are visible and do not become false success.
- Any uncertain isolation guarantee is documented as a limitation or blocks release; do not overstate sandbox strength.

## F3 — Private deployment, storage, and recovery

**Purpose:** Establish a controlled installation and prove recovery on the selected target.

**Prerequisite:** F0 has inspected the Founder-authorized candidate host and presented its resources, exposure, and access options. The Founder explicitly approves the final host and private access boundary before any host changes. Authorization to inspect is not authorization to modify.

### Steps

1. Inspect target CPU/RAM/disk, OS/runtime prerequisites, existing services, bind addresses, firewall, Tailscale/private access, and current public exposure.
2. Select the simplest deployment method supported by the actual repository and host. Document alternatives and trade-offs before introducing new infrastructure.
3. Define production configuration and secret handling. Ensure live mode is explicit, demo behavior is not mistaken for live operation, and no administrative route is publicly reachable.
4. Identify every persistent component needed for recovery, including SQLite data, uploaded/artifact data if persisted, configuration, and the secret key needed to decrypt stored secrets. Do not back up plaintext secrets into an unprotected archive.
5. Establish a backup procedure and restore into an isolated target. Verify database integrity where applicable, start the restored instance, and execute a smoke test.
6. Exercise restart recovery and document upgrade and rollback steps using the selected deployment method.
7. Confirm health checks and operator-visible failure signals; test a failed dependency or invalid production configuration without exposing secrets.

### Verification

- Network-level check shows administrative endpoints reachable only through the approved private access path.
- Restore log records source backup identifier, target, integrity result, smoke-test result, and cleanup.
- Startup, restart, upgrade, and rollback procedures are actually exercised; commands and outcomes are recorded.
- No credentials or secret-key values appear in evidence.

### Exit criteria

- Private access boundary is demonstrated, not inferred from intended configuration.
- Backup restore and post-restore smoke test pass.
- Operator can identify service health, locate safe logs, restart, recover, and roll back.
- Any host or deployment uncertainty remains a release blocker rather than an assumption.

## F4 — Release evidence and Founder Go/No-Go

**Purpose:** Produce one coherent release record that matches reality.

### Steps

1. Update the evidence matrix with final results and links to CI runs, tests, run artifacts, PRs, host/network checks, and restore records.
2. Reconcile README, feature matrix, live-mode acceptance, and status docs only where measured evidence requires changes. Preserve existing terminology and do not upgrade statuses on faith.
3. Write an operator runbook covering start/stop, health, access, logs, backups, restore, upgrades, rollback, known limitations, and escalation.
4. List every partial, unverified, or excluded capability that could affect an operator's expectations.
5. Present the release blockers, residual risks, rollback triggers, and evidence index to the Founder for an explicit Go/No-Go decision.

### Exit criteria

- PR-01 through PR-10 pass for the selected scope, or any exception is explicitly decided by the Founder and does not waive the hard blockers.
- PR-11 has a completed evidence index and recorded human decision.
- No deployment, merge, or gate removal happens solely because the plan says it is the next step.

## Dependencies and sequencing

`F0 → F1 → F2 → F3 → F4`

F1 and F2 can overlap after the baseline is understood, but release-blocking security defects must be fixed before private deployment. F3 is blocked on the target-host/access decision. F4 depends on evidence from every prior phase.

## Work-unit policy

Do not create a broad “finish release readiness” coding issue. After F0, create small, self-contained work units only for confirmed gaps. Every work unit must include Goal, Scope, Capabilities needed, mechanically checkable Acceptance criteria, real Verification commands/procedures, Autonomy tier, Non-goals, Dependencies, and the relevant consistency check. Approval-tier work must have a recorded Founder Decision before execution.

## Consistency check

- **Checked against:** Master design spec §§10.3, 11.6, 17, 21, 22, and 24; Live Mode design and plan; Live Mode acceptance; Feature Matrix; agent status record; issue #152 and merged PR #153.
- **Conflicts:** None found in what was read. The plan preserves live-mode opt-in, no silent demo fallback, human-only approval/merge, and truthful capability reporting.
- **Affected:** In `docs/superpowers/specs/2026-12-10-private-release-readiness.md`, keep PR-01–PR-11 acceptance criteria and the release decision rule aligned with F0–F4; in `docs/PRIVATE_RELEASE_EVIDENCE.md`, reconcile each initial status against F0 findings and document the observed PR #153 endpoint/evidence behavior. Do not duplicate the refresh feature or imply an automatic poller.
- **Not checked:** Latest CI run, fresh checkout test run, target host, current network exposure, and real restore exercise. These are tasks in the plan.

## Open questions

1. Which host and private access boundary should F3 target?
2. Which target repository will be used for the controlled OpenHands run, and what are its safe test commands?
3. Are any release exceptions being considered? None are assumed.

## Assumptions

- OpenHands is the only required live coding harness for this first release.
- One private instance and one active worker are sufficient for the first release.
- The actual deployment mechanism and test commands must be discovered from the current repository/host.
- The plan is Proposed; phases do not authorize mutations without the required approvals.
