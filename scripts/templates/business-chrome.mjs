/**
 * The frame every business page shares: the bar (the name, the phone number, the way to book and
 * the theme toggle), the footer (how to reach the business, and when), and the page around them.
 * The services pages (services-page.mjs) and the quote form, the AI app guide and the agreement
 * (business-pages.mjs) are all built on it.
 *
 * `view` is `servicesView()` (modules/utils/services.js).
 */

import { escapeHtml } from '../../modules/utils/html.js';
import { icon } from '../../modules/utils/icon.js';
import { SERVICES_PATH } from '../../modules/utils/services.js';
import { BUSINESS_CARD } from '../og-pages.mjs';
import { SITE, renderHead } from './chrome.mjs';

const esc = escapeHtml;

/** Where the wordmark leads: the business home, at the site's root since #565 step 5. */
export const BUSINESS_HOME = '/';
/** Where the portfolio lives since the business took the root. */
export const PORTFOLIO_HOME = '/work/';
export const BUSINESS_ID = `${SITE}/#business`;

export const QUOTE_PATH = '/quote/';
export const AI_APPS_PATH = '/ai-apps/';
export const AGREEMENT_PATH = '/agreement/';

/** Until the business pages are announced, search engines are asked to leave them out. */
const robotsFor = view => (view.published ? undefined : 'noindex, follow');

export const telHref = phone => `tel:${phone}`;

function renderBusinessNav({ business }) {
  return `<nav class="site-nav scrolled business-nav" aria-label="Main navigation">
      <div class="wrap site-nav__inner">
        <a href="${BUSINESS_HOME}" class="site-nav__logo business-nav__logo">andernet</a>
        <div class="site-nav__actions">
          <a class="link business-nav__phone" href="${telHref(business.phone)}">${esc(business.phoneDisplay)}</a>
          <a class="button button--primary business-nav__book" href="${esc(business.bookingUrl)}">Book a visit</a>
          <button
            type="button"
            class="icon-button"
            id="theme-toggle"
            aria-label="Switch to dark theme"
            title="Switch to dark theme (T)"
          >
            ${icon('moon')}
          </button>
        </div>
      </div>
    </nav>`;
}

export function renderHoursList({ business }) {
  return `<dl class="hours">
              ${business.hours.map(run => `<div class="hours__row"><dt>${esc(run.days)}</dt><dd>${esc(run.hours)}</dd></div>`).join('\n              ')}
            </dl>`;
}

function renderBusinessFooter(view) {
  const { business } = view;
  return `<footer class="site-footer business-footer">
      <div class="wrap business-footer__inner">
        <div class="business-footer__contact">
          <p class="business-footer__name">${esc(business.legalName)}</p>
          <p>
            <a class="link" href="${telHref(business.phone)}">${esc(business.phoneDisplay)}</a><br />
            <a class="link" href="mailto:${esc(business.email)}">${esc(business.email)}</a>
          </p>
          <p>In-home tech help in the ${esc(business.area)}.</p>
        </div>
        <div class="business-footer__hours">
          <p class="eyebrow">Hours</p>
          ${renderHoursList(view)}
        </div>
        <ul class="business-footer__links">
          <li><a class="link" href="${SERVICES_PATH}">Services and prices</a></li>
          <li><a class="link" href="${SERVICES_PATH}#how-visits-work">How visits work</a></li>
          <li><a class="link" href="${esc(business.bookingUrl)}">Book a visit</a></li>
          <li><a class="link" href="${AI_APPS_PATH}">Which AI app is right for me?</a></li>
          <li><a class="link" href="${QUOTE_PATH}">Plan a website or app</a></li>
          <li><a class="link" href="${AGREEMENT_PATH}">Client agreement</a></li>${
            business.facebookUrl
              ? `\n          <li><a class="link" href="${esc(business.facebookUrl)}" rel="me">Andernet on Facebook</a></li>`
              : ''
          }
          <li><a class="link" href="${PORTFOLIO_HOME}">${esc(business.owner)}&rsquo;s software projects</a></li>
        </ul>
      </div>
    </footer>`;
}

/** The theme toggle is the only script most business pages need. */
const THEME_ONLY_SCRIPT = '/modules/services-page.js';

/**
 * A whole page: the head, the bar, the main content and the footer.
 * @param {object} view - servicesView()
 * @param {object} page
 * @param {object} page.head - title, description, path and structuredData, as renderHead() takes them
 * @param {string} page.mainClass - the page's own class on <main>
 * @param {string} page.content - the markup inside <main>'s wrap
 * @param {string[]} [page.stylesheets] - more stylesheets, after services.css
 * @param {string} [page.script] - the page's module, in place of the theme toggle alone
 * @param {string} [page.afterMain] - markup between <main> and the footer
 * @returns {string} a complete HTML document
 */
export function renderBusinessPage(
  view,
  { head, mainClass, content, stylesheets = [], script = THEME_ONLY_SCRIPT, afterMain = '' }
) {
  return `<!doctype html>
<html lang="en">
  ${renderHead({
    siteName: view.business.name,
    robots: robotsFor(view),
    stylesheets: ['/styles/services.css', ...stylesheets],
    image: `${SITE}${BUSINESS_CARD}`,
    ...head,
  })}
  <body>
    <a href="#main" class="skip-link">Skip to main content</a>
    ${renderBusinessNav(view)}
    <main id="main" class="article services ${mainClass}">
      <div class="wrap">${content}
      </div>
    </main>${afterMain}
    ${renderBusinessFooter(view)}
    <script type="module" src="${script}"></script>
  </body>
</html>
`;
}

/** The ways to reach Matt directly, as a sentence's worth of links. */
export function renderContactLinks({ business }) {
  return `call <a class="link" href="${telHref(business.phone)}">${esc(business.phoneDisplay)}</a>
              or email <a class="link" href="mailto:${esc(business.email)}">${esc(business.email)}</a>`;
}

/** The main button and the other ways to reach Matt. */
export function renderActions(view, { href, label }) {
  return `<div class="services-actions">
            <a class="button button--primary services-actions__book" href="${esc(href)}">
              ${esc(label)}
              ${icon('arrow-right')}
            </a>
            <p class="services-actions__other">
              Or ${renderContactLinks(view)}.
            </p>
          </div>`;
}

/** Says where a Book button leads, since it leaves this site. */
export const SQUARE_NOTE = `<p class="services-note">
            The Book buttons open my booking page on Square (squareup.com), where you pick a day and
            a time.
          </p>`;

/** The trail back to the services, above a page's title. */
export const renderBreadcrumb = name => `
        <nav class="breadcrumb" aria-label="Breadcrumb">
          <a href="${SERVICES_PATH}">Services</a>
          <span aria-hidden="true">/</span>
          <span aria-current="page">${esc(name)}</span>
        </nav>`;
