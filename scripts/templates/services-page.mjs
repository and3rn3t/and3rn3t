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
import { SERVICES_PATH, daysOfRun } from '../../modules/utils/services.js';
import {
  AGREEMENT_PATH,
  BUSINESS_ID,
  SQUARE_NOTE,
  renderActions,
  renderBreadcrumb,
  renderBusinessPage,
  renderContactLinks,
  renderHoursList,
} from './business-chrome.mjs';
import { SITE, renderPagerLink } from './chrome.mjs';

const esc = escapeHtml;

// ── Shared pieces ───────────────────────────────────────────────────────────────────────────────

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

/** A way on to a page that says more: the AI app guide from its group, the quote form from its service. */
const renderMoreLink = link =>
  link
    ? `<p class="services-more">
            <a class="link" href="${esc(link.href)}">${esc(link.label)}</a>
          </p>`
    : '';

function renderVisits(view) {
  return `
        <section class="visits" id="how-visits-work" aria-labelledby="visits-title">
          <h2 class="services-section-title" id="visits-title">How visits work</h2>
          <ul class="visits__list">
            ${view.visits.map(rule => `<li><strong>${esc(rule.lead)}</strong> ${esc(rule.text)}</li>`).join('\n            ')}
          </ul>
          <p class="visits__terms">
            The full terms are in the <a class="link" href="${AGREEMENT_PATH}">client agreement</a>.
          </p>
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
export function businessData(view) {
  const { business } = view;
  return {
    '@context': 'https://schema.org',
    '@type': 'ProfessionalService',
    '@id': BUSINESS_ID,
    name: business.name,
    legalName: business.legalName,
    description: business.description,
    url: `${SITE}/`,
    telephone: business.phone,
    email: business.email,
    founder: { '@type': 'Person', name: business.owner },
    // The business's own profiles elsewhere, so search engines tie them to this page
    ...(business.facebookUrl ? { sameAs: [business.facebookUrl] } : {}),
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

/** Where the page's script writes "Next opening: …" from the Worker's /api/openings; hidden until then. */
function renderNextOpening(service) {
  return `<p class="service-next" data-service="${esc(service.id)}" hidden></p>`;
}

// ── /services/ ──────────────────────────────────────────────────────────────────────────────────

function renderRow(service) {
  return `<li class="service-row">
              <div class="service-row__text">
                <h3 class="service-row__name"><a href="${service.path}">${esc(service.name)}</a></h3>
                <p class="service-row__summary">${esc(service.summary)}</p>
                ${renderNextOpening(service)}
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
          <h2 class="services-section-title" id="group-${group.id}">${esc(group.title)}</h2>${group.summary ? `\n          <p class="service-group__summary">${esc(group.summary)}</p>` : ''}${group.link ? `\n          ${renderMoreLink(group.link)}` : ''}
          <ul class="service-list">
            ${group.services.map(renderRow).join('\n            ')}
          </ul>
        </section>`;
}

export function renderClassCard({ freeClass }) {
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
  return renderBusinessPage(view, {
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
  return renderBusinessPage(view, {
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
          ${renderNextOpening(service)}
          <p class="services-lede">${esc(service.intro || service.summary)}</p>
          ${renderActions(view, { href: service.bookingUrl, label: free ? 'Book a free chat' : 'Book this visit' })}
          ${SQUARE_NOTE}${service.link ? `\n          ${renderMoreLink(service.link)}` : ''}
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
  return renderBusinessPage(view, {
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
            For the next date, ${renderContactLinks(view)}.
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
