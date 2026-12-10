// Helpers shared by the live test (scripts/live.mjs) and the demo (scripts/demo.mjs).
// Everything goes through the `gh` CLI. No Asana token is needed on this computer:
// Asana is only read or changed by workflows running on GitHub.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const WORK = path.join(ROOT, '.work');
mkdirSync(WORK, { recursive: true });

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function sh(cmd, args, opts = {}) {
  return execFileSync(cmd, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 << 20, ...opts }).trim();
}
export const gh = (...args) => sh('gh', args);

export const REPO = (() => {
  try {
    return gh('repo', 'view', '--json', 'nameWithOwner', '--jq', '.nameWithOwner');
  } catch {
    return 'PfisterTurbo/asana-sync-playground';
  }
})();

export function slugify(title, max = 40) {
  let s = title.toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  if (s.length > max) {
    s = s.slice(0, max);
    const cut = s.lastIndexOf('-');
    if (cut > 10) s = s.slice(0, cut);
  }
  return s || 'task';
}

// ---------- workflow runs ----------
export function listRuns(sinceMs) {
  const runs = JSON.parse(
    gh('run', 'list', '--repo', REPO, '--limit', '60', '--json', 'databaseId,status,conclusion,workflowName,event,createdAt,updatedAt,url'),
  );
  return runs.filter((r) => Date.parse(r.createdAt) >= sinceMs).reverse();
}

/**
 * Wait until every workflow run started since `sinceMs` has finished and nothing new
 * has started for `settleMs` (CI finishing triggers one more sync run a few seconds later).
 */
export async function waitForRuns(sinceMs, { settleMs = 25_000, timeoutMs = 12 * 60_000, onChange } = {}) {
  const start = Date.now();
  let lastSig = '';
  let lastChange = Date.now();
  for (;;) {
    let runs;
    try {
      runs = listRuns(sinceMs);
    } catch {
      await sleep(5000);
      continue;
    }
    const sig = runs.map((r) => `${r.databaseId}:${r.status}`).join(',');
    if (sig !== lastSig) {
      lastSig = sig;
      lastChange = Date.now();
      onChange?.(runs);
    }
    const busy = runs.some((r) => r.status !== 'completed');
    if (!busy && Date.now() - lastChange >= settleMs && (runs.length > 0 || Date.now() - start > 60_000)) return runs;
    if (Date.now() - start > timeoutMs) throw new Error('Timed out waiting for workflow runs to finish');
    await sleep(4000);
  }
}

export function dispatch(workflow, fields = {}) {
  const args = ['workflow', 'run', workflow, '--repo', REPO];
  for (const [k, v] of Object.entries(fields)) if (v !== undefined && v !== '') args.push('-f', `${k}=${v}`);
  const out = gh(...args);
  const m = out.match(/actions\/runs\/(\d+)/);
  if (!m) throw new Error(`Could not find the run id in: ${out}`);
  return m[1];
}

export async function watch(id) {
  // Poll until GitHub marks the run completed (gh run watch can return early).
  for (let i = 0; i < 200; i++) {
    try {
      const r = JSON.parse(gh('run', 'view', String(id), '--repo', REPO, '--json', 'conclusion,status,url'));
      if (r.status === 'completed') return r;
    } catch {
      /* not visible yet */
    }
    await sleep(4000);
  }
  throw new Error(`run ${id} did not finish`);
}

export async function runLog(id) {
  for (let i = 0; i < 6; i++) {
    try {
      const log = gh('run', 'view', String(id), '--repo', REPO, '--log');
      if (log) return log;
    } catch {
      /* logs can take a few seconds to appear */
    }
    await sleep(3000);
  }
  return '';
}

/** The "ACTION | outcome | where | what" lines that every sync run prints. */
export const actionLines = (log) =>
  [...new Set(log.split('\n').map((l) => l.match(/ACTION \| (.*)$/)?.[1]).filter(Boolean))];

/** Actions from every asana-sync / demo-reviewer run in a list of runs. */
export async function actionsFrom(runs) {
  const out = [];
  for (const r of runs) {
    if (!/Asana sync|Demo reviewer/.test(r.workflowName) || r.conclusion === 'cancelled' || r.conclusion === 'skipped') continue;
    for (const a of actionLines(await runLog(r.databaseId))) out.push({ run: r.url, event: r.event, line: a });
  }
  return out;
}

// ---------- verify ----------
export async function verify(expect) {
  const id = dispatch('asana-verify.yml', {
    task: expect.task,
    section: expect.section,
    completed: expect.completed,
    'pr-status': expect.prStatus,
    tests: expect.tests,
    comment: expect.comment,
  });
  const r = await watch(id);
  const log = await runLog(id);
  const checks = [...new Set(log.split('\n').map((l) => l.match(/\s((?:PASS|FAIL)\s{2}.*)$/)?.[1]).filter(Boolean))];
  const taskLine = log.split('\n').map((l) => l.match(/TASK \| (\d+) \| (.*)$/)).find(Boolean);
  return { ok: r.conclusion === 'success', url: r.url, checks, taskId: taskLine?.[1], taskName: taskLine?.[2] };
}

// ---------- git (a separate clone in .work/, so the main folder is never switched) ----------
export function cloneDir() {
  const dir = path.join(WORK, 'clone');
  if (!existsSync(path.join(dir, '.git'))) {
    gh('repo', 'clone', REPO, dir);
    const email = sh('git', ['-C', ROOT, 'config', 'user.email']);
    sh('git', ['-C', dir, 'config', 'user.email', email]);
    sh('git', ['-C', dir, 'config', 'user.name', sh('git', ['-C', ROOT, 'config', 'user.name'])]);
  }
  return dir;
}
export const git = (...args) => sh('git', ['-C', cloneDir(), ...args]);

/** Check out `branch` from GitHub, let `change(dir)` edit files, commit and push. */
export function commitToBranch(branch, message, change) {
  const dir = cloneDir();
  git('fetch', '--prune', 'origin');
  git('checkout', '-q', '-B', branch, `origin/${branch}`);
  change(dir);
  git('add', '-A');
  git('commit', '-q', '--allow-empty', '-m', message);
  git('push', '-q', 'origin', `HEAD:${branch}`);
}

export function createBranchFromMain(branch) {
  const sha = gh('api', `repos/${REPO}/git/ref/heads/main`, '--jq', '.object.sha');
  gh('api', '-X', 'POST', `repos/${REPO}/git/refs`, '-f', `ref=refs/heads/${branch}`, '-f', `sha=${sha}`);
}

export function writeFile(dir, rel, text) {
  mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
  writeFileSync(path.join(dir, rel), text);
}

export function readJson(file, fallback) {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return fallback;
  }
}
export const writeJson = (file, data) => writeFileSync(file, JSON.stringify(data, null, 2) + '\n');
