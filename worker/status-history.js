/**
 * A year of status history (#418). Analytics Engine keeps about three months, so the five-minute
 * cron rolls each UTC day up into D1 (STATUS_DB, migrations/status/): probes and how many passed,
 * API p75/p95 (overall and per route), CSP reports and client errors. Aggregates only, so the
 * no-visitor-tracking rule holds.
 *
 * Each cron run rolls up at most one day: yesterday once it is over (from 00:15 UTC, so late
 * points have arrived), otherwise the newest day in Analytics Engine's window that has no row.
 * That one rule does the first backfill (about 90 days, at one a run), the daily row, and any day
 * a failed run missed. A day with no data gets a row with probes = 0, so it is not retried, and
 * history() leaves it out.
 *
 * Every query is fixed text plus a date this module computed, never anything from a request.
 * Workers-compatible: no Node built-ins.
 */

const DATASET = 'events.analyticsEngine.portfolio_metrics';
const API_ROUTES = "('/health','/views','/activity','/edge','/stats')";
const DAY_MS = 86_400_000;
/** How far back Analytics Engine still has whole days; the oldest it keeps may be partial. */
export const BACKFILL_DAYS = 89;
/** The most days /api/stats returns. */
export const HISTORY_DAYS = 365;
/** Minutes after midnight UTC before yesterday is rolled up. */
const SETTLE_MINUTES = 15;

const DAY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

/** "2026-12-06" for a Date, in UTC. */
export const isoDay = date => date.toISOString().slice(0, 10);

/**
 * The queries for one UTC day.
 * @param {string} day "YYYY-MM-DD", computed here (checked again, since it goes into SQL text)
 */
export function dayQueries(day) {
    if (!DAY_PATTERN.test(day)) throw new Error(`not a day: ${day}`);
    const next = isoDay(new Date(Date.parse(`${day}T00:00:00Z`) + DAY_MS));
    // ISO 8601 with a zone: the Analytics SQL binding refuses toDateTime() in a time range
    const range = `timestamp >= '${day}T00:00:00Z' AND timestamp < '${next}T00:00:00Z'`;
    return {
        probes: `SELECT blob2 AS outcome, COUNT(*) AS n FROM ${DATASET} WHERE blob1 = 'probe' AND ${range} GROUP BY outcome`,
        api: `SELECT quantileExactWeighted(0.75)(double2, sampleInterval) AS p75, quantileExactWeighted(0.95)(double2, sampleInterval) AS p95, COUNT(*) AS n FROM ${DATASET} WHERE blob1 = 'request' AND index1 IN ${API_ROUTES} AND ${range}`,
        routes: `SELECT index1 AS route, quantileExactWeighted(0.75)(double2, sampleInterval) AS p75, quantileExactWeighted(0.95)(double2, sampleInterval) AS p95 FROM ${DATASET} WHERE blob1 = 'request' AND index1 IN ${API_ROUTES} AND ${range} GROUP BY route`,
        events: `SELECT blob1 AS kind, COUNT(*) AS n FROM ${DATASET} WHERE blob1 IN ('csp', 'client-error') AND ${range} GROUP BY kind`,
    };
}

const number = value => (Number.isFinite(Number(value)) && value !== null ? Number(value) : null);
const ms = value => (number(value) === null ? null : Math.round(number(value) * 10) / 10);

/**
 * The rows for one day, from the queries' results. A query that failed is null, and then the day
 * is not written at all, so the next run tries again.
 * @returns {{ daily: object, routes: object[] } | null}
 */
export function shapeDay(day, results, now = new Date()) {
    if (Object.values(results).some(rows => rows === null)) return null;
    const probes = results.probes.reduce((sum, row) => sum + (number(row.n) ?? 0), 0);
    const ok = results.probes
        .filter(row => row.outcome === 'ok')
        .reduce((sum, row) => sum + (number(row.n) ?? 0), 0);
    const api = (number(results.api[0]?.n) ?? 0) > 0 ? results.api[0] : {};
    const count = kind => number(results.events.find(row => row.kind === kind)?.n) ?? 0;
    return {
        daily: {
            day,
            probes,
            ok,
            p75_ms: ms(api.p75),
            p95_ms: ms(api.p95),
            csp_reports: count('csp'),
            client_errors: count('client-error'),
            rolled_up_at: now.toISOString(),
        },
        routes: results.routes.map(row => ({
            day,
            route: String(row.route),
            p75_ms: ms(row.p75),
            p95_ms: ms(row.p95),
        })),
    };
}

/**
 * The day this run should roll up, or null when there is none.
 * @param {Set<string>} done the days that already have a row
 * @param {Date} now
 */
