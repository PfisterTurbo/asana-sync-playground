// Finds Asana task IDs in PR/issue titles, bodies and branch names.
//
// Recognised:
//   https://app.asana.com/0/<project>/<task>          (classic, optional /f, ?focus=true)
//   https://app.asana.com/0/0/<task>
//   https://app.asana.com/0/search/<id>/<task>
//   https://app.asana.com/1/<workspace>/project/<project>/task/<task>   (2025+ format)
//   https://app.asana.com/1/<workspace>/task/<task>
//   asana-<task>   e.g. branch asana-1210000000000001-fix-login-bug

const URL_RE = /https?:\/\/app\.asana\.com\/[^\s<>()[\]"'`]+/gi;
const KEY_RE = /(?:^|[^a-z0-9])asana-(\d{5,})(?!\d)/gi;
const DIGITS = /^\d+$/;
// /0/<word>/… pages that are not tasks (home, inbox, settings…)
const NOT_TASK_PAGES = new Set(['home', 'inbox', 'portfolio', 'goals', 'reporting', 'my-apps', 'developer-console', 'profile', 'team', 'teams', 'settings']);

export function taskIdFromUrl(url: string): string | null {
  let path: string;
  try {
    path = new URL(url.replace(/[.,;:!?]+$/, '')).pathname;
  } catch {
    return null;
  }
  const segs = path.split('/').filter(Boolean);
  if (segs[0] === '1') {
    for (let i = segs.length - 2; i >= 0; i--) {
      if ((segs[i] === 'task' || segs[i] === 'item') && DIGITS.test(segs[i + 1])) return segs[i + 1];
    }
    return null;
  }
  if (segs[0] === '0') {
    if (NOT_TASK_PAGES.has(segs[1])) return null;
    const nums = segs.slice(2).filter((s) => DIGITS.test(s));
    return nums.length ? nums[nums.length - 1] : null;
  }
  return null;
}

export function extractTaskIds(...texts: Array<string | null | undefined>): string[] {
  const found: string[] = [];
  const add = (id: string | null) => {
    if (id && !found.includes(id)) found.push(id);
  };
  for (const text of texts) {
    if (!text) continue;
    for (const m of text.matchAll(URL_RE)) add(taskIdFromUrl(m[0]));
    for (const m of text.matchAll(KEY_RE)) add(m[1]);
  }
  return found;
}

/** "Fix login bug!" -> "fix-login-bug" (max ~40 chars, cut at a word). */
export function slugify(title: string, max = 40): string {
  let s = title
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '') // drop accents: ü → u
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  if (s.length > max) {
    s = s.slice(0, max);
    const cut = s.lastIndexOf('-');
    if (cut > 10) s = s.slice(0, cut);
  }
  return s || 'task';
}

export function branchNameFor(taskId: string, title: string): string {
  return `asana-${taskId}-${slugify(title)}`;
}
