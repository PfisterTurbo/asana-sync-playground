// GitHub Action entry point. Modes: sync (default) | reconcile | setup | verify.
import { existsSync } from 'node:fs';
import * as core from '@actions/core';
import * as github from '@actions/github';
import { AsanaClient } from './asana';
import { loadConfig } from './config';
import { ActionLog, type Ctx } from './context';
import { OctokitGitHub } from './github';
import { runSync } from './run';
import { runSetup } from './setup';
import { runVerify } from './verify';

async function main() {
  const mode = (core.getInput('mode') || 'sync').trim();
  const token = core.getInput('asana-token');
  if (!token) {
    throw new Error('The ASANA_TOKEN secret is missing. Add it with: gh secret set ASANA_TOKEN --repo <you>/<repo>');
  }
  core.setSecret(token); // GitHub masks it if it ever appears in a log line
  const asana = new AsanaClient({
    token,
    onRetry: (i) => core.warning(`Asana answered ${i.status} for ${i.path}; waiting ${Math.round(i.waitMs / 1000)}s, then retrying (attempt ${i.attempt}).`),
  });
  const log = new ActionLog();

  if (mode === 'setup') {
    try {
      const r = await runSetup(
        asana,
        {
          projectName: core.getInput('project-name') || 'GitHub Sync Playground',
          workspaceName: core.getInput('workspace') || undefined,
          ciWorkflow: core.getInput('ci-workflow') || 'CI',
          createTaskLabel: 'asana',
          fromAsanaLabel: 'from-asana',
        },
        log,
      );
      core.setOutput('config', r.configYaml);
      await core.summary
        .addRaw(log.toMarkdown('Asana setup', false))
        .addRaw(`\n**Workspace:** ${r.workspaceName}  \n**Project:** ${r.projectUrl ?? r.projectId}  \n`)
        .addRaw(`**Custom fields:** ${r.customFieldsAvailable ? '✅ available — using real fields' : '⚠️ not available on this plan — backup mode (pinned status comment)'}\n\n`)
        .addRaw('### Your `.github/asana-sync.yml`\n\nCopy this into `.github/asana-sync.yml` and commit it:\n\n')
        .addCodeBlock(r.configYaml, 'yaml')
        .write();
      core.info(r.configYaml);
    } catch (e) {
      await core.summary
        .addRaw(log.toMarkdown('Asana setup — stopped', false, 'Nothing was changed before it stopped.'))
        .addRaw(`\n**Why it stopped:** ${(e as Error).message}\n`)
        .write();
      throw e;
    }
    return;
  }

  const configPath = core.getInput('config-path') || '.github/asana-sync.yml';
  if (mode === 'sync' && !existsSync(configPath)) {
    // Not set up yet: don't fail every 15 minutes before setup is finished.
    core.notice(`${configPath} doesn't exist yet — run the "Asana setup" workflow and commit its output. Skipping.`);
    await core.summary.addRaw(`## Asana sync\n\nNot set up yet: \`${configPath}\` is missing. Nothing was done.\n`).write();
    return;
  }
  const config = loadConfig(configPath);
  const dryOverride = core.getInput('dry-run');
  if (dryOverride === 'true' || dryOverride === 'false') config.dryRun = dryOverride === 'true';

  if (mode === 'verify') {
    const ref = core.getInput('task');
    if (!ref) throw new Error('verify needs the "task" input (task ID or exact task name).');
    const r = await runVerify(asana, config, ref, {
      section: core.getInput('expect-section'),
      completed: core.getInput('expect-completed'),
      prStatus: core.getInput('expect-pr-status'),
      tests: core.getInput('expect-tests'),
      prLink: core.getInput('expect-pr-link'),
      comment: core.getInput('expect-comment'),
    });
    const table = [
      `## Verify: ${r.task.name} (${r.task.gid}) — ${r.ok ? '✅ PASS' : '❌ FAIL'}`,
      '',
      '| Check | Expected | Actual | |',
      '|---|---|---|---|',
      ...r.rows.map((x) => `| ${x.check} | ${x.expected} | ${x.actual.replace(/\n/g, '<br>').replace(/\|/g, '\\|')} | ${x.pass ? '✅' : '❌'} |`),
      '',
    ].join('\n');
    await core.summary.addRaw(table).write();
    core.setOutput('ok', String(r.ok));
    core.setOutput('task-id', r.task.gid);
    core.info(`TASK | ${r.task.gid} | ${r.task.name}`);
    for (const x of r.rows) core.info(`${x.pass ? 'PASS' : 'FAIL'}  ${x.check}: expected "${x.expected}", got "${x.actual}"`);
    if (!r.ok) core.setFailed('Asana task does not match what was expected.');
    return;
  }

  if (mode !== 'sync' && mode !== 'reconcile') throw new Error(`Unknown mode "${mode}". Use sync, reconcile, setup or verify.`);

  const { owner, repo } = github.context.repo;
  const gh = new OctokitGitHub(github.getOctokit(core.getInput('github-token')), owner, repo);
  const ctx: Ctx = { asana, gh, config, log, now: () => new Date(), info: (m) => core.info(m) };
  const prInput = core.getInput('pr-number').trim();
  const prNumber = prInput ? Number(prInput.replace(/^#/, '')) : undefined;
  if (prNumber !== undefined && !Number.isInteger(prNumber)) throw new Error(`pr-number "${prInput}" is not a number.`);
  if (mode === 'reconcile' && !prNumber) throw new Error('reconcile mode needs the "pr-number" input.');

  try {
    await runSync(ctx, { eventName: github.context.eventName, payload: github.context.payload, prNumber });
  } catch (e) {
    log.record('Run', `stopped: ${(e as Error).message}`, 'error');
  } finally {
    const what = prNumber ? `PR #${prNumber}` : github.context.eventName;
    await core.summary.addRaw(log.toMarkdown(`Asana sync — ${what}`, config.dryRun)).write();
    // Machine-readable copy of the summary table, for the live-test and demo scripts.
    for (const e of log.entries) core.info(`ACTION | ${e.outcome} | ${e.target} | ${e.action}`);
    core.info(`ACTIONS TOTAL | ${log.changes.length}`);
  }
  if (log.hasErrors) core.setFailed('Some changes failed — see the job summary.');
}

main().catch((e) => core.setFailed((e as Error).message));
