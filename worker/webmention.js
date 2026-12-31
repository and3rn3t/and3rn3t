/**
 * Receiving Webmentions (#457, W3C Webmention): another site says one of its pages links to a
 * post here.
 *
 * POST /webmention (form: source, target) checks only what it can without fetching anything (both
 * are http(s), the target is a published post, the source is a named site somewhere else and not
 * blocked, and the queue has room), stores the mention as pending in D1 and answers 202. Its own
 * cron (`WEBMENTION_CRON`, `processMentions`) then fetches each source, confirms it still links to
 * the post, and keeps the author, a short plain-text excerpt, the date and the kind (reply, like,
 * repost or mention). A verified mention is checked again a week later; a source that stops
 * linking, or is gone, takes its mention down.
 *
 * GET /webmentions (optional ?target=<post URL>) lists the verified and approved mentions, newest
 * first, and how many verified ones wait for approval. The daily data workflow copies them into the
 * site, and a post page asks for newer ones.
 *
 * Approval (#476): a site's first verified mention waits until `pnpm webmention:approve` (the weekly
 * digest says how many are waiting). Once a site has an approved mention, its later ones are
 * approved as they are verified.
 *
 * Bounded everywhere (#475, #476, #477): a source is a site name on the default port with no
 * credentials, and every redirect is checked the same way; only an HTML page is read, and only the
 * first MAX_SOURCE_BYTES of it; a check is counted before it starts, so one that never finishes is
 * given up after MAX_ATTEMPTS; the pending queue has a size limit overall and per site; a mention
 * sent again is checked again at most once a day; rejected rows are deleted after a week; a blocked
 * host's mentions come down at the next run and are never listed.
 *
 * Off unless WEBMENTIONS_RECEIVE is "on". Workers-compatible: no Node built-ins.
 */

import { cacheableJson, corsHeaders, guardGet, methodNotAllowed, readCapped } from './http.js';
import { SITE_HOST, SITE_ORIGIN, loadPosts } from './site-data.js';
import { parseSource } from './webmention-parse.js';
import BLOCKLIST from './webmention-blocklist.json';

export const WEBMENTION_ENDPOINT = `${SITE_ORIGIN}/api/webmention`;
/** Its own cron (cloudflare.config.ts), so a slow check can never hold up the probe or the snapshots. */
export const WEBMENTION_CRON = '2-57/5 * * * *';
const MAX_BODY_BYTES = 4096;
export const MAX_SOURCE_BYTES = 512 * 1024;
const MAX_URL = 2000;
const FETCH_TIMEOUT_MS = 10_000;
const MAX_REDIRECTS = 3;
/** Mentions checked per cron run (every 5 minutes): plenty, and bounded. */
export const BATCH = 5;
/** Checks started for one mention before it is given up. */
export const MAX_ATTEMPTS = 3;
/** Mentions waiting to be checked, in all and from one site, before new ones are refused. */
export const MAX_PENDING = 50;
export const MAX_PENDING_PER_SITE = 5;
const DAY_MS = 86_400_000;
const RECHECK_DAYS = 7;
/** Rejected and taken-down rows are kept this long, then deleted. */
const KEEP_DAYS = 7;
/** The reason a mention taken down by hand carries (scripts/webmention-remove.mjs writes it). */
export const REMOVED_REASON = 'Removed by hand.';
const USER_AGENT = 'andernet.dev Webmention receiver (+https://andernet.dev/)';
const POST_PATH = /^\/posts\/[a-z0-9-]+\/$/;
const HTML_TYPE = /^(?:text\/html|application\/xhtml\+xml)\b/i;

/** "https://blog.example/": what makes two sources the same site, for queue limits and approval. */
const siteOf = source => {
    const { protocol, host } = new URL(source);
    return `${protocol}//${host}/`;
};

const text = (body, status, request, headers = {}) =>
    new Response(body, {
        status,
        headers: {
            'Content-Type': 'text/plain; charset=utf-8',
            ...corsHeaders(request),
            ...headers,
        },
    });

/** A host on the blocklist, or under one of its domains. */
export function isBlocked(host, blocklist = BLOCKLIST.hosts) {
    const name = host.toLowerCase();
    return blocklist.some(blocked => name === blocked || name.endsWith(`.${blocked}`));
}

const hostOf = url => {
    try {
        return new URL(url).hostname;
    } catch {
        return '';
    }
};

/**
 * Why an address may not be a source (or a page a source redirects to), or null when it may: an
 * http(s) URL for a site name, on the default port, with no user name or password, and not this
 * site or a site under its domain.
 * @param {string} url
 * @returns {string | null}
 */
