/**
 * The business pages: /services/ (every service with its price), one page per service, and the
 * free class. Written for clients, not developers: larger text, plain words, and the phone number
 * and the way to book always in view. Everything is in the HTML; the only script is the theme
 * toggle.
 *
 * The data is `servicesView()` (modules/utils/services.js): Square's names, prices and lengths
 * joined with the copy in services-data.json. Booking always finishes on Square's own page; these
 * pages only link there.
 */

import { escapeHtml } from '../../modules/utils/html.js';
import { icon } from '../../modules/utils/icon.js';
import { SERVICES_PATH, daysOfRun } from '../../modules/utils/services.js';
import { SITE, renderHead, renderPagerLink } from './chrome.mjs';

const esc = escapeHtml;

/** Where the wordmark leads. The business home is /services/ until it moves to the site's root. */
const BUSINESS_HOME = SERVICES_PATH;
/** Where the portfolio lives: the site's root until it moves to /work/. */
const PORTFOLIO_HOME = '/';
const BUSINESS_ID = `${SITE}/#business`;

/** Until the business pages are announced, search engines are asked to leave them out. */
const robotsFor = view => (view.published ? undefined : 'noindex, follow');

const telHref = phone => `tel:${phone}`;

// ── Chrome ──────────────────────────────────────────────────────────────────────────────────────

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

