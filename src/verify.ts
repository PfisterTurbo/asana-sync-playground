// asana-verify workflow: read one task and check it matches what we expect.
import type { AsanaApi, AsanaTask } from './asana';
import type { SyncConfig } from './config';
import { isStatusComment, parseStatusComment } from './prinfo';
import { FIELD_NAMES } from './types';

export interface VerifyExpect {
  section?: string;
  completed?: string; // 'true' | 'false'
  prStatus?: string;
  tests?: string;
  prLink?: string;
  comment?: string; // some comment must contain this text
}

export interface VerifyRow {
  check: string;
  expected: string;
  actual: string;
  pass: boolean;
}

export async function findTask(asana: AsanaApi, config: SyncConfig, ref: string): Promise<AsanaTask> {
  if (/^\d+$/.test(ref.trim())) return asana.getTask(ref.trim());
  const all = await asana.listProjectTasks(config.projectId);
  const matches = all
    .filter((t) => t.name.trim().toLowerCase() === ref.trim().toLowerCase())
    .sort((a, b) => Number(a.completed) - Number(b.completed) || Date.parse(b.created_at ?? '0') - Date.parse(a.created_at ?? '0'));
  if (!matches.length) throw new Error(`No task named "${ref}" in the sync project.`);
  return asana.getTask(matches[0].gid);
}

const norm = (s: string | null | undefined) => (s ?? '').trim().toLowerCase();

export async function runVerify(asana: AsanaApi, config: SyncConfig, ref: string, expect: VerifyExpect) {
  const task = await findTask(asana, config, ref);
  const comments = await asana.listComments(task.gid);
  const rows: VerifyRow[] = [];
  const check = (name: string, expected: string | undefined, actual: string, pass?: boolean) => {
    if (expected === undefined || expected === '') return;
    rows.push({ check: name, expected, actual: actual || '(empty)', pass: pass ?? norm(expected) === norm(actual) });
  };

  const membership = task.memberships?.find((m) => m.project?.gid === config.projectId);
  check('Section', expect.section, membership?.section?.name ?? '(not in project)');
  check('Completed', expect.completed, String(task.completed));

  const field = (name: string) => task.custom_fields?.find((f) => norm(f.name) === norm(name));
  const statusLines = comments.filter((c) => isStatusComment(c.text)).flatMap((c) => parseStatusComment(c.text));
  const fromFieldOrComment = (label: string, fieldName: string, expected: string | undefined, pick: (l: (typeof statusLines)[0]) => string | null) => {
    if (!expected) return;
    const f = field(fieldName);
    const fv = f ? (f.enum_value?.name ?? f.text_value ?? '') : '';
    if (f && fv) return check(`${label} (field)`, expected, fv);
    const values = statusLines.map(pick).filter((v): v is string => !!v);
    check(`${label} (status comment)`, expected, values.join(' / '), values.some((v) => norm(v) === norm(expected)));
  };
  fromFieldOrComment('PR status', FIELD_NAMES.prStatus, expect.prStatus, (l) => l.status);
  fromFieldOrComment('Tests', FIELD_NAMES.tests, expect.tests, (l) => l.tests);
  fromFieldOrComment('PR link', FIELD_NAMES.prLink, expect.prLink, (l) => l.url);

  if (expect.comment) {
    const hit = comments.find((c) => c.text.toLowerCase().includes(expect.comment!.toLowerCase()));
    check('Comment contains', expect.comment, hit ? hit.text : '(no matching comment)', !!hit);
  }

  const statusComments = comments.filter((c) => isStatusComment(c.text));
  if (statusComments.length > 1) {
    rows.push({ check: 'Only one status comment', expected: '1', actual: String(statusComments.length), pass: false });
  }
  return { task, rows, ok: rows.every((r) => r.pass), statusCommentCount: statusComments.length };
}
