#!/usr/bin/env node
// Live test runner for the 9-step scenario. One step per call, so a person (or
// Claude in Chrome) can do the Asana-side action for step 1 between calls.
//
//   node scripts/live.mjs start <label> <dry|real> "<task name>"
//   node scripts/live.mjs step <1-9>
//   node scripts/live.mjs sync <label> "<why>"      one manual sync, recorded (e.g. catch-up after a config change)
//   node scripts/live.mjs board <label> <step> "<what the Asana board showed>"
//   node scripts/live.mjs report                    rewrite the live-test part of TESTING.md
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import {
  REPO, ROOT, WORK, actionsFrom, commitToBranch, createBranchFromMain, dispatch, gh, readJson, slugify, verify,
  waitForRuns, writeFile, writeJson,
} from './lib.mjs';

const STATE = path.join(WORK, 'live-state.json');
const RESULTS = path.join(WORK, 'live-results.json');
const state = readJson(STATE, {});
const results = readJson(RESULTS, []);
const save = () => {
  writeJson(STATE, state);
  writeJson(RESULTS, results);
};
const log = (...a) => console.log(new Date().toLocaleTimeString(), '·', ...a);

const STEP_NAMES = {
  1: 'Task → Ready for dev, manual sync → GitHub issue + branch, task comment with both links',
  2: 'Commit + draft PR → In progress, PR status Draft, Tests Running → Passing',
  3: 'PR marked ready for review → In review',
  4: 'demo-reviewer request_changes → Changes requested',
  '5a': 'Commit adding demo/fail → Tests Failing',
  '5b': 'Commit removing demo/fail → Tests Passing',
  6: 'demo-reviewer approve → PR status Approved + "Approved by" comment',
  7: 'Merge → Done, task complete, PR status Merged, comment with PR link',
  '8a': 'New issue labeled asana → task in Backlog',
  '8b': 'Close that issue → task complete',
  9: 'Manual sync again → nothing changes',
};

async function settle(since, why) {
  log(`waiting for workflow runs (${why})…`);
  const runs = await waitForRuns(since, {
    onChange: (rs) => log('  runs:', rs.map((r) => `${r.workflowName}[${r.event}]=${r.status === 'completed' ? r.conclusion : r.status}`).join(', ')),
  });
  const actions = await actionsFrom(runs);
  return { runs, actions };
}

/** Record one step: verify result + action expectations + any failed runs. */
async function record(id, { runs, actions }, expectVerify, expectActions = [], forbidChanges = false, allowFailed = []) {
  const dry = state.mode === 'dry';
  const problems = [];
  let v = null;
  if (expectVerify) {
    v = await verify(expectVerify);
    if (!v.ok) problems.push('asana-verify failed');
  }
  for (const re of expectActions) {
    if (!actions.some((a) => re.test(a.line))) problems.push(`no action matching ${re}`);
  }
  const changes = actions.filter((a) => /^(done|dry-run) \|/.test(a.line));
  if (forbidChanges && changes.length) problems.push(`${changes.length} change(s) made`);
  if (actions.some((a) => a.line.startsWith('error'))) problems.push('a sync action failed');
  const failed = runs.filter((r) => r.conclusion === 'failure' && !allowFailed.includes(r.workflowName));
  if (failed.length) problems.push(`failed runs: ${failed.map((r) => r.workflowName).join(', ')}`);

  const entry = {
    label: state.label, mode: state.mode, task: state.task, step: String(id), name: STEP_NAMES[id] ?? String(id),
    ok: problems.length === 0, problems, verify: v, at: new Date().toISOString(),
    runs: runs.map((r) => ({ workflow: r.workflowName, event: r.event, conclusion: r.conclusion, url: r.url })),
    actions: actions.map((a) => a.line), board: '',
  };
  results.push(entry);
  save();
  log(`STEP ${id} [${state.label}${dry ? ', dry run' : ''}]: ${entry.ok ? 'PASS' : 'FAIL — ' + problems.join('; ')}`);
  if (v) log('  verify:', v.url, '\n   ', v.checks.join('\n    '));
  for (const a of entry.actions) log('  action:', a);
  return entry;
}

const taskExpect = (more) => ({ task: state.taskId ?? state.task, ...more });

