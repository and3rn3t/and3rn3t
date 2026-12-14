/**
 * The business pages that are not a service: /quote/ (plan a website or an app and see a ballpark
 * price), /ai-apps/ (which AI app suits whom) and /agreement/ (the client agreement). They share
 * the services pages' frame (business-chrome.mjs) and stylesheet; the quote form adds its own
 * (styles/quote.css) and the one script that does more than switch the theme
 * (modules/quote-page.js).
 *
 * The copy and every number are in business-data.json. `view` is `servicesView()`.
 */

import { escapeHtml } from '../../modules/utils/html.js';
import { icon } from '../../modules/utils/icon.js';
import { estimate, optionHint, startAnswers } from '../../modules/utils/quote.js';
import { SERVICES_PATH } from '../../modules/utils/services.js';
import {
  AGREEMENT_PATH,
  AI_APPS_PATH,
  QUOTE_PATH,
  SQUARE_NOTE,
  renderActions,
  renderBreadcrumb,
  renderBusinessPage,
  renderContactLinks,
} from './business-chrome.mjs';
import { SITE } from './chrome.mjs';

const esc = escapeHtml;

/** JSON for an inline data block, on one line: keep "<" from ever closing the tag. */
const dataBlock = data => JSON.stringify(data).replaceAll('<', '\\u003c');

/** "2026-12" as "December 2026"; "2026-12-13" as "December 13, 2026". */
function formatDate(date) {
  const [year, month, day] = date.split('-').map(Number);
  return new Date(Date.UTC(year, month - 1, day ?? 1)).toLocaleDateString('en-US', {
    year: 'numeric',
    month: 'long',
    ...(day ? { day: 'numeric' } : {}),
    timeZone: 'UTC',
  });
}

// ── /quote/ ─────────────────────────────────────────────────────────────────────────────────────

/** One choice: a radio button or a checkbox, its name, what it means and what it adds. */
function renderChoice({ kind, name, option, checked, hint }) {
  return `<label class="choice">
                    <input type="${kind}" name="${name}" value="${esc(option.id)}"${option.asks ? ` data-asks="${esc(option.asks)}"` : ''}${checked ? ' checked' : ''} />
                    <span class="choice__text">
                      <span class="choice__name">${esc(option.name)}</span>${option.note ? `\n                      <span class="choice__note">${esc(option.note)}</span>` : ''}
                    </span>${hint ? `\n                    <span class="choice__cost">${esc(hint)}</span>` : ''}
                  </label>`;
}

/**
 * One question's choices. A group with a `legend` is named by it; one that is its section's only
 * question is named by the section's heading.
 */
function renderChoices(quote, id, labelledBy) {
  const group =
    id === 'type' ? { options: quote.types, start: quote.types[0].id } : quote.groups[id];
  const kind = group.many ? 'checkbox' : 'radio';
  return `<fieldset class="choices"${group.legend ? '' : ` aria-labelledby="${labelledBy}"`}>${group.legend ? `\n                <legend class="choices__legend">${esc(group.legend)}</legend>` : ''}
                <div class="choices__list">
                  ${group.options
                    .map(option =>
                      renderChoice({
                        kind,
                        name: id,
                        option,
                        checked: !group.many && option.id === group.start,
                        hint: optionHint(quote, option),
                      })
                    )
                    .join('\n                  ')}
                </div>
              </fieldset>`;
}

const renderLabel = ({ id, label, hint }) =>
  `<label class="field__label" for="${id}">${esc(label)}${hint ? ` <span class="field__hint">${esc(hint)}</span>` : ''}</label>`;

/** A one-line field. `asked` hides it until a choice that asks for it is picked (styles/quote.css). */
function renderInput({ id, name, label, hint, type = 'text', attrs = '', asked }) {
  return `<div class="field"${asked ? ` data-asked="${asked}"` : ''}>
                  ${renderLabel({ id, label, hint })}
                  <input type="${type}" id="${id}" name="${name}" class="input"${attrs} />
                </div>`;
}

function renderTextarea({ id, name, label, hint, example }) {
  return `<div class="field">
                ${renderLabel({ id, label, hint })}
                <textarea id="${id}" name="${name}" class="textarea" rows="4" maxlength="3000"${example ? ` aria-describedby="${id}-example"` : ''}></textarea>${example ? `\n                <p class="field__help" id="${id}-example">${esc(example)}</p>` : ''}
              </div>`;
}

