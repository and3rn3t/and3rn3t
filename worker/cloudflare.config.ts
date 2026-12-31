import { bindings, defineConfig, exports, triggers } from 'cf/config';

/**
 * The Worker that serves andernet.dev, for `cf` (Cloudflare's command line tool). vite.config.js
 * beside this file says how the code is bundled.
 *
 * The Worker serves the whole site (#414): the pages and files as static assets (dist-site/, built
 * by `pnpm build:site` from scripts/site-files.mjs), and its own code for the paths in
 * RUN_WORKER_FIRST. Every other request is a file, answered without running the Worker.
 */

/**
 * The Worker's own paths. The API, under /api on the site. The MCP server, and the documents
 * agents use to find it and the API, each an exact path or a narrow prefix, so the rest of
 * /.well-known/ (security.txt, which Cloudflare manages) is left alone. Then the routes without
 * /api, which the workers.dev address answered before and older cached pages still call there.
 */
export const RUN_WORKER_FIRST = [
  '/api/*',
  '/mcp',
  '/.well-known/api-catalog',
  '/.well-known/ai-catalog.json',
  '/.well-known/mcp/*',
  '/.well-known/agent-skills/*',
  '/health',
  '/edge',
  '/stats',
  '/activity',
  '/presence',
  '/csp-report',
  '/client-error',
  '/views',
  '/openapi.json',
  // The post readings (#456): Static Assets answers a Range request with the whole file, and
  // Safari plays no audio without ranges, so the Worker serves them (worker/ranges.js)
  '/audio/*',
  // The address in the printed business card's QR code, in capitals (worker/card.js); /card/ itself is a
  // file and needs no Worker
  '/CARD',
  '/CARD/',
];

/**
 * Three crons. The uptime probe (worker/probe.js) runs every five minutes; the real-browser check
 * (worker/browser-check.js, BROWSER_CHECK_CRON) once a day at 06:30 UTC, before Site Check reads it;
 * the Webmention checks (worker/webmention.js, WEBMENTION_CRON) every five minutes two minutes after
 * the probe, in their own invocation so a slow source can never hold up the probe or the snapshots.
 */
export const CRONS = ['*/5 * * * *', '30 6 * * *', '2-57/5 * * * *'];

/**
 * The day (YYYY-MM-DD) `pnpm zone --only headers --apply` added report-uri to the
 * Content-Security-Policy (confirmed in the live header that day). Empty means reporting is not
 * switched on: /status/ then shows a dash instead of a zero, which is the safe way to be wrong,
 * since "0 reports" before anything could report looks like assurance. If the policy is ever taken
 * off the zone, empty this again and redeploy.
 */
export const CSP_REPORTING_SINCE = '2026-11-13';

/** Workers Rate Limiting: approximate, counted per Cloudflare location, over a minute. */
const perMinute = (namespace: string, limit: number) =>
  bindings.rateLimit({ namespace, simple: { limit, period: 60 } });

