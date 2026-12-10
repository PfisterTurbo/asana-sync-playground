// The run context, the action log (job summary) and the act() helper that
// every change goes through, so dry-run and the summary are handled in one place.
import type { AsanaApi, AsanaFieldDef } from './asana';
import type { GitHubApi } from './github';
import type { SyncConfig } from './config';

export type Outcome = 'done' | 'dry-run' | 'skipped' | 'error';

export interface LogEntry {
  target: string;
  action: string;
  outcome: Outcome;
}

export class ActionLog {
  entries: LogEntry[] = [];
  notes: string[] = [];

  record(target: string, action: string, outcome: Outcome) {
    this.entries.push({ target, action, outcome });
  }
  note(msg: string) {
    if (!this.notes.includes(msg)) this.notes.push(msg);
  }
  get hasErrors() {
    return this.entries.some((e) => e.outcome === 'error');
  }
  get changes() {
    return this.entries.filter((e) => e.outcome === 'done' || e.outcome === 'dry-run');
  }

  toMarkdown(title: string, dryRun: boolean, emptyText = 'Nothing to change — everything is already in sync.'): string {
    const esc = (s: string) => s.replace(/\|/g, '\\|').replace(/\n/g, '<br>');
    const icon: Record<Outcome, string> = { done: '✅ done', 'dry-run': '🧪 dry run', skipped: '⏭️ skipped', error: '❌ error' };
    const lines = [`## ${title}`, ''];
    if (dryRun) lines.push('> **Dry run** — nothing was changed. Each row shows what *would* have happened.', '');
    if (this.entries.length === 0) {
      lines.push(emptyText, '');
    } else {
      lines.push('| Where | What | Result |', '|---|---|---|');
      for (const e of this.entries) lines.push(`| ${esc(e.target)} | ${esc(e.action)} | ${icon[e.outcome]} |`);
      lines.push('');
    }
    if (this.notes.length) {
      lines.push('**Notes**', '');
      for (const n of this.notes) lines.push(`- ${n}`);
      lines.push('');
    }
    return lines.join('\n');
  }
}

export type FieldMode =
  | { kind: 'fields'; prStatus: AsanaFieldDef; tests: AsanaFieldDef; prLink: AsanaFieldDef }
  | { kind: 'backup'; reason: string };

export interface Ctx {
  asana: AsanaApi;
  gh: GitHubApi;
  config: SyncConfig;
  log: ActionLog;
  now: () => Date;
  info: (msg: string) => void;
  /** Cached after the first lookup in a run. */
  fieldMode?: FieldMode;
}

/** Run a change, or (in dry run) just record it. Every write goes through here. */
export async function act<T>(ctx: Ctx, target: string, action: string, fn: () => Promise<T>): Promise<T | undefined> {
  if (ctx.config.dryRun) {
    ctx.log.record(target, action, 'dry-run');
    ctx.info(`[dry run] ${target}: ${action}`);
    return undefined;
  }
  try {
    const result = await fn();
    ctx.log.record(target, action, 'done');
    ctx.info(`${target}: ${action}`);
    return result;
  } catch (e) {
    ctx.log.record(target, `${action} — failed: ${(e as Error).message}`, 'error');
    throw e;
  }
}