/** A count with a button on each side. The buttons need the page's script, so they start hidden. */
function renderStepper({ id, name, label, value, min, max, help, asked }) {
  return `<div class="field"${asked ? ` data-asked="${asked}"` : ''}>
                <label class="field__label" for="${id}" id="${id}-label">${esc(label)}</label>
                <div class="stepper">
                  <button type="button" class="stepper__button" data-step="-1" aria-label="One fewer" aria-controls="${id}" hidden>&minus;</button>
                  <input type="number" id="${id}" name="${name}" class="input stepper__input" inputmode="numeric" min="${min}" max="${max}" value="${value}" aria-describedby="${id}-help" />
                  <button type="button" class="stepper__button" data-step="1" aria-label="One more" aria-controls="${id}" hidden>+</button>
                </div>
                <p class="field__help" id="${id}-help">${esc(help)}</p>
              </div>`;
}

/** One part of the form: a heading, a line of help, and the questions under it. */
function renderSection({ id, title, help, body }) {
  return `
            <section class="quote-section" aria-labelledby="quote-${id}-title">
              <h2 class="quote-section__title" id="quote-${id}-title">${esc(title)}</h2>${help ? `\n              <p class="quote-section__help">${esc(help)}</p>` : ''}
              ${body}
            </section>`;
}

/** The estimate, as the page starts with it. modules/quote-page.js writes the same markup. */
function renderEstimate(quote, result) {
  return `
          <aside class="estimate" id="estimate" aria-labelledby="estimate-title" tabindex="0">
            <h2 class="estimate__title" id="estimate-title">Your ballpark estimate</h2>
            <output class="estimate__price" id="estimate-price" role="status">${esc(result.price)}</output>
            <p class="estimate__facts">
              About <b id="estimate-hours">${esc(result.hours)}</b> hours. Ready in
              <b id="estimate-weeks">${esc(result.weeks)}</b>.
            </p>
            <ul class="estimate__rows" id="estimate-rows">
              ${result.rows.map(row => `<li><span>${esc(row.label)}</span><span class="estimate__cost">${esc(row.cost)}</span></li>`).join('\n              ')}
            </ul>
            <h3 class="estimate__subtitle">Ongoing costs</h3>
            <ul class="estimate__ongoing" id="estimate-ongoing">
              ${result.ongoing.map(line => `<li>${esc(line)}</li>`).join('\n              ')}
            </ul>
            <p class="estimate__warning" id="estimate-warning" hidden>
              This comes in above the budget you picked. No worries! We can start with the
              must-haves and add the rest later.
            </p>
            <p class="estimate__fine" id="estimate-fine">${esc(result.fine)}</p>
            <noscript>
              <p class="estimate__fine">
                This estimate is for the choices the page starts with. Send the form and
                I&rsquo;ll work out yours.
              </p>
            </noscript>
          </aside>`;
}

/**
 * @param {ReturnType<typeof import('../../modules/utils/services.js').servicesView>} view
 * @param {import('../../modules/utils/quote.js').Quote & Record<string, any>} quote - business-data.json's `quote`
 * @returns {string} a complete HTML document
 */
