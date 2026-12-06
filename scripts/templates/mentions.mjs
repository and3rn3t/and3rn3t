/**
 * Webmentions under a post (#457): the verified ones (data/webmentions.json, which the daily data
 * workflow copies from GET /api/webmentions), rendered at build time. modules/webmentions.js asks
 * for newer ones when the page is read and redraws the list the same way.
 *
 * Everything in a mention came from someone else's page: it is escaped here (textContent in the
 * module), every link is rel="nofollow ugc", and nothing is shown as markup.
 */

import { escapeHtml } from '../../modules/utils/html.js';
import { cardDate } from '../og-pages.mjs';
import { SITE } from './chrome.mjs';

const esc = escapeHtml;

export const WEBMENTION_ENDPOINT = `${SITE}/api/webmention`;
export const MENTION_REL = 'nofollow ugc noopener';

export const KIND_LABEL = {
  reply: 'replied',
  like: 'liked this',
  repost: 'shared this',
  mention: 'mentioned this',
};

/** The host of an address, without www. */
export const hostOf = url => {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return url;
  }
};

/** An http(s) address as given, or null: a stranger's javascript: link is no link. */
const safeHref = url => (/^https?:\/\//i.test(url ?? '') ? url : null);

function renderMention(mention) {
  const who = mention.author?.name || hostOf(mention.source);
  const whoHref = safeHref(mention.author?.url) ?? safeHref(mention.source);
  const date = (mention.published ?? mention.verified ?? '').slice(0, 10);
  const when = /^\d{4}-\d{2}-\d{2}$/.test(date)
    ? ` &middot; <time datetime="${date}">${esc(cardDate(date))}</time>`
    : '';
  const source = safeHref(mention.source);
  return `<li class="mention">
              <p class="mention__head">
                ${whoHref ? `<a class="link" href="${esc(whoHref)}" rel="${MENTION_REL}">${esc(who)}</a>` : esc(who)}
                <span class="mention__kind">${KIND_LABEL[mention.kind] ?? KIND_LABEL.mention}</span>${when}
              </p>${
                mention.content
                  ? `
              <p class="mention__content">${esc(mention.content)}</p>`
                  : ''
              }${
                source
                  ? `
              <a class="link mention__source" href="${esc(source)}" rel="${MENTION_REL}">Read it on ${esc(hostOf(source))}</a>`
                  : ''
              }
            </li>`;
}

/**
 * The mentions section under a post. Always there (hidden when empty), so the module has a place
 * for the first one.
 * @param {{ slug: string }} post
 * @param {object[]} mentions - this post's verified mentions, newest first
 */
export function renderMentions(post, mentions) {
  const target = `${SITE}/posts/${post.slug}/`;
  return `
        <section class="mentions" aria-labelledby="mentions-title" data-mentions="${esc(target)}" data-count="${mentions.length}"${mentions.length ? '' : ' hidden'}>
          <h2 class="mentions__title" id="mentions-title">Mentioned elsewhere</h2>
          <ol class="mentions__list">
            ${mentions.map(renderMention).join('\n            ')}
          </ol>
          <p class="mentions__note">
            Linked to this post from your own site? Send a
            <a class="link" href="https://indieweb.org/Webmention">Webmention</a> to
            <code>${WEBMENTION_ENDPOINT}</code>; it shows here once it has been checked.
          </p>
        </section>`;
}