async function step(n) {
  const dry = state.mode === 'dry';
  const since = Date.now() - 5000;
  const pr = state.pr;

  switch (String(n)) {
    case '1': {
      dispatch('asana-sync.yml');
      const s = await settle(since, 'manual sync');
      const e = await record(1, s, { task: state.task, section: 'Ready for dev', comment: dry ? '' : 'GitHub issue' },
        [dry ? /^dry-run .*create GitHub issue/ : /^done .*create GitHub issue/]);
      state.taskId = e.verify?.taskId;
      state.branch = `asana-${state.taskId}-${slugify(state.task)}`;
      if (!dry) {
        const issues = JSON.parse(gh('issue', 'list', '--repo', REPO, '--state', 'all', '--label', 'from-asana', '--json', 'number,body'));
        state.issue = issues.find((i) => i.body.includes(state.taskId))?.number;
        gh('api', `repos/${REPO}/git/ref/heads/${state.branch}`); // throws if the branch is missing
      }
      save();
      log('task', state.taskId, 'branch', state.branch, 'issue', state.issue ?? '(none: dry run)');
      return;
    }
    case '2': {
      if (dry) createBranchFromMain(state.branch);
      commitToBranch(state.branch, `Work on: ${state.task}`, (dir) =>
        writeFile(dir, `demo/work-${slugify(state.task)}.md`, `Work for "${state.task}" (${new Date().toISOString()})\n`));
      const body = state.issue ? `Closes #${state.issue}` : `Asana task: asana-${state.taskId}`;
      const url = gh('pr', 'create', '--repo', REPO, '--draft', '--head', state.branch, '--base', 'main', '--title', state.task, '--body', body);
      state.pr = Number(url.match(/pull\/(\d+)/)[1]);
      save();
      log('opened draft PR', url);
      const s = await settle(since, 'draft PR + CI');
      return record(2, s,
        dry ? taskExpect({ section: 'Ready for dev' }) : taskExpect({ section: 'In progress', prStatus: 'Draft', tests: 'Passing' }),
        dry ? [/^dry-run .*move to "In progress"/] : [/^done .*Tests( =|) ?running/i, /^done .*Tests( =|) ?passing/i]);
    }
    case '3': {
      gh('pr', 'ready', String(pr), '--repo', REPO);
      const s = await settle(since, 'ready for review');
      return record(3, s, dry ? taskExpect({ section: 'Ready for dev' }) : taskExpect({ section: 'In review', prStatus: 'In review' }),
        [dry ? /^dry-run .*move to "In review"/ : /^done .*move to "In review"/]);
    }
    case '4': {
      dispatch('demo-reviewer.yml', { 'pr-number': pr, decision: 'request_changes' });
      const s = await settle(since, 'demo reviewer: request changes');
      return record(4, s,
        dry ? taskExpect({ section: 'Ready for dev' }) : taskExpect({ section: 'Changes requested', prStatus: 'Changes requested' }),
        [dry ? /^dry-run .*move to "Changes requested"/ : /^done .*move to "Changes requested"/]);
    }
    case '5':
      await step('5a');
      return step('5b');
    case '5a': {
      commitToBranch(state.branch, 'Add demo/fail (tests should fail)', (dir) => writeFile(dir, 'demo/fail', 'make CI fail\n'));
      const s = await settle(since, 'commit with demo/fail');
      return record('5a', s, dry ? taskExpect({ section: 'Ready for dev' }) : taskExpect({ tests: 'Failing' }),
        [dry ? /^dry-run .*Tests( =|) ?failing/i : /^done .*Tests( =|) ?failing/i], false, ['CI']);
    }
    case '5b': {
      commitToBranch(state.branch, 'Remove demo/fail', (dir) => rmSync(path.join(dir, 'demo/fail'), { force: true }));
      const s = await settle(since, 'commit removing demo/fail');
      return record('5b', s, dry ? taskExpect({ section: 'Ready for dev' }) : taskExpect({ tests: 'Passing' }),
        [dry ? /^dry-run .*Tests( =|) ?passing/i : /^done .*Tests( =|) ?passing/i]);
    }
    case '6': {
      dispatch('demo-reviewer.yml', { 'pr-number': pr, decision: 'approve' });
      const s = await settle(since, 'demo reviewer: approve');
      return record(6, s,
        dry ? taskExpect({ section: 'Ready for dev' }) : taskExpect({ prStatus: 'Approved', comment: 'Approved by @github-actions[bot]' }),
        [dry ? /^dry-run .*Approved by @github-actions\[bot\]/ : /^done .*Approved by @github-actions\[bot\]/]);
    }
    case '7': {
      gh('pr', 'merge', String(pr), '--repo', REPO, '--squash', '--delete-branch');
      const s = await settle(since, 'merge');
      const e = await record(7, s,
        dry
          ? taskExpect({ section: 'Ready for dev', completed: 'false' })
          : taskExpect({ section: 'Done', completed: 'true', prStatus: 'Merged', comment: `Merged: PR #${pr}` }),
        [dry ? /^dry-run .*move to "Done"/ : /^done .*mark complete/]);
      if (state.issue) {
        const st = gh('issue', 'view', String(state.issue), '--repo', REPO, '--json', 'state', '--jq', '.state');
        log(`issue #${state.issue} is ${st} (GitHub closes it because the PR says "Closes #${state.issue}")`);
        e.issueState = st;
        save();
      }
      return e;
    }
    case '8': {
      const title = `Crash on save (${state.label})`;
      gh('label', 'create', 'asana', '--repo', REPO, '--color', 'F06A6A', '--description', 'Create an Asana task', '--force');
      const url = gh('issue', 'create', '--repo', REPO, '--title', title, '--body', 'Found while testing the sync.', '--label', 'asana');
      state.bug = Number(url.match(/issues\/(\d+)/)[1]);
      save();
      let s = await settle(since, 'issue labeled asana');
      await record('8a', s, dry ? null : { task: title, section: 'Backlog' },
        [dry ? /^dry-run .*create Asana task/ : /^done .*create Asana task/]);
      const since2 = Date.now() - 5000;
      gh('issue', 'close', String(state.bug), '--repo', REPO);
      s = await settle(since2, 'issue closed');
      return record('8b', s, dry ? null : { task: title, completed: 'true' }, dry ? [] : [/^done .*mark complete/]);
    }
    case '9': {
      dispatch('asana-sync.yml');
      const s = await settle(since, 'manual sync');
      return record(9, s, null, [], !dry);
    }
    default:
      throw new Error(`unknown step ${n}`);
  }
}

