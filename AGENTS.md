# AGENTS.md — and3rn3t portfolio

Andernet LLC's business site and Matt's software portfolio, on one domain: the business home is `/` (generated, `scripts/templates/business-home.mjs`) and the portfolio is `/work/` (`work/index.html`, #565). Static-first (vanilla JS `main.js` + `modules/`), served as raw source (no bundler) by one Cloudflare Worker: the pages as Workers Static Assets, copied as-is into `dist-site/` by `pnpm build:site`, and the Worker's own code (`worker/index.js`) for the dynamic parts (API, MCP server, uptime probe, telemetry). GitHub Pages is kept as a dispatch-only rollback (`pages.yml`) until two weeks after the 2026-12-05 cut-over (#414).

## Stack

- Vanilla JS modules (not React); Vite is only the local dev server (`pnpm dev`); **pnpm** (`pnpm@11`, Node `^24.15.0 || >=26` (jsdom 30 / Vitest 5), `.nvmrc` pinned)
- Cloudflare Worker `and3rn3t-portfolio` (`worker/cloudflare.config.ts`, deployed with `cf`; `worker/` is its own package so `cf` builds the Worker apart from the site's Vite dev server). Diagrams of the routing, the MCP server, the crons and the
  deploy are in [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md).
  - **Routes** (`ROUTES` in `worker/index.js`): `/health`, `/edge`, `/stats`, `/activity`, `/presence` (a Durable Object),
    `/views`, `/csp-report`, `/client-error`, `/card-event` (the business card's scans and taps), `/webmention` and `/webmentions`, plus `/audio/*` (byte ranges, `worker/ranges.js`).
    The Worker answers them at `andernet.dev/api/*` (same-origin for the page) and at its `workers.dev` address, where the
    same paths have no `/api` prefix. Only paths in `runWorkerFirst` reach the Worker; everything else is a static asset.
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
    `agent-skills/`, `ai-catalog.json` and `/api/openapi.json`. Each needs its own entry in `runWorkerFirst`;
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
pnpm worker:dev        # build:site, then cf dev on port 8787
pnpm build:site        # dist-site/: the static assets, with _headers
pnpm build:worker      # build:site, then cf deploy --dry-run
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
- **Area rules** live in `.claude/rules/`. Claude Code loads each one only when it touches a matching file;
  any other agent should read the one for the area before editing there:
  - [`css.md`](.claude/rules/css.md): CSS design system: tokens, layers and what `pnpm lint:css` fails.
  - [`edge-and-zone.md`](.claude/rules/edge-and-zone.md): Crawlers and AI agents, Cloudflare zone settings (CSP, Trusted Types), Web Analytics.
  - [`front-end-features.md`](.claude/rules/front-end-features.md): Prerender, palette search, on-device ask, back/forward cache, WebMCP.
  - [`hero.md`](.claude/rules/hero.md): The hero: shared flow field, WASM core, touch, look, worker thread, GPU experiment.
  - [`business-pages.md`](.claude/rules/business-pages.md): Business pages, business home, quote form, AI app guide, client agreement.
  - [`content-pipeline.md`](.claude/rules/content-pipeline.md): Related posts and projects, AI Gateway for the build-time models.
  - [`worker.md`](.claude/rules/worker.md): Worker features: status history, previews, webmentions, observability and alerts.
- Project screenshots are captured by hand: `pnpm capture:screenshots [name]` opens each project's
  `screenshot.url` (in `projects-data.json`) and writes `images/projects/`. Look at the result before
  committing; a demo behind a login (homehub) or showing an empty state needs another URL or none.
- Icons come from an SVG sprite: edit `scripts/build-icons.mjs`, run `pnpm build:icons`, use `icon('name')`.
- The logo (favicon, PWA and touch icons, the MCP server's icon) is drawn once in `scripts/brand-mark.mjs`: edit it there, run `pnpm build:brand`, commit the SVGs and PNGs it writes. The dark tile is the site; the green `icons/agent.*` tile is for machine-facing endpoints.
- `CNAME`, `feed.xml`, `manifest.json` are deploy-sensitive; touch with care.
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