export function sourceProblem(url) {
    let parsed;
    try {
        parsed = new URL(url);
    } catch {
        return 'The source must be a URL.';
    }
    if (!/^https?:$/.test(parsed.protocol)) return 'The source must be an http(s) URL.';
    if (parsed.username || parsed.password) {
        return 'The source must not carry a user name or password.';
    }
    // The URL parser drops a default port, so any port left is not one
    if (parsed.port) return 'The source must be on the default port.';
    const host = parsed.hostname.toLowerCase().replace(/\.$/, '');
    // The parser writes every IPv4 form as dotted digits, and an IPv6 address in brackets
    if (host.startsWith('[') || /^[\d.]+$/.test(host) || !host.includes('.')) {
        return 'The source must be a site name, not an address.';
    }
    if (host === SITE_HOST || host.endsWith(`.${SITE_HOST}`)) {
        return 'The source must be another site.';
    }
    return null;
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
    const problem = sourceProblem(source);
    if (problem) return { ok: false, error: problem };
    from.hash = '';
    return { ok: true, source: from.href, target: `${SITE_ORIGIN}${path}` };
}

/**
 * Whether the target is a post the site publishes. Without the ASSETS binding (local dev, tests)
 * or when the list cannot be read, every post-shaped address passes: the cron still rejects a
 * mention of a page that does not exist, it just costs a check.
 */
async function isPublishedPost(target, env) {
    if (!env.ASSETS) return true;
    try {
        const posts = await loadPosts(env);
        return posts.some(post => `${SITE_ORIGIN}/posts/${post.slug}/` === target);
    } catch (err) {
        console.warn('[webmention] could not read the posts:', err?.message ?? err);
        return true;
    }
}

/** How full the queue is: pending mentions in all, and from the source's own site. */
async function queueFill(db, source) {
    const prefix = siteOf(source);
    const { results } = await db
        .prepare(
            `SELECT COUNT(*) AS pending, COALESCE(SUM(substr(source, 1, length(?1)) = ?1), 0) AS site
             FROM mentions WHERE checked_at IS NULL AND attempts < ?2`
        )
        .bind(prefix, MAX_ATTEMPTS)
        .all();
    return { pending: Number(results[0]?.pending ?? 0), site: Number(results[0]?.site ?? 0) };
}

/**
 * POST /webmention
 * @param {Request} request
 * @param {{ WEBMENTIONS_RECEIVE?: string, WEBMENTIONS_DB?: D1Database, WEBMENTION_LIMITER?: { limit: Function }, ASSETS?: object }} env
 * @param {{ now?: Date }} [options]
 */
export async function handleWebmention(request, env, { now = new Date() } = {}) {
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
    if (!(await isPublishedPost(checked.target, env))) {
        return text('The target is not a post on this site.', 400, request);
    }

    // A blocked source gets the same answer and is never stored or fetched
    if (isBlocked(hostOf(checked.source))) {
        return text('Accepted. It will be checked within a few minutes.', 202, request);
    }
    const fill = await queueFill(env.WEBMENTIONS_DB, checked.source);
    if (fill.pending >= MAX_PENDING) {
        return text('Too many Webmentions are waiting; try again later.', 503, request, {
            'Retry-After': '3600',
        });
    }
    if (fill.site >= MAX_PENDING_PER_SITE) {
        return text(
            'Too many Webmentions from this site are waiting; try again later.',
            429,
            request,
            {
                'Retry-After': '3600',
            }
        );
    }
    // Sent again: checked again, but at most once a day, and never one taken down by hand (a
    // verified mention stays up until it is checked)
    await env.WEBMENTIONS_DB.prepare(
        `INSERT INTO mentions (source, target, status, received_at) VALUES (?1, ?2, 'pending', ?3)
         ON CONFLICT (source, target) DO UPDATE SET received_at = excluded.received_at,
           checked_at = NULL,
           attempts = 0,
           status = CASE WHEN status = 'verified' THEN 'verified' ELSE 'pending' END
         WHERE mentions.received_at < ?4 AND mentions.reason IS NOT ?5`
    )
        .bind(
            checked.source,
            checked.target,
            now.toISOString(),
            new Date(now.getTime() - DAY_MS).toISOString(),
            REMOVED_REASON
        )
        .run();
    return text('Accepted. It will be checked within a few minutes.', 202, request);
}

