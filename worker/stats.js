/**
 * The numbers behind the /status page and the get_site_stats MCP tool: how the API and the site
 * are doing, read through the Analytics SQL binding (env.ANALYTICS_SQL, scoped to this account,
 * no API token anywhere).
 *
 * Every query is fixed text: nothing from a request reaches the SQL. Every section of the answer
 * may be null, because a query can fail or a dataset can be empty, and the page then shows a dash.
 * A zero is only ever a measured zero.
 *
 * What is and is not published (Matt, 2026-11-12): performance, reliability and agent activity.
 * No counts of human visits over time and no geography. Human sample sizes are therefore never
 * returned, only whether there were enough samples to say anything. One exception (Matt,
 * 2026-12-07, #543): visits referred by AI answer engines, counted per engine from a fixed list
 * of hosts over a fixed window. No other referrer is ever named or counted.
 *
 * Workers-compatible: no Node built-ins.
 */

import { cacheableJson } from './http.js';
import { readSnapshot, writeSnapshot } from './snapshot.js';
import { SITE_HOST } from './site-data.js';
import { history } from './status-history.js';

const DATASET = 'events.analyticsEngine.portfolio_metrics';
const CACHE_SECONDS = 300;
const CACHE_KEY = 'https://cache.internal/stats';

/** Web Vitals are shown only with at least this many human samples in the window. */
export const MIN_VITALS_SAMPLES = 20;
/** Agent calls that must have been checked for a signature before the share is shown. */
export const MIN_SIGNATURE_SAMPLES = 20;

/** The API routes (not /mcp, which has its own section, nor discovery documents). */
const API_ROUTES = "('/health','/views','/activity','/edge','/stats')";

const window = interval => `timestamp >= NOW() - INTERVAL '${interval}' DAY`;

/**
 * One Web Vital at p75 for real visitors. The API reports a metric it could not measure as -1
 * (INP, for instance, for a visit with no interaction), and a percentile over those would be
 * dragged down, so each metric is queried on its own with the missing values left out. `samples`
 * is the number of visits that measured it, used for the minimum and never returned.
 */
const vitalQuery = column =>
    `SELECT COUNT(*) AS samples, quantileExactWeighted(0.75)(${column}, sampleInterval) AS p75 FROM events.rumWebvitalsEvents WHERE requestHost = '${SITE_HOST}' AND bot = 0 AND ${column} >= 0 AND ${window(7)}`;

/**
 * The kinds of page the vitals are grouped by (#537), in the order /status/ lists them. A kind,
 * never the path: the path is whatever the visitor asked for (a 404 page reports it too), so only
 * these names are ever published. Grouping also gives each row enough samples to say anything.
 */
export const VITAL_PAGE_KINDS = [
    'home',
    'post',
    'project',
    'posts',
    'projects',
    'status',
    'lab',
    'year',
    'changelog',
    'radar',
];

/** A page's kind in SQL: the same names pageKind() gives (below), anything else 'other'. */
const PAGE_KIND_SQL = `CASE WHEN requestPath IN ('/', '/index.html') THEN 'home' WHEN requestPath LIKE '/posts/_%' THEN 'post' WHEN requestPath LIKE '/projects/_%' THEN 'project' ${VITAL_PAGE_KINDS.slice(
    3
)
    .map(
        kind =>
            `WHEN requestPath IN ('/${kind}', '/${kind}/') OR requestPath LIKE '/${kind}/%' THEN '${kind}'`
    )
    .join(' ')} ELSE 'other' END`;

const VITALS_WHERE = `requestHost = '${SITE_HOST}' AND bot = 0 AND ${window(7)}`;

/** One vital at p75 for each kind of page; the minimum is applied per kind. */
const vitalByPageQuery = column =>
    `SELECT ${PAGE_KIND_SQL} AS page, COUNT(*) AS samples, quantileExactWeighted(0.75)(${column}, sampleInterval) AS p75 FROM events.rumWebvitalsEvents WHERE ${VITALS_WHERE} AND ${column} >= 0 GROUP BY page LIMIT 20`;

