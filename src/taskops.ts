// Idempotent "make sure" helpers for one Asana task. Each one checks first and
// only writes when something is actually different.
import { AsanaError, type AsanaStory, type AsanaTask } from './asana';
import { act, type Ctx } from './context';
import { SECTION_NAMES, type SectionKey } from './types';

export interface LoadedTask {
  task: AsanaTask;
  comments: AsanaStory[];
  label: string;
}

export const taskLabel = (t: { name: string }) => `Asana "${t.name}"`;

export function inProject(task: AsanaTask, projectGid: string): boolean {
  return !!task.memberships?.some((m) => m.project?.gid === projectGid);
}

export function sectionIn(task: AsanaTask, projectGid: string): string | null {
  return task.memberships?.find((m) => m.project?.gid === projectGid)?.section?.gid ?? null;
}

/** Fetch a task and its comments. Returns null (and notes why) if it can't be read. */
export async function loadTask(ctx: Ctx, gid: string): Promise<LoadedTask | null> {
  try {
    const task = await ctx.asana.getTask(gid);
    const comments = await ctx.asana.listComments(gid);
    return { task, comments, label: taskLabel(task) };
  } catch (e) {
    if (e instanceof AsanaError && (e.status === 404 || e.status === 403)) {
      ctx.log.record(`Asana task ${gid}`, `can't be read with this token (${e.status}) — left alone`, 'skipped');
      return null;
    }
    throw e;
  }
}

export function hasComment(lt: LoadedTask, key: string): boolean {
  return lt.comments.some((c) => c.text.includes(key));
}

export async function ensureSection(ctx: Ctx, lt: LoadedTask, key: SectionKey): Promise<boolean> {
  const want = ctx.config.sections[key];
  if (sectionIn(lt.task, ctx.config.projectId) === want) return false;
  await act(ctx, lt.label, `move to "${SECTION_NAMES[key]}"`, () => ctx.asana.addTaskToSection(want, lt.task.gid));
  if (!ctx.config.dryRun) {
    const m = lt.task.memberships?.find((x) => x.project?.gid === ctx.config.projectId);
    if (m) m.section = { gid: want, name: SECTION_NAMES[key] };
  }
  return true;
}

export async function ensureCompleted(ctx: Ctx, lt: LoadedTask, completed: boolean): Promise<boolean> {
  if (lt.task.completed === completed) return false;
  await act(ctx, lt.label, completed ? 'mark complete' : 'reopen (mark incomplete)', () =>
    ctx.asana.updateTask(lt.task.gid, { completed }),
  );
  if (!ctx.config.dryRun) lt.task.completed = completed;
  return true;
}

/** Post a comment unless one containing `key` is already there. */
export async function ensureComment(ctx: Ctx, lt: LoadedTask, key: string, text: string): Promise<boolean> {
  if (hasComment(lt, key)) return false;
  const story = await act(ctx, lt.label, `comment: "${text}"`, () => ctx.asana.addComment(lt.task.gid, text));
  if (story) lt.comments.push(story);
  return true;
}
