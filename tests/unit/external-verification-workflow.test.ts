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
    expect(clone).not.toMatch(/x-access-token|secrets\.|Authorization/i);
  });

  it('bounds the clone step and closes the log fence on failure or timeout', () => {
    const clone = runOf('Clone the target and verify the pinned SHA');
    expect(stepOf('Clone the target and verify the pinned SHA')?.['timeout-minutes']).toBe(4);
    expect(clone).toContain('CLONE_SCRIPT="$RUNNER_TEMP/external-verification-clone.sh"');
    expect(clone).toContain('/usr/bin/timeout -k 10 180 /bin/bash "$CLONE_SCRIPT"');
    expect(clone).toContain('/usr/bin/tee -a "$LOG_PATH"');
    const timeoutIndex = clone.indexOf('/usr/bin/timeout -k 10 180 /bin/bash "$CLONE_SCRIPT"');
    const fence = "echo '```' >> \"$LOG_PATH\"";
    expect(timeoutIndex).toBeGreaterThanOrEqual(0);
    expect(clone.indexOf('set +e')).toBeGreaterThanOrEqual(0);
    expect(clone.indexOf('set +e')).toBeLessThan(timeoutIndex);
    expect(clone.split(fence).length - 1).toBe(2);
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
    expect(clone).toContain('$RUNNER_TEMP/external-verification.log');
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
    expect(upload?.with?.path).toContain('external-verification.log');
    expect(upload?.with?.path).toContain('pip-freeze.txt');
  });

  it('references no repository secret and installs into an isolated venv', () => {
    expect(raw).not.toMatch(/secrets\./);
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
});
