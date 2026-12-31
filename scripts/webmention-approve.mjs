/**
 * Approve a site's Webmentions by hand (#476). A site's first verified mention is not listed until
 * it is approved; after that, the site's later mentions are approved as they are verified. The post
 * page shows it within five minutes (the cache on GET /api/webmentions), and the daily data
 * refresh copies it into the built pages.
 *
 * To take one down instead: pnpm webmention:remove <source URL>.
 *
 * Usage:
 *   pnpm webmention:approve --list               what is waiting: source, target, author, text
 *   pnpm webmention:approve <source URL> [--dry-run]
 */

import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

/** The id of the D1 database andernet-webmentions (worker/cloudflare.config.ts). */
const DATABASE = 'e342dd40-973f-490e-9b82-8d655db6bbff';

const quote = value => `'${String(value).replaceAll("'", "''")}'`;

/** The verified mentions that wait for approval. */
export const WAITING_SQL =
  "SELECT source, target, author_name, content FROM mentions WHERE status = 'verified' AND approved_at IS NULL ORDER BY received_at;";

/**
 * The statement that approves every verified mention from one source, as stored: an http(s) URL
 * without its fragment.
 * @param {string} source
 * @param {Date} [now]
 * @returns {string}
 */
export function approvalSql(source, now = new Date()) {
  const url = new URL(source);
  if (!/^https?:$/.test(url.protocol)) throw new Error('The source must be an http(s) URL.');
  url.hash = '';
  return `UPDATE mentions SET approved_at = ${quote(now.toISOString())} WHERE source = ${quote(url.href)} AND status = 'verified' AND approved_at IS NULL;`;
}

function main() {
  const args = process.argv.slice(2);
  const [source] = args.filter(arg => !arg.startsWith('--'));
  if (!source && !args.includes('--list')) {
    console.error('Usage: pnpm webmention:approve --list | <source URL> [--dry-run]');
    process.exitCode = 1;
    return;
  }
  const sql = source ? approvalSql(source) : WAITING_SQL;
  if (args.includes('--dry-run')) {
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
