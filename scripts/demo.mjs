#!/usr/bin/env node
// Live demo for the screen recording: steps 1–7 of the scenario on one Asana task.
//
//   npm run demo                    uses the task "Add CSV export"
//   npm run demo -- "Task name"     uses another task (it must be in Backlog)
//
// It shows a big caption for each step, does the GitHub side by itself, waits for
// GitHub Actions, and lists what the tool changed in Asana. It pauses once, in
// step 1, so you can drag the card to "Ready for dev" yourself.
// Everything it does is written to demo/timeline.json, which `npm run video` uses
// to speed up the waits and add the caption bars.
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import {
  REPO, ROOT, commitToBranch, dispatch, gh, runLog, actionLines, sleep, slugify, waitForRuns, writeFile, writeJson,
} from './lib.mjs';

const TASK = process.argv[2] || 'Add CSV export';
const TOTAL = 7;
const DEMO_DIR = path.join(ROOT, 'demo');
mkdirSync(DEMO_DIR, { recursive: true });
const TL_FILE = path.join(DEMO_DIR, 'timeline.json');

// ---------- timeline ----------
const timeline = { task: TASK, repo: REPO, startedAt: null, endedAt: null, events: [] };
const saveTl = () => writeJson(TL_FILE, timeline);
const event = (type, extra = {}) => {
  timeline.events.push({ type, t: Date.now(), ...extra });
  saveTl();
};
/** A stretch that the video keeps at normal speed. */
async function hold(seconds, why) {
  const start = Date.now();
  await sleep(seconds * 1000);
  timeline.events.push({ type: 'focus', start, end: Date.now(), why });
  saveTl();
}

// ---------- terminal ----------
const ESC = '\x1b[';
const c = {
  bold: (s) => `${ESC}1m${s}${ESC}0m`,
  dim: (s) => `${ESC}2m${s}${ESC}0m`,
  coral: (s) => `${ESC}38;2;240;106;106m${s}${ESC}0m`,
  green: (s) => `${ESC}32m${s}${ESC}0m`,
  red: (s) => `${ESC}31m${s}${ESC}0m`,
  yellow: (s) => `${ESC}33m${s}${ESC}0m`,
  cyan: (s) => `${ESC}36m${s}${ESC}0m`,
};
const out = (s = '') => process.stdout.write(s + '\n');
const clock = () => new Date().toLocaleTimeString('en-US', { hour12: false });
const width = () => Math.min(process.stdout.columns || 80, 90);

function header(step, title, plain) {
  process.stdout.write(`${ESC}2J${ESC}H`);
  const line = '━'.repeat(width() - 2);
  out(c.coral(' ' + line));
  out(` ${c.bold('ASANA ↔ GITHUB SYNC')}  ${c.dim('· live demo')}${step ? c.dim(`   ·   step ${step} of ${TOTAL}`) : ''}`);
  out(c.coral(' ' + line));
  out();
  out(' ' + c.bold(c.yellow(title)));
  if (plain) out(' ' + plain);
  out();
}
const did = (s) => out(`  ${c.green('✓')} ${s}`);
const info = (s) => out(`  ${c.dim('·')} ${s}`);

async function ask(question, gate = 'enter') {
  if (process.env.DEMO_NO_PAUSE) return ''; // rehearsal: the card is already in Ready for dev
  const go = process.env.DEMO_GO_FILE; // unattended run: someone else creates this file to continue
  if (go) {
    writeFileSync(`${go}.waiting`, gate);
    while (!existsSync(go)) await sleep(300);
    rmSync(go, { force: true });
    rmSync(`${go}.waiting`, { force: true });
    return '';
  }
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  return new Promise((resolve) => rl.question(question, (a) => { rl.close(); resolve(a); }));
}

// ---------- waiting for GitHub ----------
const SPIN = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏'];
const short = (name) => ({ 'Asana sync': 'sync', 'Demo reviewer': 'reviewer', 'Asana verify': 'verify' }[name] ?? name);
const icon = (r) => (r.status !== 'completed' ? c.yellow('…') : r.conclusion === 'success' ? c.green('✓') : r.conclusion === 'failure' ? c.red('✗') : c.dim('–'));

