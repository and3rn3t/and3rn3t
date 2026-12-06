/**
 * Receiving Webmentions (#457, W3C Webmention): another site says one of its pages links to a
 * post here.
 *
 * POST /webmention (form: source, target) checks only what it can without fetching anything (both
 * are http(s), the target is a post on this site, the source is somewhere else and not blocked),
 * stores the mention as pending in D1 and answers 202. The cron (`processMentions`) then fetches
 * each source, confirms it still links to the post, and keeps the author, a short plain-text
 * excerpt, the date and the kind (reply, like, repost or mention). A verified mention is checked
 * again a week later; a source that stops linking, or is gone, takes its mention down.
 *
 * GET /webmentions (optional ?target=<post URL>) lists the verified mentions, newest first. The
 * daily data workflow copies them into the site, and a post page asks for newer ones.
 *
 * Off unless WEBMENTIONS_RECEIVE is "on". Workers-compatible: no Node built-ins.
 */

import { cacheableJson, corsHeaders, guardGet, methodNotAllowed, readCapped } from './http.js';
import { SITE_HOST, SITE_ORIGIN } from './site-data.js';
import { parseSource } from './webmention-parse.js';
import BLOCKLIST from './webmention-blocklist.json';

export const WEBMENTION_ENDPOINT = `${SITE_ORIGIN}/api/webmention`;
const MAX_BODY_BYTES = 4096;
const MAX_SOURCE_BYTES = 1_000_000;
const MAX_URL = 2000;
const FETCH_TIMEOUT_MS = 10_000;
/** Mentions checked per cron run (every 5 minutes): plenty, and bounded. */
export const BATCH = 5;
const RECHECK_DAYS = 7;
const USER_AGENT = 'andernet.dev Webmention receiver (+https://andernet.dev/)';
const POST_PATH = /^\/posts\/[a-z0-9-]+\/$/;

const text = (body, status, request) =>
    new Response(body, {
        status,
        headers: { 'Content-Type': 'text/plain; charset=utf-8', ...corsHeaders(request) },
    });

/** A host on the blocklist, or under one of its domains. */
export function isBlocked(host, blocklist = BLOCKLIST.hosts) {
    const name = host.toLowerCase();
    return blocklist.some(blocked => name === blocked || name.endsWith(`.${blocked}`));
}

/**
 * What a sender sent, checked without fetching anything.
 * @param {string | null} source
 * @param {string | null} target
 * @returns {{ ok: true, source: string, target: string } | { ok: false, error: string }}
 */
export function validateMention(source, target) {
    if (!source || !target) return { ok: false, error: 'Both source and target are required.' };
    if (source.length > MAX_URL || target.length > MAX_URL) {
        return { ok: false, error: 'The source or target is too long.' };
    }
    let from;
    let to;
    try {
        from = new URL(source);
        to = new URL(target);
    } catch {
        return { ok: false, error: 'The source and target must be URLs.' };
    }
    if (!/^https?:$/.test(from.protocol) || !/^https?:$/.test(to.protocol)) {
        return { ok: false, error: 'The source and target must be http(s) URLs.' };
    }
    if (to.host !== SITE_HOST) return { ok: false, error: `The target must be on ${SITE_HOST}.` };
    // Posts take mentions; a post's address without its trailing slash is the same post
    const path = to.pathname.endsWith('/') ? to.pathname : `${to.pathname}/`;
    if (!POST_PATH.test(path)) {
        return {
            ok: false,
            error: 'The target must be a post: https://andernet.dev/posts/<slug>/',
        };
    }
    if (from.host === SITE_HOST) return { ok: false, error: 'The source must be another site.' };
    from.hash = '';
    return { ok: true, source: from.href, target: `${SITE_ORIGIN}${path}` };
}

/**
 * POST /webmention
 * @param {Request} request
 * @param {{ WEBMENTIONS_RECEIVE?: string, WEBMENTIONS_DB?: D1Database, WEBMENTION_LIMITER?: { limit: Function } }} env
 */
export async function handleWebmention(request, env) {
    if (env.WEBMENTIONS_RECEIVE !== 'on') return text('Not found', 404, request);
    if (request.method !== 'POST') return methodNotAllowed(request, 'POST');
    const type = request.headers.get('Content-Type') ?? '';
    if (!type.startsWith('application/x-www-form-urlencoded')) {
        return text('Send source and target as application/x-www-form-urlencoded.', 400, request);
    }
    if (env.WEBMENTION_LIMITER) {
        const key = `webmention:${request.headers.get('CF-Connecting-IP') ?? 'unknown'}`;
        const { success } = await env.WEBMENTION_LIMITER.limit({ key });
        if (!success) return text('Too many Webmentions; try again in a minute.', 429, request);
    }
    const raw = await readCapped(request, MAX_BODY_BYTES);
    if (raw === null) return text('The request is too large.', 413, request);
    const form = new URLSearchParams(raw);
    const checked = validateMention(form.get('source'), form.get('target'));
    if (!checked.ok) return text(checked.error, 400, request);
    if (!env.WEBMENTIONS_DB) return text('Webmentions are not available right now.', 503, request);

    // A blocked source gets the same answer and is never stored or fetched
    if (!isBlocked(new URL(checked.source).host)) {
        // Sent again: checked again (a verified mention stays up until then)
        await env.WEBMENTIONS_DB.prepare(
            `INSERT INTO mentions (source, target, status, received_at) VALUES (?1, ?2, 'pending', ?3)
             ON CONFLICT (source, target) DO UPDATE SET received_at = excluded.received_at,
               checked_at = NULL,
               status = CASE WHEN status = 'verified' THEN 'verified' ELSE 'pending' END`
        )
            .bind(checked.source, checked.target, new Date().toISOString())
            .run();
    }
    return text('Accepted. It will be checked within a few minutes.', 202, request);
}

