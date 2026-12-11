# F1a evidence bundle (2026-12-11)

Redacted, inspectable record for issue #162 (tracker #157). The narrative record is
`docs/PRIVATE_RELEASE_EVIDENCE.md`, section “F1a live verification record”.

## Compliance finding

The live run's SPEC approval was issued by the agent operator through a seeded HUMAN-type fixture
(`usr_live162`, `is_agent=0`). That is an agent approving a spec on a human's behalf, which
`AGENTS.md` and the private-release spec forbid. The bypass is in
`assertCanApproveSpec`/`canApproveSpec` (`src/core/rbac.ts`), which reject agent identities and
require a `FACTORY_USER` role, but a seeded `is_agent=0` fixture with that role satisfies the
spec-approval gate; the bundle's `factory_members`/`team_memberships` rows show `usr_live162` as
`ADMIN`, which satisfies the `FACTORY_USER` requirement, and the check does not distinguish
synthetic/seed users from real humans (`assertHumanActor`, which guards gate questions and
cancellation, has the same flaw); the whole `SPEC approved → IMPLEMENT → REVIEW` lifecycle was
enabled by it. **F1a is blocked by [#164](https://github.com/tcyber925-del/factory-floor/issues/164), which
tracks the code/test fix; this docs-only PR does not fix it.** The run is retained only as an
attempt, not as F1 pass evidence: the approval step is discounted, and the run does not advance
PR-02 or PR-04. The live `openhands` harness, the forge/PR handoff, the operator re-run, and the
PR-07 failure are useful observations, but they do not make F1 pass. A compliant run needs a real
human approval (or a workflow that does not perform a human-only action) after #164.

## Files

| File | Contents |
|---|---|
| `scan.py` | The secret-scan procedure. Reads secret values from the environment and prints counts and file hashes only. Exits nonzero on a hit, a missing database/log/extra file, a DB with no rows, no scanned tables, or missing `audit_log`/`run_events`/`artifacts`, a mismatched `EXPECT_DB_SHA256`/`EXPECT_WAL_SHA256`/`EXPECT_SHM_SHA256`, an absent file-backed artifact, a walked-file count below the DB's file-backed count or a DB path missing from the walk, a `SECRET_FIELDS` field-name or env-var mapping drift, an absent/unparseable config, a skipped short secret, or no configured secret. Requires at least one extra file (the reproduction passes the two changed target files; the output records both hashes). |
| `scan-output.txt` | The output of `scan.py` against the F1a database, server log, and the two changed target files at the PR head. |
| `run-rows.json` | Redacted `users` (`is_agent`), `factories`, `factory_members`/`team_memberships` (roles), the `secrets` count, work-item, run, artifact-metadata (with `run_id`/`work_item_id`), spec-review, pull-request, audit (with `actor_user_id`), and run-event rows. No artifact content, no agent transcript, no password hashes, no user emails, no secret values. |

## Reproduction

```bash
# Export the five secrets from your environment or a file; do not paste them
# into the command line.
set -a; . /path/to/f1a.env; set +a
python3 docs/evidence/f1a/scan.py /path/to/factory.db /path/to/server.log \
  /path/to/cli.py /path/to/test_cli.py
```

The F1a run used a disposable SQLite file and server log under `/tmp/ff-live-162/`. Those raw files
are not preserved and are not committed: the database and log contain the full run history, and the
target repository is private. `run-rows.json` and `scan-output.txt` are the retained redacted
record. Set `EXPECT_DB_SHA256`/`EXPECT_WAL_SHA256`/`EXPECT_SHM_SHA256` to the recorded DB/WAL/SHM
hashes to pin the corpus; without them the output prints `db_sha256_unpinned`. The target diff, test
output, and agent log are represented by their artifact `id`/`uid` and SHA-256 in `run-rows.json`; the
DIFF SHA-256 is
`3a52e27f752bf3ab6c49ea63cebb5540fff6310147f963aa23fb91d4338e39cc`.

## Scan scope

The scan covers every text column of every SQLite table (including inline artifacts), the on-disk
artifact directory next to the database when it exists (it is absent for F1a; all 13 artifacts are
inline, max 20,318 bytes), the server log (stdout and stderr), and the two changed target files at the PR head (`src/pm_pilot_todo/cli.py`, `tests/test_cli.py`; the scan records flattened basenames `src_pm_pilot_todo_cli.py`, `tests_test_cli.py`).
It reads live SQLite rows through SQLite (including committed WAL frames), not raw database pages or
freelist content, so deleted or rolled-back secret text is not covered. The script opens the
database read-only and hashes the main database plus the WAL and SHM sidecars. It covers the five
secret values that were set for the run:
`OPENHANDS_API_KEY`, `GITHUB_TOKEN`, `OH_GIT_CREDENTIAL_ACCESS_TOKEN_GITHUB`, `SESSION_SECRET`, and
`FACTORY_SECRET_KEY`. The scan reads the values from the environment at scan time; a credential
rotated or unset before a rerun would not be scanned. `FACTORY_API_KEY` and `FACTORY_SESSION` were
unset. The repository's
`SECRET_FIELDS` list is the broader configured set; the unset fields had no value to leak. The
script verifies its `SECRET_FIELDS` field names and env-var mapping against `src/shared/config.ts`
(`secret_fields_config=verified`); an absent or unparseable config fails the scan. The
`EXTRA_SECRETS` (`OH_GIT_CREDENTIAL_ACCESS_TOKEN_GITHUB`, `FACTORY_API_KEY`, `FACTORY_SESSION`) are
outside `SECRET_FIELDS`, are listed manually, and are not drift-checked. The `secrets`
table had 0 rows, so no per-agent or per-factory secret was configured; the scan covers environment
credentials only. The script cross-checks the walked artifact files against the DB's file-backed
`path` values and fails on a missing or unwalked path.
HTTP response payloads were not separately captured. The retained output records the database, log,
and target-file paths with SHA-256 and the unset secret names.

## Bundle query

`run-rows.json` is produced from the disposable database with these selections. Artifact `content`,
the agent transcript, and secret values are omitted.

- `users` where `id` is `usr_live162` (`id`, `name`, `is_agent`, `created_at`; email and password
  hash omitted).
- `factories` where `id` is the `factory_id` of one of those work items.
- `factory_members` and `team_memberships` where `user_id` is `usr_live162` (role only).
- `secrets` count only (`select count(*) from secrets`; no rows are exported).
- `work_items` where `uid` is one of the two F1a work-item uids.
- `runs` where `work_item_id` is one of those work items.
- `artifacts` where `run_id` is one of those runs; `content` is replaced by `length(content)` as
  `size`, and `path` is kept (all null, so every artifact is inline).
- `spec_reviews` where `work_item_id` is one of those work items.
- `pull_requests` where `id` is the `pull_request_id` of one of those runs.
- `audit_log` where `subject_id` is one of the work-item, run, spec-review, pull-request, or
  artifact ids.
- `run_events` where `run_id` is one of those runs.

The `audit_rows` set includes `work_item.created`/`transitioned`, `spec_review.created`/`resolved`,
`run.created`/`claimed`/`started`/`finished`, `artifact.created`, `pull_request.opened`, and
`pull_request.forge_opened`. The negative work item's auto-skip `spec_review.created`/`resolved`
rows carry `actor_user_id: usr_live162` because `createSpecReview` uses the requester as the audit
actor (G-14); its `spec_reviews.resolved_by` is `null`.
