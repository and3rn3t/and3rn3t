/**
 * Related posts and projects (#417): for each post and each project page, the three nearest
 * others, by Workers AI text embeddings made at build time. Nothing runs at visitor time.
 *
 * Writes data/related.json: `{ model, inputsSha, related: { "posts/<slug>": ["projects/<slug>", ...] } }`.
 * The embeddings are made only when what is embedded changes (inputsSha hashes the model and
 * every text), so a quiet day makes no diff. scripts/generate-site.mjs reads the file and the
 * post and project templates list the links; with no file, the pages have no "Related" list.
 *
 * Needs CLOUDFLARE_ACCOUNT_ID and WORKERS_AI_TOKEN (a token with Workers AI access only). With no
 * token it keeps the committed file and says so, as scripts/render-post-audio.mjs does.
 *
 * Usage: node scripts/related.mjs [--dry-run]
 */

import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { projectPages } from '../modules/utils/projects.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
export const RELATED_FILE = join(ROOT, 'data', 'related.json');
export const MODEL = '@cf/baai/bge-base-en-v1.5';
export const NEIGHBOURS = 3;

/** @typedef {{ key: string, text: string }} RelatedItem */

/**
 * What is embedded for each page: its title, summary and tags (a post) or stack (a project).
 * @param {{ posts: object[] }} postsData
 * @param {object} projectsData
 * @param {object} githubData
 * @returns {RelatedItem[]}
 */
export function relatedItems(postsData, projectsData, githubData) {
  const posts = postsData.posts.map(post => ({
    key: `posts/${post.slug}`,
    text: [post.title, post.summary, (post.tags ?? []).join(', ')].join('\n'),
  }));
  const projects = projectPages(projectsData, githubData).map(view => ({
    key: `projects/${view.pageSlug}`,
    text: [
      view.displayName,
      view.description,
      view.longDescription ?? '',
      (view.technologies ?? []).join(', '),
    ].join('\n'),
  }));
  return [...posts, ...projects];
}

/** @param {RelatedItem[]} items */
export const inputsSha = items =>
  createHash('sha256')
    .update(JSON.stringify({ model: MODEL, items }))
    .digest('hex');

/** @param {number[]} a @param {number[]} b */
export function cosine(a, b) {
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }
  return dot / (Math.sqrt(normA) * Math.sqrt(normB) || 1);
}

/**
 * The nearest others for each item, ties broken by key so the result is stable.
 * @param {RelatedItem[]} items
 * @param {number[][]} vectors one per item, in the same order
 * @returns {Record<string, string[]>}
 */
export function nearest(items, vectors, count = NEIGHBOURS) {
  return Object.fromEntries(
    items.map((item, i) => [
      item.key,
      items
        .map((other, j) => ({
          key: other.key,
          score: i === j ? -Infinity : cosine(vectors[i], vectors[j]),
        }))
        .sort((a, b) => b.score - a.score || a.key.localeCompare(b.key))
        .slice(0, count)
        .map(({ key }) => key),
    ])
  );
}

/** One batched call: Workers AI returns one vector per text. */
export async function embed(texts, { account, token }) {
  const response = await fetch(
    `https://api.cloudflare.com/client/v4/accounts/${account}/ai/run/${MODEL}`,
    {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: texts }),
    }
  );
  const body = await response.json().catch(() => null);
  const vectors = body?.result?.data;
  if (!response.ok || !Array.isArray(vectors) || vectors.length !== texts.length) {
    throw new Error(
      `Workers AI ${MODEL} failed (${response.status}): ${JSON.stringify(body?.errors ?? body).slice(0, 300)}`
    );
  }
  return vectors;
}

/** The committed file, or null before the first run. Read, not checked first: no race with the write. */
function readRelated() {
  try {
    return JSON.parse(readFileSync(RELATED_FILE, 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

const readJson = file => JSON.parse(readFileSync(join(ROOT, file), 'utf8'));

async function main() {
  const items = relatedItems(
    readJson('posts-data.json'),
    readJson('projects-data.json'),
    readJson('github-data.json')
  );
  const sha = inputsSha(items);
  const current = readRelated();
  if (current?.inputsSha === sha) {
    console.log(`related: ${items.length} pages, nothing changed`);
    return;
  }
  if (process.argv.includes('--dry-run')) {
    console.log(`related: ${items.length} pages changed since the last run; would embed them`);
    return;
  }
  const account = process.env.CLOUDFLARE_ACCOUNT_ID;
  const token = process.env.WORKERS_AI_TOKEN;
  if (!account || !token) {
    console.log(
      'related: no CLOUDFLARE_ACCOUNT_ID or WORKERS_AI_TOKEN: skipping (keeping the old file, if any)'
    );
    return;
  }
  const vectors = await embed(
    items.map(item => item.text),
    { account, token }
  );
  mkdirSync(dirname(RELATED_FILE), { recursive: true });
  writeFileSync(
    RELATED_FILE,
    `${JSON.stringify({ model: MODEL, inputsSha: sha, related: nearest(items, vectors) }, null, 2)}\n`
  );
  console.log(`related: embedded ${items.length} pages, wrote data/related.json`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
