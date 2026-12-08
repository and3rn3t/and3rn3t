/**
 * The weekly "week in review" issue (#452): one place for the state of the site, so it doesn't
 * take five dashboards. Plain data, no model: the live numbers from /api/stats and /api/edge, and
 * the number of Webmentions waiting for approval from /api/webmentions, and from GitHub the week's deploys, red runs on main, re-run PR checks (a flake signal), the
 * scheduled checks, open Renovate PRs and the plans' progress.
 *
 * weekly-digest.yml runs it every Monday and opens the issue. Each source that fails is "no data",
 * never a failed run: a digest with a gap is more use than no digest.
 *
 * Usage: GITHUB_TOKEN=... node scripts/weekly-digest.mjs [--days 7]
 */

import { appendFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const REPO = 'and3rn3t/and3rn3t';
const SITE = 'https://andernet.dev';
const SCHEDULED = ['site-check.yml', 'lighthouse.yml', 'mcp-eval.yml', 'update-github-data.yml'];
const PLANS = [458, 428];
/** Web Vitals limits a page kind is flagged over (web.dev's "good"; the same as /status/). */
const LCP_LIMIT_MS = 2500;
const CLS_LIMIT = 0.1;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** "2026-12-06" as "6 Dec 2026". */
export const shortDate = iso => {
  const [year, month, day] = iso.slice(0, 10).split('-').map(Number);
  return `${day} ${MONTHS[month - 1]} ${year}`;
};

/** The issue title for a week ending on `end` (a Date). */
export function digestTitle(start, end) {
  return `Week in review: ${shortDate(start.toISOString())} – ${shortDate(end.toISOString())}`;
}

/**
 * Uptime over the days on or after `since`, from /api/stats `uptime.days`.
 * @param {{ day: string, probes: number, ok: number }[]} days
 * @param {string} since - "2026-11-30"
 * @returns {{ percent: number, probes: number, failed: number } | null}
 */
export function uptimeSince(days, since) {
  const recent = (days ?? []).filter(day => day.day >= since);
  const probes = recent.reduce((sum, day) => sum + day.probes, 0);
  if (!probes) return null;
  const ok = recent.reduce((sum, day) => sum + day.ok, 0);
  return { percent: Math.floor((10000 * ok) / probes) / 100, probes, failed: probes - ok };
}

/**
 * Ticked and total checkboxes in an issue body.
 * @param {string} body
 */
export function progress(body) {
  const ticked = (body.match(/^\s*- \[x\]/gim) ?? []).length;
  const open = (body.match(/^\s*- \[ \]/gm) ?? []).length;
  return { ticked, total: ticked + open };
}

const NO_DATA = '_No data this week._';
const link = (text, url) => `[${text}](${url})`;
const ago = (iso, now) => Math.floor((now - Date.parse(iso)) / 86_400_000);

/** Above this 7-day API error rate (in %), the week counts as red. */
export const ERROR_RATE_RED = 1;

/**
 * What is red this week, as short lines built only from numbers and this repo's own workflow
 * names (never a PR title or commit message, which others can write). weekly-digest.yml runs its
 * triage job (#422) only when there is at least one; a quiet week costs nothing.
 * @param {object} data - what gatherDigest collected; any part may be null
 * @param {{ since: Date }} window
 * @returns {string[]}
 */
/** A Playwright test's place, `tests/e2e/name.spec.js:118`: all a flaky test is named by. */
const FLAKY_TEST = /› (tests\/e2e\/[\w-]+\.spec\.js:\d+):\d+ ›/;

/**
 * The tests a Playwright run summary (the github reporter's "🎭 Playwright Run Summary" notice)
 * lists under "N flaky": passed only on the retry. Only the file and line are kept; a title is text
 * a pull request wrote, and these lines reach the triage job.
 * @param {string} message
 * @returns {string[]}
 */
export function flakyFromSummary(message) {
  const tests = [];
  let inFlaky = false;
  for (const line of String(message).split('\n')) {
    const count = line.match(/^\s*\d+ (\w+)/);
    if (count) {
      inFlaky = count[1] === 'flaky';
      continue;
    }
    const test = inFlaky && line.match(FLAKY_TEST);
    if (test) tests.push(test[1]);
  }
  return tests;
}

/**
 * How many runs each test was flaky in, most first.
 * @param {{ run: number, message: string }[]} summaries - one per shard job
 * @returns {{ test: string, runs: number }[]}
 */
export function tallyFlaky(summaries) {
  const seen = new Set();
  const runs = new Map();
  for (const { run, message } of summaries) {
    for (const test of flakyFromSummary(message)) {
      if (seen.has(`${run} ${test}`)) continue;
      seen.add(`${run} ${test}`);
      runs.set(test, (runs.get(test) ?? 0) + 1);
    }
  }
  return [...runs]
    .map(([test, count]) => ({ test, runs: count }))
    .sort((a, b) => b.runs - a.runs || a.test.localeCompare(b.test));
}

/**
 * The kinds of page whose p75 LCP or CLS is over the limit (/api/stats `vitals.byPage`, #537),
 * as digest lines; null when there are no per-page figures to judge.
 * @param {{ page: string, lcpMs: number | null, cls: number | null }[] | null | undefined} byPage
 * @returns {string[] | null}
 */
export function slowPages(byPage) {
  if (!byPage?.length) return null;
  return byPage.flatMap(row => {
    const over = [];
    if (row.lcpMs > LCP_LIMIT_MS) over.push(`LCP ${row.lcpMs} ms`);
    if (row.cls > CLS_LIMIT) over.push(`CLS ${row.cls}`);
    return over.length ? [`\`${row.page}\` ${over.join(', ')}`] : [];
  });
}

export function redSignals(data, { since }) {
  const signals = [];
  const stats = data.stats;
  const uptime = uptimeSince(stats?.uptime?.days, since.toISOString().slice(0, 10));
  if (uptime?.failed) signals.push(`Uptime ${uptime.percent}%: ${uptime.failed} failed probes`);
  const errorRate = stats?.api?.last7d?.errorRate;
  if (typeof errorRate === 'number' && errorRate > ERROR_RATE_RED) {
    signals.push(`API error rate ${errorRate}% over 7 days`);
  }
  const mcpErrors = (stats?.mcp ?? []).reduce((sum, tool) => sum + (tool.errors ?? 0), 0);
  if (mcpErrors) signals.push(`${mcpErrors} MCP tool errors`);
  const failingPages = (stats?.browserCheck?.pages ?? []).filter(page => !page.ok).length;
  if (failingPages) signals.push(`Browser check: ${failingPages} page(s) failing`);
  const failedDeploys = (data.deploys ?? []).filter(run => run.conclusion === 'failure').length;
  if (failedDeploys) signals.push(`${failedDeploys} failed deploy(s)`);
  const redWorkflows = [...new Set((data.redOnMain ?? []).map(run => run.name))];
  if (redWorkflows.length) signals.push(`Red on main: ${redWorkflows.join(', ')}`);
  const redScheduled = (data.scheduled ?? [])
    .filter(({ run }) => run && run.conclusion !== 'success')
    .map(({ run }) => run.name);
  if (redScheduled.length) signals.push(`Scheduled checks not green: ${redScheduled.join(', ')}`);
  const flaky = data.flaky ?? [];
  if (flaky.length) {
    const named = flaky.slice(0, 3).map(({ test, runs }) => `${test} (${runs} run(s))`);
    signals.push(`${flaky.length} flaky E2E test(s): ${named.join(', ')}`);
  }
  return signals;
}

/**
 * The issue body.
 * @param {object} data - what gatherDigest collected; any part may be null
 * @param {{ now: Date, since: Date }} window
 * @returns {string}
 */
export function renderDigest(data, { now, since }) {
  const sinceDay = since.toISOString().slice(0, 10);
  const out = [
    `The state of andernet.dev from ${shortDate(since.toISOString())} to ${shortDate(now.toISOString())}, collected by \`weekly-digest.yml\`. Last week's digest is closed when this one opens.`,
  ];

  // What the triage job (#422) looks into; only in a week with something red
  const signals = redSignals(data, { since });
  if (signals.length) {
    out.push(`## Red this week\n\n${signals.map(signal => `- ${signal}`).join('\n')}`);
  }

  // The site
  const site = [];
  if (data.edge?.version) site.push(`- Live Worker: \`${data.edge.version}\``);
  // A site's first Webmention is not listed until it is approved (#476); this is where that is seen
  if (typeof data.webmentions?.awaiting === 'number') {
    site.push(
      data.webmentions.awaiting
        ? `- Webmentions waiting for approval: **${data.webmentions.awaiting}** (\`pnpm webmention:approve --list\`)`
        : '- Webmentions waiting for approval: none'
    );
  }
  const stats = data.stats;
  if (stats) {
    const uptime = uptimeSince(stats.uptime?.days, sinceDay);
    if (uptime) {
      site.push(
        `- Uptime: **${uptime.percent}%** (${uptime.probes} probes, ${uptime.failed} failed)`
      );
    }
    const api = stats.api?.last7d;
    if (api) {
      site.push(`- API: p50 ${api.p50Ms} ms, p95 ${api.p95Ms} ms, error rate ${api.errorRate}%`);
    }
    if (Array.isArray(stats.mcp)) {
      const calls = stats.mcp.reduce((sum, tool) => sum + tool.calls, 0);
      const errors = stats.mcp.reduce((sum, tool) => sum + tool.errors, 0);
      const top = [...stats.mcp].sort((a, b) => b.calls - a.calls).slice(0, 3);
      site.push(
        `- MCP: ${calls} tool calls, ${errors} error${errors === 1 ? '' : 's'}${top.length ? ` (most: ${top.map(t => `\`${t.tool}\` ${t.calls}`).join(', ')})` : ''}`
      );
    }
    if (stats.csp) {
      const top = (stats.csp.byDirective ?? []).slice(0, 3);
      site.push(
        `- CSP reports: **${stats.csp.last7d}**${top.length ? ` (${top.map(d => `\`${d.directive}\` ${d.count}`).join(', ')})` : ''}`
      );
    }
    if (stats.clientErrors) {
      const top = (stats.clientErrors.top ?? []).slice(0, 3);
      site.push(
        `- Client errors: **${stats.clientErrors.last7d}**${top.length ? ` (${top.map(e => `${e.name} in \`${e.file}\` ×${e.count}`).join(', ')})` : ''}`
      );
    }
    const slow = slowPages(stats.vitals?.byPage);
    if (slow) {
      site.push(
        `- Web Vitals by page (p75, 7 days): ${slow.length ? `**over the limit:** ${slow.join('; ')}` : 'every page within the limits'}`
      );
    }
    if (stats.browserCheck?.at) {
      const failing = (stats.browserCheck.pages ?? []).filter(page => !page.ok);
      site.push(
        `- Browser check (${stats.browserCheck.at.slice(0, 10)}): ${failing.length ? `**${failing.length} page(s) failing**` : 'every page passed'}`
      );
    }
  }
  out.push(
    `## The site\n\n${site.length ? site.join('\n') : NO_DATA}\n\nDetail: ${link('/status/', `${SITE}/status/`)}`
  );

  // Deploys
  if (data.deploys) {
    const ok = data.deploys.filter(run => run.conclusion === 'success');
    const failed = data.deploys.filter(run => run.conclusion === 'failure');
    const lines = data.deploys
      .slice(0, 10)
      .map(
        run =>
          `- ${run.conclusion === 'success' ? '✅' : run.conclusion === 'failure' ? '❌' : '⏳'} ${link(run.head_sha.slice(0, 7), run.html_url)} ${run.display_title}`
      );
    out.push(
      `## Deploys\n\n${data.deploys.length ? `${ok.length} deployed, ${failed.length} failed.\n\n${lines.join('\n')}` : 'No deploys this week.'}`
    );
  } else {
    out.push(`## Deploys\n\n${NO_DATA}`);
  }

  // CI
  const ci = [];
  if (data.redOnMain) {
    const byWorkflow = new Map();
    for (const run of data.redOnMain) {
      byWorkflow.set(run.name, [...(byWorkflow.get(run.name) ?? []), run]);
    }
    ci.push(
      byWorkflow.size
        ? `Red on main:\n${[...byWorkflow].map(([name, runs]) => `- ${link(name, runs[0].html_url)}: ${runs.length} run(s)`).join('\n')}`
        : 'Nothing red on main.'
    );
  }
  if (data.reruns) {
    ci.push(
      data.reruns.length
        ? `PR checks that needed a re-run (flake watch, #441):\n${data.reruns
            .slice(0, 10)
            .map(
              run =>
                `- ${link(`${run.name} #${run.run_number}`, run.html_url)} (attempt ${run.run_attempt}) on ${run.display_title}`
            )
            .join('\n')}`
        : 'No PR check needed a re-run.'
    );
  }
  if (data.flaky) {
    ci.push(
      data.flaky.length
        ? `E2E tests that passed only on the retry (CI retries once, which hides them):\n${data.flaky
            .map(({ test, runs }) => `- \`${test}\`: ${runs} run(s)`)
            .join('\n')}`
        : 'No E2E test was flaky.'
    );
  }
  if (data.scheduled) {
    ci.push(
      `Scheduled checks, latest run:\n${data.scheduled
        .map(({ workflow, run }) =>
          run
            ? `- ${run.conclusion === 'success' ? '✅' : '❌'} ${link(run.name, run.html_url)} (${run.created_at.slice(0, 10)})`
            : `- ${workflow}: no run`
        )
        .join('\n')}`
    );
  }
  out.push(`## CI\n\n${ci.length ? ci.join('\n\n') : NO_DATA}`);

  // Dependencies
  if (data.renovate) {
    const lines = data.renovate
      .slice(0, 10)
      .map(
        pr =>
          `- ${link(`#${pr.number}`, pr.html_url)} ${pr.title} (${ago(pr.created_at, now)} days)`
      );
    out.push(
      `## Dependencies\n\n${data.renovate.length ? `${data.renovate.length} open Renovate PR(s):\n\n${lines.join('\n')}` : 'No open Renovate PRs.'}`
    );
  } else {
    out.push(`## Dependencies\n\n${NO_DATA}`);
  }

  // Plans
  if (data.plans?.length) {
    out.push(
      `## Plans\n\n${data.plans
        .map(plan => `- #${plan.number} ${plan.title}: ${plan.ticked} of ${plan.total} done`)
        .join('\n')}`
    );
  }
  return `${out.join('\n\n')}\n`;
}

/** Each source on its own: a failure is null (rendered as "no data"), never a thrown error. */
async function attempt(label, task) {
  try {
    return await task();
  } catch (error) {
    console.error(`weekly-digest: ${label} unavailable: ${error.message}`);
    return null;
  }
}

async function gatherDigest({ token, since }) {
  const gh = async path => {
    const response = await fetch(`https://api.github.com/${path}`, {
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/vnd.github+json',
        'User-Agent': 'andernet-weekly-digest',
      },
    });
    if (!response.ok) throw new Error(`${path}: HTTP ${response.status}`);
    return response.json();
  };
  const json = async url => {
    const response = await fetch(url, { headers: { 'User-Agent': 'andernet-weekly-digest' } });
    if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`);
    return response.json();
  };
  const created = `created=>=${since.toISOString().slice(0, 10)}`;
  const runs = path => gh(path).then(body => body.workflow_runs);

  // In the order of the names: a swap here once read the stats as the Webmentions, and the reverse
  const [edge, stats, webmentions, deploys, redOnMain, prRuns, scheduled, pulls, plans, flaky] =
    await Promise.all([
      attempt('edge', () => json(`${SITE}/api/edge`)),
      attempt('stats', () => json(`${SITE}/api/stats`)),
      attempt('webmentions', () => json(`${SITE}/api/webmentions`)),
      attempt('deploys', () =>
        runs(
          `repos/${REPO}/actions/workflows/deploy-site.yml/runs?branch=main&${created}&per_page=50`
        )
      ),
      attempt('red runs', () =>
        runs(`repos/${REPO}/actions/runs?branch=main&status=failure&${created}&per_page=100`)
      ),
      attempt('PR runs', () =>
        runs(`repos/${REPO}/actions/runs?event=pull_request&${created}&per_page=100`)
      ),
      attempt('scheduled', () =>
        Promise.all(
          SCHEDULED.map(async workflow => ({
            workflow,
            run:
              (
                await runs(
                  `repos/${REPO}/actions/workflows/${workflow}/runs?status=completed&per_page=1`
                )
              )[0] ?? null,
          }))
        )
      ),
      attempt('pull requests', () => gh(`repos/${REPO}/pulls?state=open&per_page=100`)),
      attempt('plans', () =>
        Promise.all(
          PLANS.map(async number => {
            const issue = await gh(`repos/${REPO}/issues/${number}`);
            return { number, title: issue.title, ...progress(issue.body ?? '') };
          })
        )
      ),
      // Each E2E run's summary notice, from this repository's own branches only (#508)
      attempt('flaky tests', async () => {
        const e2e = (
          await runs(`repos/${REPO}/actions/workflows/e2e.yml/runs?${created}&per_page=100`)
        ).filter(
          run =>
            run.head_repository?.full_name === REPO &&
            (run.conclusion === 'success' || run.conclusion === 'failure')
        );
        const summaries = [];
        for (let start = 0; start < e2e.length; start += 10) {
          await Promise.all(
            e2e.slice(start, start + 10).map(async run => {
              const { jobs } = await gh(`repos/${REPO}/actions/runs/${run.id}/jobs?per_page=20`);
              for (const job of jobs.filter(job => /shard/.test(job.name))) {
                const notes = await gh(
                  `repos/${REPO}/check-runs/${job.id}/annotations?per_page=50`
                );
                for (const note of notes) {
                  if (note.title === '🎭 Playwright Run Summary') {
                    summaries.push({ run: run.id, message: note.message });
                  }
                }
              }
            })
          );
        }
        return tallyFlaky(summaries);
      }),
    ]);

  return {
    edge,
    stats,
    webmentions,
    deploys,
    redOnMain,
    reruns: prRuns?.filter(run => run.run_attempt > 1) ?? null,
    scheduled,
    renovate: pulls
      ? pulls
          .filter(pr => /renovate/i.test(pr.user?.login ?? ''))
          .sort((a, b) => a.created_at.localeCompare(b.created_at))
      : null,
    plans,
    flaky,
  };
}

async function main() {
  const token = process.env.GITHUB_TOKEN;
  if (!token) throw new Error('GITHUB_TOKEN is not set');
  const args = process.argv.slice(2);
  const days = args.includes('--days') ? Number(args[args.indexOf('--days') + 1]) : 7;
  const now = new Date();
  const since = new Date(now.getTime() - days * 86_400_000);
  const data = await gatherDigest({ token, since });
  // The workflow names the issue from this; run by hand, the title is printed first
  const title = digestTitle(since, now);
  // Only the title (from dates) and a count go in the step outputs; the red items themselves are
  // in the issue body, so nothing read from GitHub is written to $GITHUB_OUTPUT
  const signals = redSignals(data, { since });
  const red = Number(signals.length > 0);
  if (process.env.GITHUB_OUTPUT) {
    appendFileSync(process.env.GITHUB_OUTPUT, `title=${title}\nred=${red}\n`);
  } else {
    console.error(title);
    console.error(signals.length ? `Red: ${signals.join('; ')}` : 'Nothing red');
  }
  process.stdout.write(renderDigest(data, { now, since }));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
