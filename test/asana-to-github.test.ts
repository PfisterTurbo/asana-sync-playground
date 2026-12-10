// Part B: Asana → GitHub (the 15-minute / manual run).
import { beforeEach, describe, expect, it } from 'vitest';
import { world } from './fakes';
import { edit, poll } from './helpers';

let w: ReturnType<typeof world>;
beforeEach(() => {
  w = world();
});

describe('Ready for dev → GitHub issue + branch', () => {
  it('creates the issue and branch, and comments on the task with both links', async () => {
    const t = w.asana.seedTask('Fix login bug', 'readyForDev', { notes: 'Users get signed out.' });
    await poll(w);
    const branch = `asana-${t.gid}-fix-login-bug`;
    expect(w.gh.branches.has(branch)).toBe(true);
    const issue = [...w.gh.issues.values()][0];
    expect(issue).toMatchObject({ title: 'Fix login bug', labels: ['from-asana'] });
    expect(issue.body).toContain(t.permalink_url);
    expect(issue.body).toContain(branch);
    const comment = w.asana.comments(t.gid)[0].text;
    expect(comment).toContain(issue.htmlUrl);
    expect(comment).toContain(`https://github.com/tester/asana-sync-playground/tree/${branch}`);
  });

  it('does it only once', async () => {
    w.asana.seedTask('Fix login bug', 'readyForDev');
    await poll(w);
    const before = w.writes().length;
    await poll(w);
    expect(w.writes().length).toBe(before);
    expect(w.gh.issues.size).toBe(1);
  });

  it('skips tasks that already have a linked issue, or are elsewhere / complete', async () => {
    const linked = w.asana.seedTask('Has issue', 'readyForDev');
    w.gh.addIssue({ title: 'Has issue', body: `https://app.asana.com/0/0/${linked.gid}` });
    w.asana.seedTask('Backlog task', 'backlog');
    w.asana.seedTask('Done already', 'readyForDev', { completed: true });
    await poll(w);
    expect(w.writes()).toEqual([]);
  });

  it('reuses the branch if it already exists', async () => {
    const t = w.asana.seedTask('Fix login bug', 'readyForDev');
    w.gh.branches.add(`asana-${t.gid}-fix-login-bug`);
    await poll(w);
    expect(w.gh.writes.filter((x) => x.startsWith('create branch'))).toEqual([]);
    expect(w.gh.issues.size).toBe(1);
  });
});

describe('completed task → close its linked issue', () => {
  it('closes the open issue, once', async () => {
    const t = w.asana.seedTask('Fix login bug', 'done', { completed: true });
    const issue = w.gh.addIssue({ title: 'Fix login bug', body: `Asana task: ${t.permalink_url}` });
    await poll(w);
    expect(w.gh.issues.get(issue.number)!.state).toBe('closed');
    const before = w.writes().length;
    await poll(w);
    expect(w.writes().length).toBe(before);
  });

  it('leaves the issue open while the task is open', async () => {
    const t = w.asana.seedTask('Fix login bug', 'inProgress');
    w.gh.addIssue({ title: 'x', body: t.permalink_url });
    await poll(w);
    expect(w.writes()).toEqual([]);
  });
});

describe('reconcile', () => {
  it('fixes Asana when it is out of date with the real PR state', async () => {
    const t = w.asana.seedTask('Fix login bug', 'backlog');
    const p = w.gh.openPull({ title: 'Fix', headRef: `asana-${t.gid}-fix`, draft: true });
    await poll(w); // as if the "opened" event had been missed
    expect(w.asana.sectionOf(t.gid)).toBe('inProgress');
    edit(w, p, { draft: false });
    w.gh.review(p.number, 'ann', 'CHANGES_REQUESTED'); // missed events again
    w.gh.ciRun(p.headSha, 'completed', 'failure');
    await poll(w);
    expect(w.asana.sectionOf(t.gid)).toBe('changesRequested');
    expect(w.asana.comments(t.gid).find((c) => c.text.startsWith('🔗 PR'))!.text).toContain('Tests failing');
  });

  it('catches a merge that happened while no event arrived (recently closed PRs)', async () => {
    const t = w.asana.seedTask('Fix login bug', 'inReview');
    const p = w.gh.openPull({ title: 'Fix', headRef: `asana-${t.gid}-fix` });
    edit(w, p, { state: 'closed', merged: true });
    await poll(w);
    expect(w.asana.tasks.get(t.gid)!.completed).toBe(true);
  });

  it('ignores PRs closed long ago', async () => {
    const t = w.asana.seedTask('Old', 'inReview');
    w.gh.openPull({ title: 'Old', headRef: `asana-${t.gid}`, state: 'closed', merged: true, updatedAt: '2026-11-01T00:00:00Z' });
    await poll(w);
    expect(w.writes()).toEqual([]);
  });

  it('a manual run with a PR number reconciles only that PR', async () => {
    const a = w.asana.seedTask('A', 'backlog');
    const b = w.asana.seedTask('B', 'backlog');
    const pa = w.gh.openPull({ title: 'A', headRef: `asana-${a.gid}` });
    w.gh.openPull({ title: 'B', headRef: `asana-${b.gid}` });
    w.asana.seedTask('Ready one', 'readyForDev');
    const ctx = await poll(w, {}, pa.number);
    expect(w.asana.sectionOf(a.gid)).toBe('inReview');
    expect(w.asana.sectionOf(b.gid)).toBe('backlog');
    expect(w.gh.issues.size).toBe(0); // the poll part didn't run
    expect(ctx.log.notes.join()).toContain(`only PR #${pa.number}`);
  });

  it('keeps going when one PR fails, and reports it', async () => {
    const a = w.asana.seedTask('A', 'backlog');
    const b = w.asana.seedTask('B', 'backlog');
    w.gh.openPull({ title: 'A', headRef: `asana-${a.gid}` });
    w.gh.openPull({ title: 'B', headRef: `asana-${b.gid}` });
    const orig = w.asana.addTaskToSection.bind(w.asana);
    w.asana.addTaskToSection = async (s, t) => {
      if (t === a.gid) throw new Error('boom');
      return orig(s, t);
    };
    const ctx = await poll(w);
    expect(w.asana.sectionOf(b.gid)).toBe('inReview');
    expect(ctx.log.hasErrors).toBe(true);
  });
});
