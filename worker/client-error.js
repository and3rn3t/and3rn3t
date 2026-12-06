/**
 * POST /client-error: the site's own pages say that one of their scripts threw (an uncaught error
 * or an unhandled rejection), so a bug that only visitors hit shows up on /status/ (#406).
 *
 * Built like csp-report.js, because anyone can post here: the body is capped, an address may send
 * only so many a minute, and the answer is always an empty 204. What is kept is four short values,
 * each from a fixed list or a strict pattern: the error's class (TypeError, ...), whether it was an
 * error or a rejection, which of the site's own scripts and the line, and the page path. Never the
 * message (it can hold page content or an address), a stack, a query, the user agent or the address.
 *
 * Workers-compatible: no Node built-ins.
 */

import { methodNotAllowed, readCapped } from './http.js';
import { recordClientError } from './telemetry.js';

const MAX_BODY_BYTES = 2048;
const MAX_LINE = 100_000;

/** The error classes worth naming; anything else (a custom class, a guess) is "other". */
export const ERROR_NAMES = new Set([
    'Error',
    'TypeError',
    'ReferenceError',
    'RangeError',
    'SyntaxError',
    'URIError',
    'EvalError',
    'AggregateError',
    'DOMException',
    'AbortError',
    'NotAllowedError',
    'NotFoundError',
    'NotSupportedError',
    'InvalidStateError',
    'NetworkError',
    'QuotaExceededError',
    'SecurityError',
    'TimeoutError',
    'DataCloneError',
    // A promise rejected with something that is not an Error (a string, an object)
    'NonError',
]);

const KINDS = new Set(['error', 'rejection']);

/** One of the site's own scripts: main.js, sw.js or a module. Anything else is not ours to count. */
const OWN_SCRIPT = /^\/(?:main\.js|sw\.js|modules\/[a-z0-9-]+(?:\/[a-z0-9-]+)*\.js)$/;
/** A page path as the site has them: lowercase words, slashes, dots. */
const PAGE_PATH = /^\/[a-z0-9\-./]{0,99}$/;

const asText = value => (typeof value === 'string' ? value : '');

/** @returns {string} a known class name, or "other" */
export function errorName(raw) {
    const name = asText(raw);
    return ERROR_NAMES.has(name) ? name : 'other';
}

/** @returns {string} the script's path when it is one of the site's own, else "unknown" */
export function scriptPath(raw) {
    const path = asText(raw);
    return OWN_SCRIPT.test(path) ? path : 'unknown';
}

/** @returns {string} the page path, or "other" for anything that does not look like one */
export function pagePath(raw) {
    const path = asText(raw).split(/[?#]/)[0].toLowerCase();
    return PAGE_PATH.test(path) ? path : 'other';
}

/** @returns {number} a line number, or 0 */
export function lineNumber(raw) {
    const line = Number(raw);
    return Number.isInteger(line) && line > 0 && line <= MAX_LINE ? line : 0;
}

/**
 * The report in a body, or null when it is not one.
 * @param {string} raw
 * @returns {{ name: string, kind: string, file: string, line: number, page: string } | null}
 */
export function parseClientError(raw) {
    let data;
    try {
        data = JSON.parse(raw);
    } catch {
        return null;
    }
    if (!data || typeof data !== 'object' || !KINDS.has(data.kind)) return null;
    return {
        name: errorName(data.name),
        kind: data.kind,
        file: scriptPath(data.file),
        line: lineNumber(data.line),
        page: pagePath(data.page),
    };
}

/** Script paths already looked up in the site's files, true when published. Bounded. */
const knownScripts = new Map();
const MAX_KNOWN_SCRIPTS = 256;

/**
 * Whether a script path that passed the pattern is a file the site publishes. Anyone can post a
 * report, and the file names reach /status/ (#483), so a made-up name is "unknown". Without the
 * ASSETS binding (local dev, tests) the pattern alone decides.
 * @param {string} path
 * @param {{ ASSETS?: { fetch: Function } }} env
 */
export async function isPublishedScript(path, env) {
    if (!env.ASSETS) return true;
    if (knownScripts.has(path)) return knownScripts.get(path);
    let published;
    try {
        const response = await env.ASSETS.fetch(
            new Request(`https://andernet.dev${path}`, { method: 'HEAD' })
        );
        published = response.ok;
    } catch {
        return false;
    }
    if (knownScripts.size >= MAX_KNOWN_SCRIPTS) knownScripts.clear();
    knownScripts.set(path, published);
    return published;
}

/**
 * @param {Request} request
 * @param {{ CSP_LIMITER?: { limit: Function }, METRICS?: object, ASSETS?: object }} env
 */
export async function handleClientError(request, env) {
    if (request.method !== 'POST') {
        return methodNotAllowed(request, 'POST');
    }
    const done = () => new Response(null, { status: 204 });

    // The CSP reports' limiter, with its own key: both are browser reports of the same size
    if (env.CSP_LIMITER) {
        const key = `client-error:${request.headers.get('CF-Connecting-IP') ?? 'unknown'}`;
        const { success } = await env.CSP_LIMITER.limit({ key });
        if (!success) return done();
    }
    try {
        const raw = await readCapped(request, MAX_BODY_BYTES);
        const report = raw === null ? null : parseClientError(raw);
        if (report) {
            if (report.file !== 'unknown' && !(await isPublishedScript(report.file, env))) {
                report.file = 'unknown';
            }
            recordClientError(env, report);
        }
    } catch {
        // Not a report we can read
    }
    return done();
}
