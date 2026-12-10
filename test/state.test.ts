import { describe, expect, it } from 'vitest';
import type { PullInfo, ReviewInfo, WorkflowRunInfo } from '../src/github';
import { derivePrState, effectiveReviews, testsFromRun } from '../src/state';

const pull = (p: Partial<PullInfo> = {}): PullInfo => ({
  number: 1, title: 't', body: '', headRef: 'b', headSha: 'abc', draft: false, state: 'open', merged: false,
  htmlUrl: 'u', requestedReviewers: [], ...p,
});
let id = 0;
const rv = (user: string, state: string, t: number): ReviewInfo => ({ id: ++id, user, state, submittedAt: new Date(t * 1000).toISOString() });
const run = (status: string, conclusion: string | null = null, headSha = 'abc'): WorkflowRunInfo => ({
  id: 1, name: 'CI', status, conclusion, headSha, htmlUrl: '', createdAt: '2026-01-01T00:00:00Z',
});

describe('PR state → where the task belongs', () => {
  it('draft → In progress / Draft', () => {
    expect(derivePrState(pull({ draft: true }), [], null)).toMatchObject({ section: 'inProgress', prStatus: 'Draft' });
  });
  it('ready → In review', () => {
    expect(derivePrState(pull(), [], null)).toMatchObject({ section: 'inReview', prStatus: 'In review' });
  });
  it('changes requested → Changes requested', () => {
    expect(derivePrState(pull(), [rv('ann', 'CHANGES_REQUESTED', 1)], null)).toMatchObject({ section: 'changesRequested', prStatus: 'Changes requested' });
  });
  it('approved → stays In review, status Approved, approver listed', () => {
    expect(derivePrState(pull(), [rv('ann', 'APPROVED', 1)], null)).toMatchObject({ section: 'inReview', prStatus: 'Approved', approvers: ['ann'] });
  });
  it('a later approval by the same reviewer replaces their change request', () => {
    expect(derivePrState(pull(), [rv('ann', 'CHANGES_REQUESTED', 1), rv('ann', 'COMMENTED', 2), rv('ann', 'APPROVED', 3)], null).prStatus).toBe('Approved');
  });
  it("one reviewer's change request beats another's approval", () => {
    expect(derivePrState(pull(), [rv('ann', 'APPROVED', 1), rv('bob', 'CHANGES_REQUESTED', 2)], null).prStatus).toBe('Changes requested');
  });
  it('re-requesting a review moves it back to In review', () => {
    const s = derivePrState(pull({ requestedReviewers: ['ann'] }), [rv('ann', 'CHANGES_REQUESTED', 1)], null);
    expect(s).toMatchObject({ section: 'inReview', prStatus: 'In review' });
  });
  it('dismissed reviews no longer count', () => {
    expect(effectiveReviews([rv('ann', 'CHANGES_REQUESTED', 1), rv('ann', 'DISMISSED', 2)], []).size).toBe(0);
  });
  it('merged → Done', () => {
    expect(derivePrState(pull({ state: 'closed', merged: true }), [], null)).toMatchObject({ section: 'done', prStatus: 'Merged', merged: true });
  });
  it('closed without merging → no move', () => {
    expect(derivePrState(pull({ state: 'closed' }), [], null)).toMatchObject({ section: null, prStatus: 'Closed', closedUnmerged: true });
  });
});

describe('CI run → Tests', () => {
  it.each([
    ['requested', null, 'Running'],
    ['queued', null, 'Running'],
    ['in_progress', null, 'Running'],
    ['completed', 'success', 'Passing'],
    ['completed', 'failure', 'Failing'],
    ['completed', 'timed_out', 'Failing'],
    ['completed', 'cancelled', null],
  ])('%s/%s → %s', (status, conclusion, want) => {
    expect(testsFromRun(run(status, conclusion))).toBe(want);
  });
  it('ignores a CI run for an older commit', () => {
    expect(derivePrState(pull(), [], run('completed', 'failure', 'old')).tests).toBeNull();
  });
});
