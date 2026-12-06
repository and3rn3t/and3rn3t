/**
 * The verified Webmentions (#457), copied from the Worker (GET /api/webmentions) into
 * data/webmentions.json, which scripts/generate-site.mjs renders under each post. The daily data
 * workflow runs it. If the Worker cannot answer, the file is left as it is.
 *
 * Usage: node scripts/update-webmentions.mjs
 */

import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
export const MENTIONS_FILE = join(ROOT, 'data', 'webmentions.json');
const API = 'https://andernet.dev/api/webmentions';

/** Only the fields a page shows, in a stable order, so the file changes only when they do. */
export const keep = mention => ({
  target: mention.target,
  source: mention.source,
  kind: mention.kind,
  author: { name: mention.author?.name ?? null, url: mention.author?.url ?? null },
  content: mention.content ?? null,
  published: mention.published ?? null,
  verified: (mention.verified ?? '').slice(0, 10),
});

async function main() {
  let body;
  try {
    const response = await fetch(API, { signal: AbortSignal.timeout(15_000) });
    if (!response.ok) throw new Error(`${response.status}`);
    body = await response.json();
  } catch (error) {
    console.log(
      `update-webmentions: the Worker did not answer (${error.message}); file left as it is`
    );
    return;
  }
  const mentions = (body.mentions ?? []).map(keep);
  const next = `${JSON.stringify({ mentions }, null, 2)}\n`;
  let before = '';
  try {
    before = readFileSync(MENTIONS_FILE, 'utf8');
  } catch {
    // No file yet: it is written below
  }
  if (next !== before) writeFileSync(MENTIONS_FILE, next);
  console.log(`update-webmentions: ${mentions.length} verified mention(s)`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main();