export function nextDay(done, now = new Date()) {
    const today = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
    const settled = now.getTime() - today >= SETTLE_MINUTES * 60_000;
    for (let back = settled ? 1 : 2; back <= BACKFILL_DAYS; back++) {
        const day = isoDay(new Date(today - back * DAY_MS));
        if (!done.has(day)) return day;
    }
    return null;
}

async function query(env, sql) {
    try {
        const result = await env.ANALYTICS_SQL.query({ query: sql });
        return Array.isArray(result?.data) ? result.data : [];
    } catch (err) {
        console.warn(
            JSON.stringify({ event: 'history_query_failed', message: String(err?.message ?? err) })
        );
        return null;
    }
}

/**
 * Roll up one day, if one is due. Called by the five-minute cron; never throws.
 * @param {{ STATUS_DB?: D1Database, ANALYTICS_SQL?: { query: Function } }} env
 * @returns {Promise<string | null>} the day written, if any
 */
export async function rollUp(env, now = new Date()) {
    if (!env?.STATUS_DB || !env?.ANALYTICS_SQL) return null;
    try {
        const since = isoDay(new Date(now.getTime() - (BACKFILL_DAYS + 1) * DAY_MS));
        const { results } = await env.STATUS_DB.prepare('SELECT day FROM daily WHERE day >= ?')
            .bind(since)
            .all();
        const day = nextDay(new Set(results.map(row => row.day)), now);
        if (!day) return null;

        const queries = dayQueries(day);
        const names = Object.keys(queries);
        const rows = await Promise.all(names.map(name => query(env, queries[name])));
        const shaped = shapeDay(day, Object.fromEntries(names.map((n, i) => [n, rows[i]])), now);
        if (!shaped) return null;

        const { daily, routes } = shaped;
        await env.STATUS_DB.batch([
            env.STATUS_DB.prepare(
                'INSERT OR REPLACE INTO daily (day, probes, ok, p75_ms, p95_ms, csp_reports, client_errors, rolled_up_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
            ).bind(
                daily.day,
                daily.probes,
                daily.ok,
                daily.p75_ms,
                daily.p95_ms,
                daily.csp_reports,
                daily.client_errors,
                daily.rolled_up_at
            ),
            ...routes.map(route =>
                env.STATUS_DB.prepare(
                    'INSERT OR REPLACE INTO daily_route (day, route, p75_ms, p95_ms) VALUES (?, ?, ?, ?)'
                ).bind(route.day, route.route, route.p75_ms, route.p95_ms)
            ),
        ]);
        return day;
    } catch (err) {
        console.warn(
            JSON.stringify({ event: 'history_rollup_failed', message: String(err?.message ?? err) })
        );
        return null;
    }
}

/**
 * The days with probes, oldest first, at most a year: what /api/stats returns as `history`.
 * Null when there is no database or it cannot be read.
 * @returns {Promise<{ day: string, probes: number, ok: number, p95Ms: number | null }[] | null>}
 */
export async function history(env) {
    if (!env?.STATUS_DB) return null;
    try {
        const { results } = await env.STATUS_DB.prepare(
            'SELECT day, probes, ok, p95_ms FROM daily WHERE probes > 0 ORDER BY day DESC LIMIT ?'
        )
            .bind(HISTORY_DAYS)
            .all();
        return results
            .map(row => ({
                day: row.day,
                probes: row.probes,
                ok: row.ok,
                p95Ms: row.p95_ms,
            }))
            .reverse();
    } catch (err) {
        console.warn(
            JSON.stringify({ event: 'history_read_failed', message: String(err?.message ?? err) })
        );
        return null;
    }
}

/**
 * The year in one line, for the MCP tools (#418): a year of days would be about 20 KB in every
 * get_site_stats answer, so agents get this and /status/ draws the days.
 * @param {{ day: string, probes: number, ok: number }[] | null | undefined} days
 * @returns {{ from: string, to: string, days: number, uptimePercent: number } | null}
 */
export function summarizeHistory(days) {
    if (!days?.length) return null;
    const probes = days.reduce((sum, day) => sum + day.probes, 0);
    const ok = days.reduce((sum, day) => sum + day.ok, 0);
    return {
        from: days[0].day,
        to: days.at(-1).day,
        days: days.length,
        uptimePercent: Math.floor((10000 * ok) / probes) / 100,
    };
}

/** The stats as the MCP tools return them: the year's days replaced by their summary. */
export function statsForAgents(stats) {
    const { history: days, ...rest } = stats;
    return { ...rest, history: summarizeHistory(days) };
}
