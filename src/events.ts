// Part A: GitHub → Asana, driven by the event that started the workflow.
import { act, type Ctx } from './context';
import type { IssueInfo, WorkflowRunInfo } from './github';
import { extractTaskIds } from './links';
import { reconcilePr } from './reconcile';
import { ensureCompleted, inProject, loadTask } from './taskops';

const PR_ACTIONS = new Set([
  'opened',
  'reopened',
  'ready_for_review',
  'converted_to_draft',
  'review_requested',
  'review_request_removed',
  'closed',
  'edited',
  'synchronize',
]);

export async function handleEvent(ctx: Ctx, eventName: string, payload: any): Promise<void> {
  const sender: string | undefined = payload?.sender?.login;
  if (sender && eventName !== 'workflow_run' && ctx.config.ignoreActors.includes(sender)) {
    ctx.log.note(`Ignored a ${eventName} event made by ${sender} (the tool's own account), so changes don't bounce back and forth.`);
    return;
  }

  switch (eventName) {
    case 'pull_request':
      if (!PR_ACTIONS.has(payload.action)) {
        ctx.info(`pull_request "${payload.action}" doesn't affect Asana — skipping.`);
        return;
      }
      return reconcilePr(ctx, payload.pull_request.number);

    case 'pull_request_review':
      return reconcilePr(ctx, payload.pull_request.number);

    case 'workflow_run':
      return handleWorkflowRun(ctx, payload);

    case 'issues':
      return handleIssue(ctx, payload);

    default:
      ctx.log.note(`Event "${eventName}" isn't handled by asana-sync.`);
  }
}

async function handleWorkflowRun(ctx: Ctx, payload: any) {
  const run = payload.workflow_run;
  const name: string = payload.workflow?.name ?? run?.name;
  if (name !== ctx.config.ciWorkflow) {
    ctx.info(`Workflow "${name}" isn't the CI workflow ("${ctx.config.ciWorkflow}") — skipping.`);
    return;
  }
  const info: WorkflowRunInfo = {
    id: run.id,
    name,
    status: run.status,
    conclusion: run.conclusion ?? null,
    headSha: run.head_sha,
    htmlUrl: run.html_url,
    createdAt: run.created_at,
  };
  let prs: number[] = (run.pull_requests ?? []).map((p: any) => p.number);
  if (!prs.length) prs = await ctx.gh.pullsForCommit(run.head_sha);
  for (const n of prs) await reconcilePr(ctx, n, { ciRun: info });
}

async function handleIssue(ctx: Ctx, payload: any) {
  const action: string = payload.action;
  const n: number = payload.issue.number;

  if (action === 'labeled') {
    if (payload.label?.name !== ctx.config.labels.createTask) {
      ctx.info(`Label "${payload.label?.name}" isn't "${ctx.config.labels.createTask}" — skipping.`);
      return;
    }
    const issue = await ctx.gh.getIssue(n); // fresh copy: a previous run may already have linked it
    if (issue.isPull) return;
    if (extractTaskIds(issue.title, issue.body).length) {
      ctx.info(`Issue #${n} is already linked to an Asana task — not creating another.`);
      return;
    }
    return createTaskFromIssue(ctx, issue);
  }

  if (action === 'closed' || action === 'reopened') {
    const issue = await ctx.gh.getIssue(n);
    for (const id of extractTaskIds(issue.title, issue.body)) {
      const lt = await loadTask(ctx, id);
      if (!lt) continue;
      if (!inProject(lt.task, ctx.config.projectId)) {
        ctx.log.record(lt.label, `linked from issue #${n} but not in the sync project — left alone`, 'skipped');
        continue;
      }
      await ensureCompleted(ctx, lt, action === 'closed');
    }
    return;
  }

  ctx.info(`issues "${action}" doesn't affect Asana — skipping.`);
}

export async function createTaskFromIssue(ctx: Ctx, issue: IssueInfo) {
  const target = `Issue #${issue.number}`;
  const notes = `Created from GitHub issue #${issue.number}: ${issue.htmlUrl}\n\n${(issue.body ?? '').slice(0, 4000)}`.trim();
  const task = await act(ctx, target, `create Asana task "${issue.title}" in Backlog`, async () => {
    const t = await ctx.asana.createTask({ projectGid: ctx.config.projectId, name: issue.title, notes });
    await ctx.asana.addTaskToSection(ctx.config.sections.backlog, t.gid);
    return t;
  });
  const link = task?.permalink_url ?? '(link to the new task)';
  const body = `${(issue.body ?? '').trimEnd()}\n\n---\n🔗 Asana task: ${link}`.trimStart();
  await act(ctx, target, 'add the Asana task link to the issue description', () =>
    ctx.gh.updateIssue(issue.number, { body }),
  );
}
