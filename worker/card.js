/**
 * The business card's page, /card/ (scripts/templates/card-page.mjs): the parts that need the Worker.
 *
 * GET /CARD: the address in the printed QR code, in capitals (modules/utils/card.js says why). Static
 *   Assets matches file names exactly, so without this it would be the 404 page. It answers with the
 *   page itself and not a redirect: one trip less for a phone on a weak signal, and the page can see
 *   from its own address that it was scanned.
 *
 * POST /card-event?event=save: the page says what happened, once per page load. What is kept is the
 *   event's name and, for some, one more word from a fixed list (CARD_EVENTS, CARD_DETAILS), with the
 *   time. Never an address, a location, the user agent or an id, so two taps cannot be tied to one
 *   person. The answer is always an empty 204.
 *
 * The counts are Matt's and are not published: no route, MCP tool, status page or digest shows them
 * ("Nothing published counts visitors over time", .claude/rules/worker.md). Analytics Engine forgets
 * after three months and a printed card lasts for years, so once a day the cron adds the finished days
 * to one KV key, HISTORY_KEY. How to read both is in .claude/rules/business-pages.md.
 *
 * Workers-compatible: no Node built-ins.
 */

import { CARD_DETAILS, CARD_EVENTS, CARD_PATH, PRINTED_PATHS } from '../modules/utils/card.js';
import { methodNotAllowed } from './http.js';
import { SITE_ORIGIN } from './site-data.js';
import { clientKind, recordCardEvent } from './telemetry.js';

export const HISTORY_KEY = 'card:history';
const DATASET = 'events.analyticsEngine.portfolio_metrics';
const DAY_MS = 86_400_000;
/** Well inside Analytics Engine's three months, so every day read is still whole. */
const WINDOW_DAYS = 80;

/** Each finished day's counts. Fixed text: nothing from a request reaches the SQL. */
export const HISTORY_QUERY = `SELECT toDate(timestamp) AS day, index1 AS event, blob2 AS detail, COUNT(*) AS n FROM ${DATASET} WHERE blob1 = 'card' AND timestamp >= NOW() - INTERVAL '${WINDOW_DAYS}' DAY GROUP BY day, event, detail ORDER BY day LIMIT 5000`;

/** @param {string} pathname */
export const isPrintedCard = pathname => PRINTED_PATHS.has(pathname);

/**
 * The page, at the printed address.
 * @param {Request} request
 * @param {{ fetch: Function }} assets - the ASSETS binding
 */
export function servePrintedCard(request, assets) {
    return assets.fetch(new Request(new URL(CARD_PATH, request.url), request));
}

/**
 * @param {Request} request
 * @param {{ CSP_LIMITER?: { limit: Function }, METRICS?: object }} env
 */
export async function handleCardEvent(request, env) {
    if (request.method !== 'POST') return methodNotAllowed(request, 'POST');
    const done = () => new Response(null, { status: 204 });

    // Browsers name the page's site on every POST, so this leaves out other sites, a developer's
    // localhost and most scripts. Only the live site counts
    if (request.headers.get('Origin') !== SITE_ORIGIN) return done();
    if (clientKind(request.headers.get('User-Agent')) !== 'browser') return done();

    const query = new URL(request.url).searchParams;
    const event = query.get('event') ?? '';
    if (!CARD_EVENTS.has(event)) return done();
    const detail = query.get('detail') ?? '';
    if (detail && !CARD_DETAILS[event]?.includes(detail)) return done();

    // The browser reports' limiter, with a key of its own (as client-error.js does)
    if (env.CSP_LIMITER) {
        const key = `card:${request.headers.get('CF-Connecting-IP') ?? 'unknown'}`;
        const { success } = await env.CSP_LIMITER.limit({ key });
        if (!success) return done();
    }
    recordCardEvent(env, { event, detail });
    return done();
}

const isoDay = time => new Date(time).toISOString().slice(0, 10);

/**
 * The stored days with the query's days written over them: { "2027-01-20": { "scan:first": 3, "save": 1 } }.
 * Today is left out, since it is not over, and so is the window's first day, which is only partly in it.
 * @param {Record<string, Record<string, number>>} stored
 * @param {{ day: string, event: string, detail: string, n: number | string }[]} rows
 * @param {Date} now
 */
export function mergeDays(stored, rows, now) {
    const today = isoDay(now.getTime());
    const partial = isoDay(now.getTime() - WINDOW_DAYS * DAY_MS);
    const fresh = {};
    for (const { day: raw, event, detail, n } of rows) {
        const day = String(raw).slice(0, 10);
        if (day <= partial || day >= today) continue;
        (fresh[day] ??= {})[detail ? `${event}:${detail}` : event] = Number(n);
    }
    return { ...stored, ...fresh };
}

/**
 * Add the finished days to the history. The cron runs every five minutes and this does its work in one
 * of them a day (00:15 UTC, when late points have arrived): one query, one KV read and at most one
 * write. It reads the whole window each time, so a day it missed is filled in the next one. Never throws.
 * @param {{ VIEWS_KV?: KVNamespace, ANALYTICS_SQL?: { query: Function } }} env
 * @returns {Promise<boolean>} whether the history was written
 */
export async function rollUpCard(env, now = new Date()) {
    const due = now.getUTCHours() === 0 && Math.floor(now.getUTCMinutes() / 5) === 3;
    if (!due || !env?.VIEWS_KV || !env?.ANALYTICS_SQL) return false;
    try {
        const { data } = await env.ANALYTICS_SQL.query({ query: HISTORY_QUERY });
        if (!data?.length) return false;
        const stored = (await env.VIEWS_KV.get(HISTORY_KEY, 'json')) ?? {};
        const merged = mergeDays(stored, data, now);
        if (JSON.stringify(merged) === JSON.stringify(stored)) return false;
        await env.VIEWS_KV.put(HISTORY_KEY, JSON.stringify(merged));
        return true;
    } catch (err) {
        console.warn(
            JSON.stringify({ event: 'card_rollup_failed', message: String(err?.message ?? err) })
        );
        return false;
    }
}
