// Small Asana REST API client (https://developers.asana.com/reference).
// Retries 429 (honouring Retry-After) and 5xx/network errors with backoff.
// The token is only ever placed in the Authorization header; it is never
// included in errors or log lines.

export interface AsanaRef {
  gid: string;
  name?: string;
}

export interface AsanaCustomFieldValue {
  gid: string;
  name: string;
  resource_subtype?: string;
  enum_value?: AsanaRef | null;
  text_value?: string | null;
}

export interface AsanaTask {
  gid: string;
  name: string;
  completed: boolean;
  notes?: string;
  permalink_url?: string;
  created_at?: string;
  memberships?: Array<{ project: AsanaRef; section?: AsanaRef | null }>;
  custom_fields?: AsanaCustomFieldValue[];
}

export interface AsanaStory {
  gid: string;
  resource_subtype: string; // 'comment_added' for comments
  text: string;
  is_pinned?: boolean;
  created_at?: string;
}

export interface AsanaFieldDef {
  gid: string;
  name: string;
  resource_subtype: string; // 'enum' | 'text' | ...
  enum_options?: Array<{ gid: string; name: string; enabled?: boolean }>;
}

export interface AsanaWorkspace {
  gid: string;
  name: string;
  is_organization?: boolean;
}

export interface AsanaProject {
  gid: string;
  name: string;
  permalink_url?: string;
}

export interface AsanaApi {
  // --- used by sync ---
  getTask(gid: string): Promise<AsanaTask>;
  updateTask(gid: string, data: { completed?: boolean; custom_fields?: Record<string, string | null> }): Promise<void>;
  addTaskToSection(sectionGid: string, taskGid: string): Promise<void>;
  createTask(input: { projectGid: string; name: string; notes: string }): Promise<AsanaTask>;
  listComments(taskGid: string): Promise<AsanaStory[]>;
  addComment(taskGid: string, text: string): Promise<AsanaStory>;
  updateStory(storyGid: string, data: { text?: string; is_pinned?: boolean }): Promise<void>;
  listSectionTasks(sectionGid: string): Promise<AsanaTask[]>;
  listProjectTasks(projectGid: string, opts?: { incompleteOnly?: boolean }): Promise<AsanaTask[]>;
  getProjectCustomFields(projectGid: string): Promise<AsanaFieldDef[]>;
  // --- used by setup ---
  getMe(): Promise<{ gid: string; name: string; workspaces: AsanaWorkspace[] }>;
  getWorkspace(gid: string): Promise<AsanaWorkspace>;
  listMyTeams(workspaceGid: string): Promise<AsanaRef[]>;
  listProjects(workspaceGid: string): Promise<AsanaProject[]>;
  getProject(gid: string): Promise<AsanaProject>;
  createProject(input: { workspaceGid: string; teamGid?: string; name: string }): Promise<AsanaProject>;
  listSections(projectGid: string): Promise<AsanaRef[]>;
  createSection(projectGid: string, name: string): Promise<AsanaRef>;
  renameSection(sectionGid: string, name: string): Promise<void>;
  moveSection(projectGid: string, sectionGid: string, where: { beforeSection?: string; afterSection?: string }): Promise<void>;
  listWorkspaceCustomFields(workspaceGid: string): Promise<AsanaFieldDef[]>;
  createCustomField(input: {
    workspaceGid: string;
    name: string;
    type: 'enum' | 'text';
    options?: Array<{ name: string; color: string }>;
  }): Promise<AsanaFieldDef>;
  addCustomFieldToProject(projectGid: string, fieldGid: string): Promise<void>;
}

export class AsanaError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
    this.name = 'AsanaError';
  }
}

/** True when Asana says the feature needs a paid plan (or the token can't do it). */
export function isPlanError(e: unknown): boolean {
  return e instanceof AsanaError && (e.status === 402 || e.status === 403);
}

export interface RetryInfo {
  path: string;
  status: number | string;
  attempt: number;
  waitMs: number;
}

export interface AsanaClientOptions {
  token: string;
  baseUrl?: string;
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  maxAttempts?: number;
  onRetry?: (info: RetryInfo) => void;
}

const TASK_FIELDS = [
  'gid',
  'name',
  'completed',
  'notes',
  'permalink_url',
  'created_at',
  'memberships.project.gid',
  'memberships.section.gid',
  'memberships.section.name',
  'custom_fields.gid',
  'custom_fields.name',
  'custom_fields.resource_subtype',
  'custom_fields.enum_value.gid',
  'custom_fields.enum_value.name',
  'custom_fields.text_value',
].join(',');
const LIST_TASK_FIELDS = 'gid,name,completed,notes,permalink_url,created_at';
const STORY_FIELDS = 'gid,resource_subtype,text,is_pinned,created_at';
const FIELD_DEF_FIELDS = 'gid,name,resource_subtype,enum_options.gid,enum_options.name,enum_options.enabled';

