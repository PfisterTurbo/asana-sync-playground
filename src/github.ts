// The few GitHub calls the tool needs, behind a small interface so tests can fake them.
import type { getOctokit } from '@actions/github';

type Octokit = ReturnType<typeof getOctokit>;

export interface PullInfo {
  number: number;
  title: string;
  body: string | null;
  headRef: string;
  headSha: string;
  draft: boolean;
  state: 'open' | 'closed';
  merged: boolean;
  htmlUrl: string;
  requestedReviewers: string[];
  updatedAt?: string;
}

export interface ReviewInfo {
  id: number;
  user: string;
  state: string; // APPROVED | CHANGES_REQUESTED | COMMENTED | DISMISSED | PENDING
  submittedAt?: string | null;
}

export interface WorkflowRunInfo {
  id: number;
  name: string;
  status: string; // requested | queued | in_progress | waiting | completed
  conclusion: string | null;
  headSha: string;
  htmlUrl: string;
  createdAt: string;
}

export interface IssueInfo {
  number: number;
  title: string;
  body: string | null;
  state: 'open' | 'closed';
  htmlUrl: string;
  labels: string[];
}

export interface GitHubApi {
  readonly owner: string;
  readonly repo: string;
  getPull(n: number): Promise<PullInfo>;
  listPulls(state: 'open' | 'closed', opts?: { updatedSince?: Date }): Promise<PullInfo[]>;
  listReviews(n: number): Promise<ReviewInfo[]>;
  latestWorkflowRun(workflowName: string, headSha: string): Promise<WorkflowRunInfo | null>;
  pullsForCommit(sha: string): Promise<number[]>;
  getIssue(n: number): Promise<IssueInfo & { isPull: boolean }>;
  /** Issues only (pull requests are left out). */
  listIssues(state: 'open' | 'all'): Promise<IssueInfo[]>;
  createIssue(input: { title: string; body: string; labels: string[] }): Promise<IssueInfo>;
  updateIssue(n: number, data: { state?: 'open' | 'closed'; body?: string }): Promise<void>;
  getDefaultBranch(): Promise<{ name: string; sha: string }>;
  branchExists(name: string): Promise<boolean>;
  createBranch(name: string, sha: string): Promise<void>;
  branchUrl(name: string): string;
}

const mapPull = (p: any): PullInfo => ({
  number: p.number,
  title: p.title ?? '',
  body: p.body ?? null,
  headRef: p.head?.ref ?? '',
  headSha: p.head?.sha ?? '',
  draft: !!p.draft,
  state: p.state,
  merged: !!p.merged_at || !!p.merged,
  htmlUrl: p.html_url,
  requestedReviewers: (p.requested_reviewers ?? []).map((u: any) => u.login),
  updatedAt: p.updated_at,
});

const mapIssue = (i: any): IssueInfo => ({
  number: i.number,
  title: i.title ?? '',
  body: i.body ?? null,
  state: i.state,
  htmlUrl: i.html_url,
  labels: (i.labels ?? []).map((l: any) => (typeof l === 'string' ? l : l.name)),
});

export class OctokitGitHub implements GitHubApi {
  constructor(
    private octo: Octokit,
    readonly owner: string,
    readonly repo: string,
  ) {}

  private get r() {
    return { owner: this.owner, repo: this.repo };
  }

  async getPull(n: number) {
    return mapPull((await this.octo.rest.pulls.get({ ...this.r, pull_number: n })).data);
  }

  async listPulls(state: 'open' | 'closed', opts: { updatedSince?: Date } = {}) {
    const since = opts.updatedSince?.getTime();
    const all: any[] = await this.octo.paginate(
      this.octo.rest.pulls.list,
      { ...this.r, state, sort: 'updated', direction: 'desc', per_page: 100 },
      (resp: any, done: () => void) => {
        if (since && resp.data.some((p: any) => Date.parse(p.updated_at) < since)) done();
        return resp.data;
      },
    );
    return all.filter((p) => !since || Date.parse(p.updated_at) >= since).map(mapPull);
  }

  async listReviews(n: number) {
    const reviews: any[] = await this.octo.paginate(this.octo.rest.pulls.listReviews, {
      ...this.r,
      pull_number: n,
      per_page: 100,
    });
    return reviews.map((rv) => ({
      id: rv.id,
      user: rv.user?.login ?? 'unknown',
      state: rv.state,
      submittedAt: rv.submitted_at,
    }));
  }

  async latestWorkflowRun(workflowName: string, headSha: string) {
    const { data } = await this.octo.rest.actions.listWorkflowRunsForRepo({ ...this.r, head_sha: headSha, per_page: 50 });
    const runs = data.workflow_runs
      .filter((w: any) => w.name === workflowName)
      .sort((a: any, b: any) => Date.parse(b.created_at) - Date.parse(a.created_at));
    const w: any = runs[0];
    if (!w) return null;
    return {
      id: w.id,
      name: w.name,
      status: w.status,
      conclusion: w.conclusion,
      headSha: w.head_sha,
      htmlUrl: w.html_url,
      createdAt: w.created_at,
    };
  }

  async pullsForCommit(sha: string) {
    const { data } = await this.octo.rest.repos.listPullRequestsAssociatedWithCommit({ ...this.r, commit_sha: sha });
    return data.filter((p: any) => p.state === 'open').map((p: any) => p.number);
  }

  async getIssue(n: number) {
    const { data } = await this.octo.rest.issues.get({ ...this.r, issue_number: n });
    return { ...mapIssue(data), isPull: !!(data as any).pull_request };
  }

  async listIssues(state: 'open' | 'all') {
    const all: any[] = await this.octo.paginate(this.octo.rest.issues.listForRepo, { ...this.r, state, per_page: 100 });
    return all.filter((i) => !i.pull_request).map(mapIssue);
  }

  async createIssue(input: { title: string; body: string; labels: string[] }) {
    return mapIssue((await this.octo.rest.issues.create({ ...this.r, ...input })).data);
  }

  async updateIssue(n: number, data: { state?: 'open' | 'closed'; body?: string }) {
    await this.octo.rest.issues.update({ ...this.r, issue_number: n, ...data });
  }

  async getDefaultBranch() {
    const { data: repo } = await this.octo.rest.repos.get(this.r);
    const { data: ref } = await this.octo.rest.git.getRef({ ...this.r, ref: `heads/${repo.default_branch}` });
    return { name: repo.default_branch, sha: ref.object.sha };
  }

  async branchExists(name: string) {
    try {
      await this.octo.rest.git.getRef({ ...this.r, ref: `heads/${name}` });
      return true;
    } catch (e: any) {
      if (e?.status === 404) return false;
      throw e;
    }
  }

  async createBranch(name: string, sha: string) {
    await this.octo.rest.git.createRef({ ...this.r, ref: `refs/heads/${name}`, sha });
  }

  branchUrl(name: string) {
    return `https://github.com/${this.owner}/${this.repo}/tree/${name}`;
  }
}
