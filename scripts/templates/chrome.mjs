/**
 * The parts every generated page shares: the <head>, the navigation bar and the footer.
 * Used by the project pages, the post pages and the 404 page.
 */

import { escapeHtml as esc } from '../../modules/utils/html.js';
import { icon } from '../../modules/utils/icon.js';
import { reviewYears, yearPath } from './years.mjs';
import { renderCriticalStyles } from './critical-css.mjs';

export const SITE = 'https://andernet.dev';
/** The portfolio's home: /work/ since the business home took the site's root (#565). */
export const PORTFOLIO = '/work/';
export const AUTHOR = 'Matthew Anderson';
/** JSON for an inline <script>: keep "<" from ever closing the tag. */
export const jsonLd = data => JSON.stringify(data, null, 2).replaceAll('<', '\\u003c');

/*
 * The inline blocks every page's <head> shares: index.html carries them in its gen:head and
 * gen:analytics regions (written by `pnpm generate:site`, checked by `check:generated`), and
 * renderHead() puts the same text in every generated page. The policy allows inline code by the
 * hash of its exact text, so one copy means one hash. The build writes the hashes into _headers
 * (scripts/build-site.mjs), so a change ships with the next deploy.
 *
 * The text is laid out as Prettier formats index.html, at the head's indentation: keep it that
 * way, or the hash changes along with the formatting.
 */

/**
 * Cross-document view transitions: opt in, and switch the animation off for reduced motion.
 *
 * This must be INLINE in every page's <head>, not in a stylesheet: Chrome reads the opt-in when
 * the page is revealed, and with an external stylesheet it sometimes does that before the sheet
 * is applied and aborts the transition ("opt-in disabled", an unhandled rejection in the
 * console). Measured: the rule in styles/core.css aborted 8 of 15 card-to-page navigations;
 * inline, 0 of 15. Both pages of a navigation must opt in, so every page carries it.
 */
export const VIEW_TRANSITION_CSS = `@view-transition {
        navigation: auto;
      }
      @media (prefers-reduced-motion: reduce) {
        ::view-transition-group(*),
        ::view-transition-old(*),
        ::view-transition-new(*) {
          animation: none !important;
        }
      }`;

/**
 * The cascade layer order, lowest priority first, then the view transition opt-in. Layers are
 * ordered by first appearance, so this must come before any other style.
 */
const HEAD_STYLE = `
      @layer scale, reset, tokens, base, components, sections, utilities;
      /* Opts in to view transitions. Identical to VIEW_TRANSITION_CSS in scripts/templates/chrome.mjs
         (a unit test checks); it must be inline, see the note there. */
      ${VIEW_TRANSITION_CSS}
    `;

/**
 * Prerender a project or post page when the visitor hovers its link (Chromium; other browsers
 * ignore it). Cloudflare's Speed Brain adds a conservative prefetch of every link on top. A
 * prerendered page runs its scripts early: see modules/utils/activation.js.
 */
const SPECULATION_RULES_JSON = `
      {
        "prerender": [
          { "where": { "href_matches": ["/projects/*", "/posts/*"] }, "eagerness": "moderate" }
        ]
      }
    `;
export const SPECULATION_RULES = JSON.parse(SPECULATION_RULES_JSON);

/**
 * The theme, before first paint: sets <html data-theme>, which styles/core.css resolves with
 * light-dark(). With no script, the OS preference applies on its own.
 */
const THEME_SCRIPT = `
      (function () {
        var theme = null;
        try {
          theme = localStorage.getItem('theme');
        } catch (e) {}
        var dark =
          theme === 'dark' ||
          (theme !== 'light' && matchMedia('(prefers-color-scheme: dark)').matches);
        document.documentElement.dataset.theme = dark ? 'dark' : 'light';
      })();
    `;

/*
 * The first screen is more than the header: the Uptime section starts inside it on every screen
 * size. A rule missing here lets that section paint unstyled, then jump when its stylesheet
 * arrives (#634).
 */
const STATUS_CRITICAL_STYLES = await renderCriticalStyles([
  'core',
  'article',
  'status',
  'status-year',
]);

/**
 * The shared blocks, as they sit in a <head> indented by four spaces (the first line's indent is
 * the caller's). index.html's gen:head region and renderHead() both use this.
 * @returns {string}
 */