const sleepReal = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export class AsanaClient implements AsanaApi {
  readonly #token: string; // private field: not visible to JSON.stringify or console.log
  private baseUrl: string;
  private fetchFn: typeof fetch;
  private sleep: (ms: number) => Promise<void>;
  private maxAttempts: number;
  private onRetry?: (info: RetryInfo) => void;

  constructor(opts: AsanaClientOptions) {
    this.#token = opts.token;
    this.baseUrl = opts.baseUrl ?? 'https://app.asana.com/api/1.0';
    this.fetchFn = opts.fetch ?? fetch;
    this.sleep = opts.sleep ?? sleepReal;
    this.maxAttempts = opts.maxAttempts ?? 6;
    this.onRetry = opts.onRetry;
  }

  async request<T = any>(
    method: string,
    path: string,
    opts: { query?: Record<string, string | undefined>; body?: unknown } = {},
  ): Promise<{ data: T; next_page?: { offset: string } | null }> {
    const url = new URL(this.baseUrl + path);
    for (const [k, v] of Object.entries(opts.query ?? {})) if (v !== undefined) url.searchParams.set(k, v);

    for (let attempt = 1; ; attempt++) {
      let res: Response | undefined;
      let networkError: unknown;
      try {
        res = await this.fetchFn(url.toString(), {
          method,
          headers: {
            Authorization: `Bearer ${this.#token}`,
            Accept: 'application/json',
            ...(opts.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
          },
          body: opts.body !== undefined ? JSON.stringify({ data: opts.body }) : undefined,
        });
      } catch (e) {
        networkError = e;
      }

      const retryable = networkError !== undefined || res!.status === 429 || res!.status >= 500;
      if (retryable && attempt < this.maxAttempts) {
        let waitMs = Math.min(1000 * 2 ** (attempt - 1), 30_000);
        const ra = res?.headers.get('retry-after');
        if (ra && !Number.isNaN(Number(ra))) waitMs = Math.min(Math.ceil(Number(ra) * 1000), 120_000);
        this.onRetry?.({ path, status: res ? res.status : 'network error', attempt, waitMs });
        await this.sleep(waitMs);
        continue;
      }
      if (networkError !== undefined) {
        throw new AsanaError(0, `Asana ${method} ${path} failed: network error`);
      }
      if (!res!.ok) {
        let detail = res!.statusText;
        try {
          const body = (await res!.json()) as { errors?: Array<{ message?: string }> };
          if (body.errors?.length) detail = body.errors.map((e) => e.message).join('; ');
        } catch {
          /* ignore */
        }
        throw new AsanaError(res!.status, `Asana ${method} ${path} → ${res!.status}: ${detail}`);
      }
      if (res!.status === 204) return { data: undefined as T };
      return (await res!.json()) as { data: T; next_page?: { offset: string } | null };
    }
  }

  async paginate<T = any>(path: string, query: Record<string, string | undefined>): Promise<T[]> {
    const out: T[] = [];
    let offset: string | undefined;
    do {
      const page = await this.request<T[]>('GET', path, { query: { ...query, limit: '100', offset } });
      out.push(...(page.data ?? []));
      offset = page.next_page?.offset;
    } while (offset);
    return out;
  }

  // --- sync ---
  async getTask(gid: string) {
    return (await this.request<AsanaTask>('GET', `/tasks/${gid}`, { query: { opt_fields: TASK_FIELDS } })).data;
  }
  async updateTask(gid: string, data: { completed?: boolean; custom_fields?: Record<string, string | null> }) {
    await this.request('PUT', `/tasks/${gid}`, { body: data, query: { opt_fields: 'gid' } });
  }
  async addTaskToSection(sectionGid: string, taskGid: string) {
    await this.request('POST', `/sections/${sectionGid}/addTask`, { body: { task: taskGid } });
  }
  async createTask(input: { projectGid: string; name: string; notes: string }) {
    const body = { name: input.name, notes: input.notes, projects: [input.projectGid] };
    return (await this.request<AsanaTask>('POST', '/tasks', { body, query: { opt_fields: TASK_FIELDS } })).data;
  }
  async listComments(taskGid: string) {
    const stories = await this.paginate<AsanaStory>(`/tasks/${taskGid}/stories`, { opt_fields: STORY_FIELDS });
    return stories.filter((s) => s.resource_subtype === 'comment_added');
  }
  async addComment(taskGid: string, text: string) {
    return (
      await this.request<AsanaStory>('POST', `/tasks/${taskGid}/stories`, {
        body: { text },
        query: { opt_fields: STORY_FIELDS },
      })
    ).data;
  }
  async updateStory(storyGid: string, data: { text?: string; is_pinned?: boolean }) {
    await this.request('PUT', `/stories/${storyGid}`, { body: data, query: { opt_fields: 'gid' } });
  }
  async listSectionTasks(sectionGid: string) {
    return this.paginate<AsanaTask>('/tasks', { section: sectionGid, opt_fields: LIST_TASK_FIELDS });
  }
  async listProjectTasks(projectGid: string, opts: { incompleteOnly?: boolean } = {}) {
    return this.paginate<AsanaTask>('/tasks', {
      project: projectGid,
      opt_fields: LIST_TASK_FIELDS,
      completed_since: opts.incompleteOnly ? 'now' : undefined,
    });
  }
  async getProjectCustomFields(projectGid: string) {
    const settings = await this.paginate<{ custom_field: AsanaFieldDef }>(
      `/projects/${projectGid}/custom_field_settings`,
      { opt_fields: FIELD_DEF_FIELDS.split(',').map((f) => `custom_field.${f}`).join(',') },
    );
    return settings.map((s) => s.custom_field);
  }

  // --- setup ---
  async getMe() {
    return (
      await this.request('GET', '/users/me', { query: { opt_fields: 'gid,name,workspaces.gid,workspaces.name' } })
    ).data as { gid: string; name: string; workspaces: AsanaWorkspace[] };
  }
  async getWorkspace(gid: string) {
    return (await this.request<AsanaWorkspace>('GET', `/workspaces/${gid}`, { query: { opt_fields: 'gid,name,is_organization' } })).data;
  }
  async listMyTeams(workspaceGid: string) {
    return this.paginate<AsanaRef>('/users/me/teams', { organization: workspaceGid, opt_fields: 'gid,name' });
  }
  async listProjects(workspaceGid: string) {
    return this.paginate<AsanaProject>('/projects', { workspace: workspaceGid, archived: 'false', opt_fields: 'gid,name,permalink_url' });
  }
  async getProject(gid: string) {
    return (await this.request<AsanaProject>('GET', `/projects/${gid}`, { query: { opt_fields: 'gid,name,permalink_url' } })).data;
  }
  async createProject(input: { workspaceGid: string; teamGid?: string; name: string }) {
    const body: Record<string, unknown> = { name: input.name, workspace: input.workspaceGid, default_view: 'board' };
    if (input.teamGid) body.team = input.teamGid;
    return (await this.request<AsanaProject>('POST', '/projects', { body, query: { opt_fields: 'gid,name,permalink_url' } })).data;
  }
  async listSections(projectGid: string) {
    return this.paginate<AsanaRef>(`/projects/${projectGid}/sections`, { opt_fields: 'gid,name' });
  }
  async createSection(projectGid: string, name: string) {
    return (await this.request<AsanaRef>('POST', `/projects/${projectGid}/sections`, { body: { name } })).data;
  }
  async renameSection(sectionGid: string, name: string) {
    await this.request('PUT', `/sections/${sectionGid}`, { body: { name } });
  }
  async moveSection(projectGid: string, sectionGid: string, where: { beforeSection?: string; afterSection?: string }) {
    const body: Record<string, string> = { section: sectionGid };
    if (where.beforeSection) body.before_section = where.beforeSection;
    if (where.afterSection) body.after_section = where.afterSection;
    await this.request('POST', `/projects/${projectGid}/sections/insert`, { body });
  }
  async listWorkspaceCustomFields(workspaceGid: string) {
    return this.paginate<AsanaFieldDef>(`/workspaces/${workspaceGid}/custom_fields`, { opt_fields: FIELD_DEF_FIELDS });
  }
  async createCustomField(input: {
    workspaceGid: string;
    name: string;
    type: 'enum' | 'text';
    options?: Array<{ name: string; color: string }>;
  }) {
    const body: Record<string, unknown> = { workspace: input.workspaceGid, name: input.name, resource_subtype: input.type };
    if (input.options) body.enum_options = input.options;
    return (await this.request<AsanaFieldDef>('POST', '/custom_fields', { body, query: { opt_fields: FIELD_DEF_FIELDS } })).data;
  }
  async addCustomFieldToProject(projectGid: string, fieldGid: string) {
    await this.request('POST', `/projects/${projectGid}/addCustomFieldSetting`, { body: { custom_field: fieldGid } });
  }
}