/**
 * Where the time to the largest paint goes, at p75 (web.dev's four LCP sub-parts): time to first
 * byte, the wait before the LCP resource starts loading, its load time, and the render delay after.
 * Only visits that measured all four, so the parts come from the same visits.
 */
const LCP_PARTS = {
    ttfbMs: 'timeToFirstByteUs',
    resourceDelayMs: 'lcpResourceLoadDelayUs',
    resourceLoadMs: 'lcpResourceLoadTimeUs',
    renderDelayMs: 'lcpElementRenderDelayUs',
};

/**
 * The AI answer engines whose referrals are counted (#543), in the order they are listed, and
 * the referrer hosts that mean each. Only these names are ever published: a referrer is whatever
 * the visitor's browser sends, so a host outside this list is never printed or counted.
 */
export const ANSWER_ENGINES = [
    { engine: 'ChatGPT', hosts: ['chatgpt.com', 'chat.openai.com'] },
    { engine: 'Perplexity', hosts: ['perplexity.ai', 'www.perplexity.ai'] },
    { engine: 'Claude', hosts: ['claude.ai'] },
    { engine: 'Gemini', hosts: ['gemini.google.com'] },
    { engine: 'Copilot', hosts: ['copilot.microsoft.com'] },
];
/** The window the referrals are counted over, in days. */
export const ANSWER_ENGINE_DAYS = 30;
const ANSWER_ENGINE_HOSTS = ANSWER_ENGINES.flatMap(({ hosts }) => hosts);