export function renderHeadBlocks() {
  return `<!-- Cascade layer order, lowest priority first. Layers are ordered by first appearance, so
         this must come before any other style. Keep it identical to the statement at the top of
         styles/core.css. -->
    <style>${HEAD_STYLE}</style>
    <!-- Prerender a project or post page on hover. The policy lists its hash, so a change needs
         \`pnpm zone --only headers --apply\`. -->
    <script type="speculationrules">${SPECULATION_RULES_JSON}</script>
    <!-- The theme before first paint: sets color-scheme through <html data-theme>, which the
         design tokens in styles/core.css resolve with light-dark(). -->
    <script>${THEME_SCRIPT}</script>`;
}

/** Load styles without holding the first paint, including without JavaScript. */
export function renderDeferredStyles(stylesheets, criticalCount = 0) {
  return `${stylesheets
    .map(
      (href, index) =>
        `<link rel="stylesheet" href="${href}" media="print" data-deferred-style${index < criticalCount ? ' data-critical-style' : ''} />`
    )
    .join('\n    ')}
    <script>
      {
        const links = [...document.querySelectorAll('link[data-deferred-style]')];
        const critical = links.filter(link => link.hasAttribute('data-critical-style'));
        let pending = critical.length;
        links.forEach(link => {
          const apply = () => {
            if (!link.hasAttribute('data-critical-style')) link.media = 'all';
            else if (--pending === 0) critical.forEach(sheet => { sheet.media = 'all'; });
          };
          if (link.sheet) apply();
          else {
            link.addEventListener('load', apply, { once: true });
            link.addEventListener('error', () => {
              console.error('Stylesheet failed to load:', link.href);
              apply();
            }, { once: true });
          }
        });
      }
    </script>
    <noscript>
      ${stylesheets.map(href => `<link rel="stylesheet" href="${href}" />`).join('\n      ')}
    </noscript>`;
}

/**
 * @param {object} page
 * @param {string} page.title - the full <title>
 * @param {string} page.description
 * @param {string | null} page.path - the page's path on the site, e.g. "/projects/health/"; null for none
 * @param {string} [page.image] - an absolute URL for the share card
 * @param {'website' | 'article'} [page.type]
 * @param {object[]} [page.structuredData] - JSON-LD objects
 * @param {string} [page.robots] - the robots meta content
 * @param {string} [page.extraMeta] - more <meta> tags (an article's date, author and tags)
 * @param {string[]} [page.stylesheets] - more stylesheets, loaded after article.css
 * @param {string[]} [page.deferredStylesheets] - styles not needed for the initial viewport
 * @param {boolean} [page.transitionScript] - register project card transition names
 * @param {boolean} [page.statusCritical] - inline the status page's first-paint styles
 * @param {string} [page.siteName] - og:site_name; the business pages give the business's name
 * @param {boolean} [page.alwaysDark] - the page is dark in both themes, so the browser's own bar is too
 * @returns {string} a complete <head> element
 */
export function renderHead({
  title,
  description,
  path,
  image = `${SITE}/og/default.png`,
  type = 'website',
  structuredData = [],
  robots = 'index, follow, max-image-preview:large',
  extraMeta = '',
  stylesheets = [],
  deferredStylesheets = [],
  transitionScript = true,
  statusCritical = false,
  siteName = 'Matthew Anderson Portfolio',
  alwaysDark = false,
}) {
  // A page with no address of its own (the 404 page) has no canonical or og:url
  const url = path ? `${SITE}${path}` : null;
  return `<head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover" />
    ${renderHeadBlocks()}
    <title>${esc(title)}</title>
    <meta name="description" content="${esc(description)}" />
    <meta name="author" content="${AUTHOR}" />
    <meta name="theme-color" media="(prefers-color-scheme: light)" content="${alwaysDark ? '#0b0d0b' : '#fbfbf8'}" />
    <meta name="theme-color" media="(prefers-color-scheme: dark)" content="#0b0d0b" />
    <meta name="robots" content="${robots}" />
${url ? `    <link rel="canonical" href="${url}" />\n` : ''}    <link rel="icon" type="image/svg+xml" href="/favicon.svg" />
    <link rel="apple-touch-icon" href="/icons/apple-touch-icon.png" />
    <link rel="manifest" href="/manifest.json" />
    <link rel="alternate" type="application/rss+xml" title="${AUTHOR}'s Blog" href="/feed.xml" />

    <meta property="og:type" content="${type}" />
    <meta property="og:site_name" content="${esc(siteName)}" />
${url ? `    <meta property="og:url" content="${url}" />\n` : ''}    <meta property="og:title" content="${esc(title)}" />
    <meta property="og:description" content="${esc(description)}" />
    <meta property="og:image" content="${image}" />
    <meta property="og:image:width" content="1200" />
    <meta property="og:image:height" content="630" />
    <meta name="twitter:card" content="summary_large_image" />
    <meta name="twitter:title" content="${esc(title)}" />
    <meta name="twitter:description" content="${esc(description)}" />
    <meta name="twitter:image" content="${image}" />
${extraMeta ? `${extraMeta}\n` : ''}
${
  transitionScript
    ? `    <!-- Names a project's image and title for the transition between its card and its page.
         A classic script in the head: it must listen before the page first renders. -->
    <script src="/modules/page-transitions.js"></script>\n`
    : ''
}\
    <link rel="preload" href="/fonts/inter-variable.woff2" as="font" type="font/woff2" crossorigin />
    <link
      rel="preload"
      href="/fonts/jetbrains-mono-500.woff2"
      as="font"
      type="font/woff2"
      crossorigin
    />
    ${
      statusCritical
        ? `${STATUS_CRITICAL_STYLES}\n    ${renderDeferredStyles(['/styles/core.css', '/styles/article.css', ...stylesheets, ...deferredStylesheets], 2 + stylesheets.length)}`
        : `<link rel="stylesheet" href="/styles/core.css" />
    <link rel="stylesheet" href="/styles/article.css" />${stylesheets
      .map(href => `\n    <link rel="stylesheet" href="${href}" />`)
      .join(
        ''
      )}${deferredStylesheets.length ? `\n    ${renderDeferredStyles(deferredStylesheets)}` : ''}`
    }
${structuredData
  .map(
    data => `    <script type="application/ld+json">
${jsonLd(data)}
    </script>`
  )
  .join('\n')}
  </head>`;
}

