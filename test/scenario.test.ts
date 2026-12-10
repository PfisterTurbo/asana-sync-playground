// The whole live-test scenario (steps 1–9) against the fakes, in every
// PR-info mode, plus idempotency, no ping-pong and dry run.
import { describe, expect, it } from 'vitest';
import type { SyncConfig } from '../src/config';
import type { Ctx } from '../src/context';
import { world } from './fakes';
import { edit, issueEvent, poll, prEvent, runEvent, send } from './helpers';

type W = ReturnType<typeof world>;

/** Run a step, then run it again and check the second run changed nothing. */
async function twice(w: W, step: () => Promise<Ctx>, dry = false): Promise<Ctx> {
  const ctx = await step();
  const after = w.writes().length;
  const again = await step();
  expect(w.writes().length, 'running the same step twice must change nothing').toBe(after);
  if (!dry) expect(again.log.changes).toEqual([]);
  return ctx;
}

async function scenario(w: W, over: Partial<SyncConfig> = {}) {
  const task = w.asana.seedTask('Fix login bug', 'backlog');
  const look = () => ({
    section: w.asana.sectionOf(task.gid),
    completed: w.asana.tasks.get(task.gid)!.completed,
    status: w.asana.fieldValue(task.gid, 'PR status') ?? w.asana.comments(task.gid).find((c) => c.text.startsWith('🔗 PR'))?.text.split(' · ')[1] ?? null,
    tests: w.asana.fieldValue(task.gid, 'Tests') ?? (/Tests (\w+)/.exec(w.asana.comments(task.gid).find((c) => c.text.startsWith('🔗 PR'))?.text ?? '')?.[1] ?? null),
  });

  // 1. Task moved to Ready for dev → manual sync → issue + branch + comment
  w.asana.tasks.get(task.gid)!.memberships![0].section = { gid: over.sections?.readyForDev ?? w.config.sections.readyForDev };
  await twice(w, () => poll(w, over), over.dryRun);
  const branch = `asana-${task.gid}-fix-login-bug`;
  const issue = [...w.gh.issues.values()][0];
  if (!over.dryRun) {
    expect(w.gh.branches.has(branch)).toBe(true);
    expect(w.asana.comments(task.gid)[0].text).toContain(issue.htmlUrl);
  }

  // 2. Draft PR → In progress / Draft; CI Running → Passing
  const p = w.gh.openPull({ title: 'Fix login bug', headRef: branch, draft: true, body: `Closes #${issue?.number}` });
  await twice(w, () => send(w, ...prEvent('opened', p), over), over.dryRun);
  await twice(w, () => send(w, ...runEvent(w.gh.ciRun(p.headSha, 'requested'), [p.number]), over), over.dryRun);
  if (!over.dryRun) expect(look()).toMatchObject({ section: 'inProgress', status: 'Draft', tests: expect.stringMatching(/running/i) });
  await twice(w, () => send(w, ...runEvent(w.gh.ciRun(p.headSha, 'completed', 'success'), [p.number]), over), over.dryRun);
  if (!over.dryRun) expect(look().tests).toMatch(/passing/i);

  // 3. Ready for review → In review
  edit(w, p, { draft: false });
  await twice(w, () => send(w, ...prEvent('ready_for_review', p), over), over.dryRun);
  if (!over.dryRun) expect(look()).toMatchObject({ section: 'inReview', status: 'In review' });

  // 4. demo-reviewer request_changes (as github-actions[bot]) → reconcile that PR
  w.gh.review(p.number, 'github-actions[bot]', 'CHANGES_REQUESTED');
  await twice(w, () => poll(w, over, p.number), over.dryRun);
  if (!over.dryRun) expect(look()).toMatchObject({ section: 'changesRequested', status: 'Changes requested' });

  // 5. Commit adding demo/fail → Failing; commit removing it → Passing
  edit(w, p, { headSha: 'sha-fail' });
  await twice(w, () => send(w, ...prEvent('synchronize', p), over), over.dryRun);
  await twice(w, () => send(w, ...runEvent(w.gh.ciRun('sha-fail', 'completed', 'failure'), [p.number]), over), over.dryRun);
  if (!over.dryRun) expect(look().tests).toMatch(/failing/i);
  edit(w, p, { headSha: 'sha-fixed' });
  await twice(w, () => send(w, ...runEvent(w.gh.ciRun('sha-fixed', 'completed', 'success'), [p.number]), over), over.dryRun);
  if (!over.dryRun) expect(look().tests).toMatch(/passing/i);

  // 6. demo-reviewer approve → Approved + comment
  w.gh.review(p.number, 'github-actions[bot]', 'APPROVED');
  await twice(w, () => poll(w, over, p.number), over.dryRun);
  if (!over.dryRun) {
    expect(look().status).toBe('Approved');
    expect(w.asana.comments(task.gid).some((c) => c.text.includes('Approved by @github-actions[bot]'))).toBe(true);
  }

  // 7. Merge → Done, complete, Merged. GitHub also closes the issue ("Closes #N").
  edit(w, p, { state: 'closed', merged: true });
  await twice(w, () => send(w, ...prEvent('closed', p), over), over.dryRun);
  if (!over.dryRun) expect(look()).toMatchObject({ section: 'done', completed: true, status: 'Merged' });
  if (issue) {
    w.gh.issues.get(issue.number)!.state = 'closed';
    await twice(w, () => send(w, ...issueEvent('closed', issue.number), over), over.dryRun);
  }

  // 8. New issue labeled asana → Backlog; close it → task complete
  const bug = w.gh.addIssue({ title: 'Crash on save' });
  await twice(w, () => send(w, ...issueEvent('labeled', bug.number, { label: { name: 'asana' } }), over), over.dryRun);
  const bugTask = [...w.asana.tasks.values()].find((t) => t.name === 'Crash on save');
  if (!over.dryRun) expect(w.asana.sectionOf(bugTask!.gid)).toBe('backlog');
  w.gh.issues.get(bug.number)!.state = 'closed';
  await twice(w, () => send(w, ...issueEvent('closed', bug.number), over), over.dryRun);
  if (!over.dryRun) expect(w.asana.tasks.get(bugTask!.gid)!.completed).toBe(true);

  // 9. Manual sync again → nothing changes
  const before = w.writes().length;
  const last = await poll(w, over);
  expect(w.writes().length).toBe(before);
  if (!over.dryRun) expect(last.log.changes).toEqual([]);
  return { task, p };
}

