# Cloudflare Web Analytics

The site uses Cloudflare Web Analytics as its only analytics. It is cookie-free and collects page
views, referrers, browsers and countries. There are no custom events.

## How it is loaded

An inline script in the `<head>` of `index.html` appends the beacon 500 ms after it runs (a timer
started during page parse, not the `load` event):

```html
<script
  defer
  src="https://static.cloudflareinsights.com/beacon.min.js"
  data-cf-beacon='{"token": "…", "spa": true}'
></script>
```

- `spa: true` tells the beacon the page updates its URL without full reloads.
- The generated pages (projects, posts, 404, `/status/`) load the same script from the shared head in
  `scripts/templates/chrome.mjs`, with the token only.
- The site token is public by design: it is served in every page. It is allowlisted by exact value
  in `.gitleaks.toml` and `.gitguardian.yaml`, so any other token is still reported.
- The CSP (written by `scripts/zone-headers.mjs` into `_headers` at `pnpm build:site`) allows
  `static.cloudflareinsights.com` and `cloudflareinsights.com`; a new analytics host needs adding there
  too. `createScriptURL` in `modules/utils/html.js` (Trusted Types) allows the beacon's URL as well.

## Verify it works

1. Open [andernet.dev](https://andernet.dev) with DevTools → Network and look for
   `beacon.min.js` from `static.cloudflareinsights.com`. In the console, `window.__cfBeacon`
   should be an object.
2. Data is sent when the page is hidden or closed, so switch tabs once and then check the
   Cloudflare dashboard (Analytics & Logs → Web Analytics). New data can take several minutes to
   appear.

## Troubleshooting

- **No beacon request:** an ad or tracking blocker is the usual cause. Test in a clean profile.
- **No data in the dashboard:** the token is tied to the registered hostname. `localhost` and
  preview URLs report nothing.
- **Changing the token:** edit it in `index.html` and in `scripts/templates/chrome.mjs`
  (`CF_BEACON_TOKEN`), run `pnpm generate:site`, and update the two allowlists above.