/** Read at most MAX_SOURCE_BYTES of a body as text. */
async function readSome(body) {
    const reader = body.getReader();
    const chunks = [];
    let size = 0;
    while (size < MAX_SOURCE_BYTES) {
        const { done, value } = await reader.read();
        if (done) break;
        chunks.push(value);
        size += value.byteLength;
    }
    reader.cancel().catch(() => {});
    const text = await new Blob(chunks).text();
    return text.length > MAX_SOURCE_BYTES ? text.slice(0, MAX_SOURCE_BYTES) : text;
}

/**
 * Fetch a source page: its status and up to MAX_SOURCE_BYTES of its HTML, or a `problem` that
 * says why it was not read. Redirects are followed by hand, at most MAX_REDIRECTS, and each
 * address is held to the rules of a source (sourceProblem), so a source cannot send the check to
 * an address, a port or this site.
 */
async function fetchSource(source, fetcher) {
    const signal = AbortSignal.timeout(FETCH_TIMEOUT_MS);
    let url = source;
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
        const response = await fetcher(url, {
            headers: { 'User-Agent': USER_AGENT, Accept: 'text/html' },
            redirect: 'manual',
            signal,
        });
        const location = response.headers.get('Location');
        if (response.status >= 300 && response.status < 400 && location) {
            response.body?.cancel();
            let next;
            try {
                next = new URL(location, url).href;
            } catch {
                return { status: response.status, html: '', problem: 'It redirects nowhere.' };
            }
            const problem = sourceProblem(next);
            if (problem) {
                return { status: response.status, html: '', problem: `It redirects: ${problem}` };
            }
            url = next;
            continue;
        }
        if (!response.ok || !response.body) {
            response.body?.cancel();
            return { status: response.status, html: '' };
        }
        if (!HTML_TYPE.test(response.headers.get('Content-Type') ?? '')) {
            response.body.cancel();
            return {
                status: response.status,
                html: '',
                problem: 'The source is not an HTML page.',
            };
        }
        return { status: response.status, html: await readSome(response.body) };
    }
    return { status: 0, html: '', problem: 'The source redirects too many times.' };
}

/**
 * What a check of one mention found.
 * @returns {Promise<{ status: string, reason: string | null, entry: object | null }>}
 */
export async function checkMention(mention, fetcher = fetch) {
    const wasVerified = mention.status === 'verified';
    let page;
    try {
        page = await fetchSource(mention.source, fetcher);
    } catch {
        // A network failure says nothing about the mention: a verified one stays up
        return {
            status: wasVerified ? 'verified' : 'rejected',
            reason: 'The source could not be fetched.',
            entry: null,
        };
    }
    if (page.problem) {
        return { status: wasVerified ? 'deleted' : 'rejected', reason: page.problem, entry: null };
    }
    if (page.status === 404 || page.status === 410) {
        return {
            status: wasVerified ? 'deleted' : 'rejected',
            reason: `The source answered ${page.status}.`,
            entry: null,
        };
    }
    if (page.status >= 400) {
        return {
            status: wasVerified ? 'verified' : 'rejected',
            reason: `The source answered ${page.status}.`,
            entry: null,
        };
    }
    const entry = parseSource(page.html, mention.source, mention.target);
    if (!entry.links) {
        return {
            status: wasVerified ? 'deleted' : 'rejected',
            reason: 'The source does not link to the target.',
            entry: null,
        };
    }
    return { status: 'verified', reason: null, entry };
}

/**
 * Housekeeping before a run: delete rejected and taken-down rows (not those taken down by hand,
 * which must stay so they are not taken again) and given-up ones after KEEP_DAYS, and take down
 * the mentions of a host that is now on the blocklist.
 */
async function tidy(db, now, blocklist) {
    const cutoff = new Date(now.getTime() - KEEP_DAYS * DAY_MS).toISOString();
    await db
        .prepare(
            `DELETE FROM mentions WHERE
               (status IN ('rejected', 'deleted') AND reason IS NOT ?1 AND checked_at < ?2)
               OR (checked_at IS NULL AND attempts >= ?3 AND received_at < ?2)`
        )
        .bind(REMOVED_REASON, cutoff, MAX_ATTEMPTS)
        .run();
    if (!blocklist.length) return;
    const { results } = await db
        .prepare("SELECT id, source FROM mentions WHERE status IN ('verified', 'pending')")
        .all();
    for (const row of results) {
        if (!isBlocked(hostOf(row.source), blocklist)) continue;
        await db
            .prepare(
                "UPDATE mentions SET status = 'deleted', reason = ?1, checked_at = ?2 WHERE id = ?3"
            )
            .bind('The source is blocked.', now.toISOString(), row.id)
            .run();
    }
}

