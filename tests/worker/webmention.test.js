// @vitest-environment node
/**
 * Receiving Webmentions (worker/webmention.js, worker/webmention-parse.js, #457). D1 is played by
 * Node's own SQLite with the real migration, so the SQL the Worker runs is the SQL tested.
 */
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';

import { parseSource, plainText, sameTarget } from '../../worker/webmention-parse.js';
import {
    BATCH,
    handleWebmention,
    handleWebmentions,
    isBlocked,
    processMentions,
    validateMention,
} from '../../worker/webmention.js';

const POST = 'https://andernet.dev/posts/how-this-site-works/';
const SOURCE = 'https://blog.example/notes/1';

/** A D1Database over an in-memory SQLite: prepare(sql).bind(...).run() / .all(). */
function d1() {
    const db = new DatabaseSync(':memory:');
    db.exec(readFileSync('migrations/0001_webmentions.sql', 'utf8'));
    const statement = (sql, args = []) => ({
        bind: (...values) => statement(sql, values),
        run: async () => db.prepare(sql).run(...args),
        all: async () => ({
            results: db
                .prepare(sql)
                .all(...args)
                .map(row => ({ ...row })),
        }),
    });
    return {
        prepare: sql => statement(sql),
        rows: () => db.prepare('SELECT * FROM mentions').all(),
    };
}

const envWith = (extra = {}) => ({ WEBMENTIONS_RECEIVE: 'on', WEBMENTIONS_DB: d1(), ...extra });
const post = (body, headers = {}) =>
    new Request('https://andernet.dev/api/webmention', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', ...headers },
        body: typeof body === 'string' ? body : new URLSearchParams(body),
    });
const page = html => async () => new Response(html, { headers: { 'Content-Type': 'text/html' } });

describe('validateMention', () => {
    it('takes a post as the target, with or without its trailing slash', () => {
        expect(validateMention(`${SOURCE}#top`, POST.slice(0, -1))).toEqual({
            ok: true,
            source: SOURCE,
            target: POST,
        });
    });

    it.each([
        [null, POST, 'required'],
        [SOURCE, 'https://other.example/posts/x/', 'must be on andernet.dev'],
        [SOURCE, 'https://andernet.dev/radar/', 'must be a post'],
        ['ftp://blog.example/x', POST, 'http(s)'],
        ['not a url', POST, 'must be URLs'],
        ['https://andernet.dev/posts/a/', POST, 'another site'],
    ])('refuses %s → %s', (source, target, error) => {
        const result = validateMention(source, target);
        expect(result.ok).toBe(false);
        expect(result.error).toContain(error);
    });

    it('blocks a listed host and its subdomains', () => {
        expect(isBlocked('spam.example', ['spam.example'])).toBe(true);
        expect(isBlocked('a.spam.example', ['spam.example'])).toBe(true);
        expect(isBlocked('notspam.example', ['spam.example'])).toBe(false);
    });
});

describe('POST /webmention', () => {
    it('stores a valid mention as pending and answers 202', async () => {
        const env = envWith();
        const response = await handleWebmention(post({ source: SOURCE, target: POST }), env);
        expect(response.status).toBe(202);
        expect(env.WEBMENTIONS_DB.rows()).toMatchObject([
            { source: SOURCE, target: POST, status: 'pending', checked_at: null },
        ]);
    });

    it('answers 400 with the reason for a bad target, and stores nothing', async () => {
        const env = envWith();
        const response = await handleWebmention(
            post({ source: SOURCE, target: 'https://andernet.dev/' }),
            env
        );
        expect(response.status).toBe(400);
        expect(await response.text()).toContain('must be a post');
        expect(env.WEBMENTIONS_DB.rows()).toEqual([]);
    });

    it('wants a form body', async () => {
        const response = await handleWebmention(
            post(JSON.stringify({ source: SOURCE, target: POST }), {
                'Content-Type': 'application/json',
            }),
            envWith()
        );
        expect(response.status).toBe(400);
    });

    it('is a 404 unless switched on', async () => {
        const response = await handleWebmention(
            post({ source: SOURCE, target: POST }),
            envWith({ WEBMENTIONS_RECEIVE: '' })
        );
        expect(response.status).toBe(404);
    });

    it('answers 429 past the rate limit', async () => {
        const env = envWith({ WEBMENTION_LIMITER: { limit: async () => ({ success: false }) } });
        expect((await handleWebmention(post({ source: SOURCE, target: POST }), env)).status).toBe(
            429
        );
    });

    it('keeps a verified mention up when it is sent again, and checks it again', async () => {
        const env = envWith();
        await handleWebmention(post({ source: SOURCE, target: POST }), env);
        await processMentions(env, { fetcher: page(`<a href="${POST}">x</a>`) });
        expect(env.WEBMENTIONS_DB.rows()[0].status).toBe('verified');
        await handleWebmention(post({ source: SOURCE, target: POST }), env);
        expect(env.WEBMENTIONS_DB.rows()).toMatchObject([{ status: 'verified', checked_at: null }]);
    });
});

