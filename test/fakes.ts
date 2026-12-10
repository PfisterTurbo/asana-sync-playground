// In-memory stand-ins for Asana and GitHub. They record every write so tests
// can assert "nothing changed" (idempotency) and "nothing was written" (dry run).
import {
  AsanaError,
  type AsanaApi,
  type AsanaFieldDef,
  type AsanaProject,
  type AsanaRef,
  type AsanaStory,
  type AsanaTask,
  type AsanaWorkspace,
} from '../src/asana';
import type { SyncConfig } from '../src/config';
import { ActionLog, type Ctx } from '../src/context';
import type { GitHubApi, IssueInfo, PullInfo, ReviewInfo, WorkflowRunInfo } from '../src/github';
import { FIELD_NAMES, PR_STATUS_VALUES, SECTION_KEYS, SECTION_NAMES, TESTS_VALUES, type SectionKey } from '../src/types';

const clone = <T>(x: T): T => structuredClone(x);

export const PROJECT = '1200000000000100';
export const SECTION_IDS: Record<SectionKey, string> = {
  backlog: '1200000000000201',
  readyForDev: '1200000000000202',
  inProgress: '1200000000000203',
  inReview: '1200000000000204',
  changesRequested: '1200000000000205',
  done: '1200000000000206',
};
export const sectionKeyOf = (gid: string | undefined) =>
  SECTION_KEYS.find((k) => SECTION_IDS[k] === gid);

export class FakeAsana implements AsanaApi {
  writes: string[] = [];
  tasks = new Map<string, AsanaTask>();
  stories = new Map<string, AsanaStory[]>();
  /** Sections per project, in board order. */
  sections = new Map<string, AsanaRef[]>();
  projects: Array<AsanaProject & { workspace: string }> = [];
  projectFields = new Map<string, AsanaFieldDef[]>();
  workspaceFields: AsanaFieldDef[] = [];
  workspaces: AsanaWorkspace[] = [{ gid: '900', name: 'Sync Playground', is_organization: false }];
  /** false = behaves like the free Personal plan (custom fields → 402). */
  allowCustomFields = true;
  allowPin = true;
  private next = 5000;

  constructor(withProject = true) {
    if (withProject) {
      this.projects.push({ gid: PROJECT, name: 'GitHub Sync Playground', workspace: '900', permalink_url: `https://app.asana.com/0/${PROJECT}` });
      this.sections.set(PROJECT, SECTION_KEYS.map((k) => ({ gid: SECTION_IDS[k], name: SECTION_NAMES[k] })));
    }
  }

  id() {
    return String(1210000000000000 + this.next++);
  }

  private planCheck() {
    if (!this.allowCustomFields) throw new AsanaError(402, 'Asana POST → 402: Custom fields are a premium feature');
  }

  sectionProject(sectionGid: string) {
    for (const [p, secs] of this.sections) if (secs.some((s) => s.gid === sectionGid)) return p;
    throw new AsanaError(404, 'section not found');
  }

  /** Test helper: add a task directly. */
  seedTask(name: string, section: SectionKey = 'backlog', extra: Partial<AsanaTask> = {}): AsanaTask {
    const gid = this.id();
    const t: AsanaTask = {
      gid,
      name,
      completed: false,
      notes: '',
      permalink_url: `https://app.asana.com/0/${PROJECT}/${gid}`,
      created_at: new Date(Date.now() + this.next).toISOString(),
      memberships: [{ project: { gid: PROJECT }, section: { gid: SECTION_IDS[section], name: SECTION_NAMES[section] } }],
      custom_fields: [],
      ...extra,
    };
    this.tasks.set(gid, t);
    this.stories.set(gid, []);
    return t;
  }

  /** Test helper: put the three PR fields on the project. */
  addPrFields(): void {
    const defs: AsanaFieldDef[] = [
      { gid: 'F1', name: FIELD_NAMES.prStatus, resource_subtype: 'enum', enum_options: PR_STATUS_VALUES.map((v, i) => ({ gid: `F1o${i}`, name: v, enabled: true })) },
      { gid: 'F2', name: FIELD_NAMES.tests, resource_subtype: 'enum', enum_options: TESTS_VALUES.map((v, i) => ({ gid: `F2o${i}`, name: v, enabled: true })) },
      { gid: 'F3', name: FIELD_NAMES.prLink, resource_subtype: 'text' },
    ];
    this.projectFields.set(PROJECT, defs);
  }

