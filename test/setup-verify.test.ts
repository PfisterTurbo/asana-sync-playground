import { describe, expect, it } from 'vitest';
import { parseConfig } from '../src/config';
import { ActionLog } from '../src/context';
import { runSetup } from '../src/setup';
import { runVerify } from '../src/verify';
import { FakeAsana, PROJECT, world } from './fakes';
import { prEvent, send } from './helpers';

const opts = { projectName: 'GitHub Sync Playground', ciWorkflow: 'CI', createTaskLabel: 'asana', fromAsanaLabel: 'from-asana' };
const names = (a: FakeAsana, project: string) => a.sections.get(project)!.map((s) => s.name);

describe('setup', () => {
  it('fresh account: creates project, ordered sections, custom fields and sample tasks, prints config', async () => {
    const a = new FakeAsana(false);
    const log = new ActionLog();
    const r = await runSetup(a, opts, log);
    expect(names(a, r.projectId)).toEqual(['Backlog', 'Ready for dev', 'In progress', 'In review', 'Changes requested', 'Done']);
    expect(r.customFieldsAvailable).toBe(true);
    expect(a.projectFields.get(r.projectId)!.map((f) => f.name)).toEqual(['PR status', 'Tests', 'PR link']);
    const tasks = await a.listProjectTasks(r.projectId);
    expect(tasks.map((t) => t.name)).toEqual(['Fix login bug', 'Add dark mode toggle', 'Update README screenshots']);
    const cfg = parseConfig(r.configYaml);
    expect(cfg).toMatchObject({ projectId: r.projectId, dryRun: true, customFields: 'auto', ciWorkflow: 'CI' });
    expect(cfg.sections.backlog).toBe(a.sections.get(r.projectId)![0].gid);
  });

  it('free plan: reports clearly that custom fields are not available, and finishes everything else', async () => {
    const a = new FakeAsana(false);
    a.allowCustomFields = false;
    const log = new ActionLog();
    const r = await runSetup(a, opts, log);
    expect(r.customFieldsAvailable).toBe(false);
    expect(log.notes.join()).toMatch(/NOT available/);
    expect(log.hasErrors).toBe(false);
    expect((await a.listProjectTasks(r.projectId)).length).toBe(3);
  });

  it('running it again reuses everything and changes nothing', async () => {
    const a = new FakeAsana(false);
    const first = await runSetup(a, opts, new ActionLog());
    a.writes = [];
    const second = await runSetup(a, opts, new ActionLog());
    expect(a.writes).toEqual([]);
    expect(second.configYaml).toBe(first.configYaml);
  });

  it('reuses an existing project with its own sections (like the one in the screenshot)', async () => {
    const a = new FakeAsana(false);
    const p = await a.createProject({ workspaceGid: '900', name: 'GitHub Sync Playground' });
    a.sections.set(p.gid, [
      { gid: '301', name: 'Setup & configuration' },
      { gid: '302', name: 'In progress' },
      { gid: '303', name: 'Completed' },
    ]);
    const log = new ActionLog();
    const r = await runSetup(a, opts, log);
    expect(r.projectId).toBe(p.gid);
    expect(names(a, p.gid)).toEqual([
      'Backlog', 'Ready for dev', 'In progress', 'In review', 'Changes requested', 'Done', 'Setup & configuration', 'Completed',
    ]);
    expect(parseConfig(r.configYaml).sections.inProgress).toBe('302');
    expect(log.notes.join()).toContain('Setup & configuration');
  });

  it('asks which workspace when the account has several', async () => {
    const a = new FakeAsana(false);
    a.workspaces.push({ gid: '901', name: 'Other' });
    await expect(runSetup(a, opts, new ActionLog())).rejects.toThrow(/2 workspaces.*"Sync Playground".*"Other"/);
    const r = await runSetup(a, { ...opts, workspaceName: 'other' }, new ActionLog());
    expect(r.workspaceName).toBe('Other');
  });
});

describe('verify', () => {
  it('passes when the task matches (custom fields) and fails when it does not', async () => {
    const w = world();
    w.asana.addPrFields();
    const t = w.asana.seedTask('Fix login bug', 'readyForDev');
    const p = w.gh.openPull({ title: 'Fix', headRef: `asana-${t.gid}` });
    await send(w, ...prEvent('opened', p));
    const ok = await runVerify(w.asana, w.config, 'Fix login bug', { section: 'In review', completed: 'false', prStatus: 'In review' });
    expect(ok.ok).toBe(true);
    expect(ok.rows.map((r) => r.check)).toEqual(['Section', 'Completed', 'PR status (field)']);
    const bad = await runVerify(w.asana, w.config, t.gid, { section: 'Done', prStatus: 'Merged' });
    expect(bad.ok).toBe(false);
    expect(bad.rows.filter((r) => !r.pass).map((r) => r.actual)).toEqual(['In review', 'In review']);
  });

  it('reads PR status and Tests from the status comment in backup mode', async () => {
    const w = world({ customFields: 'off' });
    const t = w.asana.seedTask('Fix login bug', 'readyForDev');
    const p = w.gh.openPull({ title: 'Fix', headRef: `asana-${t.gid}`, draft: true });
    w.gh.ciRun(p.headSha, 'completed', 'success');
    await send(w, ...prEvent('opened', p));
    const r = await runVerify(w.asana, w.config, t.gid, { prStatus: 'Draft', tests: 'Passing', comment: 'PR #' });
    expect(r.ok).toBe(true);
    expect(r.rows[0].check).toBe('PR status (status comment)');
  });

  it('explains when a task name is not found', async () => {
    const w = world();
    await expect(runVerify(w.asana, w.config, 'Nope', {})).rejects.toThrow(/No task named "Nope"/);
    expect(PROJECT).toBe(w.config.projectId);
  });
});
