# asana-github-sync

A GitHub Action that keeps **Asana** and **GitHub** in step, so nobody has to drag cards by hand.
It talks to Asana directly through the Asana REST API. It does not use Asana's own GitHub integration.

## What it does, in plain English

**Linking.** A pull request (PR) or issue belongs to an Asana task when its title, description, or
branch name contains the task's Asana link (any link format) or `asana-<taskId>`.
Branches made by the tool are named like `asana-1210…-fix-login-bug`, so they link automatically.

**GitHub → Asana** (happens within seconds)

| On GitHub… | …the Asana task |
|---|---|
| Draft PR opened | moves to **In progress** |
| PR ready for review, or a review is requested | moves to **In review** |
| Reviewer requests changes | moves to **Changes requested** |
| Reviewer approves | gets a comment "Approved by @user" |
| PR merged | moves to **Done**, is marked complete, gets a comment with the PR link |
| PR closed without merging | gets a comment (doesn't move) |
| Issue labeled `asana` | a new task appears in **Backlog**, linked both ways |
| Issue closed / reopened | task is completed / reopened |

**Asana → GitHub** (every 15 minutes, or when you press "Run workflow")

- Task in **Ready for dev** with no issue yet → creates a GitHub issue and a branch, and comments on the task with both links.
- Task marked complete → closes its linked issue.
- Double-checks every open linked PR against its real state on GitHub and fixes Asana if anything was missed.
  You can also run it for one PR number.

**PR info on each task.** The tool shows the PR's status, test results, and link on each task:
- With custom fields (paid Asana plans and trials): the fields **PR status** (Draft / In review / Changes requested / Approved / Merged / Closed),
  **Tests** (Running / Passing / Failing), and **PR link** are filled in.
- Without them (free plan, or `customFields: off`): the task gets **one** pinned comment like
  `🔗 PR #12 · In review · Tests passing · https://github.com/…`, which is edited in place and never duplicated.
- `customFields: auto` picks the fields when Asana allows them. If Asana stops allowing them (for example, a trial ends), it switches to the comment.

Test results come from the `workflow_run` event of your CI workflow (named in the settings).

**Safety rules built in.** The tool:
- ignores changes it made itself (no ping-pong);
- changes nothing when run twice in a row;
- has a **dry run** mode that only lists what it would do;
- waits and retries when Asana is busy (honors `Retry-After` on 429, backs off on 5xx);
- writes a table of every action into each run's summary;
- reads the Asana token only from the `ASANA_TOKEN` secret and never prints it.

## Setup in 5 steps

1. **Asana token.** In Asana, open *My apps* (app.asana.com/0/my-apps) → *Create new token*. Copy it.
2. **Save it as a GitHub secret.** In your own Terminal, run the command below and paste the token when asked (it is never shown on screen):
   ```bash
   gh secret set ASANA_TOKEN --repo <you>/<repo>
   ```
3. **Allow the demo reviewer** (optional, for the demo only): GitHub repo → *Settings → Actions → General* →
   tick **"Allow GitHub Actions to create and approve pull requests"**.
4. **Run "Asana setup"** (*Actions* tab → *Asana setup* → *Run workflow*). It creates or reuses the project
   "GitHub Sync Playground" with the six sections, adds the custom fields if your plan allows (and says so clearly if not),
   adds three sample tasks, and prints a finished settings file in the run summary.
5. **Save the settings** as `.github/asana-sync.yml` and commit. Start with `dryRun: true`, check a few run summaries,
   then change it to `dryRun: false`.

### Settings file (`.github/asana-sync.yml`)

```yaml
projectId: "1210…"          # keep IDs in quotes
sections:
  backlog: "…"
  readyForDev: "…"
  inProgress: "…"
  inReview: "…"
  changesRequested: "…"
  done: "…"
ciWorkflow: "CI"            # the workflow whose result becomes "Tests"
labels:
  createTask: "asana"       # label an issue with this to create a task
  fromAsana: "from-asana"   # put on issues created from Asana
customFields: auto          # auto | off
dryRun: true                # true = only log what would happen
```

## The workflows in this repo

| Workflow | What it's for |
|---|---|
| `asana-sync.yml` | The sync itself: on PR, review, CI, and issue events, every 15 minutes, and manually (optional PR number). |
| `asana-setup.yml` | One-time setup of the Asana project (see step 4). |
| `ci.yml` | Fake tests on PRs: about 15 seconds; fails if the file `demo/fail` exists. |
| `demo-reviewer.yml` | Approves or requests changes as `github-actions[bot]`, then syncs that PR. No second GitHub account needed. |
| `asana-verify.yml` | Reads one task from Asana and passes or fails. Used by the live test. |

## Demo video

`npm run demo` runs steps 1–7 live on one Asana task (default “Add CSV export”, which must be in Backlog).
It shows a big caption for each step, does the GitHub side itself, waits for GitHub Actions, and lists
what the tool changed in Asana. It pauses once, in step 1, for you to drag the card to “Ready for dev”.
It writes `demo/timeline.json` with the time of every step, wait and Asana change.

`npm run video -- "<screen recording>"` makes `demo/asana-github-sync-demo.mp4` from your recording:
a 3-second title card, caption bars, waits sped up 4–8×, H.264 1080p, under 2 minutes and 25 MB.
If the captions look early or late, add `--offset <seconds>`; `--check` saves a few frames to `demo/work/` to check the timing.
It needs ffmpeg and Python with Pillow (the captions are drawn as images).

The short video in `demo/asana-github-sync-demo.mp4` (1:10, 1080p, 2 MB) is a side-by-side recording: GitHub
on the left, the Asana task on the right. A pull request is opened and later merged on GitHub, and the
Asana task updates itself each time. To make one like it, open each page in its own Chrome window, run
`python3 scripts/capture_windows.py <folder> <stop file> <GitHub window id> <Asana window id>` while you
click, then `python3 scripts/split_video.py <folder> demo/asana-github-sync-demo.mp4` (set the times of
each part in the `segs` list near the end of that script).

## For developers

```bash
npm install
npm test          # Vitest, with fake Asana and GitHub
npm run build     # bundles to dist/index.mjs (commit dist/)
```

The action runs on Node 24 (`runs.using: node24`), because GitHub removed Node 20 from its runners in September 2026.
The code itself targets Node 20 or newer.

Code map: `src/state.ts` (where a task should be, given the PR) · `src/reconcile.ts` · `src/events.ts` (GitHub → Asana) ·
`src/poll.ts` (Asana → GitHub) · `src/prinfo.ts` (fields or status comment) · `src/asana.ts` (REST client with retries) ·
`src/setup.ts` · `src/verify.ts`.

## Credits

Written from scratch. Some ideas, such as linking PRs to tasks through Asana URLs, are common to tools like
[mbta/github-asana-action](https://github.com/mbta/github-asana-action) (MIT). No code was copied from it.

License: MIT.
