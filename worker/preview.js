/**
 * Preview versions (#421): every pull request's version gets a preview URL on workers.dev
 * (`pr-<n>-and3rn3t-portfolio.<account>.workers.dev`, or a version's own `<id>-and3rn3t-portfolio…`).
 * A version shares the production bindings: D1, the Durable Objects, KV and Analytics Engine are
 * per Worker, not per version. So a request to a preview host gets an env whose writing bindings
 * are inert, and a preview visit changes no production data. Doing it here, once, covers every
 * handler, including ones added later.
 *
 * Reads still work (the real view count, the webmentions, the stats snapshot), so a preview looks
 * like the site. Crons run only on the deployed version, so the cron-only bindings are left alone.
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
        IS_PREVIEW: true,
    };
}