  sectionOf(taskGid: string): SectionKey | undefined {
    return sectionKeyOf(this.tasks.get(taskGid)?.memberships?.find((m) => m.project.gid === PROJECT)?.section?.gid ?? undefined);
  }
  fieldValue(taskGid: string, name: string): string | null {
    const f = this.tasks.get(taskGid)?.custom_fields?.find((x) => x.name === name);
    return f ? (f.enum_value?.name ?? f.text_value ?? null) : null;
  }
  comments(taskGid: string): AsanaStory[] {
    return this.stories.get(taskGid) ?? [];
  }

  // ---- AsanaApi ----
  async getTask(gid: string) {
    const t = this.tasks.get(gid);
    if (!t) throw new AsanaError(404, `Asana GET /tasks/${gid} → 404: Not Found`);
    return clone(t);
  }
  async updateTask(gid: string, data: { completed?: boolean; custom_fields?: Record<string, string | null> }) {
    const t = this.tasks.get(gid)!;
    if (data.custom_fields) {
      this.planCheck();
      const defs = [...this.projectFields.values()].flat();
      for (const [fgid, value] of Object.entries(data.custom_fields)) {
        const def = defs.find((d) => d.gid === fgid)!;
        let f = t.custom_fields!.find((x) => x.gid === fgid);
        if (!f) t.custom_fields!.push((f = { gid: fgid, name: def.name, resource_subtype: def.resource_subtype }));
        if (def.resource_subtype === 'enum') {
          const opt = def.enum_options!.find((o) => o.gid === value)!;
          f.enum_value = { gid: opt.gid, name: opt.name };
        } else f.text_value = value;
      }
      this.writes.push(`fields ${t.name}: ${JSON.stringify(data.custom_fields)}`);
    }
    if (data.completed !== undefined) {
      t.completed = data.completed;
      this.writes.push(`completed ${t.name}=${data.completed}`);
    }
  }
  async addTaskToSection(sectionGid: string, taskGid: string) {
    const t = this.tasks.get(taskGid)!;
    const project = this.sectionProject(sectionGid);
    const name = this.sections.get(project)!.find((s) => s.gid === sectionGid)!.name;
    const m = t.memberships!.find((x) => x.project.gid === project);
    if (m) m.section = { gid: sectionGid, name };
    else t.memberships!.push({ project: { gid: project }, section: { gid: sectionGid, name } });
    this.writes.push(`move ${t.name} → ${name}`);
  }
  async createTask(input: { projectGid: string; name: string; notes: string }) {
    const first = this.sections.get(input.projectGid)![0];
    const gid = this.id();
    const t: AsanaTask = {
      gid,
      name: input.name,
      notes: input.notes,
      completed: false,
      permalink_url: `https://app.asana.com/0/${input.projectGid}/${gid}`,
      created_at: new Date().toISOString(),
      memberships: [{ project: { gid: input.projectGid }, section: { gid: first.gid, name: first.name } }],
      custom_fields: [],
    };
    this.tasks.set(gid, t);
    this.stories.set(gid, []);
    this.writes.push(`create task ${input.name}`);
    return clone(t);
  }
  async listComments(taskGid: string) {
    return clone(this.stories.get(taskGid) ?? []);
  }
  async addComment(taskGid: string, text: string) {
    const s: AsanaStory = { gid: this.id(), resource_subtype: 'comment_added', text, is_pinned: false };
    this.stories.get(taskGid)!.push(s);
    this.writes.push(`comment ${this.tasks.get(taskGid)!.name}: ${text}`);
    return clone(s);
  }
  async updateStory(storyGid: string, data: { text?: string; is_pinned?: boolean }) {
    const s = [...this.stories.values()].flat().find((x) => x.gid === storyGid)!;
    if (data.is_pinned !== undefined && !this.allowPin) throw new AsanaError(403, 'Asana PUT → 403: cannot pin');
    if (data.text !== undefined) s.text = data.text;
    if (data.is_pinned !== undefined) s.is_pinned = data.is_pinned;
    this.writes.push(`edit story ${storyGid}: ${JSON.stringify(data)}`);
  }
  async listSectionTasks(sectionGid: string) {
    return clone([...this.tasks.values()].filter((t) => t.memberships?.some((m) => m.section?.gid === sectionGid)));
  }
  async listProjectTasks(projectGid: string, opts: { incompleteOnly?: boolean } = {}) {
    return clone(
      [...this.tasks.values()].filter(
        (t) => t.memberships?.some((m) => m.project.gid === projectGid) && (!opts.incompleteOnly || !t.completed),
      ),
    );
  }
  async getProjectCustomFields(projectGid: string) {
    return clone(this.projectFields.get(projectGid) ?? []);
  }
  async getMe() {
    return { gid: '1', name: 'Test User', workspaces: this.workspaces.map(({ gid, name }) => ({ gid, name })) };
  }
  async getWorkspace(gid: string) {
    return clone(this.workspaces.find((w) => w.gid === gid)!);
  }
  async listMyTeams() {
    return [{ gid: '77', name: 'Team' }];
  }
  async listProjects(workspaceGid: string) {
    return clone(this.projects.filter((p) => p.workspace === workspaceGid)).map(({ gid, name, permalink_url }) => ({ gid, name, permalink_url }));
  }
  async getProject(gid: string) {
    const p = this.projects.find((x) => x.gid === gid)!;
    return { gid: p.gid, name: p.name, permalink_url: p.permalink_url };
  }
  async createProject(input: { workspaceGid: string; teamGid?: string; name: string }) {
    const gid = this.id();
    this.projects.push({ gid, name: input.name, workspace: input.workspaceGid, permalink_url: `https://app.asana.com/0/${gid}` });
    this.sections.set(gid, [{ gid: this.id(), name: 'Untitled section' }]);
    this.writes.push(`create project ${input.name}`);
    return { gid, name: input.name, permalink_url: `https://app.asana.com/0/${gid}` };
  }
  async listSections(projectGid: string) {
    return clone(this.sections.get(projectGid) ?? []);
  }
  async createSection(projectGid: string, name: string) {
    const s = { gid: this.id(), name };
    this.sections.get(projectGid)!.push(s);
    this.writes.push(`create section ${name}`);
    return clone(s);
  }
  async renameSection(sectionGid: string, name: string) {
    const s = [...this.sections.values()].flat().find((x) => x.gid === sectionGid)!;
    s.name = name;
    this.writes.push(`rename section → ${name}`);
  }
  async moveSection(projectGid: string, sectionGid: string, where: { beforeSection?: string; afterSection?: string }) {
    const list = this.sections.get(projectGid)!;
    const [s] = list.splice(list.findIndex((x) => x.gid === sectionGid), 1);
    const anchor = list.findIndex((x) => x.gid === (where.beforeSection ?? where.afterSection));
    list.splice(where.beforeSection ? anchor : anchor + 1, 0, s);
    this.writes.push(`move section ${s.name}`);
  }
  async listWorkspaceCustomFields() {
    this.planCheck();
    return clone(this.workspaceFields);
  }
  async createCustomField(input: { workspaceGid: string; name: string; type: 'enum' | 'text'; options?: Array<{ name: string; color: string }> }) {
    this.planCheck();
    const def: AsanaFieldDef = {
      gid: this.id(),
      name: input.name,
      resource_subtype: input.type,
      enum_options: input.options?.map((o) => ({ gid: this.id(), name: o.name, enabled: true })),
    };
    this.workspaceFields.push(def);
    this.writes.push(`create field ${input.name}`);
    return clone(def);
  }
  async addCustomFieldToProject(projectGid: string, fieldGid: string) {
    this.planCheck();
    const def = this.workspaceFields.find((f) => f.gid === fieldGid)!;
    this.projectFields.set(projectGid, [...(this.projectFields.get(projectGid) ?? []), clone(def)]);
    this.writes.push(`add field ${def.name} to project`);
  }
}

