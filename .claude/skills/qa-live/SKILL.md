---
name: qa-live
description: Check the live andernet.dev after a deploy or merge: headers, Worker endpoints, MCP, agent readiness, and a browser pass with Playwright. Read-only. Use for "is it working live" or "verify the deploy".
---

Read-only checks against production. Do not POST to `/api/views`, and do not use the browser pane for visual checks: a hidden tab gives blank screenshots and frozen animation, so use Playwright.

1. **Endpoints** (final status code only: `curl -s -o /dev/null -w '%{http_code}' <url>`): `/`, `/api/health`, `/api/edge`, `/api/stats`, `/status/`, `/llms.txt`, `/robots.txt`, `/.well-known/security.txt`, `/.well-known/api-catalog`.
2. **MCP:** POST JSON-RPC `tools/list` to `/mcp` with `Accept: application/json, text/event-stream`. Expect exactly the tools named in the server card's `tools` list in `worker/discovery.js` (12 as of v1.5.0), each with a `title` and `annotations.readOnlyHint: true`. Call `get_profile` once. Then `prompts/list` (expect 3: `brief-for-role`, `compare-projects`, `recent-work`) and `resources/templates/list` (expect `portfolio://posts/{slug}` and `portfolio://projects/{name}`); `resources/read` one post.
3. **Headers on `/`:** `Link`, `Content-Security-Policy-Report-Only` (or the enforced header once Matt has switched it), the small enforced `Content-Security-Policy` beside it (`frame-ancestors 'none'; base-uri 'self'; object-src 'none'`, #478), `X-Frame-Options: DENY`, `Strict-Transport-Security`, `X-Content-Type-Options`. They come from `dist-site/_headers` (Workers Static Assets), so the same headers, apart from `Link`, must be on a 404 (`/nope`). Also: `/offline` is 200, and `https://and3rn3t-portfolio.andernet.workers.dev/` sends `X-Robots-Tag: noindex`.
4. **Agent readiness:** `pnpm check:agent-ready` (report only; the expected level is 4 of 5, with a few checks failing on purpose).
5. **Browser pass** in a script under the scratchpad directory, never in the repo: Playwright Chromium, block `cloudflareinsights.com` and abort any POST to `/api/`, visit five pages in light and dark (`colorScheme`): `/`, the newest post (first `/posts/<slug>/` in `sitemap.xml`), `/status/`, `/changelog/` and `/radar/`. There is no `/posts/` index; it is a 404 on purpose. Scroll each page so lazy sections load, and collect console errors and CSP violation events. Known noise: the Cloudflare Web Analytics beacon fails CORS on page leave, and the requests the script itself aborts show up as `net::ERR_FAILED`.
6. Report what passed and what did not, with the numbers. Do not fix anything unless asked.
