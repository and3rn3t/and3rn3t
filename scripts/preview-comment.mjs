#!/usr/bin/env node
/**
 * The sticky comment for a pull request's preview (#421): its URL and the screenshot comparison's
 * results (tests/visual/preview.spec.js writes one JSON file per shot). No dependencies, so
 * preview.yml's comment job runs it without an install.
 *
 * Usage (preview.yml): URL=… SCREENSHOTS=success RUN_URL=… SHA=… node scripts/preview-comment.mjs <results dir> <smoke dir>
 */

import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

export const MARKER = '<!-- preview-deploy -->';

const percent = ratio => `${(ratio * 100).toFixed(ratio < 0.01 ? 2 : 1)}%`;

/**
 * @param {object} args
 * @param {string | null} args.url the preview alias URL, or null when the upload was skipped
 * @param {{ page: string, scheme: string, width: number, ratio: number, sizeChanged: boolean, changed: boolean }[] | null} args.results
 * @param {string} args.runUrl the workflow run, where the images are an artifact
 * @param {string} [args.sha]
 * @param {{ check: string, ok: boolean, detail: string | null }[] | null} [args.smoke] what
 *   tests/visual/smoke.spec.js checked on the preview
 * @returns {string}
 */
export function renderPreviewComment({ url, results, runUrl, sha = '', smoke = null }) {
  const lines = [MARKER, '### Preview'];
  if (!url) {
    lines.push(
      '',
      `No preview for this push: the upload was skipped or failed. See [the run](${runUrl}).`
    );
    return `${lines.join('\n')}\n`;
  }
  lines.push(
    '',
    `**${url}**${sha ? ` (\`${sha.slice(0, 7)}\`)` : ''}`,
    '',
    "The site and the Worker as this pull request would deploy them, as a Worker Preview: its own view counts and presence, reading the site's databases. A preview visit changes nothing on the site. It is deleted when the pull request closes."
  );
  if (smoke?.length) {
    const failed = smoke.filter(result => !result.ok);
    lines.push(
      '',
      `#### Smoke checks on the preview: ${smoke.length - failed.length} of ${smoke.length} passed`
    );
    if (failed.length) {
      lines.push(
        '',
        ...failed.map(result => `- **${result.check}**${result.detail ? `: ${result.detail}` : ''}`)
      );
    }
  }
  if (!results) {
    lines.push('', `The screenshot comparison did not finish. See [the run](${runUrl}).`);
    return `${lines.join('\n')}\n`;
  }
  const changed = results.filter(result => result.changed);
  lines.push(
    '',
    `#### Screenshots against andernet.dev: ${changed.length} of ${results.length} changed`
  );
  if (changed.length) {
    lines.push(
      '',
      '| Page | Theme | Width | Changed |',
      '| --- | --- | --- | --- |',
      ...changed.map(
        result =>
          `| [${result.page}](${url}${result.page}) | ${result.scheme} | ${result.width} | ${result.sizeChanged ? 'height' : percent(result.ratio)} |`
      ),
      '',
      `The before, after and difference images are in the \`preview-screenshots\` artifact of [the run](${runUrl}).`
    );
  } else {
    lines.push('', 'No visible change on the pages compared.');
  }
  return `${lines.join('\n')}\n`;
}

/** The results the spec wrote, in page order; null when there are none. */
/** What smoke.spec.js wrote, one JSON file per check; null when there is nothing. */
export function readSmoke(dir) {
  if (!existsSync(dir)) return null;
  const files = readdirSync(dir).filter(file => file.endsWith('.json'));
  if (!files.length) return null;
  return files
    .map(file => JSON.parse(readFileSync(join(dir, file), 'utf8')))
    .sort((a, b) => Number(a.ok) - Number(b.ok) || a.check.localeCompare(b.check));
}

export function readResults(dir) {
  if (!existsSync(dir)) return null;
  const files = readdirSync(dir).filter(file => file.endsWith('.json'));
  if (!files.length) return null;
  return files
    .map(file => JSON.parse(readFileSync(join(dir, file), 'utf8')))
    .sort(
      (a, b) =>
        a.page.localeCompare(b.page) || a.scheme.localeCompare(b.scheme) || a.width - b.width
    );
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const { URL: url, SCREENSHOTS, RUN_URL, SHA } = process.env;
  // A failed smoke check fails the job, but the screenshots still finished: read what is there
  const ran = SCREENSHOTS === 'success' || SCREENSHOTS === 'failure';
  const results = ran ? readResults(process.argv[2] ?? '') : null;
  const smoke = ran ? readSmoke(process.argv[3] ?? '') : null;
  process.stdout.write(
    renderPreviewComment({
      url: url || null,
      results,
      runUrl: RUN_URL ?? '',
      sha: SHA ?? '',
      smoke,
    })
  );
}