// ---------- report ----------
function report() {
  const md = ['## Live test (Phase 3)', '',
    `Repo: https://github.com/${REPO}. Every step: wait for all runs (\`gh run watch\`), run **asana-verify**, and look at the Asana board in Chrome.`,
    '"What the tool did" comes from the `ACTION |` lines that every sync run prints. They match its job summary table.', ''];
  const groups = [...new Set(results.map((r) => r.label))];
  for (const g of groups) {
    const rows = results.filter((r) => r.label === g);
    md.push(`### ${g}`, '', `Task: **${rows[0].task}** · ${rows[0].mode === 'dry' ? 'dryRun: true' : 'dryRun: false'}`, '',
      '| # | Step | Result | Verify | Sync runs | What the tool did | Board in Chrome |', '|---|---|---|---|---|---|---|');
    for (const r of rows) {
      const runs = r.runs.filter((x) => /Asana sync|Demo reviewer/.test(x.workflow))
        .map((x, i) => `[${i + 1}](${x.url})${x.conclusion === 'cancelled' ? '⊘' : ''}`).join(' ');
      const did = r.actions.filter((a) => !a.startsWith('skipped')).map((a) => a.replace(/\|/g, '·')).join('<br>') || '— nothing —';
      md.push(`| ${r.step} | ${r.name} | ${r.ok ? '✅ pass' : '❌ ' + r.problems.join('; ')} | ${r.verify ? `[${r.verify.ok ? 'pass' : 'fail'}](${r.verify.url})` : '—'} | ${runs || '—'} | ${did} | ${r.board || ''} |`);
    }
    md.push('');
  }
  md.push('⊘ = run cancelled by the per-PR queue: a newer event replaced it while it waited. This is expected, because every run reads the PR\'s full current state.', '');
  const file = path.join(ROOT, 'TESTING.md');
  const text = readFileSync(file, 'utf8');
  const start = text.indexOf('## Live test (Phase 3)');
  const end = text.indexOf('\n## ', start + 5);
  const out = text.slice(0, start) + md.join('\n') + (end > 0 ? text.slice(end) : '\n');
  writeFileSync(file, out);
  log('TESTING.md updated');
}

const [cmd, ...args] = process.argv.slice(2);
if (cmd === 'start') {
  Object.keys(state).forEach((k) => delete state[k]);
  Object.assign(state, { label: args[0], mode: args[1], task: args[2] });
  save();
  log('started', state);
} else if (cmd === 'step') {
  await step(args[0]);
} else if (cmd === 'sync') {
  const since = Date.now() - 5000;
  state.label = args[0];
  state.mode = /dryRun:\s*true/.test(readFileSync(path.join(ROOT, '.github/asana-sync.yml'), 'utf8')) ? 'dry' : 'real';
  dispatch('asana-sync.yml');
  const s = await settle(since, 'manual sync');
  STEP_NAMES.sync = args[1] ?? 'Manual sync';
  await record('sync', s, null, []);
} else if (cmd === 'board') {
  const r = [...results].reverse().find((x) => x.label === args[0] && x.step === args[1]);
  if (!r) throw new Error('no such step');
  r.board = args[2];
  save();
  log('noted');
} else if (cmd === 'report') {
  report();
} else {
  console.log(readFileSync(new URL(import.meta.url), 'utf8').split('\n').slice(1, 10).join('\n'));
}
