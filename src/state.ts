// Works out where a task *should* be from a PR's real current state.
// Every GitHub→Asana update goes through this, so events and the scheduled
// reconcile always agree, and running twice changes nothing.
import type { PullInfo, ReviewInfo, WorkflowRunInfo } from './github';
import type { PrStatus, SectionKey, TestsStatus } from './types';

export interface DerivedState {
  /** null = leave the section alone (closed without merging). */
  section: SectionKey | null;
  prStatus: PrStatus;
  tests: TestsStatus | null;
  merged: boolean;
  closedUnmerged: boolean;
  approvers: string[];
}

/**
 * Latest decisive review per reviewer. A reviewer who has been asked to review
 * again (they're back in requested_reviewers) no longer counts as blocking/approving.
 */
export function effectiveReviews(reviews: ReviewInfo[], requestedReviewers: string[]): Map<string, string> {
  const latest = new Map<string, string>();
  const sorted = [...reviews].sort(
    (a, b) => Date.parse(a.submittedAt ?? '0') - Date.parse(b.submittedAt ?? '0') || a.id - b.id,
  );
  for (const r of sorted) {
    if (r.state === 'APPROVED' || r.state === 'CHANGES_REQUESTED') latest.set(r.user, r.state);
    else if (r.state === 'DISMISSED') latest.delete(r.user);
  }
  for (const u of requestedReviewers) latest.delete(u);
  return latest;
}

export function testsFromRun(run: WorkflowRunInfo | null): TestsStatus | null {
  if (!run) return null;
  if (run.status !== 'completed') return 'Running';
  switch (run.conclusion) {
    case 'success':
    case 'neutral':
    case 'skipped':
      return 'Passing';
    case 'failure':
    case 'timed_out':
    case 'action_required':
    case 'startup_failure':
      return 'Failing';
    default:
      return null; // cancelled / stale: no verdict
  }
}

export function derivePrState(pull: PullInfo, reviews: ReviewInfo[], ciRun: WorkflowRunInfo | null): DerivedState {
  // Only a CI run for the PR's current commit counts.
  const tests = ciRun && ciRun.headSha === pull.headSha ? testsFromRun(ciRun) : null;
  const eff = effectiveReviews(reviews, pull.requestedReviewers);
  const approvers = [...eff].filter(([, s]) => s === 'APPROVED').map(([u]) => u).sort();
  const base = { tests, approvers, merged: false, closedUnmerged: false };

  if (pull.merged) return { ...base, section: 'done', prStatus: 'Merged', merged: true };
  if (pull.state === 'closed') return { ...base, section: null, prStatus: 'Closed', closedUnmerged: true };
  if (pull.draft) return { ...base, section: 'inProgress', prStatus: 'Draft' };
  if ([...eff.values()].includes('CHANGES_REQUESTED')) {
    return { ...base, section: 'changesRequested', prStatus: 'Changes requested' };
  }
  if (approvers.length) return { ...base, section: 'inReview', prStatus: 'Approved' };
  return { ...base, section: 'inReview', prStatus: 'In review' };
}
