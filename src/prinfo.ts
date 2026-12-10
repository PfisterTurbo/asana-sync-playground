// Part C: PR info on each task, either in custom fields or in ONE pinned
// status comment that is edited in place ("backup mode").
import { isPlanError, type AsanaFieldDef } from './asana';
import { act, type Ctx, type FieldMode } from './context';
import type { LoadedTask } from './taskops';
import { FIELD_NAMES, type PrStatus, type TestsStatus } from './types';

export interface PrInfo {
  number: number;
  url: string;
  status: PrStatus;
  tests: TestsStatus | null;
}

export const STATUS_PREFIX = '🔗 PR #';
const SEP = ' · ';

export function statusLine(info: PrInfo): string {
  const parts = [`${STATUS_PREFIX}${info.number}`, info.status];
  if (info.tests) parts.push(`Tests ${info.tests.toLowerCase()}`);
  parts.push(info.url);
  return parts.join(SEP);
}

/** Split a status comment into its PR lines: [{number, status, tests, url}] */
export function parseStatusComment(text: string) {
  return text
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l.startsWith(STATUS_PREFIX))
    .map((l) => {
      const parts = l.split(SEP);
      const tests = parts.find((p) => p.startsWith('Tests '));
      return {
        number: Number(parts[0].slice(STATUS_PREFIX.length)),
        status: parts[1] ?? '',
        tests: tests ? tests.slice(6).replace(/^./, (c) => c.toUpperCase()) : null,
        url: parts[parts.length - 1],
      };
    });
}

export const isStatusComment = (text: string) => parseStatusComment(text).length > 0;

const byName = (defs: AsanaFieldDef[], name: string, type: string) =>
  defs.find((d) => d.name.trim().toLowerCase() === name.toLowerCase() && d.resource_subtype === type);

export async function getFieldMode(ctx: Ctx): Promise<FieldMode> {
  if (ctx.fieldMode) return ctx.fieldMode;
  const backup = (reason: string): FieldMode => {
    ctx.log.note(`PR info shown as one pinned status comment per task (backup mode): ${reason}.`);
    return (ctx.fieldMode = { kind: 'backup', reason });
  };
  if (ctx.config.customFields === 'off') return backup('customFields is set to "off"');

  let defs: AsanaFieldDef[];
  try {
    defs = await ctx.asana.getProjectCustomFields(ctx.config.projectId);
  } catch (e) {
    if (isPlanError(e)) return backup('Asana did not allow reading custom fields on this plan');
    throw e;
  }
  const prStatus = byName(defs, FIELD_NAMES.prStatus, 'enum');
  const tests = byName(defs, FIELD_NAMES.tests, 'enum');
  const prLink = byName(defs, FIELD_NAMES.prLink, 'text');
  if (!prStatus || !tests || !prLink) {
    return backup(
      'the project has no "PR status" / "Tests" / "PR link" fields (the Asana plan does not allow custom fields, or setup has not added them)',
    );
  }
  return (ctx.fieldMode = { kind: 'fields', prStatus, tests, prLink });
}

export async function ensurePrInfo(ctx: Ctx, lt: LoadedTask, info: PrInfo): Promise<void> {
  const mode = await getFieldMode(ctx);
  if (mode.kind === 'fields') {
    try {
      await writeFields(ctx, lt, info, mode);
      return;
    } catch (e) {
      if (!isPlanError(e)) throw e;
      // e.g. a trial ended: fall back to the status comment for the rest of this run
      ctx.fieldMode = { kind: 'backup', reason: 'Asana refused custom field updates (plan no longer allows them)' };
      ctx.log.note('Asana refused custom field updates (the plan may no longer allow them) — switched to the status comment.');
    }
  }
  await writeBackupComment(ctx, lt, info);
}

async function writeFields(ctx: Ctx, lt: LoadedTask, info: PrInfo, mode: Extract<FieldMode, { kind: 'fields' }>) {
  const current = new Map((lt.task.custom_fields ?? []).map((f) => [f.gid, f]));
  const updates: Record<string, string> = {};
  const described: string[] = [];

  const setEnum = (def: AsanaFieldDef, value: string) => {
    const opt = def.enum_options?.find((o) => o.name.toLowerCase() === value.toLowerCase() && o.enabled !== false);
    if (!opt) {
      ctx.log.note(`The "${def.name}" field has no "${value}" option — add it in Asana or rerun setup.`);
      return;
    }
    if (current.get(def.gid)?.enum_value?.gid !== opt.gid) {
      updates[def.gid] = opt.gid;
      described.push(`${def.name} = ${value}`);
    }
  };
  setEnum(mode.prStatus, info.status);
  if (info.tests) setEnum(mode.tests, info.tests);
  if ((current.get(mode.prLink.gid)?.text_value ?? '') !== info.url) {
    updates[mode.prLink.gid] = info.url;
    described.push(`${mode.prLink.name} = ${info.url}`);
  }
  if (!described.length) return;

  const action = `set fields: ${described.join(', ')}`;
  if (ctx.config.dryRun) {
    ctx.log.record(lt.label, action, 'dry-run');
    return;
  }
  try {
    await ctx.asana.updateTask(lt.task.gid, { custom_fields: updates });
  } catch (e) {
    if (!isPlanError(e)) ctx.log.record(lt.label, `${action} — failed: ${(e as Error).message}`, 'error');
    throw e; // plan errors are handled by the caller (switch to backup mode)
  }
  ctx.log.record(lt.label, action, 'done');
  {
    for (const [gid, value] of Object.entries(updates)) {
      const f = current.get(gid) ?? { gid, name: gid };
      if (gid === mode.prLink.gid) f.text_value = value;
      else f.enum_value = { gid: value };
      if (!current.has(gid)) (lt.task.custom_fields ??= []).push(f);
    }
  }
}

async function writeBackupComment(ctx: Ctx, lt: LoadedTask, info: PrInfo) {
  const line = statusLine(info);
  const existing = lt.comments.find((c) => isStatusComment(c.text));

  if (!existing) {
    const story = await act(ctx, lt.label, `add status comment "${line}"`, () => ctx.asana.addComment(lt.task.gid, line));
    if (story) {
      lt.comments.push(story);
      await pin(ctx, lt, story.gid);
      story.is_pinned = true;
    }
    return;
  }

  const lines = existing.text.split('\n').map((l) => l.trim()).filter(Boolean);
  const idx = lines.findIndex((l) => l.startsWith(`${STATUS_PREFIX}${info.number}${SEP}`));
  if (idx >= 0) lines[idx] = line;
  else lines.push(line);
  const newText = lines.join('\n');

  if (newText !== existing.text.trim()) {
    await act(ctx, lt.label, `edit status comment → "${line}"`, () =>
      ctx.asana.updateStory(existing.gid, { text: newText }),
    );
    if (!ctx.config.dryRun) existing.text = newText;
  }
  if (!existing.is_pinned) {
    await pin(ctx, lt, existing.gid);
    if (!ctx.config.dryRun) existing.is_pinned = true;
  }
}

/** Pinning is nice-to-have: if Asana refuses, note it and carry on. */
async function pin(ctx: Ctx, lt: LoadedTask, storyGid: string) {
  if (ctx.config.dryRun) {
    ctx.log.record(lt.label, 'pin the status comment', 'dry-run');
    return;
  }
  try {
    await ctx.asana.updateStory(storyGid, { is_pinned: true });
    ctx.log.record(lt.label, 'pin the status comment', 'done');
  } catch (e) {
    ctx.log.record(lt.label, `pin the status comment — Asana refused: ${(e as Error).message}`, 'skipped');
  }
}