/** The fixed queries, by name. Exported so tests can check them and a script can try them. */
export const QUERIES = {
    totals24h: `SELECT COUNT(*) AS requests, quantileExactWeighted(0.5)(double2, sampleInterval) AS p50, quantileExactWeighted(0.95)(double2, sampleInterval) AS p95 FROM ${DATASET} WHERE blob1 = 'request' AND index1 IN ${API_ROUTES} AND ${window(1)}`,
    errors24h: `SELECT COUNT(*) AS errors FROM ${DATASET} WHERE blob1 = 'request' AND index1 IN ${API_ROUTES} AND double1 >= 500 AND ${window(1)}`,
    totals7d: `SELECT COUNT(*) AS requests, quantileExactWeighted(0.5)(double2, sampleInterval) AS p50, quantileExactWeighted(0.95)(double2, sampleInterval) AS p95 FROM ${DATASET} WHERE blob1 = 'request' AND index1 IN ${API_ROUTES} AND ${window(7)}`,
    errors7d: `SELECT COUNT(*) AS errors FROM ${DATASET} WHERE blob1 = 'request' AND index1 IN ${API_ROUTES} AND double1 >= 500 AND ${window(7)}`,
    tools: `SELECT index1 AS tool, blob2 AS outcome, COUNT(*) AS calls FROM ${DATASET} WHERE blob1 = 'tool' AND ${window(7)} GROUP BY tool, outcome ORDER BY calls DESC LIMIT 20`,
    mcpClients: `SELECT index1 AS client, COUNT(*) AS sessions FROM ${DATASET} WHERE blob1 = 'mcp-init' AND ${window(7)} GROUP BY client ORDER BY sessions DESC LIMIT 5`,
    clients: `SELECT blob4 AS client, blob5 AS signature, COUNT(*) AS requests FROM ${DATASET} WHERE blob1 = 'request' AND index1 IN ${API_ROUTES} AND ${window(7)} GROUP BY blob4, blob5 LIMIT 20`,
    uptime: `SELECT toDate(timestamp) AS day, blob2 AS outcome, COUNT(*) AS probes FROM ${DATASET} WHERE blob1 = 'probe' AND ${window(90)} GROUP BY day, outcome ORDER BY day LIMIT 400`,
    lastProbe: `SELECT timestamp AS at, blob2 AS outcome FROM ${DATASET} WHERE blob1 = 'probe' AND ${window(90)} ORDER BY timestamp DESC LIMIT 1`,
    vitalsLcp: vitalQuery('largestContentfulPaintUs'),
    vitalsInp: vitalQuery('interactionToNextPaintUs'),
    vitalsCls: vitalQuery('cumulativeLayoutShift'),
    vitalsTtfb: vitalQuery('timeToFirstByteUs'),
    vitalsPageLcp: vitalByPageQuery('largestContentfulPaintUs'),
    vitalsPageInp: vitalByPageQuery('interactionToNextPaintUs'),
    vitalsPageCls: vitalByPageQuery('cumulativeLayoutShift'),
    vitalsPageElement: `SELECT ${PAGE_KIND_SQL} AS page, largestContentfulPaintElement AS element, COUNT(*) AS n FROM events.rumWebvitalsEvents WHERE ${VITALS_WHERE} AND largestContentfulPaintUs >= 0 GROUP BY page, element ORDER BY n DESC LIMIT 50`,
    lcpParts: `SELECT COUNT(*) AS samples, ${Object.entries(LCP_PARTS)
        .map(
            ([name, column]) => `quantileExactWeighted(0.75)(${column}, sampleInterval) AS ${name}`
        )
        .join(
            ', '
        )} FROM events.rumWebvitalsEvents WHERE ${VITALS_WHERE} AND largestContentfulPaintUs >= 0 AND ${Object.values(
        LCP_PARTS
    )
        .map(column => `${column} >= 0`)
        .join(' AND ')}`,
    crawlers: `SELECT verifiedBotCategory AS category, COUNT(*) AS requests FROM events.httpRequests WHERE clientRequestHttpHost = '${SITE_HOST}' AND verifiedBotCategory != '' AND ${window(7)} GROUP BY category ORDER BY requests DESC LIMIT 10`,
    csp: `SELECT index1 AS directive, COUNT(*) AS n FROM ${DATASET} WHERE blob1 = 'csp' AND ${window(7)} GROUP BY directive ORDER BY n DESC LIMIT 30`,
    cspTop: `SELECT index1 AS directive, blob2 AS blocked, blob3 AS path, COUNT(*) AS n FROM ${DATASET} WHERE blob1 = 'csp' AND ${window(7)} GROUP BY index1, blob2, blob3 ORDER BY n DESC LIMIT 200`,
    clientErrors: `SELECT index1 AS name, blob3 AS file, COUNT(*) AS n FROM ${DATASET} WHERE blob1 = 'client-error' AND ${window(7)} GROUP BY name, file ORDER BY n DESC LIMIT 30`,
    browserCheck: `SELECT timestamp AS at, index1 AS page, blob2 AS outcome, blob3 AS bfcache, double1 AS csp, double2 AS errors, double3 AS lcp, double4 AS cls FROM ${DATASET} WHERE blob1 = 'browser' AND ${window(7)} ORDER BY timestamp DESC LIMIT 12`,
    answerEngines: `SELECT refererHost AS host, SUM(sampleInterval) AS visits FROM events.rumPageloadEvents WHERE requestHost = '${SITE_HOST}' AND bot = 0 AND refererHost IN (${ANSWER_ENGINE_HOSTS.map(
        host => `'${host}'`
    ).join(',')}) AND ${window(ANSWER_ENGINE_DAYS)} GROUP BY host LIMIT 20`,
    edge: `SELECT CASE WHEN originResponseStatus = 0 THEN 'edge' ELSE 'origin' END AS served, COUNT(*) AS requests FROM events.httpRequests WHERE clientRequestHttpHost = '${SITE_HOST}' AND clientRequestPath NOT LIKE '/api/%' AND clientRequestPath NOT LIKE '/mcp%' AND requestSource = 'eyeball' AND ${window(1)} GROUP BY served LIMIT 5`,
};

const number = value => (Number.isFinite(Number(value)) && value !== null ? Number(value) : null);
const round = (value, digits = 0) => {
    const n = number(value);
    return n === null ? null : Number(n.toFixed(digits));
};

/**
 * Run one query: null when it fails, after one retry if the error says it can be retried.
 * @returns {Promise<object[] | null>} the rows
 */
async function run(env, name) {
    for (let attempt = 0; attempt < 2; attempt++) {
        try {
            const result = await env.ANALYTICS_SQL.query({ query: QUERIES[name] });
            return Array.isArray(result?.data) ? result.data : [];
        } catch (err) {
            if (!err?.retryable || attempt === 1) {
                console.warn(
                    JSON.stringify({
                        event: 'stats_query_failed',
                        query: name,
                        message: String(err?.message ?? err),
                    })
                );
                return null;
            }
        }
    }
    return null;
}

