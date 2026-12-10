// Part B: Asana → GitHub. Runs every 15 minutes and on manual runs.
import type { AsanaTask } from './asana';
import { act, type Ctx } from './context';
import type { IssueInfo } from './github';
import { branchNameFor, extractTaskIds } from './links';
import { linkedTaskIds, reconcilePr } from './reconcile';
import { inProject, taskLabel } from './taskops';

export async function pollAsana(ctx: Ctx): Promise<void> {
  const issues = await ctx.gh.listIssues('all');
  const linked = new Set<string>();
  for (const i of issues) for (const id of extractTaskIds(i.title, i.body)) linked.add(id);

  await guard(ctx, 'Ready for dev → GitHub issues', () => createIssuesForReadyTasks(ctx, linked));
  await guard(ctx, 'Completed tasks → close issues', () => closeIssuesForCompletedTasks(ctx, issues));
  await reconcileAll(ctx);
}

/** Keep going after one part fails; the failure shows up in the summary. */
async function guard(ctx: Ctx, what: string, fn: () => Promise<void>) {
  const errorsBefore = ctx.log.entries.filter((x) => x.outcome === 'error').length;
  try {
    await fn();
  } catch (e) {
    // act() already logged failed writes; log failed reads here
    if (ctx.log.entries.filter((x) => x.outcome === 'error').length === errorsBefore) {
      ctx.log.record(what, `failed: ${(e as Error).message}`, 'error');
    }
  }
}

async function createIssuesForReadyTasks(ctx: Ctx, linked: Set<string>) {
  const { owner, repo } = ctx.gh;
  const issueUrl = new RegExp(`github\\.com/${owner}/${repo}/issues/\\d+`, 'i');
  const tasks = await ctx.asana.listSectionTasks(ctx.config.sections.readyForDev);
  for (const t of tasks) {
    if (t.completed || linked.has(t.gid) || issueUrl.test(t.notes ?? '')) continue;
    const comments = await ctx.asana.listComments(t.gid);
    if (comments.some((c) => issueUrl.test(c.text))) continue;
    await guard(ctx, taskLabel(t), () => createIssueAndBranch(ctx, t));
  }
}

async function createIssueAndBranch(ctx: Ctx, t: AsanaTask) {
  const label = taskLabel(t);
  const branch = branchNameFor(t.gid, t.name);
  const def = await ctx.gh.getDefaultBranch();
  if (!(await ctx.gh.branchExists(branch))) {
    await act(ctx, `Branch ${branch}`, `create from ${def.name}`, () => ctx.gh.createBranch(branch, def.sha));
  }
  const body = [
    `Asana task: ${t.permalink_url ?? `https://app.asana.com/0/0/${t.gid}`}`,
    '',
    `Branch: \`${branch}\` — open your pull request from this branch and it links to the task automatically.`,
    t.notes ? `\n${t.notes}` : '',
  ].join('\n');
  const issue = await act(ctx, label, `create GitHub issue "${t.name}"`, () =>
    ctx.gh.createIssue({ title: t.name, body, labels: [ctx.config.labels.fromAsana] }),
  );
  const issueText = issue ? `#${issue.number}: ${issue.htmlUrl}` : '(new issue)';
  const text = `🔗 GitHub issue ${issueText}\n🌿 Branch ${branch}: ${ctx.gh.branchUrl(branch)}`;
  await act(ctx, label, 'comment with the issue and branch links', () => ctx.asana.addComment(t.gid, text));
}

async function closeIssuesForCompletedTasks(ctx: Ctx, issues: IssueInfo[]) {
  const cache = new Map<string, AsanaTask | null>();
  const get = async (id: string) => {
    if (!cache.has(id)) {
      try {
        cache.set(id, await ctx.asana.getTask(id));
      } catch {
        cache.set(id, null); // not readable with this token: leave it alone
      }
    }
    return cache.get(id)!;
  };
  for (const issue of issues.filter((i) => i.state === 'open')) {
    for (const id of extractTaskIds(issue.title, issue.body)) {
      const task = await get(id);
      if (!task || !task.completed || !inProject(task, ctx.config.projectId)) continue;
      await act(ctx, `Issue #${issue.number}`, `close (Asana task "${task.name}" is complete)`, () =>
        ctx.gh.updateIssue(issue.number, { state: 'closed' }),
      );
      break;
    }
  }
}

/** Re-check every open linked PR (and ones closed in the last few hours, in case an event was missed). */
export async function reconcileAll(ctx: Ctx) {
  const open = await ctx.gh.listPulls('open');
  const since = new Date(ctx.now().getTime() - ctx.config.reconcileClosedWithinHours * 3600_000);
  const closed = await ctx.gh.listPulls('closed', { updatedSince: since });
  for (const pull of [...open, ...closed]) {
    if (!linkedTaskIds(pull).length) continue;
    await guard(ctx, `PR #${pull.number}`, () => reconcilePr(ctx, pull.number, { pull }));
  }
}
