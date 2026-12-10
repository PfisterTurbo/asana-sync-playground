// Part A: GitHub → Asana rules (with custom fields available, like the Advanced trial).
import { beforeEach, describe, expect, it } from 'vitest';
import type { AsanaTask } from '../src/asana';
import { world } from './fakes';
import { edit, issueEvent, prEvent, reviewEvent, runEvent, send } from './helpers';

let w: ReturnType<typeof world>;
let task: AsanaTask;
const branch = () => `asana-${task.gid}-fix-login-bug`;
const status = () => w.asana.fieldValue(task.gid, 'PR status');
const tests = () => w.asana.fieldValue(task.gid, 'Tests');

beforeEach(() => {
  w = world();
  w.asana.addPrFields();
  task = w.asana.seedTask('Fix login bug', 'readyForDev');
});

describe('pull requests', () => {
  it('draft PR opened → In progress, PR status Draft, PR link set; CI → Running → Passing', async () => {
    const p = w.gh.openPull({ title: 'Fix login', headRef: branch(), draft: true });
    await send(w, ...prEvent('opened', p));
    expect(w.asana.sectionOf(task.gid)).toBe('inProgress');
    expect(status()).toBe('Draft');
    expect(w.asana.fieldValue(task.gid, 'PR link')).toBe(p.htmlUrl);
    expect(tests()).toBeNull();

    await send(w, ...runEvent(w.gh.ciRun(p.headSha, 'requested'), [p.number]));
    expect(tests()).toBe('Running');
    await send(w, ...runEvent(w.gh.ciRun(p.headSha, 'completed', 'success'), [p.number]));
    expect(tests()).toBe('Passing');
  });

  it('ready for review → In review', async () => {
    const p = w.gh.openPull({ title: 'Fix login', headRef: branch(), draft: true });
    await send(w, ...prEvent('opened', p));
    edit(w, p, { draft: false });
    await send(w, ...prEvent('ready_for_review', p));
    expect(w.asana.sectionOf(task.gid)).toBe('inReview');
    expect(status()).toBe('In review');
  });

  it('a non-draft PR opened goes straight to In review', async () => {
    const p = w.gh.openPull({ title: 'Fix login', headRef: branch() });
    await send(w, ...prEvent('opened', p));
    expect(w.asana.sectionOf(task.gid)).toBe('inReview');
  });

  it('review requested → In review (even after changes were requested)', async () => {
    const p = w.gh.openPull({ title: 'Fix login', headRef: branch() });
    w.gh.review(p.number, 'ann', 'CHANGES_REQUESTED');
    await send(w, ...reviewEvent(p, 'ann'));
    expect(w.asana.sectionOf(task.gid)).toBe('changesRequested');
    edit(w, p, { requestedReviewers: ['ann'] });
    await send(w, ...prEvent('review_requested', p));
    expect(w.asana.sectionOf(task.gid)).toBe('inReview');
    expect(status()).toBe('In review');
  });

  it('changes requested → Changes requested', async () => {
    const p = w.gh.openPull({ title: 'Fix login', headRef: branch() });
    w.gh.review(p.number, 'ann', 'CHANGES_REQUESTED');
    await send(w, ...reviewEvent(p, 'ann'));
    expect(w.asana.sectionOf(task.gid)).toBe('changesRequested');
    expect(status()).toBe('Changes requested');
  });

  it('approved → comment "Approved by @user", PR status Approved', async () => {
    const p = w.gh.openPull({ title: 'Fix login', headRef: branch() });
    w.gh.review(p.number, 'ann', 'APPROVED');
    await send(w, ...reviewEvent(p, 'ann'));
    expect(w.asana.comments(task.gid).map((c) => c.text)).toContain(`👍 Approved by @ann on PR #${p.number}`);
    expect(status()).toBe('Approved');
    expect(w.asana.sectionOf(task.gid)).toBe('inReview');
  });

  it('merged → Done, task complete, comment with PR link, PR status Merged', async () => {
    const p = w.gh.openPull({ title: 'Fix login', headRef: branch() });
    edit(w, p, { state: 'closed', merged: true });
    await send(w, ...prEvent('closed', p));
    expect(w.asana.sectionOf(task.gid)).toBe('done');
    expect(w.asana.tasks.get(task.gid)!.completed).toBe(true);
    expect(w.asana.comments(task.gid).some((c) => c.text.includes(`Merged: PR #${p.number}`) && c.text.includes(p.htmlUrl))).toBe(true);
    expect(status()).toBe('Merged');
  });

  it('closed without merging → comment only, task stays where it is', async () => {
    const p = w.gh.openPull({ title: 'Fix login', headRef: branch() });
    await send(w, ...prEvent('opened', p));
    expect(w.asana.sectionOf(task.gid)).toBe('inReview');
    edit(w, p, { state: 'closed' });
    await send(w, ...prEvent('closed', p));
    expect(w.asana.sectionOf(task.gid)).toBe('inReview');
    expect(w.asana.tasks.get(task.gid)!.completed).toBe(false);
    expect(w.asana.comments(task.gid).some((c) => c.text.includes(`Closed without merging: PR #${p.number}`))).toBe(true);
    expect(status()).toBe('Closed');
  });

  it('links through a task URL in the PR body, in the new URL format', async () => {
    const p = w.gh.openPull({
      title: 'Fix login',
      headRef: 'my-branch',
      body: `Fixes https://app.asana.com/1/900/project/1200000000000100/task/${task.gid}?focus=true`,
    });
    await send(w, ...prEvent('opened', p));
    expect(w.asana.sectionOf(task.gid)).toBe('inReview');
  });

  it('does nothing for a PR with no Asana link', async () => {
    const p = w.gh.openPull({ title: 'Typo', headRef: 'typo' });
    await send(w, ...prEvent('opened', p));
    expect(w.writes()).toEqual([]);
  });

  it('leaves alone a linked task that is not in the sync project', async () => {
    const other = w.asana.seedTask('Someone else', 'backlog', { memberships: [{ project: { gid: '999' }, section: null }] });
    const p = w.gh.openPull({ title: 'x', headRef: `asana-${other.gid}` });
    const ctx = await send(w, ...prEvent('opened', p));
    expect(w.writes()).toEqual([]);
    expect(ctx.log.entries[0]).toMatchObject({ outcome: 'skipped' });
  });

  it('skips a linked task this token cannot read', async () => {
    const p = w.gh.openPull({ title: 'x', headRef: 'asana-1219999999999999-ghost' });
    const ctx = await send(w, ...prEvent('opened', p));
    expect(w.writes()).toEqual([]);
    expect(ctx.log.hasErrors).toBe(false);
  });
});

