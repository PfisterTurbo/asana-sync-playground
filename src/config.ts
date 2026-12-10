// Reads and checks .github/asana-sync.yml.
import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import { SECTION_KEYS, SectionKey } from './types';

export interface SyncConfig {
  projectId: string;
  sections: Record<SectionKey, string>;
  /** Name of the CI workflow whose results become the "Tests" value. */
  ciWorkflow: string;
  labels: {
    /** Labeling an issue with this creates an Asana task. */
    createTask: string;
    /** Label put on issues the tool creates from Asana tasks. */
    fromAsana: string;
  };
  customFields: 'auto' | 'off';
  dryRun: boolean;
  /** GitHub users whose events are ignored (the tool's own identity). */
  ignoreActors: string[];
  /** The scheduled reconcile also re-checks PRs closed within this many hours. */
  reconcileClosedWithinHours: number;
}

/** Asana IDs are 16+ digit numbers; YAML would round them, so always keep them as strings. */
function id(value: unknown, where: string): string {
  if (typeof value === 'bigint' || typeof value === 'number') return String(value);
  if (typeof value === 'string' && /^\d+$/.test(value.trim())) return value.trim();
  throw new Error(`asana-sync.yml: "${where}" must be an Asana ID (digits), got ${JSON.stringify(String(value))}`);
}

export function parseConfig(text: string): SyncConfig {
  const raw = (parse(text, { intAsBigInt: true }) ?? {}) as Record<string, any>;
  if (!raw.projectId) throw new Error('asana-sync.yml: "projectId" is missing');
  if (!raw.sections || typeof raw.sections !== 'object') throw new Error('asana-sync.yml: "sections" is missing');

  const sections = {} as Record<SectionKey, string>;
  for (const key of SECTION_KEYS) {
    if (raw.sections[key] === undefined) throw new Error(`asana-sync.yml: "sections.${key}" is missing`);
    sections[key] = id(raw.sections[key], `sections.${key}`);
  }

  const customFields = String(raw.customFields ?? 'auto');
  if (customFields !== 'auto' && customFields !== 'off') {
    throw new Error('asana-sync.yml: "customFields" must be "auto" or "off"');
  }

  return {
    projectId: id(raw.projectId, 'projectId'),
    sections,
    ciWorkflow: String(raw.ciWorkflow ?? 'CI'),
    labels: {
      createTask: String(raw.labels?.createTask ?? 'asana'),
      fromAsana: String(raw.labels?.fromAsana ?? 'from-asana'),
    },
    customFields,
    dryRun: raw.dryRun === undefined ? false : raw.dryRun === true || raw.dryRun === 'true',
    ignoreActors: Array.isArray(raw.ignoreActors) ? raw.ignoreActors.map(String) : ['github-actions[bot]'],
    reconcileClosedWithinHours: Number(raw.reconcileClosedWithinHours ?? 2),
  };
}

export function loadConfig(path: string): SyncConfig {
  let text: string;
  try {
    text = readFileSync(path, 'utf8');
  } catch {
    throw new Error(`Config file ${path} not found. Run the "Asana setup" workflow and commit its output there.`);
  }
  return parseConfig(text);
}

export function renderConfig(c: Omit<SyncConfig, 'ignoreActors' | 'reconcileClosedWithinHours'>): string {
  const q = (s: string) => JSON.stringify(s);
  return [
    '# asana-github-sync settings. IDs are quoted so YAML keeps every digit.',
    `projectId: ${q(c.projectId)}`,
    'sections:',
    ...SECTION_KEYS.map((k) => `  ${k}: ${q(c.sections[k])}`),
    `ciWorkflow: ${q(c.ciWorkflow)}`,
    'labels:',
    `  createTask: ${q(c.labels.createTask)}   # label an issue with this to make an Asana task`,
    `  fromAsana: ${q(c.labels.fromAsana)}   # put on issues created from Asana`,
    `customFields: ${c.customFields}   # auto = use PR status/Tests/PR link fields when the plan allows; off = status comment`,
    `dryRun: ${c.dryRun}   # true = only log what would happen`,
    '',
  ].join('\n');
}
