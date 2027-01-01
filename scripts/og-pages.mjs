/**
 * Which share cards the site has besides og/default.png: one per post, one per project page
 * that has no screenshot card of its own (images/projects/<name>-og.jpg), one per year in review,
 * and the business pages' card, which never names the day job as the portfolio card does. scripts/generate-og.mjs
 * renders them; the post and project templates use a card only when its file exists, so a new
 * page shows the default card until the daily data workflow has rendered its own.
 *
 * No dependencies beyond the site's own modules: the daily workflow hashes the inputs with jq and
 * this file's source, so it decides whether to install Chromium before any package is installed.
 */

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { projectPages } from '../modules/utils/projects.js';
import { reviewYears, yearCardPath } from './templates/years.mjs';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** "2026-11-13" as "13 Nov 2026", the same in every locale and time zone. */
export function cardDate(iso) {
  const [year, month, day] = String(iso).split('-').map(Number);
  if (!year || !month || !day) return '';
  return `${day} ${MONTHS[month - 1]} ${year}`;
}

/**
 * A year's totals in one sentence, for its page's description and its share card. The
 * contributions come last, on their own: they can include private repositories, the rest cannot.
 * @param {{ contributions: number, commits: number, pullRequests: number, repositories: number }} totals
 */
export function yearSummary(totals) {
  const n = (value, one, many = `${one}s`) =>
    `${value.toLocaleString('en-US')} ${value === 1 ? one : many}`;
  return `${n(totals.commits, 'commit')} and ${n(totals.pullRequests, 'pull request')} across ${n(totals.repositories, 'public repository', 'public repositories')}, and ${n(totals.contributions, 'contribution')} in all.`;
}

/** Where a post's card lives, as a site path. */
export const postCardPath = slug => `/og/posts/${slug}.png`;
/** The business pages' card, as a site path: every business page shares it. */
export const BUSINESS_CARD = '/og/business.png';
/** Where a project page's card lives, as a site path. */
export const projectCardPath = pageSlug => `/og/projects/${pageSlug}.png`;

/**
 * @param {string} root - the repository
 * @returns {{ path: string, kicker: string, title: string, description: string, address: string }[]}
 */
export function pageCards(root) {
  const read = file => JSON.parse(readFileSync(join(root, file), 'utf8'));
  const posts = read('posts-data.json').posts ?? [];
  const cards = posts.map(post => ({
    path: postCardPath(post.slug),
    kicker: [
      'POST',
      cardDate(post.date),
      post.readingMinutes ? `${post.readingMinutes} MIN READ` : '',
    ]
      .filter(Boolean)
      .join(' · '),
    title: post.title,
    description: post.summary ?? '',
    address: `andernet.dev/posts/${post.slug}/`,
  }));
  for (const view of projectPages(read('projects-data.json'), read('github-data.json'))) {
    if (
      view.screenshot &&
      existsSync(join(root, `images/projects/${view.screenshot.name}-og.jpg`))
    ) {
      continue;
    }
    cards.push({
      path: projectCardPath(view.pageSlug),
      kicker: `PROJECT · ${view.language.toUpperCase()}`,
      title: view.displayName,
      description: view.description,
      address: `andernet.dev${view.pageUrl}`,
    });
  }
  // One per year-in-review page (#448)
  for (const year of reviewYears(root)) {
    const review = read(`data/years/${year}.json`);
    cards.push({
      path: yearCardPath(year),
      kicker: review.final
        ? 'YEAR IN REVIEW'
        : `YEAR IN REVIEW · TO ${cardDate(review.asOf).toUpperCase()}`,
      title: `${year} in code`,
      description: yearSummary(review.totals),
      address: `andernet.dev/year/${year}/`,
    });
  }
  // The business pages' card (services-data.json): the business, the home's title and one line
  const { business, home } = read('services-data.json');
  cards.push({
    path: BUSINESS_CARD,
    kicker: `${business.legalName} · ${business.kicker}`.toUpperCase(),
    title: home.title,
    description: home.cardLine,
    address: 'andernet.dev',
  });
  return cards;
}
