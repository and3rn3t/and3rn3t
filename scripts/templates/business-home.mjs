/**
 * The business home, at the site's root (#565 step 5): who Andernet helps and how, the services by
 * group with their prices, how visits work, the free class, and a way to book. The full menu stays
 * at /services/; the portfolio moved to /work/.
 *
 * Built on the business frame (business-chrome.mjs), with the services pages' stylesheet and
 * script, so the phone number and the Book button are always in view and "Next opening" comes from
 * the Worker. Its copy is services-data.json's `home`; the services, prices and hours are Square's.
 *
 * The portfolio's old anchors (/#projects, /#writing, the contact form's /#message-sent, the legacy
 * /#post/<slug> and /#project/<slug>) still lead somewhere: a small script in the head sends them on
 * to /work/ before anything is drawn.
 */

import { escapeHtml } from '../../modules/utils/html.js';
import { SERVICES_PATH } from '../../modules/utils/services.js';
import {
  AGREEMENT_PATH,
  AI_APPS_PATH,
  PORTFOLIO_HOME,
  QUOTE_PATH,
  SQUARE_NOTE,
  renderActions,
  renderBusinessPage,
  renderHoursList,
} from './business-chrome.mjs';
import { businessData, renderClassCard } from './services-page.mjs';

const esc = escapeHtml;

/** How many services each group shows before "and N more". */
const SHOWN_PER_GROUP = 4;
/** How many of the visit rules the home repeats (the rest are on /services/). */
const RULES_SHOWN = 3;

/**
 * The script that sends a portfolio anchor on to /work/: a section (#projects), and the legacy
 * #post/<slug> and #project/<slug> links, which /work/ sends on to their pages. Inline, in the head,
 * so it runs before the page is drawn; its hash is in the Content-Security-Policy like every inline
 * script's.
 * @param {string[]} anchors - ids that belong to the portfolio home
 */
export function anchorRedirect(anchors) {
  const ids = anchors.map(id => id.replaceAll(/[^a-z0-9-]/gi, '')).filter(Boolean);
  const pattern = [...ids.map(id => `${id}$`), '(post|project)\\/'].join('|');
  return `<script>if(/^#(${pattern})/.test(location.hash))location.replace('${PORTFOLIO_HOME}'+location.hash);</script>`;
}

function renderGroupCard(group) {
  const shown = group.services.slice(0, SHOWN_PER_GROUP);
  const more = group.services.length - shown.length;
  return `<li class="home-group">
            <h3 class="home-group__title">${esc(group.title)}</h3>${group.summary ? `\n            <p class="home-group__summary">${esc(group.summary)}</p>` : ''}
            <ul class="home-group__services">
              ${shown
                .map(
                  service => `<li>
                <a class="link" href="${service.path}">${esc(service.name)}</a>
                <span class="home-group__price">${esc(service.price)}<span class="home-group__time">, ${esc(service.duration)}</span></span>
              </li>`
                )
                .join('\n              ')}
            </ul>${more > 0 ? `\n            <p class="home-group__more"><a class="link" href="${SERVICES_PATH}#group-${group.id}">And ${more} more</a></p>` : ''}
          </li>`;
}

/**
 * Who comes to the door: a few lines about Matt, so a first-time visitor knows who they are
 * booking. Left out when services-data.json's `home` has no `about`.
 * @param {{ title: string, paragraphs: string[] } | undefined} about
 * @returns {string}
 */
function renderAbout(about) {
  if (!about?.paragraphs?.length) return '';
  return `
        <section class="home-about" aria-labelledby="about-title">
          <h2 class="services-section-title" id="about-title">${esc(about.title)}</h2>
          ${about.paragraphs.map(text => `<p>${esc(text)}</p>`).join('\n          ')}
        </section>`;
}

/**
 * @param {ReturnType<typeof import('../../modules/utils/services.js').servicesView>} view
 * @param {{ title: string, description: string, helpTitle: string, moreTitle: string, about?: { title: string, paragraphs: string[] } }} home - services-data.json's `home`
 *   (its `cardLine` is the share card's, scripts/og-pages.mjs)
 * @param {string[]} [anchors] - the portfolio home's ids, sent on to /work/
 * @returns {string} a complete HTML document
 */
export function renderBusinessHome(view, home, anchors = []) {
  const { business } = view;
  const cities = `${business.cities.slice(0, -1).join(', ')} and ${business.cities.at(-1)}`;
  return renderBusinessPage(view, {
    head: {
      title: `${business.legalName} | ${home.title}`,
      description: home.description,
      path: '/',
      structuredData: [businessData(view)],
      extraMeta: anchorRedirect(anchors),
    },
    mainClass: 'business-home',
    content: `
        <header class="services-head home-hero">
          <p class="eyebrow">${esc(business.kicker)}</p>
          <h1 class="services-title">${esc(home.title)}</h1>
          <p class="services-lede">${esc(business.greeting)}</p>
          ${renderActions(view, { href: business.bookingUrl, label: 'Book a visit' })}
          <p class="service-next home-hero__next" data-next-any hidden></p>
          ${SQUARE_NOTE}
        </header>

        <section class="home-help" aria-labelledby="help-title">
          <h2 class="services-section-title" id="help-title">${esc(home.helpTitle)}</h2>
          <ul class="home-groups">
          ${view.groups.map(renderGroupCard).join('\n          ')}
          </ul>
          <p class="services-more">
            <a class="link" href="${SERVICES_PATH}">Every service, what it includes and what it costs</a>
          </p>
        </section>
${renderClassCard(view)}${renderAbout(home.about)}
        <section class="visits" aria-labelledby="visits-title">
          <h2 class="services-section-title" id="visits-title">How visits work</h2>
          <ul class="visits__list">
            ${view.visits
              .slice(0, RULES_SHOWN)
              .map(rule => `<li><strong>${esc(rule.lead)}</strong> ${esc(rule.text)}</li>`)
              .join('\n            ')}
          </ul>
          <p class="visits__terms">
            <a class="link" href="${SERVICES_PATH}#how-visits-work">All of how visits work</a>, and the
            <a class="link" href="${AGREEMENT_PATH}">client agreement</a>.
          </p>
        </section>

        <section class="home-more" aria-labelledby="more-title">
          <h2 class="services-section-title" id="more-title">${esc(home.moreTitle)}</h2>
          <ul class="home-more__list">
            <li>
              <a class="home-more__link" href="${QUOTE_PATH}">Plan a website or app</a>
              <p>Answer a few questions and see a ballpark price for a custom website or app.</p>
            </li>
            <li>
              <a class="home-more__link" href="${AI_APPS_PATH}">Which AI app is right for me?</a>
              <p>Seven AI apps compared in plain words, with what each costs.</p>
            </li>
          </ul>
        </section>

        <section class="where" aria-labelledby="where-title">
          <h2 class="services-section-title" id="where-title">Where and when</h2>
          <p class="where__area">
            I come to you, anywhere in the ${esc(business.area)}: ${esc(cities)}, and the towns
            around them.
          </p>
          ${renderHoursList(view)}
        </section>`,
  });
}