describe('full scenario (steps 1–9)', () => {
  it('customFields: off → status comment', async () => {
    const w = world({ customFields: 'off' });
    w.asana.addPrFields();
    const { task } = await scenario(w);
    expect(w.asana.fieldValue(task.gid, 'PR status')).toBeNull();
    expect(w.asana.comments(task.gid).filter((c) => c.text.startsWith('🔗 PR'))).toHaveLength(1);
  });

  it('customFields: auto on the free plan → falls back to the status comment', async () => {
    const w = world();
    w.asana.allowCustomFields = false;
    const { task } = await scenario(w);
    expect(w.asana.comments(task.gid).filter((c) => c.text.startsWith('🔗 PR'))).toHaveLength(1);
  });

  it('customFields: auto with fields (paid plan / trial) → fields', async () => {
    const w = world();
    w.asana.addPrFields();
    const { task, p } = await scenario(w);
    expect(w.asana.fieldValue(task.gid, 'PR status')).toBe('Merged');
    expect(w.asana.fieldValue(task.gid, 'PR link')).toBe(p.htmlUrl);
    expect(w.asana.comments(task.gid).filter((c) => c.text.startsWith('🔗 PR'))).toHaveLength(0);
  });

  it('dryRun: logs every step and changes nothing', async () => {
    const w = world({ dryRun: true });
    w.asana.addPrFields();
    const seeded = w.asana.writes.length;
    await scenario(w, { dryRun: true });
    expect(w.writes().length).toBe(seeded);
    expect(w.gh.issues.size).toBe(1); // only the one the test itself added
  });

  it('dryRun summary says nothing was changed and lists what would happen', async () => {
    const w = world({ dryRun: true });
    const t = w.asana.seedTask('Fix login bug', 'readyForDev');
    const ctx = await poll(w);
    expect(w.writes()).toEqual([]);
    const md = ctx.log.toMarkdown('Asana sync', true);
    expect(md).toContain('Dry run');
    expect(md).toContain(`create GitHub issue "${t.name}"`);
    expect(ctx.log.entries.every((e) => e.outcome === 'dry-run')).toBe(true);
  });
});

describe('no ping-pong', () => {
  it("ignores events caused by the tool's own account", async () => {
    const w = world();
    const t = w.asana.seedTask('Fix login bug', 'inReview');
    const issue = w.gh.addIssue({ title: 'x', body: t.permalink_url });
    const ctx = await send(w, ...issueEvent('closed', issue.number, {}, 'github-actions[bot]'));
    expect(w.writes()).toEqual([]);
    expect(ctx.log.notes.join()).toMatch(/ignored/i);
  });

  it('task completed → tool closes issue → the resulting "closed" event changes nothing', async () => {
    const w = world();
    const t = w.asana.seedTask('Fix login bug', 'done', { completed: true });
    const issue = w.gh.addIssue({ title: 'x', body: t.permalink_url });
    await poll(w);
    expect(w.gh.issues.get(issue.number)!.state).toBe('closed');
    const before = w.writes().length;
    await send(w, ...issueEvent('closed', issue.number, {}, 'someone-with-a-PAT'));
    await poll(w);
    expect(w.writes().length).toBe(before);
  });

  it('after a merge, reopening the task in Asana on purpose is not undone by the next sync', async () => {
    const w = world();
    const t = w.asana.seedTask('Fix login bug', 'inReview');
    const p = w.gh.openPull({ title: 'Fix', headRef: `asana-${t.gid}` });
    edit(w, p, { state: 'closed', merged: true });
    await send(w, ...prEvent('closed', p));
    expect(w.asana.tasks.get(t.gid)!.completed).toBe(true);
    w.asana.tasks.get(t.gid)!.completed = false; // a person reopens it in Asana
    await poll(w);
    expect(w.asana.tasks.get(t.gid)!.completed).toBe(false);
  });
});