export function renderQuotePage(view, quote) {
  const { business } = view;
  const start = startAnswers(quote);
  const result = estimate(quote, start);
  const { type } = result;
  // What the page's script needs to rework the estimate
  const config = {
    pricing: quote.pricing,
    ongoing: quote.ongoing,
    types: quote.types,
    groups: quote.groups,
    budgets: quote.budgets,
  };

  const sections = [
    renderSection({
      id: 'you',
      title: 'About you',
      body: `<div class="form__row">
                ${renderInput({ id: 'quote-name', name: 'name', label: 'Your name', attrs: ' required autocomplete="name" maxlength="100"' })}
                ${renderInput({ id: 'quote-org', name: 'org', label: 'Business, club or church', hint: '(if any)', attrs: ' autocomplete="organization" maxlength="150"' })}
              </div>
              <div class="form__row">
                ${renderInput({ id: 'quote-phone', name: 'phone', label: 'Phone', type: 'tel', attrs: ' autocomplete="tel" maxlength="40"' })}
                ${renderInput({ id: 'quote-email', name: 'email', label: 'Email', type: 'email', attrs: ' autocomplete="email" maxlength="254"' })}
              </div>
              <p class="quote-section__help">A phone number or an email is all I need to get back to you.</p>
              ${renderChoices(quote, 'reach')}`,
    }),
    renderSection({
      id: 'type',
      title: 'What would you like built?',
      help: 'Pick the one closest to your idea. We can fine-tune it when we talk.',
      body: `${renderChoices(quote, 'type', 'quote-type-title')}
              <p class="includes">
                Every project includes:
                ${quote.includes.map(item => `<span class="includes__item">${esc(item)}</span>`).join('\n                ')}
              </p>
              ${renderTextarea({ id: 'quote-idea', name: 'idea', label: 'Tell me about your idea', example: 'For example: a simple site for our quilting club with meeting times, photos and a way to join.' })}
              ${renderTextarea({ id: 'quote-who', name: 'who', label: 'Who will use it?', example: 'For example: members, new visitors, customers booking a time.' })}`,
    }),
    renderSection({
      id: 'size',
      title: 'How big is it?',
      body: `${renderStepper({ id: 'quote-size', name: 'size', label: `Number of ${type.unit}`, value: type.size, min: 1, max: Math.max(...quote.types.map(each => each.max)), help: type.help })}
              ${renderStepper({ id: 'quote-products', name: 'products', label: 'Number of products or ticket types', value: start.products, min: 1, max: 100, help: 'Each one needs a photo, a price and a short description.', asked: 'products' })}`,
    }),
    renderSection({
      id: 'feat',
      title: 'What should it do?',
      help: "Check everything you'd like. Not sure? Leave it blank and we'll sort it out together.",
      body: renderChoices(quote, 'feat', 'quote-feat-title'),
    }),
    renderSection({
      id: 'look',
      title: 'How should it look?',
      body: `${renderChoices(quote, 'look')}
              ${renderChoices(quote, 'logo')}`,
    }),
    renderSection({
      id: 'content',
      title: 'Words and photos',
      help: "The words on your site are called content. Most projects move faster when you already have it, but I'm happy to help.",
      body: `${renderChoices(quote, 'words')}
              ${renderChoices(quote, 'photos')}`,
    }),
    renderSection({
      id: 'address',
      title: 'Your web address',
      help: 'A domain is your address on the web, like andernet.dev. It costs about $10 to $20 a year, paid to the company you register it with, not to me.',
      body: `${renderChoices(quote, 'current')}
              ${renderInput({ id: 'quote-url', name: 'url', label: 'Your current website', attrs: ' inputmode="url" autocomplete="url" maxlength="300"', asked: 'url' })}
              ${renderChoices(quote, 'domain')}`,
    }),
    renderSection({
      id: 'care',
      title: "After it's live",
      help: "Websites need a little care, like updates and the odd text change. Hosting, the service that keeps your site online, is often free for small sites. I'll set you up with the cheapest option that fits.",
      body: renderChoices(quote, 'care', 'quote-care-title'),
    }),
    renderSection({
      id: 'when',
      title: 'Timing and budget',
      body: `${renderChoices(quote, 'when', 'quote-when-title')}
              ${renderInput({ id: 'quote-date', name: 'date', label: 'Needed by', type: 'date', asked: 'date' })}
              <div class="field">
                <label class="field__label" for="quote-budget">What would you like to spend?</label>
                <select id="quote-budget" name="budget" class="input">
                  ${quote.budgets.map(option => `<option value="${esc(option.value)}">${esc(option.label)}</option>`).join('\n                  ')}
                </select>
              </div>
              ${renderTextarea({ id: 'quote-likes', name: 'likes', label: 'Websites or apps you like', hint: '(so I get a feel for your taste)' })}
              ${renderTextarea({ id: 'quote-notes', name: 'notes', label: 'Anything else I should know?' })}`,
    }),
  ];

  return renderBusinessPage(view, {
    head: {
      title: `Plan a website or app | ${business.name}`,
      description:
        "Tell me what you'd like built and see a ballpark price as you go. No commitment, and the first conversation is free.",
      path: QUOTE_PATH,
    },
    mainClass: 'quote-page',
    stylesheets: ['/styles/quote.css'],
    script: '/modules/quote-page.js',
    content: `${renderBreadcrumb('Plan a project')}

        <header class="services-head">
          <p class="eyebrow">${esc(quote.kicker)}</p>
          <h1 class="services-title">${esc(quote.title)}</h1>
          <p class="services-lede">${esc(quote.lede)}</p>
          <ol class="quote-steps">
            ${quote.steps.map(step => `<li>${esc(step)}</li>`).join('\n            ')}
          </ol>
        </header>

        <p class="quote-notice" id="request-sent">
          Thanks! Your request was sent. I&rsquo;ll get back to you to set up our free first chat.
        </p>

        <form class="form quote" id="quote-form" action="${esc(quote.action)}" method="POST">
          <input type="hidden" name="_subject" value="Project request from andernet.dev" />
          <input type="hidden" name="_next" value="${SITE}${QUOTE_PATH}#request-sent" />
          <!-- Filled in by the page's script: the estimate, and the choices in plain words -->
          <input type="hidden" name="estimate" id="quote-estimate-field" value="" />
          <input type="hidden" name="summary" id="quote-summary-field" value="" />

          <div class="quote__fields">${sections.join('\n')}
          </div>
${renderEstimate(quote, result)}

          <div class="quote__send">
            <!-- Honeypot: people never see it, bots fill it in -->
            <div class="trap" aria-hidden="true">
              <label for="quote-website-url">Leave this empty</label>
              <input type="text" id="quote-website-url" name="_gotcha" tabindex="-1" autocomplete="off" />
            </div>
            <div class="form__actions">
              <button type="submit" class="button button--primary services-actions__book" id="quote-submit">
                <span class="button__label">Send my request</span>
                ${icon('arrow-right')}
              </button>
              <output class="form-status" id="quote-status" role="status"></output>
              <!-- What the status says when the request can't be sent. Written here, so the
                   script copies these links and never builds one from text. -->
              <template id="quote-failed">
                Your request couldn't be sent. Please try again, or
                ${renderContactLinks(view)}.
              </template>
            </div>
            <p class="services-actions__other">
              No commitment, and our first conversation is always free. Rather talk? You can
              ${renderContactLinks(view)}.
            </p>
          </div>
        </form>

        <section class="quote-how" aria-labelledby="quote-how-title">
          <h2 class="services-section-title" id="quote-how-title">How it works</h2>
          <ul class="visits__list">
            ${quote.how.map(step => `<li><strong>${esc(step.title)}.</strong> ${esc(step.text)}</li>`).join('\n            ')}
          </ul>
        </section>

        <!-- On a phone the estimate is far down the page, so its price rides along at the bottom.
             It needs the page's script to stay right, so it starts hidden. -->
        <a class="quote-bar" id="quote-bar" href="#estimate" hidden>
          <span>Ballpark estimate</span>
          <b id="quote-bar-price">${esc(result.price)}</b>
        </a>

        <script type="application/json" id="quote-config">${dataBlock(config)}</script>`,
  });
}

