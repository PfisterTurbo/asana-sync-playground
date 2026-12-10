// Read a PR's real current state from GitHub and make its linked Asana tasks match.
import type { Ctx } from './context';
import type { PullInfo, WorkflowRunInfo } from './github';
import { extractTaskIds } from './links';
import { ensurePrInfo } from './prinfo';
import { derivePrState, type DerivedState } from './state';
import { ensureComment, ensureCompleted, ensureSection, hasComment, inProject, loadTask } from './taskops';

export interface ReconcileOptions {
  /** Already-fetched PR (saves an API call). */
  pull?: PullInfo;
  /** CI run from a workflow_run event payload (fresher than the API). */
  ciRun?: WorkflowRunInfo;
}

export const linkedTaskIds = (p: PullInfo) => extractTaskIds(p.title, p.body, p.headRef);

async function pickCiRun(ctx: Ctx, pull: PullInfo, fromEvent?: WorkflowRunInfo): Promise<WorkflowRunInfo | null> {
  const live = await ctx.gh.latestWorkflowRun(ctx.config.ciWorkflow, pull.headSha);
  if (!fromEvent || fromEvent.headSha !== pull.headSha) return live;
  if (!live) return fromEvent;
  if (live.id === fromEvent.id) return live.status === 'completed' ? live : fromEvent;
  return Date.parse(live.createdAt) > Date.parse(fromEvent.createdAt) ? live : fromEvent;
}

export async function reconcilePr(ctx: Ctx, prNumber: number, opts: ReconcileOptions = {}): Promise<void> {
  const pull = opts.pull ?? (await ctx.gh.getPull(prNumber));
  const taskIds = linkedTaskIds(pull);
  if (!taskIds.length) {
    ctx.info(`PR #${pull.number} has no Asana link — nothing to do.`);
    return;
  }
  const reviews = await ctx.gh.listReviews(pull.number);
  const ciRun = await pickCiRun(ctx, pull, opts.ciRun);
  const state = derivePrState(pull, reviews, ciRun);
  for (const id of taskIds) await applyToTask(ctx, id, pull, state);
}

async function applyToTask(ctx: Ctx, taskId: string, pull: PullInfo, state: DerivedState) {
  const lt = await loadTask(ctx, taskId);
  if (!lt) return;
  if (!inProject(lt.task, ctx.config.projectId)) {
    ctx.log.record(lt.label, `linked from PR #${pull.number} but not in the sync project — left alone`, 'skipped');
    return;
  }
  const pr = `PR #${pull.number}`;

  for (const user of state.approvers) {
    await ensureComment(ctx, lt, `Approved by @${user} on ${pr}`, `👍 Approved by @${user} on ${pr}`);
  }

  if (state.merged) {
    // Apply the merge once. If someone later reopens the task in Asana on purpose,
    // the tool doesn't fight them (it ignores its own earlier change).
    const key = `Merged: ${pr}`;
    if (!hasComment(lt, key)) {
      await ensureSection(ctx, lt, 'done');
      await ensureCompleted(ctx, lt, true);
      await ensureComment(ctx, lt, key, `✅ Merged: ${pr} “${pull.title}” — ${pull.htmlUrl}`);
    }
  } else if (state.closedUnmerged) {
    await ensureComment(ctx, lt, `Closed without merging: ${pr}`, `⚪ Closed without merging: ${pr} — ${pull.htmlUrl}`);
  } else if (lt.task.completed) {
    ctx.info(`${lt.label} is already complete — not moving it.`);
  } else if (state.section) {
    await ensureSection(ctx, lt, state.section);
  }

  await ensurePrInfo(ctx, lt, { number: pull.number, url: pull.htmlUrl, status: state.prStatus, tests: state.tests });
}
