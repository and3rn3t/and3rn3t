/**
 * Previews (#421): every pull request is a Worker Preview, `pr-<n>-and3rn3t-portfolio.<account>.
 * workers.dev` (preview.yml). A Preview has its own Durable Objects, analytics dataset and rate
 * limits (`preview` in cloudflare.config.ts), but reads the site's D1 databases and view KV so
 * its pages show real data. So a Preview's env still gets inert writers here, as a second guard:
 * a preview visit changes no production data, whatever a handler added later does. Doing it here,
 * once, covers every handler.
 *
 * A Preview is known by IS_PREVIEW (set in cloudflare.config.ts), and, for a Version URL from
 * `cf workers versions create`, which shares every production binding, by its hostname. Crons run
 * only on production, so the cron-only bindings are left alone.
 */

const WORKER = 'and3rn3t-portfolio';

/**
 * A version or preview-alias URL: something in front of the Worker's name on workers.dev. The
 * Worker's own workers.dev address (no prefix) and andernet.dev are production.
 * @param {string} hostname
 */
export function isPreviewHost(hostname) {
    const labels = hostname.toLowerCase().split('.');
    return (
        labels.length === 4 &&
        labels.at(-2) === 'workers' &&
        labels.at(-1) === 'dev' &&
        labels[0].endsWith(`-${WORKER}`) &&
        labels[0].length > WORKER.length + 1
    );
}

/**
 * Whether this request is to a Preview or a Version URL rather than the site.
 * @param {string} hostname
 * @param {{ IS_PREVIEW?: string }} env
 */
export function isPreview(hostname, env) {
    return env?.IS_PREVIEW === 'true' || isPreviewHost(hostname);
}

const NO_METRICS = { writeDataPoint() {} };

/** The view counter, reading only: an increment returns the current count. */
const readOnlyCounter = counter =>
    counter && {
        idFromName: name => counter.idFromName(name),
        get: id => {
            const stub = counter.get(id);
            return { read: page => stub.read(page), increment: page => stub.read(page) };
        },
    };

/** KV, reading only. */
const readOnlyKv = kv =>
    kv && {
        get: (...args) => kv.get(...args),
        list: (...args) => kv.list(...args),
        getWithMetadata: (...args) => kv.getWithMetadata(...args),
        put: async () => {},
        delete: async () => {},
    };

/** "N here now" is the production room: a preview does not join it. */
const NO_PRESENCE = {
    idFromName: () => null,
    get: () => ({
        fetch: async () => new Response('Not on preview versions', { status: 404 }),
    }),
};

/**
 * The env for a request to a preview host.
 * @param {object} env
 */
export function previewEnv(env) {
    return {
        ...env,
        METRICS: NO_METRICS,
        COUNTER: readOnlyCounter(env.COUNTER),
        VIEWS_KV: readOnlyKv(env.VIEWS_KV),
        PRESENCE: env.PRESENCE ? NO_PRESENCE : undefined,
        WEBMENTIONS_RECEIVE: 'off',
        // A Version URL shares production's secrets: it never calls Square (square.js)
        SQUARE_APP_ID: undefined,
        SQUARE_APP_SECRET: undefined,
        SQUARE_REFRESH_TOKEN: undefined,
        IS_PREVIEW: true,
    };
}