// ── /ai-apps/ ───────────────────────────────────────────────────────────────────────────────────

/** The visit that the guide leads to, when Square still sells it; any visit when it does not. */
function renderAppsNext(view, service) {
  if (!service) {
    return `
          <p>Book a visit and we&rsquo;ll pick one together.</p>
          ${renderActions(view, { href: view.business.bookingUrl, label: 'Book a visit' })}`;
  }
  return `
          <p>
            That&rsquo;s what <a class="link" href="${service.path}">${esc(service.name)}</a> is
            for. ${esc(service.summary)}
          </p>
          <p class="service-cost">
            <span class="service-cost__price">${esc(service.price)}</span>
            <span class="service-cost__time">${esc(service.duration)}</span>
          </p>
          ${renderActions(view, { href: service.bookingUrl, label: 'Book this visit' })}`;
}

/**
 * @param {ReturnType<typeof import('../../modules/utils/services.js').servicesView>} view
 * @param {{ asOf: string, kicker: string, title: string, lede: string, note: string, service: string, apps: { name: string, by: string, text: string, plan: string }[] }} guide - business-data.json's `aiApps`
 * @returns {string} a complete HTML document
 */
export function renderAiAppsPage(view, guide) {
  const service = view.services.find(candidate => candidate.id === guide.service);
  return renderBusinessPage(view, {
    head: {
      title: `${guide.title} | ${view.business.name}`,
      description: `${guide.apps
        .slice(0, 4)
        .map(app => app.name)
        .join(', ')} and more, in plain words: what each AI app is good at and what it costs.`,
      path: AI_APPS_PATH,
    },
    mainClass: 'apps-page',
    content: `${renderBreadcrumb('AI apps')}

        <header class="services-head">
          <p class="eyebrow">${esc(guide.kicker)}</p>
          <h1 class="services-title">${esc(guide.title)}</h1>
          <p class="services-lede">${esc(guide.lede)}</p>
        </header>

        <ul class="app-list">
          ${guide.apps
            .map(
              app => `<li class="app">
            <h2 class="app__name">${esc(app.name)} <span class="app__by">by ${esc(app.by)}</span></h2>
            <p class="app__text">${esc(app.text)}</p>
            <p class="app__plan">${esc(app.plan)}</p>
          </li>`
            )
            .join('\n          ')}
        </ul>

        <p class="apps-note">${esc(guide.note)} Prices as of ${formatDate(guide.asOf)}.</p>

        <section class="apps-next" aria-labelledby="apps-next-title">
          <h2 class="services-section-title" id="apps-next-title">Not sure which one to pick?</h2>${renderAppsNext(view, service)}
          ${SQUARE_NOTE}
        </section>`,
  });
}

