// Shared names and value lists used everywhere.

export type SectionKey =
  | 'backlog'
  | 'readyForDev'
  | 'inProgress'
  | 'inReview'
  | 'changesRequested'
  | 'done';

export const SECTION_KEYS: SectionKey[] = [
  'backlog',
  'readyForDev',
  'inProgress',
  'inReview',
  'changesRequested',
  'done',
];

export const SECTION_NAMES: Record<SectionKey, string> = {
  backlog: 'Backlog',
  readyForDev: 'Ready for dev',
  inProgress: 'In progress',
  inReview: 'In review',
  changesRequested: 'Changes requested',
  done: 'Done',
};

export type PrStatus = 'Draft' | 'In review' | 'Changes requested' | 'Approved' | 'Merged' | 'Closed';
export const PR_STATUS_VALUES: PrStatus[] = [
  'Draft',
  'In review',
  'Changes requested',
  'Approved',
  'Merged',
  'Closed',
];

export type TestsStatus = 'Running' | 'Passing' | 'Failing';
export const TESTS_VALUES: TestsStatus[] = ['Running', 'Passing', 'Failing'];

export const FIELD_NAMES = {
  prStatus: 'PR status',
  tests: 'Tests',
  prLink: 'PR link',
} as const;
