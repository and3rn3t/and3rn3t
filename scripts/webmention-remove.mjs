/**
 * Take one Webmention down by hand (#476): marks every mention from that source as deleted in the
 * live D1 database, with a reason the receiver respects (a mention taken down this way is not taken
 * again when it is sent again). The post page stops showing it within five minutes (the cache on
 * GET /api/webmentions); the copy in data/webmentions.json goes at the next daily data refresh.
 *
 * To stop a whole site, add its host to worker/webmention-blocklist.json and deploy instead.
 *
 * Usage: pnpm webmention:remove <source URL> [--dry-run]
 */

import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

/** The id of the D1 database andernet-webmentions (worker/cloudflare.config.ts). */
const DATABASE = 'e342dd40-973f-490e-9b82-8d655db6bbff';
/** Must equal REMOVED_REASON in worker/webmention.js (tests/worker/webmention.test.js checks). */
export const REMOVED_REASON = 'Removed by hand.';

const quote = value => `'${String(value).replaceAll("'", "''")}'`;

/**
 * The statement for one source, as stored: an http(s) URL without its fragment.
 * @param {string} source
 * @param {Date} [now]
 * @returns {string}
 */
export function removalSql(source, now = new Date()) {
  const url = new URL(source);
  if (!/^https?:$/.test(url.protocol)) throw new Error('The source must be an http(s) URL.');
  url.hash = '';
  return `UPDATE mentions SET status = 'deleted', reason = ${quote(REMOVED_REASON)}, checked_at = ${quote(now.toISOString())} WHERE source = ${quote(url.href)};`;
}

function main() {
  const [source] = process.argv.slice(2).filter(arg => !arg.startsWith('--'));
  if (!source) {
    console.error('Usage: pnpm webmention:remove <source URL> [--dry-run]');
    process.exitCode = 1;
    return;
  }
  const sql = removalSql(source);
  if (process.argv.includes('--dry-run')) {
    console.log(sql);
    return;
  }
  const result = spawnSync(
    'pnpm',
    ['--dir', 'worker', 'exec', 'cf', 'd1', 'query', DATABASE, '--sql', sql],
    { stdio: 'inherit' }
  );
  process.exitCode = result.status ?? 1;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main();