/**
 * The bar across the top of a generated page: home, a way back, and the theme toggle.
 * @param {{ backHref: string, backLabel: string }} back
 * @returns {string}
 */
export function renderNav({ backHref, backLabel }) {
  return `<nav class="site-nav scrolled" aria-label="Main navigation">
      <div class="wrap site-nav__inner">
        <a href="${PORTFOLIO}" class="site-nav__logo">@and3rn3t</a>
        <div class="site-nav__actions">
          <a class="link site-nav__back" href="${esc(backHref)}">${esc(backLabel)}</a>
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

/**
 * One side of a previous/next pager, or an empty cell that keeps the other side in its column.
 * @param {{ href: string, title: string, label: string } | null} link
 * @param {'prev' | 'next'} direction
 * @returns {string}
 */
export function renderPagerLink(link, direction) {
  if (!link) return '<span></span>';
  return `<a class="pager__link pager__link--${direction}" href="${esc(link.href)}" rel="${direction}">
            <span class="eyebrow">${esc(link.label)}</span>
            <span class="pager__title">${esc(link.title)}</span>
          </a>`;
}

/**
 * The footer's link to the newest year-in-review page (#448), or nothing before there is one.
 * @param {number[]} [years] - newest first
 * @returns {string}
 */
export function renderYearLink(years = reviewYears()) {
  return years.length
    ? `<li><a class="link" href="${yearPath(years[0])}">${years[0]} in review</a></li>`
    : '';
}

/** @returns {string} */
export function renderFooter() {
  const yearLink = renderYearLink();
  return `<footer class="site-footer">
      <div class="wrap site-footer__inner">
        <p class="site-footer__note">${AUTHOR} &middot; <a class="link" href="/">andernet.dev</a></p>
        <ul class="site-footer__links">
          <li>
            <span class="site-footer__views" data-edge-widget hidden>
              <a class="link" href="/status/" data-edge-receipt></a>
              <span data-presence hidden></span>
            </span>
          </li>
          <li><a class="link" href="/status/">Status</a></li>${yearLink ? `\n          ${yearLink}` : ''}
          <li><a class="link" href="${PORTFOLIO}#projects">All projects</a></li>
          <li>
            <a class="link" href="https://github.com/and3rn3t/and3rn3t" target="_blank" rel="noopener noreferrer">Source</a>
          </li>
          <li><a class="link" href="/radar/">Tech radar</a></li>
          <li><a class="link" href="/changelog/">Changelog</a></li>
          <li><a class="link" href="/feed.xml">RSS</a></li>
        </ul>
      </div>
    </footer>`;
}

/**
 * Everything a generated page needs to run: the theme toggle. Cloudflare Web Analytics is not
 * here: the zone's automatic setup injects its beacon into every page at the edge, and a beacon
 * tag of our own would be read first by that script and send its reports with our token instead
 * of the zone's (see .claude/rules/edge-and-zone.md, "Web Analytics").
 */
export const PAGE_SCRIPTS = `<script type="module" src="/modules/post-page.js"></script>`;