export class FakeGitHub implements GitHubApi {
  readonly owner = 'tester';
  readonly repo = 'asana-sync-playground';
  writes: string[] = [];
  pulls = new Map<number, PullInfo>();
  reviews = new Map<number, ReviewInfo[]>();
  runs: WorkflowRunInfo[] = [];
  issues = new Map<number, IssueInfo>();
  branches = new Set<string>(['main']);
  private nextNumber = 1;
  private nextId = 1;
  private clock = Date.parse('2026-12-10T12:00:00Z');

  tick() {
    this.clock += 1000;
    return new Date(this.clock).toISOString();
  }

  // ---- test helpers (not writes by the tool) ----
  openPull(p: Partial<PullInfo> & { title: string; headRef: string }): PullInfo {
    const n = this.nextNumber++;
    const pull: PullInfo = {
      number: n,
      body: '',
      headSha: `sha-${n}-1`,
      draft: false,
      state: 'open',
      merged: false,
      htmlUrl: `https://github.com/${this.owner}/${this.repo}/pull/${n}`,
      requestedReviewers: [],
      updatedAt: this.tick(),
      ...p,
    };
    this.pulls.set(n, pull);
    return pull;
  }
  review(n: number, user: string, state: ReviewInfo['state']) {
    const list = this.reviews.get(n) ?? [];
    list.push({ id: this.nextId++, user, state, submittedAt: this.tick() });
    this.reviews.set(n, list);
    const p = this.pulls.get(n)!;
    p.requestedReviewers = p.requestedReviewers.filter((u) => u !== user);
  }
  ciRun(sha: string, status: string, conclusion: string | null = null, name = 'CI'): WorkflowRunInfo {
    const existing = this.runs.find((r) => r.headSha === sha && r.name === name && r.status !== 'completed');
    if (existing) {
      existing.status = status;
      existing.conclusion = conclusion;
      return existing;
    }
    const run = { id: this.nextId++, name, status, conclusion, headSha: sha, htmlUrl: `https://github.com/run/${this.nextId}`, createdAt: this.tick() };
    this.runs.push(run);
    return run;
  }
  addIssue(i: Partial<IssueInfo> & { title: string }): IssueInfo {
    const n = this.nextNumber++;
    const issue: IssueInfo = { number: n, body: '', state: 'open', htmlUrl: `https://github.com/${this.owner}/${this.repo}/issues/${n}`, labels: [], ...i };
    this.issues.set(n, issue);
    return issue;
  }

