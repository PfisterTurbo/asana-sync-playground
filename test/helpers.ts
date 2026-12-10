import type { Ctx } from '../src/context';
import type { SyncConfig } from '../src/config';
import { handleEvent } from '../src/events';
import type { PullInfo, WorkflowRunInfo } from '../src/github';
import { runSync } from '../src/run';
import type { world } from './fakes';

type World = ReturnType<typeof world>;

export async function send(w: World, eventName: string, payload: any, over: Partial<SyncConfig> = {}): Promise<Ctx> {
  const ctx = w.ctx(over);
  await handleEvent(ctx, eventName, payload);
  return ctx;
}

export const prEvent = (action: string, pull: PullInfo, sender = 'tyler') =>
  ['pull_request', { action, pull_request: { number: pull.number }, sender: { login: sender } }] as const;

export const reviewEvent = (pull: PullInfo, sender = 'reviewer') =>
  ['pull_request_review', { action: 'submitted', pull_request: { number: pull.number }, sender: { login: sender } }] as const;

export const runEvent = (run: WorkflowRunInfo, prs: number[], action?: string) =>
  [
    'workflow_run',
    {
      action: action ?? (run.status === 'completed' ? 'completed' : run.status === 'in_progress' ? 'in_progress' : 'requested'),
      workflow: { name: run.name },
      workflow_run: {
        id: run.id, name: run.name, status: run.status, conclusion: run.conclusion, head_sha: run.headSha,
        html_url: run.htmlUrl, created_at: run.createdAt, pull_requests: prs.map((number) => ({ number })),
      },
      sender: { login: 'tyler' },
    },
  ] as const;

export const issueEvent = (action: string, number: number, extra: Record<string, unknown> = {}, sender = 'tyler') =>
  ['issues', { action, issue: { number }, sender: { login: sender }, ...extra }] as const;

export async function poll(w: World, over: Partial<SyncConfig> = {}, prNumber?: number): Promise<Ctx> {
  const ctx = w.ctx(over);
  await runSync(ctx, { eventName: prNumber ? 'workflow_dispatch' : 'schedule', payload: {}, prNumber });
  return ctx;
}

/** Simulate a GitHub UI action: change the PR and bump its updated time. */
export function edit(w: World, pull: PullInfo, change: Partial<PullInfo>) {
  Object.assign(w.gh.pulls.get(pull.number)!, change, { updatedAt: w.gh.tick() });
}