// ── /agreement/ ─────────────────────────────────────────────────────────────────────────────────

function renderAgreementSection(section, index) {
  const paragraphs = (section.paragraphs ?? []).map(text => `<p>${esc(text)}</p>`);
  const items = section.items
    ? [
        `<ul class="service-block__list">
              ${section.items.map(item => `<li>${item.lead ? `<strong>${esc(item.lead)}</strong> ` : ''}${esc(item.text)}</li>`).join('\n              ')}
            </ul>`,
      ]
    : [];
  return `
          <section class="agreement__section">
            <h2 class="service-block__title">${index + 1}. ${esc(section.title)}</h2>
            ${[...paragraphs, ...items].join('\n            ')}
          </section>`;
}

/**
 * @param {ReturnType<typeof import('../../modules/utils/services.js').servicesView>} view
 * @param {{ updated: string, title: string, lede: string, pdf: string, intro: string, signing: string, sections: { title: string, paragraphs?: string[], items?: { lead?: string, text: string }[] }[] }} agreement - business-data.json's `agreement`
 * @returns {string} a complete HTML document
 */
export function renderAgreementPage(view, agreement) {
  const { business } = view;
  return renderBusinessPage(view, {
    head: {
      title: `${agreement.title} | ${business.name}`,
      description: `The agreement between ${business.legalName} and each client: what a visit covers, your privacy, fees and cancellation.`,
      path: AGREEMENT_PATH,
    },
    mainClass: 'agreement-page',
    content: `${renderBreadcrumb('Client agreement')}

        <header class="services-head">
          <p class="eyebrow">${esc(business.legalName)}</p>
          <h1 class="services-title">${esc(agreement.title)}</h1>
          <p class="services-lede">${esc(agreement.lede)}</p>
          <div class="services-actions">
            <a class="button services-actions__book" href="${esc(agreement.pdf)}">
              Open the printable copy (PDF)
            </a>
            <p class="services-actions__other">
              Questions about it? You can ${renderContactLinks(view)}.
            </p>
          </div>
        </header>

        <div class="agreement">
          <p>${esc(agreement.intro)}</p>
${agreement.sections.map(renderAgreementSection).join('\n')}

          <section class="agreement__section">
            <h2 class="service-block__title">Signatures</h2>
            <p>${esc(agreement.signing)}</p>
          </section>

          <p class="agreement__updated">
            Last updated ${formatDate(agreement.updated)}.
            <a class="link" href="${SERVICES_PATH}#how-visits-work">How visits work</a>
            has the short version.
          </p>
        </div>`,
  });
}
