/**
 * Sending Webmentions (#457, W3C Webmention): when a post is new or its words change, tell each
 * site it links to, through the endpoint that site advertises. Most sites advertise none, and
 * then nothing is sent.
 *
 * data/webmentions-sent.json remembers, per post, a hash of its text and each link's outcome, so
 * a post is looked at again only when it changes. When it does, the links it used to have are
 * told too (the spec's way of saying "this post no longer links to you").
 *
 * The daily data workflow runs it, after the post is live: a receiver fetches the post to check
 * the link, so a post that is not served yet is left for the next run.
 *
 * Usage: node scripts/send-webmentions.mjs [--dry-run]
 *        node scripts/send-webmentions.mjs --discover <url>   (print a page's endpoint, send nothing)
 */

import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
export const SENT_FILE = join(ROOT, 'data', 'webmentions-sent.json');
export const SITE = 'https://andernet.dev';
const USER_AGENT = 'andernet.dev Webmention sender (+https://andernet.dev/)';
const TIMEOUT_MS = 10_000;
/** Enough of any page to find its endpoint in the <head>, without reading a whole video. */
const MAX_HTML_BYTES = 1_000_000;

const decodeAmp = value => value.replaceAll('&amp;', '&');

/**
 * The external links in a post's HTML: absolute http(s) links off this site, each once.
 * @param {string} html
 * @returns {string[]}
 */
