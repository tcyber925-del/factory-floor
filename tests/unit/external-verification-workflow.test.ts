import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import { describe, expect, it } from 'vitest';

interface WorkflowInput {
  default?: string;
}

interface WorkflowStep {
  name?: string;
  if?: string;
  run?: string;
  uses?: string;
  env?: Record<string, string>;
  'timeout-minutes'?: number;
  with?: Record<string, string | number>;
}

interface WorkflowJob {
  name?: string;
  permissions?: Record<string, string>;
  env?: Record<string, string>;
  'timeout-minutes'?: number;
  steps?: WorkflowStep[];
}

interface Workflow {
  on?: { workflow_dispatch?: { inputs?: Record<string, WorkflowInput> } };
  permissions?: Record<string, string>;
  jobs?: Record<string, WorkflowJob>;
}

const WORKFLOW_PATH = '.github/workflows/external-verification.yml';
const RECORD_PATH = 'docs/INDEPENDENT_VERIFICATION.md';

const raw = readFileSync(WORKFLOW_PATH, 'utf8');
const workflow = parse(raw) as Workflow;
const jobs = Object.values(workflow.jobs ?? {});
const steps = jobs.flatMap((job) => job.steps ?? []);

function runOf(name: string): string {
  return steps.find((step) => step.name === name)?.run ?? '';
}

function stepOf(name: string): WorkflowStep | undefined {
  return steps.find((step) => step.name === name);
}

