/**
 * /card/: where the QR code on the printed business card leads. A welcome of its own, not a copy of
 * the home page: a greeting, the card itself come to life on screen, one tap to save Matt's number,
 * and a plain answer to "what's bugging you?" with its price. And /card/matt-anderson.vcf, the
 * contact that tap saves.
 *
 * Everything a visitor needs is in this HTML, so the page works with no script; modules/card-page.js
 * adds the rest. It is always dark, like the front of the card in the visitor's hand. It asks search
 * engines to leave it out and nothing on the site links to it, so a visit means the card was scanned
 * or its link was passed on.
 *
 * Its copy is services-data.json's `card`; prices, lengths, hours, phone and email are Square's.
 */

import { escapeHtml } from '../../modules/utils/html.js';
import { icon } from '../../modules/utils/icon.js';
import { CARD_PATH, CONTACT_PATH } from '../../modules/utils/card.js';
import { SERVICES_PATH, formatTimeRange } from '../../modules/utils/services.js';
import { BUSINESS_CARD } from '../og-pages.mjs';
import { BUSINESS_HOME, PORTFOLIO_HOME, telHref } from './business-chrome.mjs';
import { CARD_QR } from './card-qr.mjs';
import { SITE, jsonLd, renderHead } from './chrome.mjs';

const esc = escapeHtml;

// ── The signal dots ──────────────────────────────────────────────────────────────────────────

/** The card's size in points, as printed: 3.5 by 2 inches. */
const CARD = { width: 252, height: 144 };
/** Where the printed card's text sits, which no dot may touch. */
const TEXT_AREA = { right: 188, bottom: 108 };
/** The tagline's row, with room after its last word: a dot there reads as a period. */
const TAGLINE = { right: 204, top: 88, bottom: 108 };

