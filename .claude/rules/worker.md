---
paths:
  - 'worker/**'
  - 'migrations/**'
  - '.github/workflows/**'
  - 'modules/status-page.js'
  - 'modules/webmentions.js'
  - 'scripts/templates/status-page.mjs'
  - 'scripts/templates/mentions.mjs'
---

# Worker features: status history, previews, webmentions, observability and alerts

<!-- Moved out of AGENTS.md (Conventions) so it loads only when Claude touches these files. Other agents: AGENTS.md links here. -->

- **Status history** (#418; `worker/status-history.js`, D1 `andernet-status`, binding `STATUS_DB`, migrations in
  `migrations/status/`): each five-minute cron run rolls up at most one UTC day from Analytics Engine into `daily`
  (probes, ok, API p75/p95, CSP reports, client errors) and `daily_route`: yesterday from 00:15 UTC, otherwise the newest
  day in the last 89 with no row. That one rule did the first backfill, adds each day and fills a missed one. A day with
  no data is stored with `probes = 0` and never shown. `/api/stats` → `history` (up to 365 days) feeds the "Past year"
  calendar on `/status/` (`styles/status-year.css`); the MCP tools get only a summary (`statsForAgents`), since a year
  of days is about 20 KB. Apply a new migration with `pnpm db:migrate:status` first.
