// asana-setup workflow: create or reuse the playground project, its sections,
// custom fields (when the plan allows), and sample tasks. Prints the config.
import { isPlanError, type AsanaApi, type AsanaFieldDef, type AsanaRef } from './asana';
import { renderConfig } from './config';
import type { ActionLog } from './context';
import { FIELD_NAMES, PR_STATUS_VALUES, SECTION_KEYS, SECTION_NAMES, TESTS_VALUES, type SectionKey } from './types';

export interface SetupOptions {
  projectName: string;
  workspaceName?: string;
  ciWorkflow: string;
  createTaskLabel: string;
  fromAsanaLabel: string;
}

export interface SetupResult {
  configYaml: string;
  customFieldsAvailable: boolean;
  projectUrl?: string;
  projectId: string;
  workspaceName: string;
}

export const SAMPLE_TASKS = [
  { name: 'Fix login bug', notes: 'Users get signed out after a few minutes. Sample task for the sync demo.' },
  { name: 'Add dark mode toggle', notes: 'Sample task for the sync demo.' },
  { name: 'Update README screenshots', notes: 'Sample task for the sync demo.' },
];

const STATUS_COLORS: Record<string, string> = {
  Draft: 'cool-gray',
  'In review': 'blue',
  'Changes requested': 'orange',
  Approved: 'green',
  Merged: 'purple',
  Closed: 'red',
};
const TESTS_COLORS: Record<string, string> = { Running: 'yellow', Passing: 'green', Failing: 'red' };

const same = (a: string | undefined, b: string) => (a ?? '').trim().toLowerCase() === b.trim().toLowerCase();

export async function runSetup(asana: AsanaApi, opts: SetupOptions, log: ActionLog): Promise<SetupResult> {
  // 1. Workspace
  const me = await asana.getMe();
  let ws = opts.workspaceName ? me.workspaces.find((w) => same(w.name, opts.workspaceName!)) : undefined;
  if (opts.workspaceName && !ws) {
    throw new Error(`No workspace named "${opts.workspaceName}". This token can see: ${me.workspaces.map((w) => `"${w.name}"`).join(', ')}`);
  }
  if (!ws) {
    if (me.workspaces.length !== 1) {
      throw new Error(
        `This Asana account has ${me.workspaces.length} workspaces (${me.workspaces.map((w) => `"${w.name}"`).join(', ')}). ` +
          'Run setup again and fill in the "workspace" box with the test workspace name.',
      );
    }
    ws = me.workspaces[0];
  }

  // 2. Project
  let created = false;
  let project = (await asana.listProjects(ws.gid)).find((p) => same(p.name, opts.projectName));
  if (project) {
    log.record(`Project "${opts.projectName}"`, 'found — reusing it', 'skipped');
  } else {
    const full = await asana.getWorkspace(ws.gid);
    let teamGid: string | undefined;
    if (full.is_organization) {
      const teams = await asana.listMyTeams(ws.gid);
      if (!teams.length) throw new Error('This workspace is an organization and you are in no team, so a project cannot be created.');
      teamGid = teams[0].gid;
    }
    project = await asana.createProject({ workspaceGid: ws.gid, teamGid, name: opts.projectName });
    created = true;
    log.record(`Project "${opts.projectName}"`, 'created (board view)', 'done');
  }
  const projectId = project.gid;

  // 3. Sections, in workflow order at the front of the board
  let sections = await asana.listSections(projectId);
  if (created && sections.length === 1 && /untitled section/i.test(sections[0].name ?? '')) {
    await asana.renameSection(sections[0].gid, SECTION_NAMES.backlog);
    sections[0].name = SECTION_NAMES.backlog;
    log.record('Section "Untitled section"', 'renamed to "Backlog"', 'done');
  }
  const ids = {} as Record<SectionKey, string>;
  for (const key of SECTION_KEYS) {
    const found = sections.find((s) => same(s.name, SECTION_NAMES[key]));
    if (found) {
      ids[key] = found.gid;
    } else {
      const s = await asana.createSection(projectId, SECTION_NAMES[key]);
      ids[key] = s.gid;
      log.record(`Section "${SECTION_NAMES[key]}"`, 'created', 'done');
    }
  }
  sections = await asana.listSections(projectId);
  await orderSections(asana, projectId, sections, SECTION_KEYS.map((k) => ids[k]), log);
  const others = sections.filter((s) => !Object.values(ids).includes(s.gid));
  if (others.length) {
    log.note(
      `The project also has other sections (${others.map((s) => `"${s.name}"`).join(', ')}). The tool ignores them; ` +
        'you can delete or keep them. They were moved after the six sync sections.',
    );
  }

  // 4. Custom fields
  const customFieldsAvailable = await ensureCustomFields(asana, ws.gid, projectId, log);

  // 5. Sample tasks (in Backlog)
  const existing = await asana.listProjectTasks(projectId, { incompleteOnly: true });
  for (const sample of SAMPLE_TASKS) {
    if (existing.some((t) => same(t.name, sample.name))) {
      log.record(`Asana "${sample.name}"`, 'already exists — reusing it', 'skipped');
      continue;
    }
    const t = await asana.createTask({ projectGid: projectId, name: sample.name, notes: sample.notes });
    await asana.addTaskToSection(ids.backlog, t.gid);
    log.record(`Asana "${sample.name}"`, 'created in Backlog', 'done');
  }

  const full = await asana.getProject(projectId);
  const configYaml = renderConfig({
    projectId,
    sections: ids,
    ciWorkflow: opts.ciWorkflow,
    labels: { createTask: opts.createTaskLabel, fromAsana: opts.fromAsanaLabel },
    customFields: 'auto',
    dryRun: true,
  });
  return { configYaml, customFieldsAvailable, projectUrl: full.permalink_url, projectId, workspaceName: ws.name };
}

