/**
 * "Related" at the foot of a post or project page (#417): the three nearest pages by meaning,
 * from data/related.json (scripts/related.mjs). Its own stylesheet, so article.css stays in budget.
 */

import { escapeHtml as esc } from '../../modules/utils/html.js';

export const RELATED_STYLESHEET = '/styles/related.css';

/** @typedef {{ href: string, title: string, kind: 'Post' | 'Project', summary: string }} RelatedLink */

/**
 * The links for one page, skipping any key that no longer has a page (a renamed slug, until the
 * next run of scripts/related.mjs).
 * @param {string[] | undefined} keys e.g. ["posts/<slug>", "projects/<slug>"]
 * @param {Map<string, RelatedLink>} pages every page by key
 * @returns {RelatedLink[]}
 */
export const relatedLinks = (keys, pages) =>
  (keys ?? []).map(key => pages.get(key)).filter(Boolean);

/**
 * @param {RelatedLink[]} links
 * @returns {string} the section, or nothing when there are no links
 */
export function renderRelated(links) {
  if (!links.length) return '';
  const items = links
    .map(
      link => `
            <li class="related__item">
              <a class="related__link" href="${esc(link.href)}">
                <span class="eyebrow">${link.kind}</span>
                <span class="related__title">${esc(link.title)}</span>
                <span class="related__summary">${esc(link.summary)}</span>
              </a>
            </li>`
    )
    .join('');
  return `

        <section class="related" aria-labelledby="related-title">
          <h2 class="related__title-heading" id="related-title">Related</h2>
          <ul class="related__list">${items}
          </ul>
        </section>`;
}