export function externalLinks(html) {
  const links = new Set();
  for (const [, , href] of html.matchAll(/<a\b[^>]*?\bhref\s*=\s*(["'])(.*?)\1/gi)) {
    let url;
    try {
      url = new URL(decodeAmp(href));
    } catch {
      continue; // a relative link is this site's own
    }
    if (!/^https?:$/.test(url.protocol) || url.hostname === new URL(SITE).hostname) continue;
    url.hash = '';
    links.add(url.href);
  }
  return [...links];
}

/** The rel values a Link header gives each URL, in order: [[url, ['webmention', ...]], ...]. */
function linkHeaderEntries(header) {
  const entries = [];
  // Values are separated by commas outside <...> and quotes
  for (const part of header.match(/<[^>]*>(?:\s*;\s*[^,;]+=(?:"[^"]*"|[^,;]*))*/g) ?? []) {
    const url = /<([^>]*)>/.exec(part)[1];
    const rel = /;\s*rel\s*=\s*(?:"([^"]*)"|([^\s;,]+))/i.exec(part);
    if (rel) entries.push([url, (rel[1] ?? rel[2]).toLowerCase().split(/\s+/)]);
  }
  return entries;
}

/** One attribute of a tag's attribute text, quoted or not; undefined when it is not there. */
function attribute(attributes, name) {
  const match = new RegExp(
    `(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'>]+))`,
    'i'
  ).exec(attributes);
  return match ? (match[1] ?? match[2] ?? match[3]) : undefined;
}

/**
 * A page's Webmention endpoint, by the spec's order: the first Link header with rel=webmention,
 * else the first <link> or <a> in the document with rel=webmention and an href. Relative to the
 * page's final URL after redirects; an empty href is the page itself.
 * @param {{ url: string, linkHeaders: string[], html: string }} page
 * @returns {string | null}
 */
export function findEndpoint({ url, linkHeaders, html }) {
  for (const header of linkHeaders) {
    for (const [href, rels] of linkHeaderEntries(header)) {
      if (rels.includes('webmention')) return new URL(href, url).href;
    }
  }
  // Comments hold no endpoint (webmention.rocks test 13); escaped markup is not a tag anyway
  const markup = withoutComments(html);
  for (const [, , attributes] of markup.matchAll(/<(link|a)\b([^>]*)>/gi)) {
    const rel = attribute(attributes, 'rel');
    const href = attribute(attributes, 'href');
    if (rel === undefined || href === undefined) continue;
    if (rel.toLowerCase().split(/\s+/).includes('webmention')) {
      return new URL(decodeAmp(href), url).href;
    }
  }
  return null;
}

/** HTML without its comments, removed until none is left (`<!<!-- -->-- -->` leaves no comment). */
function withoutComments(html) {
  let text = html;
  let previous;
  do {
    previous = text;
    text = text.replace(/<!--[\s\S]*?-->/g, '');
  } while (text !== previous);
  return text;
}

async function fetchWithTimeout(url, init = {}) {
  return fetch(url, {
    redirect: 'follow',
    ...init,
    headers: { 'User-Agent': USER_AGENT, ...init.headers },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
}

/** Read at most MAX_HTML_BYTES of a response as text. */
async function readSome(response) {
  if (!response.body) return '';
  const reader = response.body.getReader();
  const chunks = [];
  let size = 0;
  while (size < MAX_HTML_BYTES) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    size += value.length;
  }
  reader.cancel().catch(() => {});
  return Buffer.concat(chunks).toString('utf8');
}

/** Fetch a page and find its endpoint. */
export async function discover(url) {
  const response = await fetchWithTimeout(url, { headers: { Accept: 'text/html' } });
  const linkHeaders = response.headers.get('link') ? [response.headers.get('link')] : [];
  const type = response.headers.get('content-type') ?? '';
  const html = type.includes('html') ? await readSome(response) : '';
  if (!type.includes('html')) response.body?.cancel().catch(() => {});
  return findEndpoint({ url: response.url || url, linkHeaders, html });
}

/** Send one Webmention; the receiver's status code. */
async function send(endpoint, source, target) {
  const response = await fetchWithTimeout(endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ source, target }),
    redirect: 'manual',
  });
  response.body?.cancel().catch(() => {});
  return response.status;
}

export const postHash = post =>
  createHash('sha256').update(post.content).digest('hex').slice(0, 16);

/**
 * Which posts to look at: those whose text changed since the last run, with every link to tell,
 * now and before.
 * @param {{ slug: string, content: string }[]} posts
 * @param {{ posts: Record<string, { hash: string, targets: Record<string, object> }> }} sent
 * @returns {{ slug: string, hash: string, source: string, targets: string[] }[]}
 */
export function planSends(posts, sent) {
  return posts
    .map(post => ({ post, hash: postHash(post), before: sent.posts[post.slug] }))
    .filter(({ hash, before }) => before?.hash !== hash)
    .map(({ post, hash, before }) => ({
      slug: post.slug,
      hash,
      source: `${SITE}/posts/${post.slug}/`,
      targets: [
        ...new Set([...externalLinks(post.content), ...Object.keys(before?.targets ?? {})]),
      ],
    }));
}

export const readSent = () =>
  existsSync(SENT_FILE) ? JSON.parse(readFileSync(SENT_FILE, 'utf8')) : { posts: {} };

async function main() {
  const discoverAt = process.argv.indexOf('--discover');
  if (discoverAt !== -1) {
    const url = process.argv[discoverAt + 1];
    console.log(`${url} → ${(await discover(url)) ?? 'no endpoint'}`);
    return;
  }
  const dryRun = process.argv.includes('--dry-run');
  const { posts } = JSON.parse(readFileSync(join(ROOT, 'posts-data.json'), 'utf8'));
  const sent = readSent();
  const plan = planSends(posts, sent);
  console.log(`send-webmentions: ${plan.length} post(s) new or changed`);
  const today = new Date().toISOString().slice(0, 10);

  for (const { slug, hash, source, targets } of plan) {
    const live = await fetchWithTimeout(source, { method: 'HEAD' }).catch(() => null);
    if (!live?.ok) {
      console.log(`  ${slug}: not served yet (${live?.status ?? 'no answer'}); next run`);
      continue;
    }
    const current = new Set(externalLinks(posts.find(post => post.slug === slug).content));
    const results = {};
    for (const target of targets) {
      let endpoint = null;
      let status = null;
      try {
        endpoint = await discover(target);
        if (endpoint && !dryRun) status = await send(endpoint, source, target);
      } catch (error) {
        console.log(`  ${slug} → ${target}: ${error.message}`);
      }
      console.log(
        `  ${slug} → ${target}: ${endpoint ? `${dryRun ? 'would send to' : `sent (${status}) to`} ${endpoint}` : 'no endpoint'}`
      );
      // A link the post no longer has is told once, then forgotten
      if (current.has(target)) results[target] = { endpoint, status, date: today };
    }
    if (!dryRun) sent.posts[slug] = { hash, targets: results };
  }

  if (dryRun) return;
  const live = new Set(posts.map(post => post.slug));
  for (const slug of Object.keys(sent.posts)) if (!live.has(slug)) delete sent.posts[slug];
  const sorted = Object.fromEntries(
    Object.entries(sent.posts).sort(([a], [b]) => a.localeCompare(b))
  );
  writeFileSync(SENT_FILE, `${JSON.stringify({ posts: sorted }, null, 2)}\n`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
