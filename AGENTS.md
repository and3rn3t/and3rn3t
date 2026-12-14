# AGENTS.md — and3rn3t portfolio

Andernet LLC's business site and Matt's software portfolio, on one domain: the business home is `/` (generated, `scripts/templates/business-home.mjs`) and the portfolio is `/work/` (`work/index.html`, #565). Static-first (vanilla JS `main.js` + `modules/`), served as raw source (no bundler) by one Cloudflare Worker: the pages as Workers Static Assets, copied as-is into `dist-site/` by `pnpm build:site`, and the Worker's own code (`worker/index.js`) for the dynamic parts (API, MCP server, uptime probe, telemetry). GitHub Pages is kept as a dispatch-only rollback (`pages.yml`) until two weeks after the 2026-12-05 cut-over (#414).

## Stack

- Vanilla JS modules (not React); Vite is only the local dev server (`pnpm dev`); **pnpm** (`pnpm@11`, Node `^24.15.0 || >=26` (jsdom 30 / Vitest 5), `.nvmrc` pinned)
- Cloudflare Worker `and3rn3t-portfolio` (`wrangler.toml`). Diagrams of the routing, the MCP server, the crons and the
  deploy are in [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md).
  - **Routes** (`ROUTES` in `worker/index.js`): `/health`, `/edge`, `/stats`, `/activity`, `/presence` (a Durable Object),
    `/views`, `/csp-report`, `/client-error`, `/webmention` and `/webmentions`, plus `/audio/*` (byte ranges, `worker/ranges.js`).
    The Worker answers them at `andernet.dev/api/*` (same-origin for the page) and at its `workers.dev` address, where the
    same paths have no `/api` prefix. Only paths in `run_worker_first` reach the Worker; everything else is a static asset.
    `modules/config.js` picks the base by hostname, and `sw.js` never caches `/api/`, `/mcp` or `/.well-known/`.
  - **MCP server** at `andernet.dev/mcp`, read-only and stateless (`agents` + `@modelcontextprotocol/server`). `worker/mcp.js`
    builds it; `worker/mcp/` holds one file per tool group (profile, projects, posts, site-health, site-changes,
    services, prompts-resources) and `shared.js` (result shapes, output schemas, the timed `registerTool`). Tools read the published
    `*-data.json` files through `worker/site-data.js`.
    - Every tool declares a zod `outputSchema` (an object at the root) and returns `structuredContent` plus the same JSON as
      text. A "no such project or post" reply is `isError` for the model but a success on `/status/` (`asNotFound`).
    - **Prompts** (`brief-for-role`, `compare-projects`, `recent-work`) and **resources** (`portfolio://posts/{slug}`,
      `portfolio://projects/{name}`, as Markdown) are built in `worker/mcp-content.js` (pure, so tests run it directly).
      A prompt names the tools to use and quotes what was typed; it never states a fact about Matthew itself. Prompt and
      resource calls are not timed on `/status/` (it counts tool calls; `worker/telemetry.js` has a fixed layout).
    - **MCP Apps** (drawn inside Claude): `show_project` (`worker/mcp-app-view.js`) and `show_status`
      (`worker/mcp-app-status.js`). Their HTML imports the MCP Apps client from a pinned jsDelivr URL (`resourceDomains` in
      `worker/mcp/shared.js`) and inserts data with `textContent` only. `show_status`'s drawing code is a string
      (`STATUS_RENDER_SOURCE`) that `tests/unit/status-app.test.js` runs in jsdom; `tests/e2e/mcp-apps.spec.js` runs both apps
      in the SDK's own host (`AppBridge`) and fails if `APP_CLIENT_URL`'s pin and the installed `ext-apps` differ.
    - **Keep in step:** a new or renamed tool, prompt or API path also updates the server card, `SKILL_MD` and the OpenAPI
      document; a prompt or resource change bumps `SERVER_VERSION` (tests pin the lists to it); a new app tool needs its own
      `ui://` resource, an `outputSchema` and `qa-live`'s tool count. A `SERVER_VERSION` bump also bumps `server.json`
      (`tests/worker/mcp-registry.test.js` fails otherwise) and is republished with `mcp-publisher publish`.
    - **Business tools** (`worker/mcp/services.js`, #565): `list_services`, `get_service` and `find_openings` read
      `data/services.json` and `services-data.json` through `servicesView` (so they say what the pages say) and the
      openings snapshot through `deps.getOpenings` (`worker/square.js`). They never book: every answer carries the Square
      booking link. Like the business pages they never name the employer (a test checks).
    - **MCP Registry** (#420): `server.json` lists the server as `dev.andernet/portfolio` (a remote, `streamable-http`).
      The namespace is proven by a DNS TXT record on the apex, `v=MCPv1; k=ed25519; p=<public key>`; the private key is
      Matt's and is never in the repo. Publish: `mcp-publisher login dns --domain andernet.dev` (with `MCP_PRIVATE_KEY`),
      then `mcp-publisher publish`. Its effect is measured by `/api/stats` → `mcpClients` (sessions by `clientInfo.name`,
      7 days). No A2A agent card: an A2A card must declare A2A interfaces (JSON-RPC, gRPC or HTTP+JSON), and the site
      speaks only MCP.
    - **Loaded only for `/mcp`** (#413): `worker/index.js` imports `mcp.js` inside `serveMcp`, and the discovery documents
      read `worker/mcp-meta.js` (version, icons, prompt names, resource URIs), so no other request loads the MCP SDK or zod,
      which build their schemas when loaded (start-up CPU went from about 23 ms to about 9 ms). `SERVER_VERSION` lives there
      now. `tests/worker/startup-imports.test.js` fails if a static import from `index.js` reaches zod, the SDK, `agents`
      or puppeteer.
  - **Agent-discovery documents** (`worker/discovery.js`): `/.well-known/api-catalog`, `mcp/server-card.json`,
    `agent-skills/`, `ai-catalog.json` and `/api/openapi.json`. Each needs its own entry in `run_worker_first`;
    `tests/worker/discovery.test.js` fails when a document or `/mcp` is not routed.
  - **Page views**: the `Counter` Durable Object (`worker/counter.js`, binding `COUNTER`, migration `v2`), one atomic SQLite
    row per slug, so overlapping visits cannot lose a count (the KV counter did, #211). The first read seeds the row from
    KV once; KV is then written every 10th count, so a rollback stays close. Without the binding (tests) `/views` falls
    back to the old KV read-modify-write.
  - **Snapshots** (`worker/snapshot.js`): the five-minute cron (`scheduled()` in `worker/index.js`) refreshes `/activity`
    and `/stats` into `VIEWS_KV` under `snapshot:*`. Requests read a snapshot up to 15 minutes old and build the answer
    only when there is none (the per-location Cache API was almost always cold). A failed refresh never replaces a good
    snapshot.
  - **Rate limits** (Rate Limiting bindings; approximate, per location, absent locally): `MCP_LIMITER`,
    `PRESENCE_LIMITER`, `CSP_LIMITER`, `WEBMENTION_LIMITER`, and `VIEWS_LIMITER` (a `POST /views`, which also refuses
    another site's `Origin`, #483).
- Tests: Vitest unit + worker (`tests/unit`, `tests/worker`) and Playwright e2e + axe (`tests/e2e`, served from the raw source like production)
- Shared helpers live in `modules/utils/` (`html.js` escaping and Trusted Types, `activity.js`, `data.js`, `icon.js`, `activation.js`, `while-visible.js`, …); the Worker imports some of them too
- CI workflows (`.github/workflows/`):
  - `e2e.yml` (PRs only): Playwright + axe on two shards, only when a change can affect it (published files, specs, config, dependencies, or a non-site file a spec loads: `scripts/zone-headers.mjs`, `worker/csp-report.js` and the `worker/telemetry.js` it imports). A spec, or a file it imports, that pulls in a new outside file needs that file added to `E2E_PATTERNS` (`tests/unit/pages-workflow.test.js` follows imports transitively and fails otherwise). The workflow starts on every PR and filters inside (a `changes` job), so its `E2E result` job always reports: green when the tests passed or did not apply, red when they failed. Require `E2E result` on `main`, never the shard jobs (a skipped one reports nothing)
  - `quality.yml` (PRs only): `pnpm validate && pnpm check:generated` in one job. `check:generated` (`scripts/check-generated.mjs`) is the single list of generated paths, and it also rebuilds `modules/wasm/hero-core.wasm` from `assembly/hero-sim.ts` (run `pnpm build:wasm` after editing the source)
  - `deploy-site.yml`: a `verify` job (the same command as Quality) gates the deploy, which runs `pnpm deploy:worker`: it builds `dist-site/` (the files in `PUBLISHED`, `scripts/site-files.mjs`; the service worker's build id; `_headers` with the security headers, the Link header and the CSP and its hashes) and uploads the site and the Worker as one version tagged with the commit. Then Lighthouse, desktop and mobile (push only). It triggers on a change to a published path or to the Worker, its config or the build (`on.push.paths`, kept in step with `PUBLISHED` by `tests/unit/pages-workflow.test.js`), so a merge to main deploys the Worker too. Needs the repository secrets `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`. Add any new root asset to `PUBLISHED` and to the trigger or it 404s in production (or never deploys)
  - `pages.yml`: the GitHub Pages rollback, dispatch-only, with its own copy of the allowlist (the same test keeps it equal to `PUBLISHED`). Delete it and the Pages site after 2026-12-19
  - `lighthouse.yml`: weekly and manual Lighthouse runs. Configs: `.lighthouserc.cjs` (desktop) and `.lighthouserc.mobile.cjs`; performance is an `error` at 0.9. Measure with the build served gzipped (an uncompressed static server under-scores mobile badly).
  - `update-github-data.yml`: daily refresh of `github-data.json`, `repo-health.json` (#449: per curated or starred repo, CI on the latest commit from push runs only, the latest release and the last push; it holds no run time or id, so it changes only when a result does; `modules/project-health.js` fills each card's and project page's `[data-health]` line from it, and `get_project`/`show_project` return it), `lighthouse-history.json` (#453, `scripts/update-lighthouse-history.mjs`: a row per new Lighthouse run and form factor from the `lighthouse-results` artifacts of lighthouse.yml and the post-deploy audits, the median-performance run of the three; artifacts expire after 90 days, the file keeps the rows; `/status/` draws the trend from it in the browser, `--days 90` back-fills), `data/changelog.json` (#451, `scripts/update-changelog.mjs`: human PRs merged into main, `feat`/`fix`/`perf`/unprefixed titles; a `Changelog: <text>` line in the PR body rewords it, `Changelog: skip` or the `no-changelog` label leaves it out; rendered to `/changelog/` and `/changelog/feed.xml`), the README featured projects and the OG card (it renders only when `.github/og-inputs.sha256` changes; the card shows contributions as "4.6k", and the hash rounds the same way, so the render happens about once in four days, not daily). It then re-runs `generate-site.mjs` and commits everything through an auto-merged PR (`DATA_REFRESH_TOKEN`, since `main` is protected); that merge deploys through `deploy-site.yml`. So `DATA_REFRESH_TOKEN` is equal to deploy rights: only the push step may see it (checkout uses `persist-credentials: false`, #481), and its rotation is tracked in `scripts/follow-ups.mjs`
  - `site-diff.yml` (PRs, report only): builds `dist-site/` for the PR and for main and keeps one comment up to date (`scripts/site-diff.mjs`): file and size totals, each page's first load (HTML, stylesheets, scripts and their static imports, gzipped), files added, removed and changed, and CSP hash changes. Skips forks and Dependabot (read-only token)
  - `weekly-digest.yml`: Mondays 09:00 UTC (and on demand) opens one `digest`-labelled "Week in review" issue from `scripts/weekly-digest.mjs` (live numbers from `/api/stats` and `/api/edge`; the week's deploys, red runs on main, re-run PR checks, the E2E tests that passed only on the retry (by file and line, from each run's Playwright summary), the scheduled checks, open Renovate PRs, and the progress of plans #458 and #428) and closes last week's. A source that fails shows "no data"; the run doesn't fail
  - `year-review.yml`: on 1 January (and on demand, with a `year` input) collects the year's public GitHub numbers into `data/years/<yyyy>.json` (`scripts/year-review.mjs`), renders `/year/<yyyy>/` and its card, and opens a PR for Matt to merge (never auto-merged). A year that has ended is `final` and is not collected again without `force`. A run before the year ends is a preview: the page says which day its numbers run to
  - `mcp-eval.yml`: Mondays 07:40 UTC, asks Claude Code portfolio questions through the live `/mcp` and reports which answers were right (`scripts/mcp-eval.mjs`; report only; needs `CLAUDE_CODE_OAUTH_TOKEN`)
  - `claude.yml`: answers `@claude` in issues and PRs, only for the owner, members and collaborators
  - `site-check.yml` (daily live-site checks, including the `uptime-probe` job), `snake.yml` (README snake on the `output` branch), `codeql.yml`, `gitleaks.yml`, `dependency-review.yml`, `actionlint.yml`, `consistency.yml`, `labeler.yml`, `label-sync.yml`. Release Drafter and Stale were removed (listed in `.consistency-ignore` so workspace sync does not re-create them)

## Commands

```bash
pnpm install
pnpm dev               # Vite dev server only; production serves the raw source
pnpm validate          # lint + lint:css + format:check + test:unit + check:refs + check:copy + build:worker ← done-gate
pnpm check:generated   # generated files are up to date (CI runs it with validate)
pnpm test              # unit + e2e
pnpm test:e2e          # Playwright + axe only
pnpm test:coverage     # unit and worker coverage report (coverage/); a report, not a gate

# Lints and checks inside validate
pnpm lint:css          # stylelint: spacing/type must use design-system tokens
pnpm check:refs        # every file the site references exists and is in PUBLISHED (scripts/site-files.mjs)
pnpm check:copy        # no gendered pronouns about Matt in the data files, Worker text or llms.txt

# Generators (commit what they write)
pnpm generate:site     # posts/, projects/, index.html gen: blocks, feed, sitemap, llms.txt, … from the *-data.json files
pnpm generate:og       # OG cards (scripts/og-card.mjs)
pnpm build:icons       # SVG sprite (scripts/build-icons.mjs)
pnpm build:brand       # logo set (scripts/brand-mark.mjs)
pnpm build:wasm        # modules/wasm/hero-core.wasm from assembly/hero-sim.ts
pnpm capture:screenshots [name]  # project screenshots; look before committing

# Worker
pnpm worker:dev        # build:site, then wrangler dev
pnpm build:site        # dist-site/: the static assets, with _headers
pnpm build:worker      # build:site, then wrangler deploy --dry-run
pnpm deploy:worker     # deploy-site.yml runs it on merge; by hand only when asked. Tags the version with the short SHA (/api/edge reports it)
pnpm webmention:approve --list | <source URL>  # what waits for approval / approve a site's first mention
pnpm webmention:remove <source URL>  # take one webmention down

# Live-site checks
pnpm check:probe       # FAILS if the uptime probe has been quiet 15+ minutes or its last check failed (daily in site-check.yml)
pnpm check:browser     # opens an issue on a real-browser-check regression (daily in site-check.yml)
pnpm check:worker-deployed # report-only: is the live Worker's commit at or past the last worker/ change? (daily)
pnpm check:agent-ready # report-only scan (isitagentready.com); never fails
pnpm check:bfcache     # by hand: does each live page come back from the back/forward cache? (needs `pnpm exec playwright install chromium`)
pnpm eval:ask --serve  # by hand (recommended): a localhost page to run the on-device ask in your own Chrome
pnpm eval:ask          # by hand: the same in a Chrome it launches (unreliable, see "Ask the portfolio"); no model download without --download
pnpm eval:search       # the same questions through the palette's plain page search (no browser); a unit test holds it at 10/13 or better
pnpm eval:mcp          # dry run: print the MCP eval's cases, spend nothing; `pnpm eval:mcp https://andernet.dev --run` asks Claude Code through the live /mcp (mcp-eval.yml)
pnpm follow-ups        # dry run: which dated follow-up issues are due; add `https://andernet.dev --create` to open them (site-check.yml)

# Cloudflare zone
pnpm zone              # dry run: how the live zone differs from scripts/cloudflare-zone.mjs
pnpm zone --apply      # only when asked; `--only tls` limits it to one group
```

## Conventions

- `github-data.json` / `og/` are generated by CI — don't hand-edit
  (regenerate the OG cards locally with `pnpm generate:og`; they are drawn by `scripts/og-card.mjs`).
  `og/default.png` is the portfolio's card (it names the employer, so the business pages never use it: they share
  `og/business.png`, from `services-data.json`'s `home`); `og/posts/<slug>.png` and `og/projects/<slug>.png` are one per post and per
  project page without a screenshot crop (`scripts/og-pages.mjs` lists them, #407). A page uses its card only when the
  file exists, so a new post shows the default card until the daily data workflow renders its own (its hash covers the
  posts and projects). A render on macOS differs from CI's byte for byte, which is harmless: CI only re-renders when the
  inputs change. `github-data.json` is slimmed to the
  fields the site reads; if a module needs another field, add it to `REPO_FIELDS`/`USER_FIELDS`
  in `scripts/update-github-data.py`.
- `posts/`, `projects/`, `404.html`, `feed.xml`, `llms.txt`, `search-index.json`, the business home `index.html`, the sitemap blog and project blocks and the blocks in `work/index.html` between
  `<!-- gen:NAME -->` markers (project cards, experience, education, writing) are generated by
  `pnpm generate:site` from `posts-data.json`, `projects-data.json`, `experience-data.json` and
  the starred-repo list in `github-data.json`; CI fails on a diff and the daily data workflow
  re-runs it. Edit the data files or `scripts/templates/`, not the generated HTML. Only stable
  facts are baked in (the cards and project pages show no live numbers),
  because `pnpm build:site` hashes every `*.html` into the service worker's cache id. The same run writes
  `images/projects/<name>-cover-{light,dark}.svg` for projects without a screenshot. `projects/<slug>/` pages
  are pre-rendered by `scripts/templates/project-page.mjs`; the `@view-transition` opt-in must stay an inline
  `<style>` in each page's `<head>` (`VIEW_TRANSITION_CSS`, see `scripts/templates/chrome.mjs`).
- **CSS** is the design system in `styles/` (Phase 10, `docs/ROADMAP-archive.md`): `core.css` (cascade layers, tokens,
  nav, footer and primitives; every page), `article.css` (project, post and 404 pages) and `home.css` (the
  portfolio, `/work/`, including its base: the reset, body type and the phone-sized scale), followed on the portfolio by
  `contact.css` and `dialogs.css` (the palette, keyboard help, dev terminal and toasts), split out of it in #402.
  The old `styles.css` is gone. Rules for `styles/`:
  - The layer order (`scale, reset, tokens, base, components, sections, utilities`) is declared first in
    `work/index.html`'s `<head>`, in `scripts/templates/chrome.mjs` **and** at the top of `core.css`; keep them
    identical. Layers are ordered by first appearance, so an `@layer` that comes earlier (e.g. inline
    critical CSS) silently fixes the wrong order.
  - The shared scale (`--space-*`, `--font-size-*`) is in the `scale` layer so a page can adjust it:
    `home.css` makes it a step tighter on phones (a test pins the values), and a page without that
    (project, post, 404) keeps the desktop scale. Don't redefine a scale token in `tokens`; use a new name.
  - **Tokens, never raw values.** This is the one list; `CLAUDE.md` and `.github/copilot-instructions.md` link here.
    Desktop values (on phones `home.css` tightens the scale):
    - Spacing (`padding`, `margin`, `gap`): `--space-0`, `-1` (4px), `-2` (8px), `-3` (12px), `-4` (16px), `-5`
      (20px), `-6` (24px), `-8` (32px), `-10` (40px), `-12` (48px), `-16` (64px), `-20` (80px), `-24` (96px),
      `-32` (128px). Write `padding: var(--space-3) var(--space-4)`, not `12px 16px`.
    - Font size: `--font-size-xs` (0.75rem), `-sm`, `-base` (1rem), `-lg`, `-xl`, `-2xl` … `-7xl` (4.5rem), and the
      two fluid ones, `--font-size-title` and `--font-size-display` (`clamp()` inside the token).
    - Line height: `--line-height-tight` (1.2), `-snug` (1.375), `-normal` (1.5), `-relaxed` (1.625), `-loose`
      (1.75), `-display` (1.04).
    - Weight: `--font-weight-light`, `-normal`, `-medium`, `-semibold`, `-bold`.
    - Letter spacing: `--letter-spacing-tight` (-0.02em), `-normal` (0), `-wide` (0.06em), `-wider` (0.1em),
      `-display` (-0.035em).
    - Colour: `--surface`, `--surface-raised`, `--surface-sunken`, `--text`, `--muted`, `--border`,
      `--border-strong`, `--accent`, `--accent-strong`, `--accent-contrast`, `--danger`, `--scrim`, each defined
      once with `light-dark()`. A hex, `rgb()` or named colour is allowed only in that token block in `core.css`,
      behind a `stylelint-disable` comment.
    - Fixed control sizes use `rem`, because the larger spacing tokens shrink below 48rem (768px). Display text may
      use `clamp()` where no fluid token fits.
  - **What `pnpm lint:css` fails** (Stylelint, part of `validate`): raw px/rem/em lengths in padding, margin, gap,
    font-size and letter-spacing; raw line-height or font-weight numbers; any colour outside the token block. A raw
    length is allowed only _inside_ `clamp()`, `max()`, `min()` or `env()`, not beside them
    (`max(var(--space-4), env(...)) 12px` still fails). A value with no matching token needs
    `/* stylelint-disable-next-line declaration-property-value-disallowed-list -- reason */`; a disable that no
    longer suppresses anything also fails.
  - **Breakpoints** are in rem, and a pair never overlaps: `(width < 48rem)` against `(min-width: 48rem)`, the same
    for 40rem and 64rem (`main.js` matches `(min-width: 48rem)` for the menu). A `max-width` of the same value would
    match both at exactly 768px (#402).
  - `<html data-theme>` is the theme (set before first paint); there is no `body.dark-theme` class.
  - **CSS before script** (Phase 15.11): where a CSS feature is Baseline and the effect is cosmetic, it replaces the script and
    there is no fallback, as `.reading-progress` always did. The home bar's hairline is a scroll timeline (`nav-rule` in
    `core.css`, `@supports (animation-timeline: scroll())`; the generated pages render the bar with `.scrolled` already on, so
    they keep their line from the top). The dev terminal fades in from `@starting-style`. `settled()` in `tests/e2e/fixtures.js`
    ignores scroll-driven animations, which never finish. Not worth doing, measured: a toast's slide-in (its element is always
    rendered, so `@starting-style` does not fire), the scroll spy (`aria-current` is an attribute, CSS cannot set it), the theme
    switch's view-transition origin and the uptime strip's readout (both need the pointer or a rect).
- Project screenshots are captured by hand: `pnpm capture:screenshots [name]` opens each project's
  `screenshot.url` (in `projects-data.json`) and writes `images/projects/`. Look at the result before
  committing; a demo behind a login (homehub) or showing an empty state needs another URL or none.
- Icons come from an SVG sprite: edit `scripts/build-icons.mjs`, run `pnpm build:icons`, use `icon('name')`.
- The logo (favicon, PWA and touch icons, the MCP server's icon) is drawn once in `scripts/brand-mark.mjs`: edit it there, run `pnpm build:brand`, commit the SVGs and PNGs it writes. The dark tile is the site; the green `icons/agent.*` tile is for machine-facing endpoints.
- `CNAME`, `feed.xml`, `manifest.json` are deploy-sensitive; touch with care.
- **For crawlers and AI agents:** `robots.txt` allows everything and carries the Content Signals
  (`search`, `ai-input`, `ai-train`, all yes); keep one group per user agent. `llms.txt` is generated
  (`scripts/templates/llms.mjs`). Cloudflare serves every page as Markdown to `Accept: text/markdown`,
  converted in source order, so `work/index.html` keeps its `<dialog>`s after the footer.
  `tests/unit/agent-content.test.js` guards all three.
- **Cloudflare zone settings** (SSL mode, minimum TLS, AI crawler policies) are written down in
  `GROUPS` in `scripts/cloudflare-zone.mjs`; change them there, not in the dashboard. The token is
  `token=<value>` in a gitignored `.cloudflare.env`. SSL mode is `full`: it was never `strict` because GitHub
  Pages had no certificate for `andernet.dev`. The Worker no longer needs that, but the mode applies to every
  hostname on the zone, so check the other subdomains before changing it.
  The `config` group (`scripts/zone-config.mjs`) is a configuration rule that turns Scrape Shield's Email Address
  Obfuscation off for `andernet.dev` only: it hid nothing (the address is in the JSON-LD) and its `email-decode` script
  was the only live source of Trusted Types reports (#396). The token needs **Zone > Config Rules > Edit** for it.
  The `ech` group turns on Encrypted Client Hello (zone-wide; browsers that can't use it fall back). The
  `compression` group (`scripts/zone-compression.mjs`, #541) is a compression rule for `andernet.dev`, text media types
  only: gzip, then Brotli, then zstd. The edge compresses each response for the browser that asked; measured on 2026-12-08,
  its gzip was the smallest and its zstd the largest for every file (zstd first made pages up to 11% bigger), so gzip
  leads. The rule also compresses `/openapi.json`, which went out uncompressed (17 KB → about 3 KB). The token needs the Compression Rules permission for it; until then a dry run says "could not read it"
  for that group, checks the others, and exits 1.
  The `waf` and `ratelimit` groups (`scripts/zone-waf.mjs`, #539) stop abuse at the edge, before the Worker runs (its own
  limiters stay as the inner layer). `waf` has two custom rules: block any method `/api/*` never takes (it answers GET, HEAD,
  POST and OPTIONS) and any method `/mcp` never takes (those plus DELETE, which ends an MCP session). `ratelimit` has one
  rule: more than 120 POSTs a minute to `/api/*` or `/mcp` from one address at one location blocks it for 60 s; verified
  bots aren't counted. The busiest minute measured over 30 days was 54 POSTs from every client together (the weekly MCP
  eval). Pro has no Log action (Enterprise only), so the rules block from the start; after an apply, read Security >
  Events for a week and write the result on #539. Not covered: the old paths without `/api` (`/views`, `/csp-report`,
  …) that cached pages still call, and `*.workers.dev`, which is outside the zone (#484). The token needs **Zone > WAF >
  Edit** for both groups. Left as they are, on purpose (#541):
  - **Polish (`lossy`) and WebP (`on`)** are zone-wide and do nothing for this site: a PNG asked for with
    `Accept: image/webp` comes back byte for byte as built, with no `cf-polished` header (Workers Static Assets responses
    aren't polished). The images are sized and converted to AVIF/WebP at build time. They stay on for the other apps.
  - **`email_obfuscation`** is on zone-wide; the `config` rule turns it off here.
  - **`always_online`** is off: the Worker is the origin, so there's no origin to be offline.
  - **Cloudflare Fonts** is off: the fonts are self-hosted.
  - **Crawler Hints** (Caching > Configuration, `crawlhints_enabled`) is off and has no API this token can write. It
    tells IndexNow engines (Bing, Yandex) when cached content changes; whether it notices Static Assets deploys can't be
    seen from here. Turning it on is free and harmless; sending the changed URLs to IndexNow from `deploy-site.yml` is
    the version that can be checked.
    **The CSP and the `Link` header ship in `_headers`** (`pnpm build:site`, from `scripts/zone-headers.mjs`), with
    the pages they cover. The CSP is **report-only** and allows inline scripts and `<style>` elements by hash,
    computed from the pages at build time, so a changed inline block is covered by the same deploy: no zone apply.
    The zone's `headers` group now sets only the security headers (`zoneHeaderRules`), for the Worker's own
    responses (`/api/*`, `/mcp`) that `_headers` does not reach; it must never set a CSP again, or its hashes
    (as old as the last apply) override the build's. Everything is scoped to `http.host eq "andernet.dev"` (the
    zone carries ~20 other apps). The script owns only rules whose ref starts with `andernet-`; a PUT replaces a
    whole phase, so it sends the others back unchanged.
    **Trusted Types** (Phase 15.10, report-only like the rest): `require-trusted-types-for 'script'` and `trusted-types andernet`. Every first-party `innerHTML =` and script `src =` goes through `modules/utils/html.js`
    (`trustedHtml`, `trustedScriptUrl`; its `createHTML` passes markup through, so the call sites must build it from
    `escapeHtml`'d data, and its `createScriptURL` only allows this site and Cloudflare's analytics script). A new bare `innerHTML =` fails
    `tests/e2e/csp-report.spec.js`, which browses every page in both themes plus the palette and
    easter egg under the real policy and expects zero reports. The Worker records a Trusted Types report as the directive and
    `sink:<name>` (`sinkName`, a fixed list; never the value). Changing the directives ships with the
    next deploy (the Worker that counts the new directives is in the same version).
    The CSP is report-only and has `report-uri /api/csp-report`: browsers post what it would have blocked to
    `worker/csp-report.js`, which keeps only a directive, a blocked host or keyword and a page path (no query,
    address or user agent; reports about other sites are ignored; always a 204). `/status/` shows the count for the
    last 7 days; a steady zero over a couple of weeks is the evidence for enforcing the policy (a separate decision).
    `CSP_REPORTING_SINCE` (`wrangler.toml` `[vars]`) is the day reporting started (2026-11-13). If the CSP or its
    `report-uri` is ever taken out, empty it: `/status/` then shows a dash and "reporting is not switched on yet"
    instead of a zero, because a zero from before anything could report looks like assurance. Check first: `curl -sI https://andernet.dev/ | grep -i report-only` must show `report-uri /api/csp-report`.
    `tests/e2e/csp-report.spec.js` puts the real policy on the local pages, so a page that breaks it fails there.
    `security-txt` publishes `/.well-known/security.txt` through Cloudflare.
    The `cache` group is retired (empty, so an apply removes the old rule): on Workers Static Assets the Worker
    answers in front of the cache and each deploy is a new version, so there is nothing to cache or purge.
    `cacheRules()` (`scripts/zone-cache.mjs`) and `headerRules()` stay only for the `pages.yml` rollback, which
    needs them re-applied from the commit before the cut-over.
    Zone tracing (Cloudflare Traces, Observability > Traces for the domain; `GET /zones/:id/observability/tracing/settings`
    reads it) is **off, on purpose** (#541): the Worker already traces every request it runs (`[observability.traces]`),
    and zone traces add only Cloudflare's own rule phases, which `pnpm zone` keeps as written. Turn it on (about 10%, and
    a rule at 100% for `/api/*` and `/mcp`) only to debug a zone rule, then off again.
- **Web Analytics** (the Real User Monitoring behind `/status/` vitals): the zone's automatic setup injects
  Cloudflare's beacon into every HTML page at the edge (for browsers only, so `curl` without a browser user agent
  doesn't show it). It reports to `/cdn-cgi/rum` on this host, covered by `connect-src 'self'`. The pages carry no
  beacon of their own: the injected script is a module, finds its configuration by looking for the first
  `[data-cf-beacon]` on the page, and an extra tag there made it report with that tag's token. Until 2026-12-07 (#537) the pages
  had a tag with a dead token (`883fb1c6…`, refused with a 404 and no CORS header), so every page except the home
  page, where the tag came 500 ms late, sent nothing (0 of 456 vitals events in 30 days had another path).
  `tests/unit/shared-head.test.js` fails if a generated page gets a `data-cf-beacon` again. If the
  automatic setup is ever turned off in the dashboard (Analytics > Web Analytics), the site's RUM stops.
- **Prerender on hover**: every generated page and `index.html` carry the same inline `<script type="speculationrules">`
  (`SPECULATION_RULES` in `scripts/templates/chrome.mjs`, a unit test keeps `work/index.html` identical): hovering a project or post link
  prerenders it in Chromium (Cloudflare's Speed Brain adds its own conservative prefetch). The rules are hashed into the CSP
  like any inline script; the build puts the new hash in `_headers`, so no zone apply is needed. A prerendered page runs its scripts
  early: anything that counts a visit or times a request waits for `whenActivated()` (`modules/utils/activation.js`; the view
  counter and the edge receipt do; presence already waits for the tab to be visible). `tests/e2e/prerender.spec.js` cannot see a
  prerender succeed (Chromium turns prerendering off while DevTools is attached, which Playwright always is); it checks the browser
  accepts the rules under the real policy and that hovering a link tries one.
- **Page search in the palette** (#408; `modules/palette-search.js`, `modules/utils/search.js`): from 3 characters on, the
  palette lists posts and projects whose words match, below the command matches, ranked by a small BM25 (title ×3,
  summary ×2, every other word once; the last word also matches as a prefix). The words come from `search-index.json`,
  written by `pnpm generate:site` (`scripts/search-index.mjs`) and fetched on the palette's first open. Budget: 15 KB
  gzipped (`tests/unit/search.test.js`, about 8 KB today). `pnpm eval:search` scored 12 of 13 on 2026-12-06, the same as
  the on-device ask.
- **Ask the portfolio, on device** (lab experiment `ask`, Phase 15.14; `modules/ask.js`, wired into `modules/command-palette.js`):
  in the palette, a question of 4 or more characters adds an "Ask" option when the switch is on and Chrome's Prompt API
  (`LanguageModel`, stable for web pages in Chrome 148) does not say it is unavailable. **The model selects, the site speaks:** it is
  given the site's own list (id, title, summary, tags for every project and post, about 1,100 tokens) as the system message, the
  question only as the user message, and a JSON schema whose ids are an `enum` of the real ones, so it can only answer with
  pages that exist; `parsePicks` and the palette's own item lookup check that again. What is shown is the palette's own items
  for the picked pages and a note that a model chose them and can be wrong; the model writes no sentence about anyone. Unavailable,
  too long, failing and "nothing fits" each have their own note and fall back to the plain search. `pnpm eval:ask` is the measure
  (right page first / among the picks / declines an unanswerable question / ids that are not on the site, which is the reason to
  drop it). **Measured 2026-11-18** (Chrome 157, 15 questions, one run each): right page first 12 of 13, among the picks 12 of 13, declines
  2 of 2, ids not on the site 0, first answer about 9 s and later ones under 2 s. The first prompt never declined (a page for every question,
  even "capital of Australia"); the answer now starts with `fits` and the model is shown one question that does not fit, which fixed that
  and cost one right answer. A weather question was a bad negative (the site has a weather app), so the negatives are off-topic. Prefer `--serve`: it runs in your own Chrome, with your profile and a real click for the download's user gesture. The
  launching mode needs plain Chrome attached over the debugging port (Playwright's own launch flags switch the model off:
  `availability()` is `unavailable` under them, `downloadable` in plain Chrome) and a fresh profile there sat at `downloading`
  with nothing fetched for ten minutes, so do not rely on it.
- **Back/forward cache** (Phase 15.12): the live pages are restored from it in Chromium, with the real presence socket open (and, at the time,
  the guestbook's Turnstile iframe loaded), because `initPresence` closes its socket on `visibilitychange` to hidden (before the page is frozen)
  and opens a new one on visible; the shared hero and the edge widget ride that, so a restore needs no extra code.
  `pnpm check:bfcache` measures it (full Chromium, not the headless shell, which opts out; Playwright's `goBack()` and
  `waitForURL` wait for a `load` a restore never fires, so the script polls the URL). Chrome no longer refuses `unload` handlers
  or `no-store`, but Firefox and Safari refuse `unload`, so `tests/unit/bfcache-guards.test.js` forbids one and checks the presence close.
  Not tested: Safari and Firefox themselves.
- **Shared hero (lab experiment `hero-shared`)**: everyone with it on bends the same flow field. `modules/hero-share.js` rides
  the presence socket the page already holds (`onPresenceMessage`, `onPresenceOpen` and `sendPresence` in `modules/edge.js`,
  so "N here now" still counts a page once): it sends `share` to opt in, then `g <x> <y>` (a pointer position over the hero,
  0 to 255 each) at most every 150 ms, only while at least two pages have opted in, only over the hero, only in a visible
  tab. `worker/presence.js` relays a gust to the other opted-in pages and stores nothing (the opt-in is the socket's
  attachment, which survives hibernation; the last-gust time is in memory only). Limits, because each incoming message wakes
  the billed object: 25 pages take part (`MAX_SHARING`, the next gets `{share:false}`), a gust within 100 ms of the last is
  dropped, anything else a page sends is closed with 1008 as before. A remote gust calls the hero's `nudge()`, the same input
  as a local pointer at 0.7 strength, so the WASM and GPU sims are unchanged. Known and accepted: one address can fill the 25
  seats (the object keeps no address), which only denies the experiment to others, never the count. Also accepted (#483):
  one address can fill all 500 presence seats (`MAX_SOCKETS`) in about 25 minutes, since `PRESENCE_LIMITER` counts per
  minute. The effect is a wrong "N here now" and a 503 for presence only; the page works without it, and a per-address
  cap would mean keeping a hashed address per socket, against "stores nothing about who joined".
- **WASM hero core** (`assembly/hero-sim.ts`): under 2,000 particles (the default density gives about a thousand)
  each particle samples the domain-warped noise itself. From 2,000 up the flow is sampled on a (cos, sin) grid of
  64 cells across the short side, a sixteenth of its rows refreshed per step, and particles read it bilinearly: 3x
  faster at 3,000 particles and 6 to 9x at 50,000 to 150,000, about 1.3° mean direction error. Particle and grid
  loops use raw `load`/`store` on `dataStart`: an indexed typed-array access compiles to a call that Binaryen
  inlines only while the function stays small, and losing it halved the speed-up.
- **Hero on touch screens** (`modules/wasm/hero-sim.js`): a press on the hero (not on a link or button) splashes the
  field outward (`setBurst`, also a mouse click), and a drag pulls it along under the finger through `touchmove`,
  which iOS keeps sending while it scrolls, unlike pointer events. Touch screens also get 1,600 particles at
  least, 1.5 CSS px lines, longer trails, canvas opacity 0.85 and a respawn of 1 particle in 250 a frame
  (`setRespawn`); without it the particles drain into the field's sinks and a phone shows a few faint strands.
  Desktop keeps respawn 0, the field it always drew.
- **Hero look** (`modules/wasm/hero-sim.js`): density 0.00225 a device pixel (about 11,600 particles on a 1440-wide
  desktop hero, cap 30,000; touch screens at least 3,200), with stroke alpha scaled by `sqrt(reference / count)`
  (reference 4,000, or 1,600 on touch) so more particles read finer, not brighter. Segments that move more than
  1.5x or 3x a flow step (a splash, a drag, a gust) are drawn lighter on dark and deeper on light (`speedColour`).
  Scrolling throws a gust (`setWind`, `GUST_PER_PIXEL`, capped at `MAX_GUST_STEPS`): the particles lag the page,
  each by its own share. Main-thread cost measured at 0.4 ms a frame on desktop, 0.2–0.3 ms on a phone.
- **Hero thread** (`modules/wasm/hero-sim.js` host, `hero-field.js` engine, `hero-worker.js`): where a module worker
  reports `requestAnimationFrame`, a 2D `OffscreenCanvas` and WebAssembly, the host transfers the canvas and the
  field (step, watchdog, drawing) runs in the worker; the page only forwards input, size, theme and visibility by
  `postMessage`. The canvas is transferred only after that answer, so any other browser keeps a 2D canvas and runs
  the same engine on the page. `stats().thread` says which (`worker` | `main`); stats from the worker are a copy
  refreshed about once a second. A transferred canvas can't be asked for a context (the GPU fallback e2e treats
  `thread: 'worker'` as proof no WebGPU context was taken) and doesn't report its bitmap size (use `stats().width`).
  Measured in headless Chromium: page main-thread task time 655 → 32 ms a second on desktop, 269 → 34 on a phone.
- **GPU hero (experiment)**: `/?hero=gpu` runs the hero's flow field on the GPU (`modules/hero-gpu.js`, WebGPU: the
  `assembly/hero-sim.ts` step ported to a WGSL compute shader, a trail texture that fades, one line-list draw). It is off unless
  asked for (the default page never loads it; `tests/e2e/hero-gpu.spec.js` checks), and `&particles=60000` sets the count (800 to
  1,000,000; the default density gives about a thousand). It resolves null **before touching the canvas** when there is no adapter
  or a shader fails, so `main.js` falls back to the WASM field on the same canvas: a canvas keeps its first context type, so
  once the WebGPU context is taken there is no way back to 2D (the context is created last). Stroke opacity falls with
  `sqrt(2500 / count)` because additive strokes at tens of thousands of particles saturate to white through the headline.
  `appState.managers.heroCanvas.stats()` reads `{ kind, particles, fps, frameMs }` in the console. Its e2e runs Chromium with the
  WebGPU flags (real Metal adapter on a Mac) and skips where there is no adapter, as in CI. Numbers and the decision not to make
  it the default are in the decision log of the roadmap archive (`docs/ROADMAP-archive.md`, 14.6).
- **WebMCP** (`modules/webmcp.js`): in a browser that has `document.modelContext`, `main.js` loads the module on idle
  and registers five tools (search, list and open projects, set the theme, draft a contact message). Other browsers are
  never sent it (`tests/e2e/webmcp.spec.js` asserts that). The contact tool fills the form and **never submits**, and
  never touches the honeypot field; its limits are tested against the form's own attributes in `work/index.html`.
  The business pages offer their own three (`modules/webmcp-services.js`: `list_services`, `find_openings`,
  `open_booking`), loaded the same way by `modules/services-page.js`; `open_booking` only goes to Square's page for the
  service, where the visitor books. Both share `modules/utils/webmcp-register.js`.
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
- **Related posts and projects** (#417; `scripts/related.mjs`, `scripts/templates/related.mjs`, `styles/related.css`): the daily
  data workflow embeds every post (title, summary, tags) and project page (name, descriptions, stack) with Workers AI
  `@cf/baai/bge-base-en-v1.5` in one call and writes the 3 nearest pages of each to `data/related.json`. It calls the model
  only when `inputsSha` (the model plus every text) changes, and with no `WORKERS_AI_TOKEN` it keeps the committed file.
  `generate:site` lists them above the pager; with no file there is no list. Run by hand:
  `CLOUDFLARE_ACCOUNT_ID=… WORKERS_AI_TOKEN=… node scripts/related.mjs`, then `pnpm generate:site`.
- **AI Gateway for the build-time models** (#538; `scripts/workers-ai.mjs`): `related.mjs` and
  `render-post-audio.mjs` call Workers AI through it. With the repository variable `AI_GATEWAY` set to a gateway id
  the calls go to `gateway.ai.cloudflare.com/v1/<account>/<id>/workers-ai/<model>` (the same request and answer as
  the REST API, the same `WORKERS_AI_TOKEN`), each tagged with `cf-aig-metadata` (`script`, and `slug`/`part` for a
  reading), so the gateway's logs and analytics show cost, time and errors per run and per post. Without the variable
  they call the REST API directly, as before. For an authenticated gateway, add the secret `AI_GATEWAY_TOKEN`
  (sent as `cf-aig-authorization`). Gateway settings (dashboard, AI > AI Gateway): logs on; rate limit about 100
  requests a minute (a reading is about one request per 1,800 characters, so a long post is around 10); caching
  optional (the scripts already skip unchanged inputs, and the embeddings go out as one batch, so a repeat is rare).
  The zone token in `.cloudflare.env` can't read AI Gateway. To check the route without waiting for a post to change, run
  the **AI Gateway check** workflow (`ai-gateway-check.yml`, on demand): one tiny embedding by the same route, logged in
  the gateway with `script=check`.
- **Status history** (#418; `worker/status-history.js`, D1 `andernet-status`, binding `STATUS_DB`, migrations in
  `migrations/status/`): each five-minute cron run rolls up at most one UTC day from Analytics Engine into `daily`
  (probes, ok, API p75/p95, CSP reports, client errors) and `daily_route`: yesterday from 00:15 UTC, otherwise the newest
  day in the last 89 with no row. That one rule did the first backfill, adds each day and fills a missed one. A day with
  no data is stored with `probes = 0` and never shown. `/api/stats` → `history` (up to 365 days) feeds the "Past year"
  calendar on `/status/` (`styles/status-year.css`); the MCP tools get only a summary (`statsForAgents`), since a year
  of days is about 20 KB. Apply a new migration with `wrangler d1 migrations apply andernet-status --remote` first.
- **Previews** (#421; `.github/workflows/preview.yml`, the `previews` block in `wrangler.toml`, `worker/preview.js`): every
  same-repo pull request gets a Worker Preview named `pr-<n>` (`wrangler preview`, not a deploy), using the deploy token from the
  `preview` environment, and closing the pull request deletes it. `tests/visual/preview.spec.js` (`playwright.preview.config.js`)
  compares five pages with andernet.dev in both themes at 375, 768 and 1280 px, blocking POSTs, presence and the analytics beacon
  on both sides; `tests/visual/smoke.spec.js` checks on the preview what e2e cannot see (every sitemap page published, pages
  loading cleanly, the 404, the slash redirect, the Worker's read routes) and fails the job when one fails; one sticky comment
  (`scripts/preview-comment.mjs`) links the preview and lists what changed. **A Preview inherits no binding**: each is declared
  again in `previews`. Its Durable Objects are its own (made for it), and it has its own analytics dataset and rate limits, but it
  reads the site's D1 databases and view KV, so `previewEnv()` (switched on by `IS_PREVIEW`) still gives it inert writers. A new
  binding goes in both places, and one that writes must be made inert there too (`tests/worker/preview.test.js`); one written
  only by a cron, like `STATUS_DB`, needs nothing, since crons never run on a Preview. Preview URLs are the dashboard's Domains >
  Worker URL > Preview (`preview_urls = true`); it stays set when #484 turns `workers_dev` off.
- **Webmentions** (#457; `worker/webmention.js`, D1 `andernet-webmentions`): `POST /api/webmention` queues a mention, its own cron
  (`WEBMENTION_CRON`, separate from the probe's) checks a few at a time, `GET /api/webmentions` lists the verified and approved ones, and `awaiting`, how many wait. A source is a stranger's
  page, so everything is bounded (#475–#477): the parser (`worker/webmention-parse.js`) is one linear pass with no regular expression over the
  whole page (a unit test times it at the size limit; keep it that way), a source must be a named site on the default port and every redirect is
  held to the same rule, only HTML is read, a check is counted before it starts and given up after `MAX_ATTEMPTS`, the queue is capped overall
  and per site. **Approval** (#476): a site's first verified mention is not listed until `pnpm webmention:approve <source URL>`
  (`--list` shows what waits; the weekly digest gives the count); after that the site's later mentions are approved as they are verified.
  **Take one down:** `pnpm webmention:remove <source URL>` (it stays down when sent again). **Stop a site:** add its host to
  `worker/webmention-blocklist.json` and deploy (its mentions leave the list at once and are taken down at the next run). **Switch it all off:**
  `WEBMENTIONS_RECEIVE` in `wrangler.toml`. **A new migration** in `migrations/` is applied by hand before the Worker that needs it is deployed:
  `pnpm exec wrangler d1 migrations apply andernet-webmentions --remote` (the deploy does not run it; make migrations additive so the live Worker
  keeps working until the new one is up).
- **Observability and alerts** (Phase 12). The Worker writes one Analytics Engine point per API request and MCP tool
  call to `portfolio_metrics` (layout in `worker/telemetry.js`: a fixed route, status, time and a browser/agent
  guess; no address, no user agent, and presence and CSP-report requests are not recorded), probes the home page every
  five minutes (`worker/probe.js`, the cron in `wrangler.toml`), and has traces and Issues on. `/api/stats`
  (`worker/stats.js`, cached five minutes, fixed queries, any section `null` when it cannot be read) feeds `/status/` and
  the MCP tool `get_site_stats`. Nothing published counts visitors over time or says where they are, with one
  exception below.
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
    never a view. `scripts/check-browser.mjs` (Site Check, daily) opens one issue on a regression or a stopped check; its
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
- **Planning lives in GitHub issues** (since 2026-12-04): labels `priority: *`, `size: *` and `moonshot`. Record a decision on the
  issue or PR that makes it. There is no `ROADMAP.md` any more; `docs/ROADMAP-archive.md` is the frozen history (Phases 1–15 and the
  decision log to 2026-11-18): read it, don't add to it.
- Conventional commits: `type(scope): description`.
- Don't commit or deploy unless explicitly asked.

## Startup and budgets

- `main.js` runs a short critical path (service worker and global handlers, theme, menu, navigation, the UI
  shell), fires `app:ready`, then starts every other feature on its own: near-viewport features with
  `whenNear`, the rest with `whenIdle`. **Do not `await` one optional feature before starting another**, and
  do not import a feature statically from `main.js`. A feature must also work, or degrade, before its module has
  loaded (the contact form is a plain POST; palette and help keys go through `installGlobalShortcuts`, which also owns
  `g` then h/a/p/c because that needs no module). Use `whenNear` (a real timer, not `requestIdleCallback`'s
  `timeout`, which is a deadline) for features that serve a section the visitor may never reach.
- `tests/e2e/budgets.spec.js` holds the budgets: by `app:ready`, at most 10 script files and 60 KB; settled, at
  most 28 files, 130 KB and 0.01 CLS. Measure before changing them (the history is in `docs/ROADMAP-archive.md`, Phase 10.6).