/** Wait for every run started since `since`, with a live status line, then list what changed in Asana. */
async function waitAndReport(since, label) {
  out(`  ${c.cyan('GitHub Actions')} ${c.dim('(the tool runs here)')}`);
  let runs = [];
  let i = 0;
  const draw = () => {
    const list = runs.map((r) => `${short(r.workflowName)} ${icon(r)}`).join('  ') || c.dim('starting…');
    process.stdout.write(`\r${ESC}2K  ${c.yellow(SPIN[i++ % SPIN.length])} ${c.dim(clock())}  ${label}   ${list}`);
  };
  const timer = setInterval(draw, 120);
  const waitStart = Date.now();
  try {
    runs = await waitForRuns(since, { settleMs: 15_000, onChange: (rs) => { runs = rs; } });
  } finally {
    clearInterval(timer);
  }
  draw();
  process.stdout.write(`\r${ESC}2K`);
  const failed = runs.filter((r) => r.conclusion === 'failure').map((r) => short(r.workflowName));
  info(`${runs.length} run(s) finished${failed.length ? ` (${failed.join(', ')} failed${failed.includes('CI') ? ' on purpose' : ''})` : ''}`);
  out();

  // What the tool changed in Asana, and when (the moment each run finished).
  const changes = [];
  for (const r of runs) {
    if (!/Asana sync|Demo reviewer/.test(r.workflowName) || r.conclusion !== 'success') continue;
    const lines = actionLines(await runLog(r.databaseId)).filter((l) => /^done \|/.test(l));
    if (!lines.length) continue;
    const t = Date.parse(r.updatedAt);
    timeline.events.push({ type: 'change', t, run: r.url, actions: lines });
    changes.push(...lines);
  }
  timeline.events.push({ type: 'wait', start: waitStart, end: Date.now(), label });
  saveTl();

  out(`  ${c.coral('In Asana, the tool:')}`);
  const seen = new Set();
  for (const l of changes) {
    const [, where, what] = l.split(' | ');
    const text = what.replace(/https:\/\/github\.com\/\S+\/(pull|issues)\/(\d+)/g, (_m, k, n) => `${k === 'pull' ? 'PR' : 'issue'} #${n}`);
    const key = `${where}|${text}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out(`  ${c.green('→')} ${where.startsWith('Asana') ? '' : c.dim(where + ': ')}${text}`);
  }
  if (!changes.length) out(`  ${c.dim('(nothing new)')}`);
  out();
  return { runs, changes };
}

// ---------- steps ----------
const STEPS = [
  null,
  { caption: 'Move the card to “Ready for dev” → the tool creates a GitHub issue and a branch' },
  { caption: 'A developer opens a draft pull request → In progress · PR status Draft · tests run' },
  { caption: 'The PR is marked ready for review → the card moves to In review' },
  { caption: 'A reviewer asks for changes → the card moves to Changes requested' },
  { caption: 'A commit breaks the tests → Tests: Failing. The fix → Tests: Passing' },
  { caption: 'The reviewer approves → PR status Approved + an “Approved by” comment' },
  { caption: 'The PR is merged → the card moves to Done and is marked complete' },
];

const st = { taskId: null, branch: null, issue: null, pr: null };

function startStep(n, title, plain, caption = STEPS[n].caption) {
  header(n, title, plain);
  event('caption', { step: n, total: TOTAL, text: caption });
}

async function step1() {
  startStep(1, 'Step 1 · A task is ready for a developer', `Card: “${TASK}”`);
  out(`  ${c.bold(c.coral('👉 Tyler:'))} drag ${c.bold(`“${TASK}”`)} from ${c.bold('Backlog')} to ${c.bold('Ready for dev')} in Asana,`);
  out(`     then press ${c.bold('Enter')} here.`);
  out();
  const pauseStart = Date.now();
  await ask('  ', 'move the card');
  timeline.events.push({ type: 'pause', start: pauseStart, end: Date.now(), why: 'Tyler drags the card' });
  saveTl();
  process.stdout.write(`${ESC}1A${ESC}2K`);
  did('Card moved to Ready for dev');
  info('The sync runs every 15 minutes. For the demo we start it right now:');
  const since = Date.now() - 5000;
  dispatch('asana-sync.yml');
  did('Started the Asana sync workflow');
  out();
  await waitAndReport(since, 'Asana sync: new “Ready for dev” tasks');

  const issues = JSON.parse(gh('issue', 'list', '--repo', REPO, '--state', 'open', '--label', 'from-asana', '--json', 'number,title,body'));
  const issue = issues.find((i) => i.title === TASK);
  if (!issue) throw new Error(`No GitHub issue for "${TASK}" was created. Is the card in "Ready for dev"?`);
  st.issue = issue.number;
  st.branch = issue.body.match(/Branch: `([^`]+)`/)?.[1] ?? '';
  st.taskId = st.branch.match(/^asana-(\d+)-/)?.[1];
  if (!st.taskId) throw new Error(`Issue #${issue.number} doesn't name its branch.`);
  gh('api', `repos/${REPO}/git/ref/heads/${st.branch}`); // throws if the branch is missing
  out(`  ${c.cyan('On GitHub now:')} issue ${c.bold('#' + st.issue)} and branch ${c.bold(st.branch)}`);
  await hold(4, 'step 1 result');
}

async function step2() {
  startStep(2, 'Step 2 · A developer starts work', 'Pushes a commit and opens a draft pull request.');
  const since = Date.now() - 5000;
  commitToBranch(st.branch, `Start: ${TASK}`, (dir) =>
    writeFile(dir, `demo/work-${slugify(TASK)}.md`, `Work for "${TASK}" (${new Date().toISOString()})\n`));
  did(`Pushed a commit to ${st.branch}`);
  const url = gh('pr', 'create', '--repo', REPO, '--draft', '--head', st.branch, '--base', 'main', '--title', TASK,
    '--body', `Closes #${st.issue}`);
  st.pr = Number(url.match(/pull\/(\d+)/)[1]);
  did(`Opened draft PR ${c.bold('#' + st.pr)}  ${c.dim('(the branch name links it to the Asana task)')}`);
  out();
  await waitAndReport(since, 'sync + CI tests');
  await hold(3, 'step 2 result');
}

async function step3() {
  startStep(3, 'Step 3 · Ready for review', `The developer marks PR #${st.pr} ready for review.`);
  const since = Date.now() - 5000;
  gh('pr', 'ready', String(st.pr), '--repo', REPO);
  did(`PR #${st.pr} marked ready for review`);
  out();
  await waitAndReport(since, 'sync');
  await hold(3, 'step 3 result');
}

async function review(n, decision, title, plain) {
  startStep(n, title, plain);
  const since = Date.now() - 5000;
  dispatch('demo-reviewer.yml', { 'pr-number': st.pr, decision });
  did(`A reviewer ${decision === 'approve' ? 'approves' : 'requests changes on'} PR #${st.pr}  ${c.dim('(github-actions[bot] plays the reviewer)')}`);
  out();
  await waitAndReport(since, 'review + sync');
  await hold(3, `step ${n} result`);
}

async function step5() {
  startStep(5, 'Step 5 · Tests break, then get fixed', 'First a commit that makes CI fail…',
    'A commit breaks the tests → Tests: Failing');
  let since = Date.now() - 5000;
  commitToBranch(st.branch, 'Add demo/fail (tests should fail)', (dir) => writeFile(dir, 'demo/fail', 'make CI fail\n'));
  did('Pushed a commit that makes the tests fail');
  out();
  await waitAndReport(since, 'sync + CI tests');
  await hold(2.5, 'step 5a result');

  event('caption', { step: 5, total: TOTAL, text: 'The developer pushes a fix → Tests: Passing again' });
  out(`  ${c.bold(c.yellow('…then the fix:'))}`);
  since = Date.now() - 5000;
  commitToBranch(st.branch, 'Fix the tests', (dir) => rmSync(path.join(dir, 'demo/fail'), { force: true }));
  did('Pushed the fix');
  out();
  await waitAndReport(since, 'sync + CI tests');
  await hold(3, 'step 5b result');
}

async function step7() {
  startStep(7, 'Step 7 · Merged', `PR #${st.pr} is merged (and closes issue #${st.issue}).`);
  const since = Date.now() - 5000;
  gh('pr', 'merge', String(st.pr), '--repo', REPO, '--squash', '--delete-branch');
  did(`PR #${st.pr} merged`);
  out();
  await waitAndReport(since, 'sync');
  await hold(3, 'step 7 result');
}

// ---------- main ----------
const cfg = readFileSync(path.join(ROOT, '.github/asana-sync.yml'), 'utf8');
if (/^dryRun:\s*true/m.test(cfg)) {
  console.error('The config has dryRun: true, so nothing would change in Asana. Set it to false first.');
  process.exit(1);
}

header(0, 'Before we start', `Task for the demo: “${TASK}” (it should be in Backlog).`);
out(`  1. Put the Asana board and this window where you want them.`);
out(`  2. Start the screen recording: ${c.bold('Cmd+Shift+5')} → choose the screen → ${c.bold('Record')}.`);
out();
await ask(`  Press ${c.bold('Enter')} once the recording is running… `);

timeline.startedAt = new Date().toISOString();
event('start');
header(0, 'Asana ↔ GitHub sync', 'Left: the Asana board. Here: what happens on GitHub, live.');
event('caption', { step: 0, total: TOTAL, text: 'Our GitHub Action keeps this Asana board in sync with GitHub, both ways' });
info('No Asana integration or bot account: the tool uses the Asana REST API itself.');
info(`Repo: github.com/${REPO}`);
await hold(5, 'intro');

try {
  await step1();
  await step2();
  await step3();
  if (process.env.DEMO_GO_FILE) await ask('', 'scroll the board right'); // unattended run: time to scroll to the later columns
  await review(4, 'request_changes', 'Step 4 · Changes requested', `A reviewer asks for changes on PR #${st.pr}.`);
  await step5();
  await review(6, 'approve', 'Step 6 · Approved', `The reviewer approves PR #${st.pr}.`);
  await step7();

  header(0, 'That’s it', `“${TASK}” went from Backlog to Done. After step 1, nobody touched Asana.`);
  event('caption', { step: 0, total: TOTAL, text: 'Backlog → Done, kept up to date by the tool. Nobody touched Asana after step 1' });
  await hold(5, 'outro');
  event('end');
  timeline.endedAt = new Date().toISOString();
  saveTl();
  out(`  ${c.bold('Stop the recording now')} (the ⏹ button in the menu bar).`);
  out(`  Then: ${c.bold('npm run video -- "<path to the recording>"')}`);
} catch (err) {
  event('error', { message: String(err?.message ?? err) });
  out();
  out(c.red(`  The demo stopped: ${err?.message ?? err}`));
  process.exitCode = 1;
}