describe('processMentions', () => {
    const entry = `<article class="h-entry">
        <a class="p-author h-card" href="https://blog.example/"><span class="p-name">Sam Example</span></a>
        <time class="dt-published" datetime="2026-12-06T10:00:00Z">6 Dec</time>
        <div class="e-content"><p>Great write-up of <a class="u-in-reply-to" href="${POST}">this</a> &amp; more.</p><script>bad()</script></div>
      </article>`;

    it('verifies a source that links to the post, keeping plain text only', async () => {
        const env = envWith();
        await handleWebmention(post({ source: SOURCE, target: POST }), env);
        expect(await processMentions(env, { fetcher: page(entry) })).toBe(1);
        expect(env.WEBMENTIONS_DB.rows()[0]).toMatchObject({
            status: 'verified',
            kind: 'reply',
            author_name: 'Sam Example',
            author_url: 'https://blog.example/',
            content: 'Great write-up of this & more.',
            published: '2026-12-06T10:00:00Z',
        });
        // Nothing is due any more
        expect(await processMentions(env, { fetcher: page(entry) })).toBe(0);
    });

    it('rejects a source that does not link to the post', async () => {
        const env = envWith();
        await handleWebmention(post({ source: SOURCE, target: POST }), env);
        await processMentions(env, { fetcher: page('<a href="https://andernet.dev/">home</a>') });
        expect(env.WEBMENTIONS_DB.rows()[0]).toMatchObject({
            status: 'rejected',
            reason: 'The source does not link to the target.',
        });
    });

    it('takes a verified mention down a week later if the source is gone, but not for a network failure', async () => {
        const env = envWith();
        await handleWebmention(post({ source: SOURCE, target: POST }), env);
        await processMentions(env, { fetcher: page(entry), now: new Date('2026-12-01T00:00:00Z') });
        await processMentions(env, {
            fetcher: async () => {
                throw new Error('down');
            },
            now: new Date('2026-12-09T00:00:00Z'),
        });
        expect(env.WEBMENTIONS_DB.rows()[0].status).toBe('verified');
        await processMentions(env, {
            fetcher: async () => new Response('gone', { status: 410 }),
            now: new Date('2026-12-17T00:00:00Z'),
        });
        expect(env.WEBMENTIONS_DB.rows()[0].status).toBe('deleted');
    });

    it(`checks at most ${BATCH} a run`, async () => {
        const env = envWith();
        for (let i = 0; i < BATCH + 2; i += 1) {
            await handleWebmention(post({ source: `${SOURCE}?n=${i}`, target: POST }), env);
        }
        expect(await processMentions(env, { fetcher: page(entry) })).toBe(BATCH);
        expect(await processMentions(env, { fetcher: page(entry) })).toBe(2);
    });
});

describe('GET /webmentions', () => {
    it('lists only verified mentions, for one post or all', async () => {
        const env = envWith();
        await handleWebmention(post({ source: SOURCE, target: POST }), env);
        await handleWebmention(post({ source: 'https://other.example/', target: POST }), env);
        await processMentions(env, {
            fetcher: async url => page(url === SOURCE ? `<a href="${POST}">x</a>` : 'no link')(),
        });
        const response = await handleWebmentions(
            new Request(`https://andernet.dev/api/webmentions?target=${encodeURIComponent(POST)}`),
            env
        );
        const body = await response.json();
        expect(response.headers.get('Cache-Control')).toBe('public, max-age=300');
        expect(body.target).toBe(POST);
        expect(body.mentions).toHaveLength(1);
        expect(body.mentions[0]).toMatchObject({
            source: SOURCE,
            kind: 'mention',
            author: { name: null, url: null },
        });
        const all = await (
            await handleWebmentions(new Request('https://andernet.dev/api/webmentions'), env)
        ).json();
        expect(all.mentions).toHaveLength(1);
    });
});

describe('parseSource', () => {
    it('finds the link even without microformats, and ignores links in comments', () => {
        expect(
            parseSource(`<p><a href="${POST.slice(0, -1)}">it</a></p>`, SOURCE, POST).links
        ).toBe(true);
        expect(parseSource(`<!-- <a href="${POST}">it</a> -->`, SOURCE, POST).links).toBe(false);
        expect(
            parseSource(`<a href="/posts/how-this-site-works/">relative</a>`, SOURCE, POST).links
        ).toBe(false);
    });

    it('reads a like, and an author given as plain text', () => {
        const html = `<div class="h-entry"><span class="p-author">Ana</span> liked <a class="u-like-of" href="${POST}">this</a></div>`;
        expect(parseSource(html, SOURCE, POST)).toMatchObject({
            kind: 'like',
            authorName: 'Ana',
            authorUrl: null,
        });
    });

    it('clips long content and keeps no markup', () => {
        const html = `<div class="h-entry"><div class="e-content">${'word '.repeat(200)}<a href="${POST}">x</a></div></div>`;
        const { content } = parseSource(html, SOURCE, POST);
        expect(content.length).toBe(280);
        expect(content.endsWith('…')).toBe(true);
        expect(plainText('<b>a</b><<i>i>b</i>')).not.toContain('<i>');
    });

    it('treats a trailing slash and a fragment as the same target', () => {
        expect(sameTarget(`${POST}#comments`, POST.slice(0, -1))).toBe(true);
        expect(sameTarget('https://andernet.dev/posts/other/', POST)).toBe(false);
    });
});