/** Small repeatable random numbers (mulberry32): the same dots every time the site is generated. */
function randomFrom(seed) {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * The arcs of dots in the card's corner, like Wi-Fi bars: the art on the printed card, drawn again
 * with the same measurements. One group per arc, nearest the corner first, so CSS can light the arcs
 * one after another.
 * @returns {string}
 */
export function signalDots() {
  const random = randomFrom(7);
  const arcs = 8;
  const groups = [];
  for (let arc = 0; arc < arcs; arc++) {
    const radius = 26 + arc * 12.5;
    const count = Math.floor((radius * Math.PI) / 2 / 4.2);
    const fade = 1 - arc / arcs;
    const dots = [];
    for (let i = 0; i < count; i++) {
      const angle = (Math.PI / 2) * (1 + (i + random() * 0.5) / count);
      const x = CARD.width + 2 + radius * Math.cos(angle);
      const y = CARD.height + 2 - radius * Math.sin(angle);
      const size = 0.6 + 0.8 * fade * random();
      if (x < TEXT_AREA.right && y < TEXT_AREA.bottom) continue;
      if (x < TAGLINE.right && y > TAGLINE.top && y < TAGLINE.bottom) continue;
      dots.push(`<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="${size.toFixed(2)}"/>`);
    }
    groups.push(`<g class="arc">${dots.join('')}</g>`);
  }
  return groups.join('\n                  ');
}

// ── The contact file ─────────────────────────────────────────────────────────────────────────

/** A vCard value: commas, semicolons, backslashes and line breaks are written with a backslash. */
const vcardText = text =>
  String(text)
    .replaceAll(/[\\,;]/g, '\\$&')
    .replaceAll('\n', '\\n');

/** vCard lines are at most 75 bytes; a longer one goes on after a line break and a space. */
function fold(line) {
  const parts = [];
  let part = '';
  for (const char of line) {
    // The space that starts a continued line counts too
    if (Buffer.byteLength(part + char) > (parts.length ? 74 : 75)) {
      parts.push(part);
      part = '';
    }
    part += char;
  }
  return [...parts, part].join('\r\n ');
}

/**
 * The contact as a vCard (.vcf), the file phones open as "add this person". Version 3.0, which every
 * phone reads.
 * @param {object} view - servicesView()
 * @param {{ tagline: string }} card - services-data.json's `card`
 * @param {string} photo - a PNG, in base64
 * @returns {string}
 */
export function renderContact({ business }, card, photo) {
  const [first, ...rest] = business.owner.split(' ');
  const hours = business.hours.map(run => `${run.days}: ${run.hours}`).join('\n');
  return [
    'BEGIN:VCARD',
    'VERSION:3.0',
    `N:${vcardText(rest.join(' '))};${vcardText(first)};;;`,
    `FN:${vcardText(business.owner)}`,
    `ORG:${vcardText(business.legalName)}`,
    `TITLE:${vcardText(card.tagline)}`,
    `TEL;TYPE=CELL,VOICE,PREF:${business.phone}`,
    `EMAIL;TYPE=INTERNET,WORK:${business.email}`,
    `URL;TYPE=WORK:${SITE}`,
    `item1.URL:${business.bookingUrl}`,
    'item1.X-ABLabel:Book a visit',
    `NOTE:${vcardText(`Tech help in the ${business.area}.\n${hours}`)}`,
    `PHOTO;ENCODING=b;TYPE=PNG:${photo}`,
    'END:VCARD',
    '',
  ]
    .map(fold)
    .join('\r\n');
}

// ── The page ─────────────────────────────────────────────────────────────────────────────────

/** The card in the visitor's hand: front, green edge and back. */
function renderCard({ business }, card) {
  return `<div class="stage">
          <div class="bizcard" data-card>
            <div class="bizcard__lean">
              <div class="bizcard__turn">
                <div class="bizcard__face bizcard__face--front">
                  <svg class="bizcard__dots" viewBox="0 0 ${CARD.width} ${CARD.height}" aria-hidden="true" focusable="false">
                  <g id="signal-dots">
                  ${signalDots()}
                  </g>
                  </svg>
                  <svg class="bizcard__dots bizcard__dots--gloss" viewBox="0 0 ${CARD.width} ${CARD.height}" aria-hidden="true" focusable="false"><use href="#signal-dots" /></svg>
                  <div class="bizcard__print" aria-hidden="true">
                    <p class="bizcard__place">&gt; quad cities, iowa</p>
                    <p class="bizcard__name">andernet<span class="bizcard__cursor"></span></p>
                    <p class="bizcard__tagline">${esc(card.tagline)}</p>
                    <p class="bizcard__site">andernet.dev</p>
                  </div>
                  <button type="button" class="bizcard__signal" data-signal-button hidden>
                    <span class="sr-only">Tap the signal dots</span>
                  </button>
                </div>
                <div class="bizcard__face bizcard__face--back" inert>
                  <div class="bizcard__friend">
                    <p class="bizcard__label">Founder &middot; ${esc(business.legalName)}</p>
                    <p class="bizcard__person">${esc(business.owner)}</p>
                    <p class="bizcard__pitch">${esc(card.friend)}</p>
                  </div>
                  <svg class="bizcard__qr" viewBox="-3 -3 ${CARD_QR.size + 6} ${CARD_QR.size + 6}" role="img" aria-label="QR code that opens this page" shape-rendering="crispEdges"><path d="${CARD_QR.path}" /></svg>
                </div>
              </div>
            </div>
          </div>
          <p class="stage__line" data-signal-line aria-live="polite"></p>
          <div class="stage__controls">
            <button type="button" class="button" data-flip aria-pressed="false" hidden>
              ${icon('rotate')} Turn it over
            </button>
            <button type="button" class="button" data-share hidden>
              ${icon('share-nodes')} Send to a friend
            </button>
          </div>
          <section class="secret" data-secret aria-labelledby="secret-title" aria-live="polite" hidden>
            <h2 class="secret__title" id="secret-title">${esc(card.secret.title)}</h2>
            <p>${esc(card.secret.text)}</p>
          </section>
        </div>`;
}

function renderTopic(topic, services) {
  const service = services.find(candidate => candidate.id === topic.service);
  // A service Square no longer sells takes its question with it
  if (!service) return '';
  const free = service.priceCents === 0;
  return `
            <details class="topic" name="topic" data-topic="${esc(topic.id)}">
              <summary class="topic__question">${esc(topic.question)}</summary>
              <div class="topic__answer">
                <p>${esc(topic.answer)}</p>
                <p class="topic__price"><strong>${esc(service.price)}</strong>, ${free ? '' : 'about '}${esc(service.duration)}</p>
                <p class="topic__links">
                  <a class="button button--primary" href="${esc(service.bookingUrl)}" data-count="book">Book this</a>
                  <a class="link" href="${topic.link ? esc(topic.link.href) : service.path}"${topic.link ? ' data-count="quote"' : ''}>${esc(topic.link?.label ?? "See what's included")}</a>
                </p>
              </div>
            </details>`;
}

/** The hours for the script, with their words written here so it needs no formatting code. */
const hoursData = hours =>
  hours.map(({ day, opens, closes }) => ({
    day,
    opens,
    closes,
    range: formatTimeRange(opens, closes),
    until: formatTimeRange(closes, closes).split(' to ')[1],
  }));

/**
 * @param {ReturnType<typeof import('../../modules/utils/services.js').servicesView>} view
 * @param {object} card - services-data.json's `card`
 * @param {{ day: string, opens: string, closes: string }[]} hours - data/services.json's, a day each
 * @returns {string} a complete HTML document
 */
export function renderCardPage(view, card, hours) {
  const { business } = view;
  const data = {
    hours: hoursData(hours),
    titleAgain: card.titleAgain,
    signalHint: card.signalHint,
    signal: card.signal,
    saveHint: card.saveHint,
    share: { ...card.share, url: `${SITE}${CARD_PATH}` },
  };
  return `<!doctype html>
<html lang="en">
  ${renderHead({
    title: `${business.owner} | ${business.legalName}`,
    description: card.description,
    path: CARD_PATH,
    siteName: business.name,
    image: `${SITE}${BUSINESS_CARD}`,
    robots: 'noindex, follow',
    stylesheets: ['/styles/card.css'],
    alwaysDark: true,
  })}
  <body class="card-page">
    <a href="#main" class="skip-link">Skip to main content</a>
    <main id="main" class="card-main">
      <header class="hello">
        <p class="hello__greeting" data-greeting>Hello, neighbor!</p>
        <h1 class="hello__title" data-title>${esc(card.title)}</h1>
        <p class="hello__lede">${esc(card.lede)}</p>
      </header>

      ${renderCard(view, card)}

      <section class="reach" aria-labelledby="reach-title">
        <h2 class="sr-only" id="reach-title">Keep my number</h2>
        <a class="button button--primary reach__save" href="${CONTACT_PATH}" type="text/vcard" data-count="save">
          ${icon('address-card')} Save my number
        </a>
        <p class="reach__hint" data-save-hint aria-live="polite"></p>
        <ul class="reach__ways">
          <li><a class="button" href="${telHref(business.phone)}" data-count="call">${icon('phone')} Call</a></li>
          <li><a class="button" href="sms:${business.phone}" data-count="text">${icon('comment')} Text</a></li>
          <li><a class="button" href="mailto:${esc(business.email)}" data-count="email">${icon('envelope')} Email</a></li>
        </ul>
        <p class="reach__hours" data-hours>${esc(card.hoursFallback)}</p>
        <p class="reach__details">${esc(business.phoneDisplay)}<br />${esc(business.email)}</p>
      </section>

      <section class="topics" aria-labelledby="topics-title">
        <h2 class="topics__title" id="topics-title">${esc(card.topicsTitle)}</h2>
        <p class="topics__intro">${esc(card.topicsIntro)}</p>
        <div class="topics__list">${card.topics.map(topic => renderTopic(topic, view.services)).join('')}
        </div>
      </section>

      <section class="visit" aria-labelledby="visit-title">
        <h2 class="visit__title" id="visit-title">Ready when you are</h2>
        <p class="visit__next" data-next-any hidden></p>
        <p>I come to you, anywhere in the ${esc(business.area)}.</p>
        <p>
          <a class="button button--primary" href="${esc(business.bookingUrl)}" data-count="book">Book a visit</a>
        </p>
      </section>
    </main>
    <footer class="card-footer">
      <p>
        <a class="link" href="${BUSINESS_HOME}">${esc(business.legalName)}</a> &middot;
        <a class="link" href="${SERVICES_PATH}">All services and prices</a> &middot;
        <a class="link" href="${PORTFOLIO_HOME}">Software I've built</a>
      </p>
      <p>${esc(card.privacy)}</p>
    </footer>
    <script type="application/json" id="card-data">${jsonLd(data)}</script>
    <script type="module" src="/modules/card-page.js"></script>
  </body>
</html>
`;
}
