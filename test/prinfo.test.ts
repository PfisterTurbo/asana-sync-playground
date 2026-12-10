// Part C: PR info as custom fields, or one pinned status comment (backup mode).
import { beforeEach, describe, expect, it } from 'vitest';
import type { AsanaTask } from '../src/asana';
import { world } from './fakes';
import { edit, prEvent, runEvent, send } from './helpers';

let w: ReturnType<typeof world>;
let task: AsanaTask;
const statusComments = () => w.asana.comments(task.gid).filter((c) => c.text.startsWith('🔗 PR #'));

beforeEach(() => {
  w = world();
  task = w.asana.seedTask('Fix login bug', 'readyForDev');
});

describe('backup mode (free plan: no custom fields)', () => {
  beforeEach(() => {
    w.asana.allowCustomFields = false;
  });

  it('auto falls back to ONE pinned status comment, edited in place', async () => {
    const p = w.gh.openPull({ title: 'Fix', headRef: `asana-${task.gid}`, draft: true });
    const ctx = await send(w, ...prEvent('opened', p));
    expect(ctx.log.notes.join()).toMatch(/backup mode/);
    expect(statusComments()).toHaveLength(1);
    expect(statusComments()[0]).toMatchObject({ text: `🔗 PR #${p.number} · Draft · ${p.htmlUrl}`, is_pinned: true });

    await send(w, ...runEvent(w.gh.ciRun(p.headSha, 'completed', 'success'), [p.number]));
    edit(w, p, { draft: false });
    await send(w, ...prEvent('ready_for_review', p));
    expect(statusComments()).toHaveLength(1);
    expect(statusComments()[0].text).toBe(`🔗 PR #${p.number} · In review · Tests passing · ${p.htmlUrl}`);
    expect(w.asana.writes.filter((x) => x.startsWith('comment') && x.includes('🔗 PR'))).toHaveLength(1);
  });

  it('two PRs on one task share the one comment, one line each', async () => {
    const p1 = w.gh.openPull({ title: 'Part 1', headRef: `asana-${task.gid}-a` });
    const p2 = w.gh.openPull({ title: 'Part 2', headRef: `asana-${task.gid}-b`, draft: true });
    await send(w, ...prEvent('opened', p1));
    await send(w, ...prEvent('opened', p2));
    expect(statusComments()).toHaveLength(1);
    expect(statusComments()[0].text.split('\n')).toEqual([
      `🔗 PR #${p1.number} · In review · ${p1.htmlUrl}`,
      `🔗 PR #${p2.number} · Draft · ${p2.htmlUrl}`,
    ]);
  });

  it('if Asana refuses to pin, it still works and says so', async () => {
    w.asana.allowPin = false;
    const p = w.gh.openPull({ title: 'Fix', headRef: `asana-${task.gid}` });
    const ctx = await send(w, ...prEvent('opened', p));
    expect(statusComments()).toHaveLength(1);
    expect(ctx.log.hasErrors).toBe(false);
    expect(ctx.log.entries.some((e) => e.outcome === 'skipped' && e.action.includes('pin'))).toBe(true);
  });
});

describe('customFields setting', () => {
  it('auto + fields on the project → uses the fields, no status comment', async () => {
    w.asana.addPrFields();
    const p = w.gh.openPull({ title: 'Fix', headRef: `asana-${task.gid}` });
    await send(w, ...prEvent('opened', p));
    expect(w.asana.fieldValue(task.gid, 'PR status')).toBe('In review');
    expect(w.asana.fieldValue(task.gid, 'PR link')).toBe(p.htmlUrl);
    expect(statusComments()).toHaveLength(0);
  });

  it('off → always the status comment, even when fields exist', async () => {
    w.asana.addPrFields();
    const p = w.gh.openPull({ title: 'Fix', headRef: `asana-${task.gid}` });
    await send(w, ...prEvent('opened', p), { customFields: 'off' });
    expect(w.asana.fieldValue(task.gid, 'PR status')).toBeNull();
    expect(statusComments()).toHaveLength(1);
  });

  it('auto + Asana starts refusing field updates (trial ended) → switches to the comment without failing', async () => {
    w.asana.addPrFields();
    w.asana.allowCustomFields = false;
    const p = w.gh.openPull({ title: 'Fix', headRef: `asana-${task.gid}` });
    const ctx = await send(w, ...prEvent('opened', p));
    expect(ctx.log.hasErrors).toBe(false);
    expect(ctx.log.notes.join()).toMatch(/switched to the status comment/);
    expect(statusComments()).toHaveLength(1);
  });

  it('only writes fields that changed', async () => {
    w.asana.addPrFields();
    const p = w.gh.openPull({ title: 'Fix', headRef: `asana-${task.gid}` });
    await send(w, ...prEvent('opened', p));
    w.asana.writes = [];
    await send(w, ...runEvent(w.gh.ciRun(p.headSha, 'completed', 'success'), [p.number]));
    expect(w.asana.writes).toEqual([`fields Fix login bug: {"F2":"F2o1"}`]);
  });
});
