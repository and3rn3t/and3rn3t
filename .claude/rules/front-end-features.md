---
paths:
  - 'main.js'
  - 'modules/**'
  - 'scripts/templates/**'
  - 'sw.js'
  - 'tests/**'
---

# Prerender, palette search, on-device ask, back/forward cache, WebMCP

<!-- Moved out of AGENTS.md (Conventions) so it loads only when Claude touches these files. Other agents: AGENTS.md links here. -->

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
- **WebMCP** (`modules/webmcp.js`): in a browser that has `document.modelContext`, `main.js` loads the module on idle
  and registers five tools (search, list and open projects, set the theme, draft a contact message). Other browsers are
  never sent it (`tests/e2e/webmcp.spec.js` asserts that). The contact tool fills the form and **never submits**, and
  never touches the honeypot field; its limits are tested against the form's own attributes in `work/index.html`.
  The business pages offer their own three (`modules/webmcp-services.js`: `list_services`, `find_openings`,
  `open_booking`), loaded the same way by `modules/services-page.js`; `open_booking` only goes to Square's page for the
  service, where the visitor books. Both share `modules/utils/webmcp-register.js`.
