/**
 * The uptime probe: every five minutes (a cron trigger) the Worker asks its own static assets for
 * the home page, and records whether it answered and how long it took. The /status page draws its
 * uptime history from these points.
 *
 * It does not use `fetch('https://andernet.dev/')`: since the move to Workers Static Assets
 * (#414), a Worker's subrequest to its own route skips the Worker and reaches the origin behind
 * it, which was the frozen GitHub Pages copy (#463, the same bug as the MCP tools in #462). So it
 * proves the Worker can serve the home page, not the network path a visitor takes; the daily
 * browser check (#415) and the dashboard Health Check (#424) cover that. With no ASSETS binding,
 * or with SITE_ORIGIN set (tests, a preview), it falls back to the network, as `loadJson` does.
 *
 * Workers-compatible: no Node built-ins.
 */

import { SITE_ORIGIN } from './site-data.js';
import { recordProbe } from './telemetry.js';

const TIMEOUT_MS = 8000;

/**
 * @param {{ ASSETS?: { fetch: typeof fetch }, SITE_ORIGIN?: string, METRICS?: object }} env
 * @param {typeof fetch} [fetchImpl] - the network fallback, replaceable in tests
 * @returns {Promise<{ ok: boolean, status: number, ms: number }>}
 */
export async function runProbe(env, fetchImpl = fetch) {
    const started = Date.now();
    let status = 0;
    try {
        const request = new Request(`${env.SITE_ORIGIN ?? SITE_ORIGIN}/`, {
            headers: { 'User-Agent': 'andernet-status-probe/1.0' },
            signal: AbortSignal.timeout(TIMEOUT_MS),
        });
        const response =
            env.ASSETS && !env.SITE_ORIGIN
                ? await env.ASSETS.fetch(request)
                : await fetchImpl(request);
        status = response.status;
        await response.body?.cancel();
    } catch {
        // A timeout or a network error is a failed probe, recorded as status 0
    }
    const result = { ok: status >= 200 && status < 400, status, ms: Date.now() - started };
    recordProbe(env, result);
    return result;
}