export default defineConfig(ctx => {
  // A Preview (#421): one per pull request, `cf previews deploy --preview-name pr-<n>` in
  // preview.yml. It is this same Worker with the differences marked `preview` below. It reads the
  // site's D1 databases and view KV so its pages show real data: the crons that write the status
  // history run on production only, Webmentions are not received, and worker/preview.js still makes
  // every remaining writer inert (IS_PREVIEW).
  const preview = ctx.isPreview;
  // `pnpm worker:dev`: only the secrets named here are read from .dev.vars, and each is optional
  const local = ctx.mode === 'development';

  return {
    worker: {
      name: 'and3rn3t-portfolio',
      compatibilityDate: '2026-10-01',
      entrypoint: 'index.js',
      // workersDev stays on: the github.io mirror, local dev and visitors with an older cached copy
      // call the workers.dev address. The _headers file marks that address noindex.
      workersDev: true,
      // The Previews' workers.dev URLs, shown in the dashboard as Domains > Worker URL > Preview.
      // Explicit, because it follows workersDev when unset, and #484 turns workersDev off.
      previewUrls: true,
      observability: {
        enabled: true,
        // Traces: spans for every fetch, KV and cache call. 100% is fine at this traffic.
        traces: { enabled: true },
        // Issues (open beta): groups exceptions and 5xx responses, no SDK.
        issues: { enabled: true },
      },
      assets: {
        // A missing page is the site's 404.html, with a 404 status
        notFoundHandling: '404-page',
        // /posts/x/ serves posts/x/index.html, /offline serves offline.html (and /offline.html redirects)
        htmlHandling: 'auto-trailing-slash',
        runWorkerFirst: RUN_WORKER_FIRST,
      },
      // The address and the crons are the site's alone: cf refuses a Preview that has any
      ...(!preview && {
        triggers: [
          triggers.fetch({ pattern: 'andernet.dev/*', zone: 'andernet.dev' }),
          ...CRONS.map(schedule => triggers.scheduled({ schedule })),
        ],
      }),
      env: {
        ASSETS: bindings.assets(),
        CSP_REPORTING_SINCE: bindings.text(CSP_REPORTING_SINCE),
        // Webmentions (#457): "on" accepts them at /api/webmention; anything else answers 404 there
        // (the post pages still advertise the endpoint, so switch the <link> off too if this stays off).
        WEBMENTIONS_RECEIVE: bindings.text(preview ? 'off' : 'on'),
        ...(preview && { IS_PREVIEW: bindings.text('true') }),
        // The deployed version, for /api/edge and the status page: { id, tag, timestamp }.
        CF_VERSION: bindings.versionMetadata(),
        // Reads portfolio_metrics and the zone's analytics datasets for /api/stats, with no API token.
        ANALYTICS_SQL: bindings.analyticsSql({}),
        // Cloudflare Browser Run, for the daily real-browser check (worker/browser-check.js).
        BROWSER: bindings.browser({}),
        // What the Worker reports about itself (worker/telemetry.js documents the layout). Queried
        // through the SQL API; data is kept three months. A Preview writes to a dataset of its own.
        METRICS: bindings.analyticsEngineDataset({
          name: preview ? 'portfolio_metrics_preview' : 'portfolio_metrics',
        }),
        // Webmentions received for the posts (#457, worker/webmention.js). The schema is in
        // migrations/; apply a new one with `pnpm db:migrate:webmentions` before deploying.
        WEBMENTIONS_DB: bindings.d1({
          name: 'andernet-webmentions',
          id: 'e342dd40-973f-490e-9b82-8d655db6bbff',
        }),
        // A year of status history (#418, worker/status-history.js): one row per day, rolled up by
        // the five-minute cron. The schema is in migrations/status/; apply a new one with
        // `pnpm db:migrate:status` before deploying.
        STATUS_DB: bindings.d1({
          name: 'andernet-status',
          id: 'b542a7ca-e6c1-4564-9544-2fb6dada1e3d',
        }),
        VIEWS_KV: bindings.kv({ id: 'a35cba6980164bfea60443492b852a8a' }),
        // The namespace ids are arbitrary numbers that only have to be unique on the account;
        // limits that share one share their counts. A Preview has its own, so its requests never
        // count against the site's.
        MCP_LIMITER: perMinute(preview ? '11311' : '11301', 60),
        PRESENCE_LIMITER: perMinute(preview ? '11313' : '11303', 20),
        WEBMENTION_LIMITER: perMinute(preview ? '11315' : '11305', 10),
        // The view count (#483): a page counts itself once a visit; more than this from one address
        // is not a visitor
        VIEWS_LIMITER: perMinute(preview ? '11316' : '11306', 10),
        CSP_LIMITER: perMinute(preview ? '11314' : '11304', 60),
        ...(local && {
          GH_TOKEN: bindings.secret(),
          SQUARE_APP_ID: bindings.secret(),
          SQUARE_APP_SECRET: bindings.secret(),
          SQUARE_REFRESH_TOKEN: bindings.secret(),
        }),
      },
      // The Durable Objects, both SQLite-backed. They have no binding in `env`: worker/index.js
      // reaches them through `ctx.exports`, which in a Preview is the Preview's own copy. A binding
      // would have to name the live Worker, and every Preview would then use the site's real counts.
      exports: {
        // "N here now" (worker/presence.js): holds the open pages' WebSockets, and stores nothing.
        Presence: exports.durableObject({ storage: 'sqlite' }),
        // The page-view counter (worker/counter.js): atomic where KV was read-modify-write.
        Counter: exports.durableObject({ storage: 'sqlite' }),
      },
      // Secrets are set on the Worker and a deploy keeps them: `pnpm --dir worker exec cf workers
      // secrets update <name> --worker and3rn3t-portfolio --type secret_text`, which asks for the value.
      //   GH_TOKEN: fine-grained PAT, public repositories, read-only, no extra permissions.
      //   SQUARE_APP_ID, SQUARE_APP_SECRET, SQUARE_REFRESH_TOKEN: Andernet's Square grant, read-only
      //     (worker/square.js). `node scripts/square-auth.mjs --put` authorizes and sets all three;
      //     `--reuse --put` sets them from the refresh token already in .dev.vars. Production only:
      //     a Preview never gets them, and worker/preview.js drops them on a Version URL.
    },
  };
});
