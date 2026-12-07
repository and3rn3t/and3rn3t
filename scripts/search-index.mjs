/**
 * The palette's full-content search index (#408), written to search-index.json by
 * scripts/generate-site.mjs. One entry per post and per curated project; modules/utils/search.js
 * ranks them in the browser. The file is fetched only when someone opens the palette, and
 * tests/unit/search.test.js keeps it under its size budget.
 */

import { tokenize } from '../modules/utils/search.js';
import { projectView } from '../modules/utils/projects.js';

const GITHUB = 'https://github.com/and3rn3t';

/** @param {string} html */
const textOf = html =>
  html
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&[#\w]+;/g, ' ');

/** @param {string} html */
const headingsOf = html =>
  [...html.matchAll(/<h[2-4][^>]*>([\s\S]*?)<\/h[2-4]>/gi)].map(m => textOf(m[1]));

/**
 * Every word of a page (so it can be found by a word only it uses), unique, most frequent first; the words in `priority` come first whatever
 * their count, because headings and tags say what a page is about. Stored unfolded (no plural
 * fold): the browser tokenizes them again.
 * @param {string[]} priority
 * @param {string} body
 * @param {string[]} [exclude] words already in the title or summary
 * @returns {string}
 */
export function termsOf(priority, body, exclude = []) {
  const skip = new Set(exclude.flatMap(tokenize));
  const words = text =>
    String(text)
      .toLowerCase()
      .split(/[^\p{L}\p{N}]+/u)
      .filter(word => tokenize(word).length === 1 && !skip.has(tokenize(word)[0]));
  const counts = new Map();
  for (const word of words(body)) counts.set(word, (counts.get(word) ?? 0) + 1);
  return [
    ...new Set([
      ...priority.flatMap(words),
      ...[...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([word]) => word),
    ]),
  ].join(' ');
}

/**
 * @param {{ posts: object[], projects: object[] }} data posts-data.json's posts and
 *   projects-data.json's projects
 * @returns {{ entries: import('../modules/utils/search.js').SearchEntry[] }}
 */
export function buildSearchIndex({ posts, projects }) {
  const postEntries = posts.map(post => ({
    id: `post:${post.slug}`,
    kind: 'post',
    url: `/posts/${encodeURIComponent(post.slug)}/`,
    title: post.title,
    summary: post.summary,
    terms: termsOf([...(post.tags ?? []), ...headingsOf(post.content)], textOf(post.content), [
      post.title,
      post.summary,
    ]),
  }));
  const projectEntries = projects.map(project => {
    const { pageUrl } = projectView(null, project);
    const title = project.displayName || project.name;
    return {
      id: `project:${project.name}`,
      kind: 'project',
      url: pageUrl ?? (project.github_repo ? `https://github.com/${project.github_repo}` : GITHUB),
      title,
      summary: project.description ?? '',
      terms: termsOf(
        [project.name, project.category ?? '', ...(project.technologies ?? [])],
        [project.longDescription ?? '', ...(project.highlights ?? [])].join(' '),
        [title, project.description ?? '']
      ),
    };
  });
  return { entries: [...postEntries, ...projectEntries] };
}
