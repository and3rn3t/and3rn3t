---
paths:
  - 'services/**'
  - 'quote/**'
  - 'ai-apps/**'
  - 'agreement/**'
  - 'card/**'
  - 'services-data.json'
  - 'business-data.json'
  - 'scripts/templates/business-*.mjs'
  - 'scripts/templates/services-page.mjs'
  - 'modules/services-page.js'
  - 'modules/quote-page.js'
  - 'modules/webmcp-services.js'
  - 'worker/square.js'
  - 'modules/card-page.js'
  - 'modules/utils/card.js'
  - 'styles/card.css'
  - 'worker/card.js'
---

# Business pages, business home, quote form, AI app guide, client agreement

<!-- Moved out of AGENTS.md (Conventions) so it loads only when Claude touches these files. Other agents: AGENTS.md links here. -->

- **Business pages** (`/services/`, one page per service, `/services/free-class/`; `scripts/templates/services-page.mjs`,
  `styles/services.css`, `modules/utils/services.js`): Andernet LLC's services, for clients rather than developers, so
  the text is a step larger, the phone number and a Book button are always in view, and the only script is the theme
  toggle. The bar, the footer and the page around them are `scripts/templates/business-chrome.mjs`, shared with the
  quote form, the AI app guide and the agreement (next bullet). Two files are joined by Square's item id
  (`servicesView`):
  - `data/services.json` is what Square holds: each service's name, description, price and length, and the hours, phone
    and email. **A price changes in Square, never here.** The daily data workflow copies it from the Worker's
    `/api/services` (`scripts/sync-services.mjs`, which refuses an answer with a place field and moves `asOf` only
    when something else changed), so a price changed in Square is on the site within a day. It must never hold the street address or coordinates of the Square location (a visit is at
    the client's home; the pages give a service area), and a unit test fails if it does.
  - `services-data.json` is written here: each page's slug, the groups, the longer copy ("What we'll do", "Before I
    come"), the visit rules and the free class.
  - A service Square has and nobody has written about is still shown, under "More help" with Square's words; a write-up
    for a service Square dropped is left out. The generator prints both.
  - **Square in the Worker** (`worker/square.js`): the five-minute cron reads the catalog (hourly) and each service's
    openings for the next two weeks into KV snapshots; `GET /api/services` and `GET /api/openings` serve them (503
    until the first read), and `modules/services-page.js` writes "Next opening: Tuesday at 6 pm" into each service's
    hidden `.service-next` line (`modules/utils/openings.js`, in Chicago time). Only what `toLocation`/`toService`/
    `toStarts` allow leaves the file: never the address, coordinates or team member ids. It needs the Worker secrets
    `SQUARE_APP_ID`, `SQUARE_APP_SECRET`, `SQUARE_REFRESH_TOKEN` (`node scripts/square-auth.mjs --reuse --put`, read-only
    scopes); without them, on a Preview, or on a Version URL (`previewEnv` drops them) it does nothing. GitHub holds no
    Square secret. The access token lives in memory only, never in KV, which Previews can read.
  - Booking always finishes on Square's page: a Book link is `bookingServiceBase` plus the item id (not the variation
    id, which lands on the service list). Nothing on the site writes to Square.
  - `published: true` in `services-data.json` (since #565 step 5) lets search engines index the pages and puts them in
    the sitemap; `false` would make them `noindex` again. The business pages never name the employer or VitalSense (a
    unit test checks).
- **Business home** (`/`, `scripts/templates/business-home.mjs`, copy in `services-data.json`'s `home`): the services
  by group with their prices, the soonest opening of any service (`[data-next-any]`, `soonestOpening`), how visits
  work, the free class, the quote form and the AI app guide. Its head carries a small inline script that sends the
  portfolio's old anchors (`/#projects`, `/#contact`, `/#message-sent`, the legacy `/#post/<slug>` and
  `/#project/<slug>`) on to `/work/`; the generator lists the anchors from `work/index.html`'s sections and links.
  The portfolio templates link the portfolio as `PORTFOLIO` (`scripts/templates/chrome.mjs`).
- **Quote form, AI app guide, client agreement** (`/quote/`, `/ai-apps/`, `/agreement/`;
  `scripts/templates/business-pages.mjs`, copy and numbers in `business-data.json`, which is read at build time and
  not published):
  - `/quote/` plans a website or a small app and shows a ballpark price as choices are made. `modules/utils/quote.js`
    (`estimate`, pure) is the one place the price is worked out: the generator renders the estimate the page starts
    with, `modules/quote-page.js` reworks it from the page's own data block (`#quote-config`, the same data), and the
    tests check both. **A rate or an hour count changes in `business-data.json`'s `quote`, never in code**: each kind
    of project and each extra has a low and a high count of hours; an option may add a line to "Ongoing costs"
    (`ongoing`), reveal a field (`asks`, matched by `data-asked` in `styles/quote.css` with `:has()`, so it works
    without the script) or mark a rush.
  - The form is a plain POST to Formspree (the contact form's endpoint, told apart by `_subject`) that comes back to
    `/quote/#request-sent`; with the script it is sent with `fetch`, with the estimate and the choices in plain words
    in two hidden fields. A name and one of phone or email are required. Nothing is stored in the browser.
  - `/ai-apps/` lists the AI apps with what each is good at and its price as of `aiApps.asOf`. It links to no app
    and no company (a unit test checks): the only way on is the visit named by `aiApps.service` (a Square item id).
  - `/agreement/` is the client agreement as a page, with the printable copy beside it
    (`agreement/andernet-client-agreement.pdf`, the one file in a generated folder that is not generated; replace it
    when the text in `business-data.json` changes). A unit test keeps its rate, minimum and notice the same as the
    visit rules in `services-data.json`.
  - A group or a service in `services-data.json` may carry `link: { href, label }` to one of these pages.
- **The business card's page** (`/card/`, `scripts/templates/card-page.mjs`, copy in `services-data.json`'s `card`): where the
  QR code on Matt's printed card leads. **The address is on paper, so `/CARD` and `/card/` must work for as long as the cards are
  around: never move or rename them.**
  - The printed code holds `HTTPS://ANDERNET.DEV/CARD`, in capitals: a QR code packs capitals into fewer squares, so the longer
    address keeps the size (25 squares a side) and the damage tolerance (level Q, 25%) the homepage's address had. Lowercase would
    need a lower level or more, smaller squares. Static Assets matches names exactly, so the Worker answers the capitals
    (`servePrintedCard`, `worker/card.js`) with the page itself.
  - Everything needed is plain HTML; `modules/card-page.js` adds the greeting, the card that tilts and turns over, the hidden
    surprise and the counts. Always dark, `noindex`, and linked from nowhere on purpose: a visit then means the card or a link
    someone passed on.
  - `card/matt-anderson.vcf` is the contact "Save my number" opens, generated with the hours. `_headers` sets its type
    (`text/vcard`), without which an iPhone offers a download.
  - **Counts** (`worker/card.js`, `CARD_EVENTS` in `modules/utils/card.js`): `scan` is the printed card, `open` any other way in, each
    `first` or `again`; the rest are taps. Private to Matt: never add them to `/api/stats`, `/status/`, an MCP tool or the weekly
    digest (a public issue). The last three months, in Analytics Engine (dataset `portfolio_metrics`):
    `SELECT toDate(timestamp) AS day, index1 AS event, blob2 AS detail, SUM(_sample_interval) AS n FROM portfolio_metrics WHERE blob1 = 'card' GROUP BY day, event, detail ORDER BY day`.
    Every finished day since the start: the key `card:history` in the `VIEWS_KV` namespace.