// ── Shaping: rows in, the published shape out ─────────────────────────────────

/**
 * The window's error rate and latency. The number of requests is deliberately not returned:
 * these are mostly the browsers of people visiting, and a count over time would publish
 * how many there are, which is not published (see the top of this file).
 * @returns {{ errorRate: number | null, p50Ms: number | null, p95Ms: number | null } | null}
 */
export function shapeWindow(totals, errors) {
    const row = totals?.[0];
    const requests = number(row?.requests);
    if (requests === null || requests === 0) return null;
    const failed = number(errors?.[0]?.errors);
    return {
        // Without the error count there is no error rate to claim
        errorRate: failed === null ? null : round(failed / requests, 4),
        p50Ms: round(row.p50),
        p95Ms: round(row.p95),
    };
}

/**
 * null when the query failed; an empty list when it worked and there were no calls.
 * @returns {{ tool: string, calls: number, errors: number }[] | null}
 */
export function shapeTools(rows) {
    if (!rows) return null;
    const byTool = new Map();
    for (const { tool, outcome, calls } of rows) {
        const entry = byTool.get(tool) ?? { tool, calls: 0, errors: 0 };
        entry.calls += number(calls) ?? 0;
        if (outcome === 'error') entry.errors += number(calls) ?? 0;
        byTool.set(tool, entry);
    }
    return [...byTool.values()].sort((a, b) => b.calls - a.calls);
}

/**
 * MCP sessions started in the last 7 days by client name, most first (#420); null when the query
 * failed, an empty list when there were none.
 * @returns {{ client: string, sessions: number }[] | null}
 */
export function shapeMcpClients(rows) {
    if (!rows) return null;
    return rows.map(row => ({ client: String(row.client), sessions: number(row.sessions) ?? 0 }));
}

/**
 * The share of API calls made by agents (not browsers), 0 to 1, and the share of the agents' calls
 * that carried a valid Web Bot Auth signature. The second needs MIN_SIGNATURE_SAMPLES agent calls
 * that were checked (points from before the field existed, and calls that could not be checked,
 * are left out) and is null until then, like a Web Vital: a share of three calls is not evidence.
 */
export function shapeClients(rows) {
    if (!rows?.length) return null;
    const total = rows.reduce((sum, row) => sum + (number(row.requests) ?? 0), 0);
    if (total === 0) return null;
    const agentRows = rows.filter(row => row.client === 'agent');
    const agents = agentRows.reduce((sum, row) => sum + (number(row.requests) ?? 0), 0);
    const checked = agentRows.filter(row =>
        ['unsigned', 'valid', 'invalid'].includes(row.signature)
    );
    const checkedCalls = checked.reduce((sum, row) => sum + (number(row.requests) ?? 0), 0);
    const valid = checked
        .filter(row => row.signature === 'valid')
        .reduce((sum, row) => sum + (number(row.requests) ?? 0), 0);
    return {
        agentShare: round(agents / total, 3),
        signedShare: checkedCalls >= MIN_SIGNATURE_SAMPLES ? round(valid / checkedCalls, 3) : null,
    };
}

/** One entry per day that had probes: the share of probes that succeeded. */
export function shapeUptime(rows, lastProbe) {
    if (!rows?.length) return null;
    const days = new Map();
    for (const { day, outcome, probes } of rows) {
        const key = String(day).slice(0, 10);
        const entry = days.get(key) ?? { day: key, probes: 0, ok: 0 };
        entry.probes += number(probes) ?? 0;
        if (outcome === 'ok') entry.ok += number(probes) ?? 0;
        days.set(key, entry);
    }
    return {
        lastProbe: lastProbe?.[0]?.at
            ? { at: lastProbe[0].at, ok: lastProbe[0].outcome === 'ok' }
            : null,
        days: [...days.values()].sort((a, b) => a.day.localeCompare(b.day)),
    };
}

/**
 * One vital: its p75 when enough real visitors measured it, else null. `scale` converts the
 * API's microseconds to milliseconds.
 */
