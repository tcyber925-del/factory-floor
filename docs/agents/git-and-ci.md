# Git workflow, CI, and review

## Branch from `main`

All new work branches from `main`.

The remote still carries `feat/phase-4-intake`, `feat/phase-4-intake-core`, and
`feat/phase-4-intake-surface`. They are historical only — `main` already contains all of Phase 4:

- `feat/phase-4-intake-core` **is** an ancestor of `main`.
- `feat/phase-4-intake` and `feat/phase-4-intake-surface` are **not** ancestors (their commits
  were squash- and merge-committed).

A branch cut from either of the latter diverges from `main` for no benefit. Do not branch from
them, and do not treat their existence as evidence that Phase 4 is unmerged.

## CI

`.github/workflows/ci.yml` runs on every push to `main` and every PR:

- `checks` — typecheck, lint, `npm test`, build
- `python-sdk` — installs Node and Python, then runs `python3 -m pytest sdk/python/tests -q`
  (the pytest fixture starts the API itself)
- `fleet-skill` — sets up Python 3.12 and runs
  `python3 -m pytest .agents/skills/parallel-issue-fleet/tests -q`; the suite monkeypatches the
  HTTP layer, so this job needs no Node install and makes no network calls
- `a11y` — installs Chromium, runs the five-page axe gate (`npm run test:a11y`), uploads the report
- `responsive` — installs Chromium, runs the 390/834/1440 px gate (`npm run test:responsive`),
  uploads the report
- `e2e` — installs Chromium, runs Playwright, uploads the report

CI does not pin a test count, so it cannot go stale.

`.github/workflows/external-verification.yml` is manual-only (`workflow_dispatch`). It clones a
pinned external commit, requires it to be an ancestor of the expected head, runs its tests in an
isolated venv with repository tokens, the optional target token, and runner file-command variables
removed (defense-in-depth, not a sandbox), and uploads `external-verification.log` plus `pip freeze`
as a 90-day artifact. The clone is anonymous unless the optional `TARGET_REPO_TOKEN` repository
secret is set; use a read-only fine-grained token scoped to the target repository only
(`Contents: read`). The workflow passes it to the clone step and to the separate redaction step, and
to no step that runs target code. The clone uses a short-lived
`GIT_ASKPASS` helper. The token never appears in the clone URL or an unredacted log line, though the
helper path can. The helper is removed after the clone.
A first `always()` step clears the secure directory, target checkout, venv, upload stage, marker,
log, pip-freeze, and install log before setup. A separate `always()` redaction step replaces the
literal token with `<redacted>` and writes a marker
only when the log exists; on error it overwrites the log with `log withheld: redaction failed`. The
clone log and askpass helper live under a `0700` directory, and the log is created owner-only
(`umask 077`) because it can hold the token until redaction. A hard SIGKILL on a persistent runner
can leave them behind, so the workflow assumes an ephemeral runner. The target still shares the
runner's user. The summary and artifact fail
closed when the marker is absent: the summary says the log was withheld, and the upload stage copies
only `pip-freeze.txt`. Without the secret the anonymous path still runs, and a failed clone appends
guidance to the log. Run 49259428085 is the passing retained run; its GitHub Actions artifact
satisfies the first branch of the matrix rule, so PR-03 is Verified via that artifact (not
tamper-evident; the target shares the runner's trust). A named-human or third-party check is optional
corroboration, not a blocker. See
[docs/INDEPENDENT_VERIFICATION.md](../INDEPENDENT_VERIFICATION.md).

`.github/workflows/opencode-review.yaml` posts advisory AI findings on PRs. It is advisory only —
CI is the gate — and it can time out (90 min) or fail on infrastructure without blocking a merge.

Re-run a review on demand by commenting `/opencode` on the PR. This also works on a merged PR
while its branch still exists, which is the only way to review a push whose original run was
cancelled. A `guard` job checks the commenter has write access and that the PR is not from a fork.

Residual risk: the review token holds `pull-requests: write`, so "agents never approve" depends on
**"Allow GitHub Actions to create and approve pull requests"** staying **off** in
Settings → Actions → General.

## Reading a red CI check

A red check is not automatically your bug, and a green local run is not a green CI check. Check
which of these it is before changing code:

- **0 steps executed, empty runner, no logs** — runner/allocation failure, not a test failure.
- **A failure starting at a timestamp that also hits unrelated branches** — systemic.
- `main` push runs can succeed while every `pull_request` run fails, so "main is green" does not
  clear a PR.

State plainly what you measured locally and what CI actually reported. Do not merge on a red
check you have not explained.

## Merging

- Merges and spec approvals are human gates enforced server-side; agents can never merge or
  approve (see `domain-invariants.md`).
- Never `git push --force`. Revert with `git revert <sha> && git push`.
- Stacked PRs are fragile: squash-merging a base rewrites history, so a stacked PR cannot be
  retargeted — its commits must be replayed onto the new `main` and the result verified by
  comparing `git rev-parse HEAD^{tree}`. A red `main` after a stacked merge points at the *base*
  PR, not the tip.

## Not tracked

`node_modules/`, `dist/`, `data/`, `.env`, `.DS_Store`, `playwright-report/`, `test-results/`,
`*.log`, `.openhands/`, `.fleet/`, `.tmp/`. These are all in `.gitignore`; do not commit them or
work around the ignore rules to include them.

`docs/evidence/**/*.txt` is the sanctioned evidence location and filename for retained logs.
`.gitattributes` marks `docs/evidence/**` as `-text` so a checkout cannot rewrite the byte-exact
evidence. Do not change `.gitignore` or add negations for evidence.

## Recovery

- `git reflog` / `git fsck --unreachable` for lost local work.
- Dependency trouble: confirm Node >= 24 and a build toolchain, then
  `rm -rf node_modules && npm ci`.
- Divergence: `git fetch origin`, inspect `git log --graph --all`, resolve locally.
