// Decides what a sync run does, based on the GitHub event that started it.
import type { Ctx } from './context';
import { handleEvent } from './events';
import { pollAsana } from './poll';
import { reconcilePr } from './reconcile';

export interface RunInput {
  eventName: string;
  payload: any;
  /** Manual run with a PR number: reconcile only that PR. */
  prNumber?: number;
}

export async function runSync(ctx: Ctx, input: RunInput): Promise<void> {
  if (input.prNumber) {
    ctx.log.note(`Manual run: reconciled only PR #${input.prNumber}.`);
    return reconcilePr(ctx, input.prNumber);
  }
  if (input.eventName === 'schedule' || input.eventName === 'workflow_dispatch') {
    return pollAsana(ctx);
  }
  return handleEvent(ctx, input.eventName, input.payload);
}