/** Fetch a source page: its status and up to MAX_SOURCE_BYTES of its HTML. */
async function fetchSource(source, fetcher) {
    const response = await fetcher(source, {
        headers: { 'User-Agent': USER_AGENT, Accept: 'text/html' },
        redirect: 'follow',
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
    if (!response.ok || !response.body) {
        response.body?.cancel();
        return { status: response.status, html: '' };
    }
    const reader = response.body.getReader();
    const chunks = [];
    let size = 0;
    while (size < MAX_SOURCE_BYTES) {
        const { done, value } = await reader.read();
        if (done) break;
        chunks.push(value);
        size += value.byteLength;
    }
    reader.cancel().catch(() => {});
    return { status: response.status, html: await new Blob(chunks).text() };
}

/**
 * What a check of one mention found.
 * @returns {Promise<{ status: string, reason: string | null, entry: object | null }>}
 */
export async function checkMention(mention, fetcher = fetch) {
    let page;
    try {
        page = await fetchSource(mention.source, fetcher);
    } catch {
        // A network failure says nothing about the mention: a verified one stays up
        const status = mention.status === 'verified' ? 'verified' : 'rejected';
        return { status, reason: 'The source could not be fetched.', entry: null };
    }
    if (page.status === 404 || page.status === 410) {
        return {
            status: mention.status === 'verified' ? 'deleted' : 'rejected',
            reason: `The source answered ${page.status}.`,
            entry: null,
        };
    }
    if (page.status >= 400) {
        const status = mention.status === 'verified' ? 'verified' : 'rejected';
        return { status, reason: `The source answered ${page.status}.`, entry: null };
    }
    const entry = parseSource(page.html, mention.source, mention.target);
    if (!entry.links) {
        return {
            status: mention.status === 'verified' ? 'deleted' : 'rejected',
            reason: 'The source does not link to the target.',
            entry: null,
        };
    }
    return { status: 'verified', reason: null, entry };
}

/**
 * Check the mentions that are due: new or sent again, then verified ones a week after their last
 * check. Called by the 5-minute cron.
 * @param {{ WEBMENTIONS_DB?: D1Database, WEBMENTIONS_RECEIVE?: string }} env
 */
export async function processMentions(env, { fetcher = fetch, now = new Date() } = {}) {
    if (!env.WEBMENTIONS_DB || env.WEBMENTIONS_RECEIVE !== 'on') return 0;
    const weekAgo = new Date(now.getTime() - RECHECK_DAYS * 86_400_000).toISOString();
    const { results } = await env.WEBMENTIONS_DB.prepare(
        `SELECT id, source, target, status FROM mentions
         WHERE checked_at IS NULL OR (status = 'verified' AND checked_at < ?1)
         ORDER BY received_at LIMIT ?2`
    )
        .bind(weekAgo, BATCH)
        .all();
    for (const mention of results) {
        const { status, reason, entry } = await checkMention(mention, fetcher);
        const update = entry
            ? env.WEBMENTIONS_DB.prepare(
                  `UPDATE mentions SET status = ?1, reason = NULL, checked_at = ?2, kind = ?3,
                     author_name = ?4, author_url = ?5, content = ?6, published = ?7 WHERE id = ?8`
              ).bind(
                  status,
                  now.toISOString(),
                  entry.kind,
                  entry.authorName,
                  entry.authorUrl,
                  entry.content,
                  entry.published,
                  mention.id
              )
            : env.WEBMENTIONS_DB.prepare(
                  'UPDATE mentions SET status = ?1, reason = ?2, checked_at = ?3 WHERE id = ?4'
              ).bind(status, reason, now.toISOString(), mention.id);
        await update.run();
    }
    return results.length;
}

/** A stored row in the shape GET /webmentions returns. */
export const publicMention = row => ({
    target: row.target,
    source: row.source,
    kind: row.kind ?? 'mention',
    author: { name: row.author_name ?? null, url: row.author_url ?? null },
    content: row.content ?? null,
    published: row.published ?? null,
    verified: row.checked_at,
});

/**
 * GET /webmentions
 * @param {Request} request
 * @param {{ WEBMENTIONS_DB?: D1Database }} env
 */
export async function handleWebmentions(request, env) {
    const guarded = guardGet(request);
    if (guarded) return guarded;
    const wanted = new URL(request.url).searchParams.get('target');
    let target = null;
    if (wanted) {
        const checked = validateMention('https://example.com/', wanted);
        if (!checked.ok) return text(checked.error, 400, request);
        target = checked.target;
    }
    if (!env.WEBMENTIONS_DB) return text('Webmentions are not available right now.', 503, request);
    const query = target
        ? env.WEBMENTIONS_DB.prepare(
              "SELECT * FROM mentions WHERE status = 'verified' AND target = ?1 ORDER BY received_at DESC LIMIT 200"
          ).bind(target)
        : env.WEBMENTIONS_DB.prepare(
              "SELECT * FROM mentions WHERE status = 'verified' ORDER BY received_at DESC LIMIT 500"
          );
    const { results } = await query.all();
    const response = cacheableJson({ target, mentions: results.map(publicMention) }, 300);
    for (const [name, value] of Object.entries(corsHeaders(request))) {
        response.headers.set(name, value);
    }
    return response;
}