function shapeVital(rows, scale, digits = 0) {
    const row = rows?.[0];
    if ((number(row?.samples) ?? 0) < MIN_VITALS_SAMPLES) return null;
    const value = number(row.p75);
    return value === null || value < 0 ? null : round(value * scale, digits);
}

/**
 * An LCP element as the API names it, a CSS path such as `#home>div.wrap>h1`. It comes from the
 * page's own markup, but an extension can add elements, so anything that is not plainly a selector
 * of ids, classes and tag names is left out.
 */
const SELECTOR = /^[a-z0-9#.>_ :()-]{1,200}$/i;

/**
 * The vitals for each kind of page, in VITAL_PAGE_KINDS order. Each metric has its own minimum
 * per kind, and a kind with none that reaches it is left out. `element` is the commonest LCP
 * element on that kind of page, shown only with its LCP. null: no query worked; []: none yet.
 * @param {{ lcp?: object[] | null, inp?: object[] | null, cls?: object[] | null, element?: object[] | null }} rows
 * @returns {{ page: string, lcpMs: number | null, inpMs: number | null, cls: number | null, element: string | null }[] | null}
 */
export function shapeVitalsByPage({ lcp, inp, cls, element }) {
    if (!lcp && !inp && !cls) return null;
    const forPage = (rows, page) => rows?.filter(row => row.page === page);
    const topElement = page => {
        const value = forPage(element, page)?.find(row => SELECTOR.test(String(row.element)));
        return value ? String(value.element) : null;
    };
    return VITAL_PAGE_KINDS.map(page => {
        const lcpMs = shapeVital(forPage(lcp, page), 1 / 1000);
        return {
            page,
            lcpMs,
            inpMs: shapeVital(forPage(inp, page), 1 / 1000),
            cls: shapeVital(forPage(cls, page), 1, 3),
            element: lcpMs === null ? null : topElement(page),
        };
    }).filter(row => row.lcpMs !== null || row.inpMs !== null || row.cls !== null);
}

/**
 * The four parts of the time to the largest paint, each at p75 over the same visits, in ms; null
 * below the minimum number of samples or when the query failed. Percentiles do not add up, so
 * the parts' sum is near the LCP but not equal to it.
 * @returns {{ ttfbMs: number | null, resourceDelayMs: number | null, resourceLoadMs: number | null, renderDelayMs: number | null } | null}
 */
export function shapeLcpParts(rows) {
    const row = rows?.[0];
    if ((number(row?.samples) ?? 0) < MIN_VITALS_SAMPLES) return null;
    const parts = Object.fromEntries(
        Object.keys(LCP_PARTS).map(name => {
            const value = number(row[name]);
            return [name, value === null || value < 0 ? null : round(value / 1000)];
        })
    );
    return Object.values(parts).every(value => value === null) ? null : parts;
}

/**
 * Real visitors only (bots are excluded in the queries). Each metric has its own minimum number
 * of samples, so one that few visits measure (INP) is null while the others still show. The
 * sample counts are never returned. `byPage` (shapeVitalsByPage) and `lcpParts` (shapeLcpParts)
 * are null when they could not be read or, for lcpParts, when too few visits measured it.
 * @param {{ lcp?: object[] | null, inp?: object[] | null, cls?: object[] | null, ttfb?: object[] | null }} rows
 * @param {{ byPage?: ReturnType<typeof shapeVitalsByPage>, lcpParts?: ReturnType<typeof shapeLcpParts> }} [extra]
 */
export function shapeVitals({ lcp, inp, cls, ttfb }, { byPage = null, lcpParts = null } = {}) {
    const vitals = {
        lcpMs: shapeVital(lcp, 1 / 1000),
        inpMs: shapeVital(inp, 1 / 1000),
        cls: shapeVital(cls, 1, 3),
        ttfbMs: shapeVital(ttfb, 1 / 1000),
    };
    const nothing =
        Object.values(vitals).every(value => value === null) && !byPage?.length && !lcpParts;
    return nothing ? null : { ...vitals, byPage, lcpParts };
}

/** Verified crawlers by category, busiest first. Aggregates only. null: the query failed; []: none. */
export function shapeCrawlers(rows) {
    if (!rows) return null;
    return rows.map(({ category, requests }) => ({ category, requests: number(requests) ?? 0 }));
}

/**
 * Page views referred by each AI answer engine over the window, every engine listed even at 0, in
 * the fixed order. Rows for any other host are ignored. null: the query failed.
 * @returns {{ days: number, engines: { engine: string, visits: number }[] } | null}
 */
export function shapeAnswerEngines(rows) {
    if (!rows) return null;
    const byHost = new Map();
    for (const { host, visits } of rows) {
        byHost.set(host, (byHost.get(host) ?? 0) + Math.max(0, Math.round(number(visits) ?? 0)));
    }
    return {
        days: ANSWER_ENGINE_DAYS,
        engines: ANSWER_ENGINES.map(({ engine, hosts }) => ({
            engine,
            visits: hosts.reduce((sum, host) => sum + (byHost.get(host) ?? 0), 0),
        })),
    };
}

/**
 * Hosts the policy names, shown by name in the breakdown. Anyone can send a report, so any other
 * host is "other-host": a public page must not print a name a stranger chose.
 */
const POLICY_HOSTS = new Set([
    'andernet.dev',
    'static.cloudflareinsights.com',
    'cloudflareinsights.com',
    'api.github.com',
    'and3rn3t-portfolio.andernet.workers.dev',
    'formspree.io',
]);

/** @param {unknown} blocked @returns {string} a keyword, a sink, a policy name, a host the policy names, or "other-host" */
export function publicBlocked(blocked) {
    const value = String(blocked ?? '');
    if (
        /^(sink:[a-z-]+|policy:[a-z#-]+|inline|eval|data|blob|about|self|wasm-eval|unknown|other)$/.test(
            value
        )
    ) {
        return value;
    }
    return POLICY_HOSTS.has(value) ? value : 'other-host';
}

/** Sections of the site whose name is the first part of the path. */
const SECTIONS = new Set([
    'status',
    'lab',
    'year',
    'changelog',
    'radar',
    'posts',
    'projects',
    'api',
]);

/**
 * The kind of page a report came from, not its path: the path is whatever the visitor (or a
 * stranger's report) asked for, so only a fixed set of names is ever published.
 * @param {unknown} path @returns {string} home, post, project, feed, a section name, or other
 */
export function pageKind(path) {
    const value = String(path ?? '');
    if (value === '/' || value === '/index.html') return 'home';
    if (/\.xml$/.test(value)) return 'feed';
    const [, section, rest] = value.match(/^\/([a-z]+)(\/.*)?$/) ?? [];
    if (!SECTIONS.has(section)) return 'other';
    if (section === 'posts' && rest && rest !== '/') return 'post';
    if (section === 'projects' && rest && rest !== '/') return 'project';
    return section;
}

/**
 * The busiest directive, blocked source and page kind combinations, each part from a fixed
 * vocabulary (publicBlocked, pageKind). null: the query failed; []: no reports.
 * @returns {{ directive: string, blocked: string, page: string, count: number }[] | null}
 */
export function shapeCspTop(rows) {
    if (!rows) return null;
    const counts = new Map();
    for (const { directive, blocked, path, n } of rows) {
        const row = {
            directive: String(directive),
            blocked: publicBlocked(blocked),
            page: pageKind(path),
        };
        const key = `${row.directive} ${row.blocked} ${row.page}`;
        const entry = counts.get(key) ?? { ...row, count: 0 };
        entry.count += number(n) ?? 0;
        counts.set(key, entry);
    }
    return [...counts.values()]
        .filter(row => row.count > 0)
        .sort((a, b) => b.count - a.count)
        .slice(0, 8);
}

/**
 * How many reports of "this would have been blocked" in 7 days, by which directive, and the
 * busiest combinations of directive, blocked source and page kind. A query that worked and found
 * none is a measured 0; one that failed is null. `since` is the day reporting was switched on (the
 * CSP_REPORTING_SINCE setting), or null while it has not been: the page must not guess it, since
 * a zero before reporting existed proves nothing.
 *
 * The directive query returns every directive (there are fewer than 30), because the total is
 * their sum. `top` is null when only its own query failed.
 * @returns {{ last7d: number, byDirective: { directive: string, count: number }[], top: ReturnType<typeof shapeCspTop>, since: string | null } | null}
 */
export function shapeCsp(rows, since, topRows = null) {
    if (!rows) return null;
    const byDirective = rows.map(({ directive, n }) => ({
        directive: String(directive),
        count: number(n) ?? 0,
    }));
    const day =
        typeof since === 'string' &&
        !Number.isNaN(Date.parse(since)) &&
        /^\d{4}-\d{2}-\d{2}$/.test(since);
    return {
        last7d: byDirective.reduce((sum, row) => sum + row.count, 0),
        byDirective: byDirective.filter(row => row.count > 0).slice(0, 5),
        top: shapeCspTop(topRows),
        since: day ? since : null,
    };
}

/**
 * How many script errors the site's own pages reported in 7 days (client-error.js), and the most
 * frequent class and script pairs. A query that worked and found none is a measured 0; one that
 * failed is null.
 * @returns {{ last7d: number, top: { name: string, file: string, count: number }[] } | null}
 */
export function shapeClientErrors(rows) {
    if (!rows) return null;
    const top = rows.map(({ name, file, n }) => ({
        name: String(name),
        file: String(file),
        count: number(n) ?? 0,
    }));
    return {
        last7d: top.reduce((sum, row) => sum + row.count, 0),
        top: top.filter(row => row.count > 0).slice(0, 5),
    };
}

/** The pages the real-browser check opens, in the order it opens them (browser-check.js). */
export const BROWSER_CHECK_PAGES = ['home', 'post', 'status'];
/** Points this close to the newest one belong to the same run. */
const RUN_WINDOW_MS = 15 * 60 * 1000;

const utcTime = text => {
    const value = String(text ?? '');
    const date = new Date(/Z|[+-]\d\d:?\d\d$/.test(value) ? value : `${value.replace(' ', 'T')}Z`);
    return Number.isNaN(date.getTime()) ? null : date.getTime();
};

/**
 * The latest daily real-browser check (browser-check.js): when it ran and what each page showed.
 * null: the query failed. `{ at: null, pages: [] }`: no check in the last 7 days.
 * @returns {{ at: string | null, pages: { page: string, ok: boolean, csp: number, errors: number,
 *   lcpMs: number | null, cls: number | null, bfcache: boolean | null }[] } | null}
 */
export function shapeBrowserCheck(rows) {
    if (!rows) return null;
    const newest = rows[0];
    const newestTime = utcTime(newest?.at);
    if (newestTime === null) return { at: null, pages: [] };
    const byPage = new Map();
    for (const row of rows) {
        const time = utcTime(row.at);
        if (time === null || newestTime - time > RUN_WINDOW_MS) continue;
        if (!BROWSER_CHECK_PAGES.includes(row.page) || byPage.has(row.page)) continue;
        const ok = row.outcome === 'ok';
        byPage.set(row.page, {
            page: row.page,
            ok,
            csp: number(row.csp) ?? 0,
            errors: number(row.errors) ?? 0,
            lcpMs: ok ? round(row.lcp) : null,
            cls: ok ? round(row.cls, 3) : null,
            bfcache: row.bfcache === 'yes' ? true : row.bfcache === 'no' ? false : null,
        });
    }
    return {
        at: String(newest.at),
        pages: BROWSER_CHECK_PAGES.filter(page => byPage.has(page)).map(page => byPage.get(page)),
    };
}

/** Of the pages and files asked for in the last day, how many were answered without asking GitHub, 0 to 1. */
export function shapeEdge(rows) {
    if (!rows?.length) return null;
    const total = rows.reduce((sum, row) => sum + (number(row.requests) ?? 0), 0);
    if (total === 0) return null;
    const edge = rows.find(row => row.served === 'edge');
    return { answeredAtEdge: round((number(edge?.requests) ?? 0) / total, 3) };
}

/**
 * Everything, fresh from the queries.
 * @param {{ ANALYTICS_SQL?: { query: Function } }} env
 */
export async function buildStats(env) {
    const names = Object.keys(QUERIES);
    const [results, days] = await Promise.all([
        Promise.all(names.map(name => run(env, name))),
        history(env),
    ]);
    const r = Object.fromEntries(names.map((name, index) => [name, results[index]]));
    return {
        generatedAt: new Date().toISOString(),
        api: {
            last24h: shapeWindow(r.totals24h, r.errors24h),
            last7d: shapeWindow(r.totals7d, r.errors7d),
        },
        mcp: shapeTools(r.tools),
        mcpClients: shapeMcpClients(r.mcpClients),
        clients: shapeClients(r.clients),
        uptime: shapeUptime(r.uptime, r.lastProbe),
        vitals: shapeVitals(
            { lcp: r.vitalsLcp, inp: r.vitalsInp, cls: r.vitalsCls, ttfb: r.vitalsTtfb },
            {
                byPage: shapeVitalsByPage({
                    lcp: r.vitalsPageLcp,
                    inp: r.vitalsPageInp,
                    cls: r.vitalsPageCls,
                    element: r.vitalsPageElement,
                }),
                lcpParts: shapeLcpParts(r.lcpParts),
            }
        ),
        crawlers: shapeCrawlers(r.crawlers),
        answerEngines: shapeAnswerEngines(r.answerEngines),
        csp: shapeCsp(r.csp, env.CSP_REPORTING_SINCE, r.cspTop),
        clientErrors: shapeClientErrors(r.clientErrors),
        browserCheck: shapeBrowserCheck(r.browserCheck),
        edge: shapeEdge(r.edge),
        // A year of days from D1 (#418), oldest first; the 90 days above come from Analytics Engine
        history: days,
    };
}

// One refresh at a time per isolate: when the cache entry expires, a burst of requests shares
// the queries already running instead of each starting its own scans. (Other isolates still
// refresh on their own; this coalesces within one.) Cleared when the refresh ends, success or not.
let refreshing = null;

/**
 * Whether the queries returned anything at all. buildStats never throws: a query that fails
 * leaves its section null, so a run during an outage is all nulls, and storing that as the
 * snapshot would replace a good one.
 */
export function hasData(stats) {
    return [
        stats.api?.last24h,
        stats.api?.last7d,
        stats.mcp,
        stats.uptime,
        stats.vitals,
        stats.crawlers,
        stats.answerEngines,
        stats.csp,
        stats.clientErrors,
        stats.browserCheck,
        stats.edge,
    ].some(section => section != null);
}

async function refresh(env, cache, key) {
    const stats = await buildStats(env);
    if (hasData(stats)) await writeSnapshot(env, 'stats', stats);
    try {
        await cache?.put(key, cacheableJson(stats, CACHE_SECONDS));
    } catch (err) {
        // Not stored: the next request refreshes again. These stats are still good to return.
        console.warn(
            JSON.stringify({
                event: 'stats_cache_put_failed',
                message: String(err?.message ?? err),
            })
        );
    }
    return stats;
}

/**
 * The stats, from the edge cache for five minutes (the queries scan tens of millions of rows).
 * @returns {Promise<{ ok: true, stats: object, cached: boolean } | { ok: false, error: string, status: number }>}
 */
export async function loadStats(env) {
    if (!env?.ANALYTICS_SQL) return { ok: false, error: 'stats_unavailable', status: 503 };

    // The cron's snapshot first: it is global, where the Cache API below is per location
    const snapshot = await readSnapshot(env, 'stats');
    if (snapshot) return { ok: true, stats: snapshot.value, cached: true };

    const cache = globalThis.caches?.default;
    const key = new Request(CACHE_KEY);
    const hit = await cache?.match(key);
    if (hit) return { ok: true, stats: await hit.json(), cached: true };

    return { ok: true, stats: await refreshStats(env), cached: false };
}

/**
 * Build the stats now and store them (the snapshot and the edge cache). The cron calls this; so
 * does a request that found no fresh snapshot.
 * @returns {Promise<object>}
 */
export function refreshStats(env) {
    const cache = globalThis.caches?.default;
    const key = new Request(CACHE_KEY);
    refreshing ??= refresh(env, cache, key).finally(() => {
        refreshing = null;
    });
    return refreshing;
}