describe('external verification workflow', () => {
  it('is manual-only and never runs on a push or pull request', () => {
    expect(Object.keys(workflow.on ?? {})).toEqual(['workflow_dispatch']);
  });

  it('pins the target repository, commit, expected ancestor, and test command', () => {
    const inputs = workflow.on?.workflow_dispatch?.inputs ?? {};
    expect(inputs.repo?.default).toBe('tcyber925-del/pm-pilot-todo');
    expect(inputs.sha?.default).toBe('b54457e1df52e0d5e0261aec2c6db3c1079cae9d');
    expect(inputs.expected_ancestor?.default).toBe('f2ddf4cc21d71abe34f3badbf9b97d8b44b1497a');
    expect(inputs.test_command?.default).toBe('python -m pytest -q');
  });

  it('asks for contents: read only', () => {
    expect(workflow.permissions).toEqual({ contents: 'read' });
    for (const job of jobs) {
      expect(job.permissions).toBeUndefined();
    }
    expect(raw).not.toMatch(/contents:\s*write/);
  });

  it('clears stale state first, even when the clone step is skipped', () => {
    const cleanup = stepOf('Clear stale external verification state');
    expect(cleanup?.if).toBe('${{ always() }}');
    expect(steps[0]?.name).toBe('Clear stale external verification state');
    expect(steps[1]?.name).toBe('Set up Python');
    const run = runOf('Clear stale external verification state');
    expect(run).toContain('rm -rf "$SECURE_DIR"');
    for (const path of [
      '$RUNNER_TEMP/external-verification-target',
      '$RUNNER_TEMP/external-verification-venv',
      '$RUNNER_TEMP/external-verification-upload',
    ]) {
      expect(run).toContain(`rm -rf "${path}"`);
    }
    for (const path of [
      '$RUNNER_TEMP/external-verification.redacted',
      '$LOG_PATH',
      '$RUNNER_TEMP/pip-freeze.txt',
      '$RUNNER_TEMP/external-verification-install.log',
    ]) {
      expect(run).toContain(`rm -f "${path}"`);
    }
  });

  it('clones anonymously and checks the pinned SHA against the expected ancestor', () => {
    const clone = runOf('Clone the target and verify the pinned SHA');
    expect(clone).toContain('https://github.com/${TARGET_REPO}.git');
    expect(clone).toContain('GIT_TERMINAL_PROMPT=0');
    expect(clone).toContain('git rev-parse HEAD');
    expect(clone).toContain('git merge-base --is-ancestor "$TARGET_SHA" "$EXPECTED_ANCESTOR"');
    expect(clone).toContain('RECORDED_REPO="tcyber925-del/pm-pilot-todo"');
    expect(clone).toContain('RECORDED_SHA="b54457e1df52e0d5e0261aec2c6db3c1079cae9d"');
    expect(clone).toContain('RECORDED_ANCESTOR="f2ddf4cc21d71abe34f3badbf9b97d8b44b1497a"');
    expect(clone).toContain('RECORDED_TEST_COMMAND="python -m pytest -q"');
    expect(clone).toContain(
      'if [ "$TARGET_REPO" != "$RECORDED_REPO" ] ||\n' +
        '   [ "$TARGET_SHA" != "$RECORDED_SHA" ] ||\n' +
        '   [ "$EXPECTED_ANCESTOR" != "$RECORDED_ANCESTOR" ] ||\n' +
        '   [ "$TEST_COMMAND" != "$RECORDED_TEST_COMMAND" ]; then',
    );
    const validationIndex = clone.indexOf('if [ "$TARGET_REPO" != "$RECORDED_REPO" ]');
    const cloneCommandIndex = clone.indexOf('git clone --quiet');
    expect(validationIndex).toBeGreaterThanOrEqual(0);
    expect(cloneCommandIndex).toBeGreaterThan(validationIndex);
  });

  it('uses the optional read-only target credential only in the clone and redaction steps', () => {
    const withoutComments = raw
      .split('\n')
      .filter((line) => !line.trimStart().startsWith('#'))
      .join('\n');
    const secretRefs = withoutComments.match(/secrets\.([A-Za-z0-9_]+)/g) ?? [];
    expect(secretRefs.length).toBeGreaterThan(0);
    expect(new Set(secretRefs.map((ref) => ref.replace('secrets.', '')))).toEqual(
      new Set(['TARGET_REPO_TOKEN']),
    );
    const credentialSteps = steps
      .filter((step) => step.env?.TARGET_REPO_TOKEN !== undefined)
      .map((step) => step.name);
    expect(credentialSteps).toEqual([
      'Clone the target and verify the pinned SHA',
      'Redact the external verification log',
    ]);
    for (const step of steps) {
      if (credentialSteps.includes(step.name ?? '')) continue;
      expect(step.env?.TARGET_REPO_TOKEN).toBeUndefined();
      expect(JSON.stringify(step)).not.toMatch(/secrets[.[]/);
      expect(step.run ?? '').not.toMatch(/secrets[.[]/);
      expect(JSON.stringify(step.with ?? {})).not.toMatch(/secrets[.[]/);
    }
    const clone = runOf('Clone the target and verify the pinned SHA');
    expect(clone).toContain('SECURE_DIR="$RUNNER_TEMP/external-verification-secure"');
    expect(clone).toContain('chmod 700 "$SECURE_DIR"');
    expect(clone).toContain('rm -f "$RUNNER_TEMP/external-verification.redacted"');
    expect(clone).toContain('rm -f "$LOG_PATH"');
    expect(clone).toContain('(umask 077; : > "$LOG_PATH")');
    expect(clone).toContain('ASKPASS_SCRIPT="$SECURE_DIR/external-verification-askpass.sh"');
    expect(clone).toContain('(umask 077; cat > "$ASKPASS_SCRIPT" <<\'ASKPASS\'');
    expect(clone).toContain('export GIT_ASKPASS="$ASKPASS_SCRIPT"');
    expect(clone).toContain('chmod 700 "$ASKPASS_SCRIPT"');
    expect(clone).toContain('trap cleanup EXIT');
    expect(clone).toContain('rm -f "$ASKPASS_SCRIPT"');
    expect(clone).toContain('GIT_TERMINAL_PROMPT=0');
    expect(clone).not.toMatch(/https:\/\/[^\s"']*TARGET_REPO_TOKEN/);
    expect(clone).not.toMatch(/https:\/\/[^\s"']*x-access-token/);
    expect(clone).toContain('if [ -z "${TARGET_REPO_TOKEN:-}" ]; then');
    expect(clone).toContain('the target repository may be private and TARGET_REPO_TOKEN is not set');
    expect(clone).not.toContain('content.replace');
    expect(clone).not.toContain('RAW_LOG');
    expect(clone).not.toContain('cat "$LOG_PATH"');
    const cloneScriptStart = clone.indexOf('cat > "$CLONE_SCRIPT" <<\'SCRIPT\'');
    const cloneStatusIndex = clone.indexOf('clone_status=$?');
    expect(cloneScriptStart).toBeGreaterThanOrEqual(0);
    expect(cloneStatusIndex).toBeGreaterThan(cloneScriptStart);
    const tokenTestIndex = clone.indexOf('if [ -n "${TARGET_REPO_TOKEN:-}" ]');
    const tokenBranchIndex = clone.indexOf('if [ "$USE_TARGET_TOKEN" = "1" ]; then');
    expect(tokenTestIndex).toBeGreaterThanOrEqual(0);
    expect(tokenTestIndex).toBeLessThan(cloneScriptStart);
    expect(tokenBranchIndex).toBeGreaterThan(cloneScriptStart);
    expect(tokenBranchIndex).toBeLessThan(cloneStatusIndex);
    expect(clone.indexOf('if [ -z "${TARGET_REPO_TOKEN:-}" ]')).toBeGreaterThan(
      cloneStatusIndex,
    );
  });

  it('redacts the log in a separate always step before the summary and artifact', () => {
    const redactStep = stepOf('Redact the external verification log');
    expect(redactStep?.if).toBe('${{ always() }}');
    expect(redactStep?.env).toEqual({ TARGET_REPO_TOKEN: '${{ secrets.TARGET_REPO_TOKEN }}' });
    const redact = runOf('Redact the external verification log');
    expect(redact).toContain('LOG_PATH="$SECURE_DIR/external-verification.log"');
    expect(redact).toContain('MARKER="$RUNNER_TEMP/external-verification.redacted"');
    expect(redact).toContain('if [ -f "$LOG_PATH" ]; then');
    expect(redact).toContain('content.replace(token, "<redacted>")');
    expect(redact).toContain('token = os.environ.get("TARGET_REPO_TOKEN")');
    expect(redact).toContain('log withheld: redaction failed');
    expect(redact).toContain(': > "$MARKER"');
    expect(redact).not.toContain('$TARGET_REPO_TOKEN');
    expect(redact).not.toContain('cat "$LOG_PATH"');
    const names = steps.map((step) => step.name);
    const cloneIndex = names.indexOf('Clone the target and verify the pinned SHA');
    const redactIndex = names.indexOf('Redact the external verification log');
    const installIndex = names.indexOf('Install the target in an isolated venv');
    const testIndex = names.indexOf('Run the target test command without repository tokens');
    const summaryIndex = names.indexOf('Write the step summary');
    const stageIndex = names.indexOf('Stage the upload');
    const uploadIndex = names.indexOf('Upload the log and installed packages');
    expect(redactIndex).toBeGreaterThan(cloneIndex);
    expect(installIndex).toBeGreaterThanOrEqual(0);
    expect(testIndex).toBeGreaterThanOrEqual(0);
    expect(redactIndex).toBeLessThan(installIndex);
    expect(redactIndex).toBeLessThan(testIndex);
    expect(summaryIndex).toBeGreaterThan(redactIndex);
    expect(stageIndex).toBeGreaterThan(redactIndex);
    expect(uploadIndex).toBeGreaterThan(stageIndex);
  });

  it('withholds the log from the summary and artifact when the marker is absent', () => {
    const summary = runOf('Write the step summary');
    expect(summary).toContain('MARKER="$RUNNER_TEMP/external-verification.redacted"');
    expect(summary).toContain('if [ ! -f "$MARKER" ]; then');
    expect(summary).toContain(
      'external-verification.log was withheld because redaction did not complete',
    );
    expect(summary).toContain('LOG_PATH="$SECURE_DIR/external-verification.log"');
    expect(summary).not.toContain('RAW_LOG');
    expect(summary).not.toContain('external-verification-raw');
    const notWrittenIndex = summary.indexOf('external-verification.log was not written');
    const withheldIndex = summary.indexOf('was withheld because redaction did not complete');
    const readIndex = summary.indexOf('tail -c "$SUMMARY_LIMIT"');
    expect(notWrittenIndex).toBeGreaterThanOrEqual(0);
    expect(withheldIndex).toBeGreaterThanOrEqual(0);
    expect(notWrittenIndex).toBeLessThan(withheldIndex);
    expect(withheldIndex).toBeLessThan(readIndex);
    const stage = runOf('Stage the upload');
    expect(stage).toContain('external-verification.redacted');
    expect(stage).toContain(
      'cp "$LOG_PATH" "$STAGE/external-verification.log"',
    );
    expect(stage).toContain('cp "$RUNNER_TEMP/pip-freeze.txt" "$STAGE/pip-freeze.txt"');
    const upload = stepOf('Upload the log and installed packages');
    expect(upload?.with?.path).toBe('${{ runner.temp }}/external-verification-upload/');
    expect(upload?.with?.path).not.toContain('external-verification.log');
    expect(upload?.with?.path).not.toContain('pip-freeze.txt');
  });

  it('keeps the anonymous clone path when the target credential is absent', () => {
    const clone = runOf('Clone the target and verify the pinned SHA');
    expect(clone).toContain('if [ -n "${TARGET_REPO_TOKEN:-}" ]; then USE_TARGET_TOKEN=1; else USE_TARGET_TOKEN=0; fi');
    expect(clone).toContain('if [ "$USE_TARGET_TOKEN" = "1" ]; then');
    expect(clone).toContain('unset GIT_ASKPASS');
    expect(clone).toContain('GIT_TERMINAL_PROMPT=0 git clone --quiet');
    const cloneStepIndex = steps.findIndex(
      (step) => step.name === 'Clone the target and verify the pinned SHA',
    );
    const installStepIndex = steps.findIndex(
      (step) => step.name === 'Install the target in an isolated venv',
    );
    expect(cloneStepIndex).toBeGreaterThanOrEqual(0);
    expect(installStepIndex).toBeGreaterThan(cloneStepIndex);
  });

  it('bounds the clone step and closes the log fence on failure or timeout', () => {
    const clone = runOf('Clone the target and verify the pinned SHA');
    expect(stepOf('Clone the target and verify the pinned SHA')?.['timeout-minutes']).toBe(4);
    expect(clone).toContain('CLONE_SCRIPT="$SECURE_DIR/external-verification-clone.sh"');
    expect(clone).toContain(
      '/usr/bin/timeout -k 10 180 /bin/bash "$CLONE_SCRIPT" >> "$LOG_PATH" 2>&1',
    );
    const timeoutIndex = clone.indexOf('/usr/bin/timeout -k 10 180 /bin/bash "$CLONE_SCRIPT"');
    const fence = "echo '```' >> \"$LOG_PATH\"";
    expect(timeoutIndex).toBeGreaterThanOrEqual(0);
    expect(clone.indexOf('set +e')).toBeGreaterThanOrEqual(0);
    expect(clone.indexOf('set +e')).toBeLessThan(timeoutIndex);
    expect(clone.split(fence).length - 1).toBe(1);
    expect(clone.lastIndexOf(fence)).toBeGreaterThan(timeoutIndex);
    expect(clone).toContain('clone or ancestry check failed with exit status ${clone_status}');
    expect(clone).toContain('exit "$clone_status"');
  });

  it('defines one scrub list and applies it to every step that runs target code', () => {
    const job = jobs.find((candidate) => candidate.name === 'Re-run pinned external commit');
    const scrub = job?.env?.SCRUB_ENV ?? '';
    for (const name of [
      'GITHUB_TOKEN',
      'ACTIONS_RUNTIME_TOKEN',
      'ACTIONS_ID_TOKEN_REQUEST_TOKEN',
      'ACTIONS_ID_TOKEN_REQUEST_URL',
      'GITHUB_ENV',
      'GITHUB_PATH',
      'GITHUB_OUTPUT',
      'GITHUB_STEP_SUMMARY',
      'GITHUB_STATE',
      'TARGET_REPO_TOKEN',
      'GIT_ASKPASS',
    ]) {
      expect(scrub).toContain(`-u ${name}`);
    }
    expect(raw.match(/env -u GITHUB_TOKEN/g)?.length).toBe(1);
    expect(scrub.startsWith('/usr/bin/env -u GITHUB_TOKEN')).toBe(true);
    const install = runOf('Install the target in an isolated venv');
    for (const command of [
      'python3 -m venv "$VENV_PATH"',
      '"$VENV_PATH/bin/python" -m pip install --quiet --upgrade pip',
      '"$VENV_PATH/bin/python" -m pip install -e . pytest',
      '"$VENV_PATH/bin/python" -m pip freeze',
    ]) {
      expect(install).toContain(`$SCRUB_ENV ${command}`);
    }
    expect(runOf('Run the target test command without repository tokens')).toContain(
      '$SCRUB_ENV PATH="$VENV_PATH/bin:$PATH" /bin/sh -c "$TEST_COMMAND"',
    );
  });

  it('runs the target test command without repository tokens', () => {
    const test = runOf('Run the target test command without repository tokens');
    expect(test).toContain(
      '/usr/bin/timeout -k 10 180 $SCRUB_ENV PATH="$VENV_PATH/bin:$PATH" /bin/sh -c "$TEST_COMMAND"',
    );
    expect(test).toContain('/usr/bin/tee -a "$LOG_PATH"');
    expect(test).not.toContain('export PATH="$VENV_PATH/bin:$PATH"');
    expect(stepOf('Run the target test command without repository tokens')?.['timeout-minutes']).toBe(
      4,
    );
    expect(test.indexOf('set +e')).toBeGreaterThanOrEqual(0);
    expect(test.indexOf('set +e')).toBeLessThan(test.indexOf('$SCRUB_ENV'));
    expect(test.indexOf("echo '```' >> \"$LOG_PATH\"")).toBeGreaterThan(
      test.indexOf('$SCRUB_ENV'),
    );
  });

  it('retains install failure detail in the log', () => {
    const install = runOf('Install the target in an isolated venv');
    expect(install).toContain('INSTALL_SCRIPT="$RUNNER_TEMP/external-verification-install.sh"');
    expect(install).toContain('/usr/bin/timeout -k 10 240 /bin/bash "$INSTALL_SCRIPT"');
    expect(stepOf('Install the target in an isolated venv')?.['timeout-minutes']).toBe(5);
    expect(install).toContain('set +e');
    expect(install).toContain('install_status=$?');
    expect(install).toContain('echo "exit status: ${install_status}"');
    expect(install).toContain('exit "$install_status"');
    const timeoutIndex = install.indexOf('/usr/bin/timeout -k 10 240 /bin/bash "$INSTALL_SCRIPT"');
    const fenceIndex = install.indexOf("echo '```'");
    expect(timeoutIndex).toBeGreaterThanOrEqual(0);
    expect(install.indexOf('set +e')).toBeGreaterThanOrEqual(0);
    expect(install.indexOf('set +e')).toBeLessThan(timeoutIndex);
    expect(fenceIndex).toBeGreaterThan(timeoutIndex);
  });

  it('retains the log when a clone or test step fails and keeps the job budget', () => {
    expect(stepOf('Write the step summary')?.if).toBe('${{ !cancelled() }}');
    expect(stepOf('Upload the log and installed packages')?.if).toBe('${{ !cancelled() }}');
    const job = jobs.find((candidate) => candidate.name === 'Re-run pinned external commit');
    expect(job?.['timeout-minutes']).toBe(15);
    const stepTimeouts = [
      stepOf('Clone the target and verify the pinned SHA')?.['timeout-minutes'] ?? 0,
      stepOf('Install the target in an isolated venv')?.['timeout-minutes'] ?? 0,
      stepOf('Run the target test command without repository tokens')?.['timeout-minutes'] ?? 0,
    ];
    expect(stepTimeouts.every((value) => value > 0)).toBe(true);
    expect(stepTimeouts.reduce((sum, value) => sum + value, 0)).toBeLessThan(15);
    const summary = runOf('Write the step summary');
    expect(summary).toContain('SUMMARY_LIMIT=60000');
    expect(summary).toContain('tail -c "$SUMMARY_LIMIT"');
    expect(summary).toContain('decode("utf-8", "ignore")');
    expect(summary).toContain('log truncated to the last ${SUMMARY_LIMIT} bytes');
  });

  it('writes the command, commit, Python version, and output to the log and summary', () => {
    const clone = runOf('Clone the target and verify the pinned SHA');
    expect(clone).toContain('$SECURE_DIR/external-verification.log');
    expect(clone).toContain('>> "$LOG_PATH"');
    expect(clone).toContain('${TARGET_SHA}');
    expect(clone).toContain('${TEST_COMMAND}');
    expect(clone).toContain('python3 --version');
    expect(runOf('Run the target test command without repository tokens')).toContain(
      '>> "$LOG_PATH"',
    );
    expect(runOf('Write the step summary')).toContain('$GITHUB_STEP_SUMMARY');
    const summary = runOf('Write the step summary');
    expect(summary).toContain('<pre>');
    expect(summary).toContain('&lt;');
    expect(summary).toContain('&gt;');
    const amp = summary.indexOf('s/&/');
    const lt = summary.indexOf('s/</');
    const gt = summary.indexOf('s/>/');
    expect(amp).toBeGreaterThanOrEqual(0);
    expect(amp).toBeLessThan(lt);
    expect(lt).toBeLessThan(gt);
    expect(summary).not.toContain('cat "$LOG_PATH" >> "$GITHUB_STEP_SUMMARY"');
  });

  it('retains the log and pip freeze as a 90-day artifact', () => {
    const upload = stepOf('Upload the log and installed packages');
    expect(upload?.uses).toBe('actions/upload-artifact@v7');
    expect(upload?.with?.name).toBe('external-verification-log');
    expect(upload?.with?.['retention-days']).toBe(90);
    expect(upload?.with?.path).toBe('${{ runner.temp }}/external-verification-upload/');
    expect(upload?.with?.path).not.toContain('raw');
    const stage = runOf('Stage the upload');
    expect(stage).toContain('$STAGE/external-verification.log');
    expect(stage).toContain('$STAGE/pip-freeze.txt');
  });

  it('installs into an isolated venv', () => {
    const install = runOf('Install the target in an isolated venv');
    expect(install).toContain('python3 -m venv "$VENV_PATH"');
    expect(install).toContain('"$VENV_PATH/bin/python" -m pip freeze');
  });
});

describe('PR-03 verification record', () => {
  const record = readFileSync(RECORD_PATH, 'utf8');

  it('names the workflow and states whether it ran or is blocked', () => {
    expect(record).toContain(WORKFLOW_PATH);
    expect(record).toMatch(/dispatch/i);
    expect(record).toMatch(/external-verification-log/);
  });

  it('documents the optional read-only target credential and records PR-03 as Verified', () => {
    expect(record).toContain('TARGET_REPO_TOKEN');
    expect(record).toContain(
      '**Status: Verified — PR-03 via the retained GitHub Actions artifact; the log is not tamper-evident.**',
    );
  });
});

const RUN_RECORD_PATH = 'docs/evidence/live-186/external-verification-49259428085.json';
const RUN_EVIDENCE_DIR = 'docs/evidence/live-186/external-verification-49259428085';
const RUN_LOG_NAME = 'external-verification-49259428085.txt';
const MANIFEST_PATH = 'docs/evidence/live-186/review-evidence-manifest.json';
const RELEASE_MATRIX_PATH = 'docs/PRIVATE_RELEASE_EVIDENCE.md';
const STATUS_PATH = 'docs/agents/status.md';
const TOKEN_PREFIXES = [
  'ghp_',
  'gho_',
  'ghu_',
  'ghs_',
  'ghr_',
  'github_pat_',
];
const TOKEN_MARKERS = [
  ...TOKEN_PREFIXES,
  'x-access-token',
  'Authorization',
  'Bearer',
  'TARGET_REPO_TOKEN',
];
const TOKEN_SHAPE = /\b(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{20,})\b/;

interface RunRecordFile {
  bytes: number;
  sha256: string;
}

interface ExternalVerificationRunRecord {
  run_id: number;
  run_attempt: number;
  event: string;
  conclusion: string;
  head_branch: string;
  head_sha: string;
  artifact: { id: number; name: string; size_in_bytes: number };
  target: { repository: string; sha: string; expected_ancestor: string };
  command: string;
  python_version: string;
  result: string;
  files: Record<string, RunRecordFile>;
  token_scan: { markers: string[]; matches: number; result: string };
}

function sha256(path: string): string {
  return createHash('sha256').update(readFileSync(path)).digest('hex');
}

describe('external verification run 49259428085', () => {
  const runRecord = JSON.parse(
    readFileSync(RUN_RECORD_PATH, 'utf8'),
  ) as ExternalVerificationRunRecord;

  it('records a successful workflow_dispatch run with the pinned target', () => {
    expect(runRecord.run_id).toBe(49259428085);
    expect(runRecord.run_attempt).toBe(1);
    expect(runRecord.event).toBe('workflow_dispatch');
    expect(runRecord.conclusion).toBe('success');
    expect(runRecord.head_branch).toBe('main');
    expect(runRecord.head_sha).toBe('d565b8d6ab71fd10726cc79c85eef2a65fae303b');
    expect(runRecord.artifact).toMatchObject({
      id: 16737592460,
      name: 'external-verification-log',
      size_in_bytes: 2337,
    });
    expect(runRecord.target).toEqual({
      repository: 'tcyber925-del/pm-pilot-todo',
      sha: 'b54457e1df52e0d5e0261aec2c6db3c1079cae9d',
      expected_ancestor: 'f2ddf4cc21d71abe34f3badbf9b97d8b44b1497a',
    });
    expect(runRecord.command).toBe('python -m pytest -q');
    expect(runRecord.python_version).toBe('3.12.16');
    expect(runRecord.result).toBe('39 passed in 0.23s');
  });

  it('commits the exact log and pip freeze with the recorded hashes', () => {
    const logPath = `${RUN_EVIDENCE_DIR}/${RUN_LOG_NAME}`;
    const freezePath = `${RUN_EVIDENCE_DIR}/pip-freeze.txt`;
    expect(runRecord.files[RUN_LOG_NAME]).toEqual({
      bytes: 10676,
      sha256: 'd650a28e7aae800404ef4e5bda74ca8212402f5efba316516ceae826f1795bb9',
    });
    expect(runRecord.files['pip-freeze.txt']).toEqual({
      bytes: 195,
      sha256: '171b1cd81a6526b779451a5015bb49d39f153c03d96761bb9e02bb484d811ed5',
    });
    expect(readFileSync(logPath).length).toBe(
      runRecord.files[RUN_LOG_NAME]?.bytes,
    );
    expect(readFileSync(freezePath).length).toBe(
      runRecord.files['pip-freeze.txt']?.bytes,
    );
    expect(sha256(logPath)).toBe(
      runRecord.files[RUN_LOG_NAME]?.sha256,
    );
    expect(sha256(freezePath)).toBe(
      runRecord.files['pip-freeze.txt']?.sha256,
    );
    const log = readFileSync(logPath, 'utf8');
    expect(log).toContain('39 passed in 0.23s');
    expect(log).toContain('b54457e1df52e0d5e0261aec2c6db3c1079cae9d');
  });

  // Scope: the manifest-registered evidence plus the manifest. This does not scan docs or workflow YAML.
  it('scans only the manifest-registered evidence files and the manifest for credential markers and token shapes', () => {
    const manifest = JSON.parse(
      readFileSync(MANIFEST_PATH, 'utf8'),
    ) as { files: Array<{ path: string }> };
    const files = [
      ...manifest.files.map((entry) => `docs/evidence/live-186/${entry.path}`),
      MANIFEST_PATH,
    ];
    const markers = runRecord.token_scan.markers;
    expect(markers).toEqual(TOKEN_MARKERS);
    let matches = 0;
    let shapes = 0;
    const hits: string[] = [];
    for (const file of files) {
      let text = readFileSync(file, 'utf8');
      if (file === RUN_RECORD_PATH) {
        const parsed = JSON.parse(text) as Record<string, unknown>;
        delete parsed.token_scan;
        text = JSON.stringify(parsed);
      }
      const lower = text.toLowerCase();
      if (TOKEN_SHAPE.test(lower)) {
        shapes += 1;
        hits.push(`${file}: token-shape`);
      }
      for (const marker of markers) {
        const count = lower.split(marker.toLowerCase()).length - 1;
        if (count > 0) {
          matches += count;
          hits.push(`${file}: ${marker} x${count}`);
        }
      }
    }
    expect(runRecord.token_scan.matches).toBe(0);
    expect(runRecord.token_scan.result).toBe('clean');
    expect(matches, hits.join('\n')).toBe(0);
    expect(shapes, hits.join('\n')).toBe(0);
  });

  it('records PR-03 as Verified and links run 49259428085', () => {
    const matrix = readFileSync(RELEASE_MATRIX_PATH, 'utf8');
    const rows = matrix
      .split('\n')
      .filter((line) => line.startsWith('| PR-03 Independent verification'));
    expect(rows).toHaveLength(1);
    const cells = (rows[0] ?? '').split('|').map((cell) => cell.trim());
    expect(cells[2]).toBe('**Verified**');
    expect(rows[0]).toContain('not tamper-evident');
    expect(rows[0]).toContain('optional corroboration, not a blocker');
    expect(rows[0]).toContain('49259428085');
    expect(rows[0]).not.toMatch(/\*{0,2}Status:\s*PR-03[^\n]*Partial/i);
    expect(rows[0]).not.toMatch(/PR-03\s+(?:is|remains|stays)\s+Partial/i);

    const pr03Record =
      matrix
        .split(/\n(?=## )/)
        .find((block) => block.startsWith('## PR-03 evidence record')) ?? '';
    expect(pr03Record).not.toBe('');
    const recordStatusRow = pr03Record
      .split('\n')
      .find((line) => line.startsWith('| Status |'));
    expect(recordStatusRow).toBe('| Status | **Verified** |');
    const knownLimitationsRow = pr03Record
      .split('\n')
      .find((line) => line.startsWith('| Known limitations'));
    expect(knownLimitationsRow).toContain('not tamper-evident');
    expect(knownLimitationsRow).toContain(
      'optional corroboration, not a blocker',
    );

    const record = readFileSync(RECORD_PATH, 'utf8');
    const statusLines = record
      .split('\n')
      .filter((line) => line.startsWith('**Status:'));
    expect(statusLines).toHaveLength(1);
    expect(statusLines[0]).toBe(
      '**Status: Verified — PR-03 via the retained GitHub Actions artifact; the log is not tamper-evident.**',
    );
    const statusParagraph = record
      .split(/\n{2,}/)
      .find((block) => block.startsWith('**Status:'));
    expect(statusParagraph).toBeDefined();
    expect(statusParagraph).toContain('optional');
    expect(statusParagraph).toContain('not tamper-evident');
    expect(statusParagraph).not.toMatch(/\*{0,2}Status:\s*PR-03[^\n]*Partial/i);
    expect(statusParagraph).not.toMatch(/PR-03\s+(?:is|remains|stays)\s+Partial/i);
    expect(record).not.toMatch(/\*{0,2}Status:\s*PR-03[^\n]*Partial/i);
    expect(record).not.toMatch(/PR-03\s+(?:is|remains|stays)\s+Partial/i);

    const status = readFileSync(STATUS_PATH, 'utf8');
    expect(
      [...status.matchAll(/^PR-03 is Verified\./gm)],
    ).toHaveLength(1);
    const statusSection = status
      .split(/\n(?=## )/)
      .find((block) => block.startsWith('## PR-03 external verification'));
    expect(statusSection).toBeDefined();
    expect(statusSection).toContain('not tamper-evident');
    expect(statusSection).toContain('optional');
    expect(statusSection).toContain('49259428085');
    expect(statusSection).not.toMatch(/\*{0,2}Status:\s*PR-03[^\n]*Partial/i);
    expect(statusSection).not.toMatch(/PR-03\s+(?:is|remains|stays)\s+Partial/i);
    expect(status).not.toMatch(/\*{0,2}Status:\s*PR-03[^\n]*Partial/i);
  });
});