async function orderSections(asana: AsanaApi, projectId: string, current: AsanaRef[], wanted: string[], log: ActionLog) {
  const head = current.slice(0, wanted.length).map((s) => s.gid);
  if (head.join() === wanted.join()) return;
  // Put the first sync section at the very top, then each next one right after the previous.
  if (current[0].gid !== wanted[0]) await asana.moveSection(projectId, wanted[0], { beforeSection: current[0].gid });
  for (let i = 1; i < wanted.length; i++) {
    await asana.moveSection(projectId, wanted[i], { afterSection: wanted[i - 1] });
  }
  log.record('Sections', 'put in order: Backlog → Ready for dev → In progress → In review → Changes requested → Done', 'done');
}

async function ensureCustomFields(asana: AsanaApi, wsGid: string, projectId: string, log: ActionLog): Promise<boolean> {
  const specs = [
    { name: FIELD_NAMES.prStatus, type: 'enum' as const, values: PR_STATUS_VALUES as string[], colors: STATUS_COLORS },
    { name: FIELD_NAMES.tests, type: 'enum' as const, values: TESTS_VALUES as string[], colors: TESTS_COLORS },
    { name: FIELD_NAMES.prLink, type: 'text' as const, values: [] as string[], colors: {} as Record<string, string> },
  ];
  try {
    const onProject = await asana.getProjectCustomFields(projectId);
    let inWorkspace: AsanaFieldDef[] | undefined;
    for (const spec of specs) {
      const target = `Field "${spec.name}"`;
      const has = onProject.find((f) => same(f.name, spec.name));
      if (has) {
        const missing = spec.values.filter((v) => !has.enum_options?.some((o) => same(o.name, v)));
        log.record(target, missing.length ? `already on project, but missing options: ${missing.join(', ')}` : 'already on project', 'skipped');
        continue;
      }
      inWorkspace ??= await asana.listWorkspaceCustomFields(wsGid);
      let field = inWorkspace.find((f) => same(f.name, spec.name) && f.resource_subtype === spec.type);
      if (!field) {
        field = await asana.createCustomField({
          workspaceGid: wsGid,
          name: spec.name,
          type: spec.type,
          options: spec.type === 'enum' ? spec.values.map((v) => ({ name: v, color: spec.colors[v] ?? 'none' })) : undefined,
        });
        log.record(target, 'created', 'done');
      }
      await asana.addCustomFieldToProject(projectId, field.gid);
      log.record(target, 'added to the project', 'done');
    }
    log.note(
      'Custom fields are ON: tasks will show PR status / Tests / PR link fields. If the plan later loses custom fields ' +
        '(for example a trial ends), customFields: auto switches to one pinned status comment per task by itself.',
    );
    return true;
  } catch (e) {
    if (!isPlanError(e)) throw e;
    log.record('Custom fields', `not available on this Asana plan (${(e as Error).message})`, 'skipped');
    log.note(
      '⚠️ Custom fields are NOT available on this Asana plan. That is expected on the free Personal plan. ' +
        'The tool will use backup mode: one pinned status comment per task, edited in place.',
    );
    return false;
  }
}
