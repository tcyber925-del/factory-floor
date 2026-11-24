import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

export interface FileHit {
  path: string;
  score: number;
}

const SOURCE_EXTENSIONS = ['.ts', '.tsx', '.js', '.jsx', '.md', '.json', '.sql', '.css'];
const IGNORED_DIRS = new Set(['node_modules', '.git', 'dist', 'coverage', 'test-results']);

/** Lists repository files relative to `root`, skipping build and vendor dirs. */
export function listFiles(root: string, max = 2000): string[] {
  const out: string[] = [];
  const walk = (dir: string) => {
    if (out.length >= max) return;
    let entries: string[];
    try {
      entries = readdirSync(dir);
    } catch {
      return;
    }
    for (const entry of entries) {
      if (out.length >= max) return;
      if (IGNORED_DIRS.has(entry)) continue;
      const full = join(dir, entry);
      let isDir = false;
      try {
        isDir = statSync(full).isDirectory();
      } catch {
        continue;
      }
      if (isDir) walk(full);
      else out.push(full.slice(root.length + 1));
    }
  };
  walk(root);
  return out;
}

function keywords(prompt: string): string[] {
  return prompt
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((word) => word.length >= 4);
}

/**
 * Picks 2–4 files deterministically: keyword matches in the path or file
 * contents, then a stable alphabetical tie-break.
 */
export function selectRelevantFiles(root: string, prompt: string, files: string[]): FileHit[] {
  const terms = keywords(prompt);
  const hits: FileHit[] = [];
  for (const path of files) {
    if (!SOURCE_EXTENSIONS.some((ext) => path.endsWith(ext))) continue;
    let score = 0;
    const lowerPath = path.toLowerCase();
    for (const term of terms) if (lowerPath.includes(term)) score += 3;
    if (path.startsWith('README') || lowerPath.includes('readme')) score += 1;
    try {
      const content = readFileSync(join(root, path), 'utf8').toLowerCase();
      for (const term of terms) if (content.includes(term)) score += 1;
    } catch {
      // Unreadable file (binary or permissions); the path score still counts.
    }
    if (score > 0) hits.push({ path, score });
  }
  hits.sort((a, b) => b.score - a.score || a.path.localeCompare(b.path));
  const selected = hits.slice(0, 4);
  if (selected.length >= 2) return selected;
  // Guarantee at least two paths when the repo has them.
  const fallback = files
    .filter((path) => SOURCE_EXTENSIONS.some((ext) => path.endsWith(ext)))
    .filter((path) => !selected.some((hit) => hit.path === path))
    .sort()
    .slice(0, 2 - selected.length)
    .map((path) => ({ path, score: 0 }));
  return [...selected, ...fallback].slice(0, 4);
}

export function estimateComplexity(prompt: string, fileCount: number): 'low' | 'medium' | 'high' {
  const words = prompt.trim().split(/\s+/).filter(Boolean).length;
  if (words > 60 || fileCount >= 4) return 'high';
  if (words > 25 || fileCount >= 2) return 'medium';
  return 'low';
}

export function runCommand(
  cwd: string,
  command: string,
  timeoutMs = 120_000,
): { ok: boolean; output: string } {
  try {
    const output = execFileSync('bash', ['-lc', command], {
      cwd,
      encoding: 'utf8',
      timeout: timeoutMs,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    return { ok: true, output };
  } catch (error) {
    const err = error as { stdout?: string; stderr?: string; message?: string };
    return { ok: false, output: `${err.stdout ?? ''}${err.stderr ?? ''}${err.message ?? ''}` };
  }
}

export function readFactoryConfig(root: string): {
  testCommand?: string;
  lintCommand?: string;
  buildCommand?: string;
  startCommand?: string;
  appUrl?: string;
  verifySelector?: string;
  appStartTimeoutMs?: number;
} {
  const path = join(root, 'factory.config.json');
  if (!existsSync(path)) return {};
  try {
    return JSON.parse(readFileSync(path, 'utf8')) as {
      testCommand?: string;
      lintCommand?: string;
      buildCommand?: string;
      startCommand?: string;
      appUrl?: string;
      verifySelector?: string;
      appStartTimeoutMs?: number;
    };
  } catch {
    return {};
  }
}