- **Previews** (#421; `.github/workflows/preview.yml`, `preview` in `worker/cloudflare.config.ts`, `worker/preview.js`): every
  same-repo pull request gets a Worker Preview named `pr-<n>` (`cf previews deploy`, not a deploy), using the deploy token from the
  `preview` environment, and closing the pull request deletes it. `tests/visual/preview.spec.js` (`playwright.preview.config.js`)
  compares five pages with andernet.dev in both themes at 375, 768 and 1280 px, blocking POSTs, presence and the analytics beacon
  on both sides; `tests/visual/smoke.spec.js` checks on the preview what e2e cannot see (every sitemap page published, pages
  loading cleanly, the 404, the slash redirect, the Worker's read routes) and fails the job when one fails; one sticky comment
  (`scripts/preview-comment.mjs`) links the preview and lists what changed. **A Preview has the
  site's bindings except where `cloudflare.config.ts` says `preview ? … : …`.** Its Durable Objects are its own (made for it, and
  reached through `ctx.exports`: never add a binding for them, which would be the site's), and it has its own analytics dataset and rate limits, but it
  reads the site's D1 databases and view KV, so `previewEnv()` (switched on by `IS_PREVIEW`) still gives it inert writers. A new
  binding that writes needs a preview value or an inert writer (`tests/worker/preview.test.js`); one written
  only by a cron, like `STATUS_DB`, needs nothing, since crons never run on a Preview. Preview URLs are the dashboard's Domains >
  Worker URL > Preview (`previewUrls: true`); it stays set when #484 turns `workersDev` off.
- **Webmentions** (#457; `worker/webmention.js`, D1 `andernet-webmentions`): `POST /api/webmention` queues a mention, its own cron
  (`WEBMENTION_CRON`, separate from the probe's) checks a few at a time, `GET /api/webmentions` lists the verified and approved ones, and `awaiting`, how many wait. A source is a stranger's
  page, so everything is bounded (#475–#477): the parser (`worker/webmention-parse.js`) is one linear pass with no regular expression over the
  whole page (a unit test times it at the size limit; keep it that way), a source must be a named site on the default port and every redirect is
  held to the same rule, only HTML is read, a check is counted before it starts and given up after `MAX_ATTEMPTS`, the queue is capped overall
  and per site. **Approval** (#476): a site's first verified mention is not listed until `pnpm webmention:approve <source URL>`
  (`--list` shows what waits; the weekly digest gives the count); after that the site's later mentions are approved as they are verified.
  **Take one down:** `pnpm webmention:remove <source URL>` (it stays down when sent again). **Stop a site:** add its host to
  `worker/webmention-blocklist.json` and deploy (its mentions leave the list at once and are taken down at the next run). **Switch it all off:**
  `WEBMENTIONS_RECEIVE` in `worker/cloudflare.config.ts`. **A new migration** in `migrations/` is applied by hand before the Worker that needs it is deployed:
  `pnpm db:migrate:webmentions` (the deploy does not run it; make migrations additive so the live Worker
  keeps working until the new one is up).
- **Observability and alerts** (Phase 12). The Worker writes one Analytics Engine point per API request and MCP tool
  call to `portfolio_metrics` (layout in `worker/telemetry.js`: a fixed route, status, time and a browser/agent
  guess; no address, no user agent, and presence and CSP-report requests are not recorded), probes the home page every
  five minutes (`worker/probe.js`, the cron in `worker/cloudflare.config.ts`), and has traces and Issues on. `/api/stats`
  (`worker/stats.js`, cached five minutes, fixed queries, any section `null` when it cannot be read) feeds `/status/` and
  the MCP tool `get_site_stats`. Nothing published counts visitors over time or says where they are, with one
  exception below. (The business card's scans are counted for Matt only and never published: `worker/card.js`.)
  - **AI answer-engine referrals** (`answerEngines`, #543; Matt reversed the no-visit-counts rule for this one figure on
    2026-12-07): page views from real visitors in the last 30 days whose referrer is one of the hosts in `ANSWER_ENGINES`
    (ChatGPT, Perplexity, Claude, Gemini, Copilot), from `events.rumPageloadEvents` weighted by `sampleInterval`. Every
    engine is listed, 0 included, in a fixed order; a referrer outside the list is never named or counted (it is whatever
    the browser sends). It is a floor: many answer-engine links send no referrer. A new engine is a new entry in the list.
  - **Web Vitals** (`vitals`, real visitors from Web Analytics, 7 days, p75, each figure null below 20 visits):
    site-wide, `byPage` by kind of page (#537; `VITAL_PAGE_KINDS`, never a path, since a 404 page reports any path a
    visitor typed; listed in a fixed order, never by traffic; `element` is the commonest LCP element, kept only if it
    looks like a plain CSS path) and `lcpParts`, the four LCP sub-parts over the same visits. `/status/` shows `byPage`
    as a table under the meters and `lcpParts` as one sentence; the weekly digest names any kind over 2.5 s LCP or
    0.1 CLS.
  - **Real-browser check** (`worker/browser-check.js`, #415): a second cron (06:30 UTC) opens `/`, the newest post and
    `/status/` in real Chrome through Browser Run (the `BROWSER` binding) and writes one `browser` point per page: policy
    violations, console errors (failed requests to other origins are left out), LCP, layout shift, and for `/` whether going
    back restores it from the back/forward cache (`n/a` when the browser has the cache off, as Puppeteer does by default).
    Details per page go to Workers Logs as `browser_check_page`. The check page answers its own view-count POST so it is
    never a view. It names itself: Chrome's own user agent, then `andernet-browser-check/1.0 (+https://andernet.dev/status/)`,
    so traffic logs can tell it from other hosted browsers (change whatever matches the token with it). The name is set on
    the tab, so a service worker's own requests would not carry it; none of the three pages registers one (only `/work/`
    does). `scripts/check-browser.mjs` (Site Check, daily) opens one issue on a regression or a stopped check; its
    rules must match `browserPageProblems` in `modules/status-page.js` (a unit test compares them).
  - **Signed agents** (`worker/web-bot-auth.js`): a request carrying a Web Bot Auth signature (RFC 9421, tag `web-bot-auth`,
    `Signature-Agent` naming the agent's key directory) is checked after the response is sent and recorded as `blob5` of its
    `request` point: `valid`, `invalid` or `unchecked` (`unsigned` for everything else; points before 2026-11 have none).
    `/api/stats` and `/status/` show the share of agent calls that were valid once 20 were checked. It only counts: a valid
    signature proves a held key, not who is behind it, and nothing is allowed or blocked on it. The directory is fetched from
    a host the sender names, so the fetch is https-only, host-name-only, fixed path, 2 s, 16 KB, no redirects, cached an hour
    and capped at 10 uncached fetches a minute per isolate. Neither the agent's host nor its address is recorded or logged
    (an agent on a personal domain would identify a person); logs hold only the outcome and a reason code.
    Cloudflare documents no field a Pro-plan Worker can read for its own verification result, which is why the Worker verifies.
  - **Zone queries must filter `requestSource = 'eyeball'`.** About 8% of the site's logged requests are Cloudflare's own
    Early Hints probing (`earlyHintsCache`), mostly logged as 504s with no origin: a query that counts them reports a
    constant outage that no visitor sees.
  - **`pnpm check:probe`** (the `uptime-probe` job in `site-check.yml`, daily) fails when the probe has been quiet for
    over 15 minutes or its last check failed. Cloudflare Monitors cannot do that: a query with no rows gives them nothing
    to evaluate.
  - **Dashboard-only alerts** (Observability > Alerts > Monitors has no API, so they are not in the repo: recreate them
    from here if they are lost), each emailing Matt. Every query below was run against the live data:
    1. _Site availability_, SLO 99.5%, dataset `events.httpRequests`: bad =
       `clientRequestHttpHost = 'andernet.dev' AND requestSource = 'eyeball' AND edgeResponseStatus >= 500`, total = the
       same without the status. Before the 2026-12-05 cut-over it also caught the GitHub Pages origin failing
       (503, 522); the Worker is now the origin.
    2. _API latency_, anomaly, dataset `events.analyticsEngine.portfolio_metrics`:
       `SELECT quantileExactWeighted(0.95)(double2, sampleInterval) AS p95 FROM events.analyticsEngine.portfolio_metrics WHERE blob1 = 'request' AND index1 IN ('/health','/views','/edge') AND timestamp >= NOW() - INTERVAL '1' HOUR`
       (not `/activity`: a cache miss waits for GitHub and takes seconds).
    3. _Probe failing_, threshold of 3 or more, same dataset:
       `SELECT COUNT(*) AS failed FROM events.analyticsEngine.portfolio_metrics WHERE blob1 = 'probe' AND blob2 = 'fail' AND timestamp >= NOW() - INTERVAL '15' MINUTE`.
       If the dashboard does not offer the Analytics Engine dataset to Monitors, skip 2 and 3: `check:probe` covers 3.
       Also: a Workers Issues automation that emails new issues. (The Health Check on the GitHub Pages origin goes
       with the Pages site.)
