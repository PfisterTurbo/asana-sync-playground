# Testing

## Unit tests (Phase 1)

`npm test`: 98 tests, all passing, using fake Asana and GitHub (`test/fakes.ts`).

| Area | File | What's checked |
|---|---|---|
| Linking | `links.test.ts` | Every Asana URL format, `asana-<id>`, markdown/HTML links, no false matches, branch names |
| Settings | `config.test.ts` | Long IDs keep every digit, defaults, clear errors, setup output round-trips |
| PR → section | `state.test.ts` | Draft / review / changes requested / approved / merged / closed, re-requested reviews, CI mapping, stale CI runs |
| Asana client | `asana-client.test.ts` | 429 honors `Retry-After`, 5xx/network backoff, gives up cleanly, no token in errors, pagination |
| A) GitHub → Asana | `github-to-asana.test.ts` | Every rule in part A, plus unlinked PRs, tasks outside the project, unreadable tasks |
| B) Asana → GitHub | `asana-to-github.test.ts` | Ready for dev → issue + branch + comment (once), complete → close issue, reconcile, single-PR run |
| C) PR info | `prinfo.test.ts` | auto/off, backup comment pinned + edited in place, two PRs on one task, pin refused, trial ends mid-run |
| Whole scenario | `scenario.test.ts` | Steps 1–9 in all three modes, every step run twice (idempotent), dry run, no ping-pong |
| Setup / verify | `setup-verify.test.ts` | Fresh account, free plan, rerun changes nothing, existing project with other sections, verify pass/fail |

## Live test (Phase 3)

Filled in during Phase 3. For each step: the run link, the asana-verify result, and what the Asana board showed.

| # | Step | Mode | Result | Runs | Notes |
|---|---|---|---|---|---|
| 1 | Task → Ready for dev → manual sync → issue + branch + comment | | | | |
| 2 | Draft PR → In progress, Draft, Tests Running → Passing | | | | |
| 3 | Ready for review → In review | | | | |
| 4 | demo-reviewer request_changes → Changes requested | | | | |
| 5 | demo/fail → Tests Failing; removed → Passing | | | | |
| 6 | demo-reviewer approve → Approved + comment | | | | |
| 7 | Merge → Done, complete, Merged | | | | |
| 8 | Issue labeled asana → Backlog; closed → complete | | | | |
| 9 | Manual sync again → nothing changes | | | | |