describe('CI results from workflow_run', () => {
  it('failing CI → Tests Failing, then a fix → Passing', async () => {
    const p = w.gh.openPull({ title: 'Fix login', headRef: branch() });
    await send(w, ...runEvent(w.gh.ciRun(p.headSha, 'completed', 'failure'), [p.number]));
    expect(tests()).toBe('Failing');
    edit(w, p, { headSha: 'sha-new' });
    await send(w, ...runEvent(w.gh.ciRun('sha-new', 'in_progress'), [p.number]));
    expect(tests()).toBe('Running');
    await send(w, ...runEvent(w.gh.ciRun('sha-new', 'completed', 'success'), [p.number]));
    expect(tests()).toBe('Passing');
  });

  it('ignores other workflows', async () => {
    const p = w.gh.openPull({ title: 'Fix login', headRef: branch() });
    await send(w, ...runEvent(w.gh.ciRun(p.headSha, 'completed', 'failure', 'Lint'), [p.number]));
    expect(w.writes()).toEqual([]);
  });

  it('ignores a run for an old commit', async () => {
    const p = w.gh.openPull({ title: 'Fix login', headRef: branch() });
    await send(w, ...prEvent('opened', p));
    const old = w.gh.ciRun('sha-old', 'completed', 'failure');
    await send(w, ...runEvent(old, [p.number]));
    expect(tests()).toBeNull();
  });

  it('finds the PR by commit when the event lists none', async () => {
    const p = w.gh.openPull({ title: 'Fix login', headRef: branch() });
    await send(w, ...runEvent(w.gh.ciRun(p.headSha, 'completed', 'success'), []));
    expect(tests()).toBe('Passing');
  });

  it('a late "in progress" event cannot undo a finished result', async () => {
    const p = w.gh.openPull({ title: 'Fix login', headRef: branch() });
    const r = w.gh.ciRun(p.headSha, 'in_progress');
    const lateEvent = runEvent({ ...r }, [p.number]);
    w.gh.ciRun(p.headSha, 'completed', 'success');
    await send(w, ...runEvent(w.gh.runs[0], [p.number]));
    await send(w, ...lateEvent);
    expect(tests()).toBe('Passing');
  });
});

describe('issues', () => {
  it('labeled "asana" → new task in Backlog with a link back, and the issue links to the task', async () => {
    const issue = w.gh.addIssue({ title: 'Crash on save', body: 'Steps…' });
    await send(w, ...issueEvent('labeled', issue.number, { label: { name: 'asana' } }));
    const created = [...w.asana.tasks.values()].find((t) => t.name === 'Crash on save')!;
    expect(created).toBeDefined();
    expect(w.asana.sectionOf(created.gid)).toBe('backlog');
    expect(created.notes).toContain(issue.htmlUrl);
    expect(w.gh.issues.get(issue.number)!.body).toContain(created.permalink_url);
  });

  it('another label does nothing; labeling twice makes only one task', async () => {
    const issue = w.gh.addIssue({ title: 'Crash on save' });
    await send(w, ...issueEvent('labeled', issue.number, { label: { name: 'bug' } }));
    expect(w.writes()).toEqual([]);
    await send(w, ...issueEvent('labeled', issue.number, { label: { name: 'asana' } }));
    await send(w, ...issueEvent('labeled', issue.number, { label: { name: 'asana' } }));
    expect([...w.asana.tasks.values()].filter((t) => t.name === 'Crash on save')).toHaveLength(1);
  });

  it('closed → task completed; reopened → task reopened', async () => {
    const issue = w.gh.addIssue({ title: 'Bug', body: `Asana: ${task.permalink_url}` });
    await send(w, ...issueEvent('closed', issue.number));
    expect(w.asana.tasks.get(task.gid)!.completed).toBe(true);
    await send(w, ...issueEvent('reopened', issue.number));
    expect(w.asana.tasks.get(task.gid)!.completed).toBe(false);
  });
});