function renderHoursList({ business }) {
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
          <li><a class="link" href="${PORTFOLIO_HOME}">${esc(business.owner)}&rsquo;s software projects</a></li>
        </ul>
      </div>
    </footer>`;
}

const PAGE_SCRIPT = `<script type="module" src="/modules/services-page.js"></script>`;

/** A whole page: the head, the bar, the main content and the footer. */
function renderPage(view, { head, mainClass, content }) {
  return `<!doctype html>
<html lang="en">
  ${renderHead({
    siteName: view.business.name,
    robots: robotsFor(view),
    stylesheets: ['/styles/services.css'],
    ...head,
  })}
  <body>
    <a href="#main" class="skip-link">Skip to main content</a>
    ${renderBusinessNav(view)}
    <main id="main" class="article services ${mainClass}">
      <div class="wrap">${content}
      </div>
    </main>
    ${renderBusinessFooter(view)}
    ${PAGE_SCRIPT}
  </body>
</html>
`;
}

// ── Shared pieces ───────────────────────────────────────────────────────────────────────────────

/** The main button and the other ways to reach Matt. */
function renderActions({ business }, { href, label }) {
  return `<div class="services-actions">
            <a class="button button--primary services-actions__book" href="${esc(href)}">
              ${esc(label)}
              ${icon('arrow-right')}
            </a>
            <p class="services-actions__other">
              Or call <a class="link" href="${telHref(business.phone)}">${esc(business.phoneDisplay)}</a>
              or email <a class="link" href="mailto:${esc(business.email)}">${esc(business.email)}</a>.
            </p>
          </div>`;
}

/** Says where a Book button leads, since it leaves this site. */
const SQUARE_NOTE = `<p class="services-note">
            The Book buttons open my booking page on Square (squareup.com), where you pick a day and
            a time.
          </p>`;

function renderBlocks(blocks) {
  return blocks
    .map(
      block => `
          <section class="service-block">
            <h2 class="service-block__title">${esc(block.title)}</h2>
            <ul class="service-block__list">
              ${block.items.map(item => `<li>${esc(item)}</li>`).join('\n              ')}
            </ul>
          </section>`
    )
    .join('');
}

function renderVisits(view) {
  return `
        <section class="visits" id="how-visits-work" aria-labelledby="visits-title">
          <h2 class="services-section-title" id="visits-title">How visits work</h2>
          <ul class="visits__list">
            ${view.visits.map(rule => `<li><strong>${esc(rule.lead)}</strong> ${esc(rule.text)}</li>`).join('\n            ')}
          </ul>
        </section>`;
}

// ── Structured data ─────────────────────────────────────────────────────────────────────────────

const reserveAction = url => ({
  '@type': 'ReserveAction',
  target: {
    '@type': 'EntryPoint',
    urlTemplate: url,
    actionPlatform: 'https://schema.org/DesktopWebPlatform',
  },
});

const areaServed = ({ business }) => business.cities.map(name => ({ '@type': 'City', name }));

const offerFor = service => ({
  '@type': 'Offer',
  price: (service.priceCents / 100).toFixed(2),
  priceCurrency: 'USD',
  url: `${SITE}${service.path}`,
});

/** The business, with every service as an offer. No street address: visits are at the client's home. */
function businessData(view) {
  const { business } = view;
  return {
    '@context': 'https://schema.org',
    '@type': 'ProfessionalService',
    '@id': BUSINESS_ID,
    name: business.name,
    legalName: business.legalName,
    description: business.description,
    url: `${SITE}${SERVICES_PATH}`,
    telephone: business.phone,
    email: business.email,
    founder: { '@type': 'Person', name: business.owner },
    areaServed: areaServed(view),
    openingHoursSpecification: business.hours.map(run => ({
      '@type': 'OpeningHoursSpecification',
      dayOfWeek: daysOfRun(run),
      opens: run.opens,
      closes: run.closes,
    })),
    potentialAction: reserveAction(business.bookingUrl),
    hasOfferCatalog: {
      '@type': 'OfferCatalog',
      name: 'Services',
      itemListElement: view.services.map(service => ({
        ...offerFor(service),
        itemOffered: { '@type': 'Service', name: service.name, description: service.summary },
      })),
    },
  };
}

function serviceData(view, service) {
  return {
    '@context': 'https://schema.org',
    '@type': 'Service',
    name: service.name,
    description: service.summary,
    url: `${SITE}${service.path}`,
    provider: { '@type': 'ProfessionalService', '@id': BUSINESS_ID, name: view.business.name },
    areaServed: areaServed(view),
    offers: offerFor(service),
    potentialAction: reserveAction(service.bookingUrl),
  };
}

// ── /services/ ──────────────────────────────────────────────────────────────────────────────────

function renderRow(service) {
  return `<li class="service-row">
              <div class="service-row__text">
                <h3 class="service-row__name"><a href="${service.path}">${esc(service.name)}</a></h3>
                <p class="service-row__summary">${esc(service.summary)}</p>
              </div>
              <p class="service-row__cost">
                <span class="service-row__price">${esc(service.price)}</span>
                <span class="service-row__time">${esc(service.duration)}</span>
              </p>
              <a class="button service-row__book" href="${esc(service.bookingUrl)}">
                Book<span class="sr-only">: ${esc(service.name)}</span>
              </a>
            </li>`;
}

function renderGroup(group) {
  return `
        <section class="service-group" aria-labelledby="group-${group.id}">
          <h2 class="services-section-title" id="group-${group.id}">${esc(group.title)}</h2>${group.summary ? `\n          <p class="service-group__summary">${esc(group.summary)}</p>` : ''}
          <ul class="service-list">
            ${group.services.map(renderRow).join('\n            ')}
          </ul>
        </section>`;
}

function renderClassCard({ freeClass }) {
  return `
        <section class="class-card" aria-labelledby="class-title">
          <p class="eyebrow">${esc(freeClass.price)} &middot; ${esc(freeClass.duration)}</p>
          <h2 class="class-card__title" id="class-title">
            <a href="${freeClass.path}">${esc(freeClass.name)}</a>
          </h2>
          <p class="class-card__summary">${esc(freeClass.summary)}</p>
        </section>`;
}

/**
 * @param {ReturnType<typeof import('../../modules/utils/services.js').servicesView>} view
 * @returns {string} a complete HTML document
 */
export function renderServicesPage(view) {
  const { business } = view;
  const cities = `${business.cities.slice(0, -1).join(', ')} and ${business.cities.at(-1)}`;
  return renderPage(view, {
    head: {
      title: `Services and prices | ${business.name}`,
      description: `${business.description} Every visit, what it includes and what it costs.`,
      path: SERVICES_PATH,
      structuredData: [businessData(view)],
    },
    mainClass: 'services-index',
    content: `
        <header class="services-head">
          <p class="eyebrow">${esc(business.kicker)}</p>
          <h1 class="services-title">Services and prices</h1>
          <p class="services-lede">${esc(business.greeting)}</p>
          ${renderActions(view, { href: business.bookingUrl, label: 'Book a visit' })}
          ${SQUARE_NOTE}
        </header>
${renderClassCard(view)}
${view.groups.map(renderGroup).join('\n')}
${renderVisits(view)}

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

// ── /services/<slug>/ ───────────────────────────────────────────────────────────────────────────

const renderBreadcrumb = name => `
        <nav class="breadcrumb" aria-label="Breadcrumb">
          <a href="${SERVICES_PATH}">Services</a>
          <span aria-hidden="true">/</span>
          <span aria-current="page">${esc(name)}</span>
        </nav>`;

const pagerLink = (service, label) =>
  service ? { href: service.path, title: service.name, label } : null;

/**
 * @param {ReturnType<typeof import('../../modules/utils/services.js').servicesView>} view
 * @param {(typeof view.services)[number]} service
 * @returns {string} a complete HTML document
 */
export function renderServicePage(view, service) {
  const index = view.services.indexOf(service);
  const free = service.priceCents === 0;
  return renderPage(view, {
    head: {
      title: `${service.name} | ${view.business.name}`,
      description: service.summary,
      path: service.path,
      structuredData: [serviceData(view, service)],
    },
    mainClass: 'service',
    content: `${renderBreadcrumb(service.name)}

        <header class="services-head">
          <p class="eyebrow">${esc(service.group.title)}</p>
          <h1 class="services-title">${esc(service.name)}</h1>
          <p class="service-cost">
            <span class="service-cost__price">${esc(service.price)}</span>
            <span class="service-cost__time">${esc(service.duration)}</span>
          </p>
          <p class="services-lede">${esc(service.intro || service.summary)}</p>
          ${renderActions(view, { href: service.bookingUrl, label: free ? 'Book a free chat' : 'Book this visit' })}
          ${SQUARE_NOTE}
        </header>

        <div class="service-blocks">${renderBlocks(service.blocks)}
        </div>

${
  free
    ? ''
    : `
        <p class="service-rules">
          ${esc(view.visits[0].lead)} ${esc(view.visits[0].text)}
          <a class="link" href="${SERVICES_PATH}#how-visits-work">How visits work</a>
        </p>
`
}
        <nav class="pager" aria-label="More services">
          ${renderPagerLink(pagerLink(view.services[index - 1], 'Previous service'), 'prev')}
          ${renderPagerLink(pagerLink(view.services[index + 1], 'Next service'), 'next')}
        </nav>`,
  });
}

// ── /services/free-class/ ───────────────────────────────────────────────────────────────────────

/**
 * The free class has no price and is not booked through Square: people call or write for the date.
 * @param {ReturnType<typeof import('../../modules/utils/services.js').servicesView>} view
 * @returns {string} a complete HTML document
 */
export function renderClassPage(view) {
  const { business, freeClass } = view;
  return renderPage(view, {
    head: {
      title: `${freeClass.shortName} | ${business.name}`,
      description: freeClass.summary,
      path: freeClass.path,
    },
    mainClass: 'service',
    content: `${renderBreadcrumb(freeClass.shortName)}

        <header class="services-head">
          <p class="eyebrow">At a local library</p>
          <h1 class="services-title">${esc(freeClass.name)}</h1>
          <p class="service-cost">
            <span class="service-cost__price">${esc(freeClass.price)}</span>
            <span class="service-cost__time">${esc(freeClass.duration)}</span>
          </p>
          <p class="services-lede">${esc(freeClass.intro)}</p>
          <p class="services-actions__other">
            For the next date, call
            <a class="link" href="${telHref(business.phone)}">${esc(business.phoneDisplay)}</a>
            or email <a class="link" href="mailto:${esc(business.email)}">${esc(business.email)}</a>.
          </p>
        </header>

        <div class="service-blocks">${renderBlocks(freeClass.blocks)}
        </div>

        <nav class="pager" aria-label="More services">
          <span></span>
          ${renderPagerLink({ href: SERVICES_PATH, title: 'Services and prices', label: 'One-on-one help' }, 'next')}
        </nav>`,
  });
}
