# F1a evidence bundle (2026-12-11)

Redacted, inspectable record for issue #162 (tracker #157). The narrative record is
`docs/PRIVATE_RELEASE_EVIDENCE.md`, section “F1a live verification record”.

## Compliance finding

The live run's SPEC approval was issued by the agent operator through a seeded HUMAN-type fixture
(`usr_live162`, `is_agent=0`). That is an agent approving a spec on a human's behalf, which
`AGENTS.md` and the private-release spec bar. The run is therefore **non-compliant as end-to-end
human-review evidence**: the approval step is discounted, and the run does not advance PR-02 or
PR-04. It remains valid evidence for the live `openhands` harness, the forge/PR handoff, the
operator re-run, and the PR-07 unavailable-harness failure. A compliant run needs a real human
approval or a workflow that does not perform a human-only action.

## Files

| File | Contents |
|---|---|
| `scan.py` | The secret-scan procedure. Reads secret values from the environment and prints counts only. |
| `scan-output.txt` | The output of `scan.py` against the F1a database and server log. |
| `run-rows.json` | Redacted work-item, run, artifact-metadata, spec-review, pull-request, and audit rows. No artifact content, no agent transcript, no secret values. |

## Reproduction

```bash
OPENHANDS_API_KEY=... GITHUB_TOKEN=... OH_GIT_CREDENTIAL_ACCESS_TOKEN_GITHUB=... \
SESSION_SECRET=... FACTORY_SECRET_KEY=... \
python3 docs/evidence/f1a/scan.py /path/to/factory.db /path/to/server.log
```

The F1a run used a disposable SQLite file and server log under `/tmp/ff-live-162/`. Those raw files
are not preserved and are not committed: the database and log contain the full run history, and the
target repository is private. `run-rows.json` and `scan-output.txt` are the retained redacted
record. The target diff, test output, and agent log are represented by their artifact `id`/`uid`
and SHA-256 in `run-rows.json`; the DIFF SHA-256 is
`3a52e27f752bf3ab6c49ea63cebb5540fff6310147f963aa23fb91d4338e39cc`.

## Scan scope

The scan covers every text column of every SQLite table, the on-disk artifact directory next to the
database, and the server stdout log. It covers the five secret values that were set for the run:
`OPENHANDS_API_KEY`, `GITHUB_TOKEN`, `OH_GIT_CREDENTIAL_ACCESS_TOKEN_GITHUB`, `SESSION_SECRET`, and
`FACTORY_SECRET_KEY`. `FACTORY_API_KEY` and `FACTORY_SESSION` were unset. The repository's
`SECRET_FIELDS` list is the broader configured set; the unset fields had no value to leak. HTTP
response payloads were not separately captured.