  // ---- GitHubApi ----
  async getPull(n: number) {
    return clone(this.pulls.get(n)!);
  }
  async listPulls(state: 'open' | 'closed', opts: { updatedSince?: Date } = {}) {
    return clone(
      [...this.pulls.values()].filter(
        (p) => p.state === state && (!opts.updatedSince || Date.parse(p.updatedAt ?? '0') >= opts.updatedSince.getTime()),
      ),
    );
  }
  async listReviews(n: number) {
    return clone(this.reviews.get(n) ?? []);
  }
  async latestWorkflowRun(name: string, sha: string) {
    const runs = this.runs.filter((r) => r.name === name && r.headSha === sha).sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
    return runs[0] ? clone(runs[0]) : null;
  }
  async pullsForCommit(sha: string) {
    return [...this.pulls.values()].filter((p) => p.headSha === sha && p.state === 'open').map((p) => p.number);
  }
  async getIssue(n: number) {
    if (this.pulls.has(n)) {
      const p = this.pulls.get(n)!;
      return { number: n, title: p.title, body: p.body, state: p.state, htmlUrl: p.htmlUrl, labels: [], isPull: true };
    }
    return { ...clone(this.issues.get(n)!), isPull: false };
  }
  async listIssues(state: 'open' | 'all') {
    return clone([...this.issues.values()].filter((i) => state === 'all' || i.state === 'open'));
  }
  async createIssue(input: { title: string; body: string; labels: string[] }) {
    const issue = this.addIssue({ title: input.title, body: input.body, labels: input.labels });
    this.writes.push(`create issue #${issue.number} ${input.title}`);
    return clone(issue);
  }
  async updateIssue(n: number, data: { state?: 'open' | 'closed'; body?: string }) {
    Object.assign(this.issues.get(n)!, data);
    this.writes.push(`update issue #${n} ${JSON.stringify(data)}`);
  }
  async getDefaultBranch() {
    return { name: 'main', sha: 'main-sha' };
  }
  async branchExists(name: string) {
    return this.branches.has(name);
  }
  async createBranch(name: string) {
    this.branches.add(name);
    this.writes.push(`create branch ${name}`);
  }
  branchUrl(name: string) {
    return `https://github.com/${this.owner}/${this.repo}/tree/${name}`;
  }
}

export function testConfig(over: Partial<SyncConfig> = {}): SyncConfig {
  return {
    projectId: PROJECT,
    sections: { ...SECTION_IDS },
    ciWorkflow: 'CI',
    labels: { createTask: 'asana', fromAsana: 'from-asana' },
    customFields: 'auto',
    dryRun: false,
    ignoreActors: ['github-actions[bot]'],
    reconcileClosedWithinHours: 2,
    ...over,
  };
}

export function world(over: Partial<SyncConfig> = {}) {
  const asana = new FakeAsana();
  const gh = new FakeGitHub();
  const config = testConfig(over);
  /** A fresh context per "workflow run", like the real thing. */
  const ctx = (extra: Partial<SyncConfig> = {}): Ctx => ({
    asana,
    gh,
    config: { ...config, ...extra },
    log: new ActionLog(),
    now: () => new Date('2026-12-10T12:30:00Z'),
    info: () => {},
  });
  const writes = () => [...asana.writes, ...gh.writes];
  return { asana, gh, config, ctx, writes };
}