/**
 * Check the mentions that are due: new or sent again (fewest attempts first), then verified ones a
 * week after their last check. Called by WEBMENTION_CRON.
 * @param {{ WEBMENTIONS_DB?: D1Database, WEBMENTIONS_RECEIVE?: string }} env
 * @param {{ fetcher?: typeof fetch, now?: Date, blocklist?: string[] }} [options]
 */
export async function processMentions(
    env,
    { fetcher = fetch, now = new Date(), blocklist = BLOCKLIST.hosts } = {}
) {
    if (!env.WEBMENTIONS_DB || env.WEBMENTIONS_RECEIVE !== 'on') return 0;
    const db = env.WEBMENTIONS_DB;
    const nowIso = now.toISOString();
    await tidy(db, now, blocklist);
    const weekAgo = new Date(now.getTime() - RECHECK_DAYS * DAY_MS).toISOString();
    const { results } = await db
        .prepare(
            `SELECT id, source, target, status FROM mentions
             WHERE (checked_at IS NULL AND attempts < ?1) OR (status = 'verified' AND checked_at < ?2)
             ORDER BY attempts, received_at LIMIT ?3`
        )
        .bind(MAX_ATTEMPTS, weekAgo, BATCH)
        .all();
    for (const mention of results) {
        // Counted before the check, so a check that is stopped part-way still counts (#475). A
        // verified one is stamped too, so it waits a week either way
        await db
            .prepare(
                `UPDATE mentions SET attempts = attempts + 1,
                   checked_at = CASE WHEN status = 'verified' THEN ?1 ELSE checked_at END
                 WHERE id = ?2`
            )
            .bind(nowIso, mention.id)
            .run();
        const { status, reason, entry } = await checkMention(mention, fetcher);
        // A verified mention is approved at once if its site already has an approved one (#476)
        const update = entry
            ? db
                  .prepare(
                      `UPDATE mentions SET status = ?1, reason = NULL, checked_at = ?2, kind = ?3,
                         author_name = ?4, author_url = ?5, content = ?6, published = ?7,
                         approved_at = COALESCE(approved_at, CASE WHEN EXISTS (
                           SELECT 1 FROM mentions AS other WHERE other.approved_at IS NOT NULL
                             AND substr(other.source, 1, length(?9)) = ?9
                         ) THEN ?2 END)
                       WHERE id = ?8`
                  )
                  .bind(
                      status,
                      nowIso,
                      entry.kind,
                      entry.authorName,
                      entry.authorUrl,
                      entry.content,
                      entry.published,
                      mention.id,
                      siteOf(mention.source)
                  )
            : db
                  .prepare(
                      'UPDATE mentions SET status = ?1, reason = ?2, checked_at = ?3 WHERE id = ?4'
                  )
                  .bind(status, reason, nowIso, mention.id);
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
 * GET /webmentions. Only approved mentions are listed, and `awaiting` counts the verified ones that
 * wait for approval (a number only: what they say is not published until approved). A blocked
 * host's mentions are left out at once, before the cron takes them down.
 * @param {Request} request
 * @param {{ WEBMENTIONS_DB?: D1Database }} env
 * @param {{ blocklist?: string[] }} [options]
 */
export async function handleWebmentions(request, env, { blocklist = BLOCKLIST.hosts } = {}) {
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
    const listed = "status = 'verified' AND approved_at IS NOT NULL";
    const query = target
        ? env.WEBMENTIONS_DB.prepare(
              `SELECT * FROM mentions WHERE ${listed} AND target = ?1 ORDER BY received_at DESC LIMIT 200`
          ).bind(target)
        : env.WEBMENTIONS_DB.prepare(
              `SELECT * FROM mentions WHERE ${listed} ORDER BY received_at DESC LIMIT 500`
          );
    const [{ results }, waiting] = await Promise.all([
        query.all(),
        env.WEBMENTIONS_DB.prepare(
            "SELECT source FROM mentions WHERE status = 'verified' AND approved_at IS NULL"
        ).all(),
    ]);
    const visible = row => !isBlocked(hostOf(row.source), blocklist);
    const mentions = results.filter(visible).map(publicMention);
    const awaiting = waiting.results.filter(visible).length;
    const response = cacheableJson({ target, mentions, awaiting }, 300);
    for (const [name, value] of Object.entries(corsHeaders(request))) {
        response.headers.set(name, value);
    }
    return response;
}
