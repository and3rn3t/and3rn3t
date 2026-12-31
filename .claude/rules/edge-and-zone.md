---
paths:
  - 'robots.txt'
  - 'llms.txt'
  - 'scripts/cloudflare-zone.mjs'
  - 'scripts/templates/llms.mjs'
  - 'scripts/templates/**'
  - 'modules/**'
  - 'index.html'
  - 'tests/e2e/**'
  - 'scripts/templates/shared.mjs'
  - 'worker/cloudflare.config.ts'
  - 'worker/**'
  - 'tests/unit/agent-content.test.js'
  - 'tests/unit/shared-head.test.js'
---

# Crawlers and AI agents, Cloudflare zone settings (CSP, Trusted Types), Web Analytics

<!-- Moved out of AGENTS.md (Conventions) so it loads only when Claude touches these files. Other agents: AGENTS.md links here. -->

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
    `CSP_REPORTING_SINCE` (`worker/cloudflare.config.ts`) is the day reporting started (2026-11-13). If the CSP or its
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
