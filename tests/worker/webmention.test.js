// @vitest-environment node
/**
 * Receiving Webmentions (worker/webmention.js, worker/webmention-parse.js, #457). D1 is played by
 * Node's own SQLite with the real migration, so the SQL the Worker runs is the SQL tested.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it, vi } from 'vitest';

import { WAITING_SQL, approvalSql } from '../../scripts/webmention-approve.mjs';
import { REMOVED_REASON as SCRIPT_REASON, removalSql } from '../../scripts/webmention-remove.mjs';
import { parseSource, plainText, sameTarget } from '../../worker/webmention-parse.js';
import {
    BATCH,
    MAX_ATTEMPTS,
    MAX_PENDING,
    MAX_PENDING_PER_SITE,
    MAX_SOURCE_BYTES,
    REMOVED_REASON,
    WEBMENTION_CRON,
    handleWebmention,
    handleWebmentions,
    isBlocked,
    processMentions,
    validateMention,
} from '../../worker/webmention.js';
import { workerConfig } from './worker-config.js';

const POST = 'https://andernet.dev/posts/how-this-site-works/';
const SOURCE = 'https://blog.example/notes/1';

/** A D1Database over an in-memory SQLite: prepare(sql).bind(...).run() / .all(). */
function d1() {
    const db = new DatabaseSync(':memory:');
    for (const file of readdirSync('migrations')
        .filter(f => f.endsWith('.sql'))
        .sort()) {
        db.exec(readFileSync(`migrations/${file}`, 'utf8'));
    }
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
        rows: () => db.prepare('SELECT * FROM mentions ORDER BY id').all(),
        exec: sql => db.exec(sql),
    };
}

/** What `pnpm webmention:approve <source>` runs, against the test database. */
const approve = (env, source, now = new Date()) =>
    env.WEBMENTIONS_DB.exec(approvalSql(source, now));
const listAll = async (env, options) =>
    (
        await handleWebmentions(new Request('https://andernet.dev/api/webmentions'), env, options)
    ).json();

const envWith = (extra = {}) => ({ WEBMENTIONS_RECEIVE: 'on', WEBMENTIONS_DB: d1(), ...extra });
const post = (body, headers = {}) =>
    new Request('https://andernet.dev/api/webmention', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', ...headers },
        body: typeof body === 'string' ? body : new URLSearchParams(body),
    });
const page = html => async () =>
    new Response(html, { headers: { 'Content-Type': 'text/html; charset=utf-8' } });
const redirect = location => new Response(null, { status: 301, headers: { Location: location } });
/** A fetch that never answers: the invocation is stopped while it waits. */
const hang = () => new Promise(() => {});
const tick = () => new Promise(resolve => setTimeout(resolve, 0));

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

    it.each([
        ['http://203.0.113.5/x', 'not an address'],
        ['http://[::1]/x', 'not an address'],
        ['http://2130706433/x', 'not an address'],
        ['http://localhost/x', 'not an address'],
        ['https://blog.example:8443/x', 'default port'],
        ['https://user:pw@blog.example/x', 'user name or password'],
        ['https://blog.andernet.dev/x', 'another site'],
        ['https://andernet.dev./x', 'another site'],
    ])('refuses the source %s', (source, error) => {
        const result = validateMention(source, POST);
        expect(result.ok).toBe(false);
        expect(result.error).toContain(error);
    });

    it('takes a source on its default port written out', () => {
        expect(validateMention('https://blog.example:443/x', POST)).toMatchObject({
            ok: true,
            source: 'https://blog.example/x',
        });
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

    it('keeps a verified mention up when it is sent again, and checks it again, at most once a day', async () => {
        const env = envWith();
        const day1 = new Date('2026-12-01T00:00:00Z');
        await handleWebmention(post({ source: SOURCE, target: POST }), env, { now: day1 });
        await processMentions(env, { fetcher: page(`<a href="${POST}">x</a>`), now: day1 });
        expect(env.WEBMENTIONS_DB.rows()[0].status).toBe('verified');
        // The same hour: nothing changes
        await handleWebmention(post({ source: SOURCE, target: POST }), env, { now: day1 });
        expect(env.WEBMENTIONS_DB.rows()[0].checked_at).not.toBeNull();
        // The next day: due again, still up meanwhile
        await handleWebmention(post({ source: SOURCE, target: POST }), env, {
            now: new Date('2026-12-02T01:00:00Z'),
        });
        expect(env.WEBMENTIONS_DB.rows()).toMatchObject([
            { status: 'verified', checked_at: null, attempts: 0 },
        ]);
    });

    it('refuses a target that is not a published post, when it can read the list', async () => {
        const ASSETS = {
            fetch: async () =>
                new Response(
                    JSON.stringify({ posts: [{ slug: 'how-this-site-works', date: '2026-01-01' }] })
                ),
        };
        const env = envWith({ ASSETS });
        const missing = await handleWebmention(
            post({ source: SOURCE, target: 'https://andernet.dev/posts/no-such-post/' }),
            env
        );
        expect(missing.status).toBe(400);
        expect(await missing.text()).toContain('not a post on this site');
        expect((await handleWebmention(post({ source: SOURCE, target: POST }), env)).status).toBe(
            202
        );
    });

    it(`holds at most ${MAX_PENDING_PER_SITE} waiting from one site`, async () => {
        const env = envWith();
        for (let i = 0; i < MAX_PENDING_PER_SITE; i += 1) {
            const response = await handleWebmention(
                post({ source: `${SOURCE}?n=${i}`, target: POST }),
                env
            );
            expect(response.status).toBe(202);
        }
        const refused = await handleWebmention(
            post({ source: `${SOURCE}?n=x`, target: POST }),
            env
        );
        expect(refused.status).toBe(429);
        expect(refused.headers.get('Retry-After')).toBe('3600');
        // Another site still gets in
        expect(
            (await handleWebmention(post({ source: 'https://other.example/a', target: POST }), env))
                .status
        ).toBe(202);
    });

    it(`holds at most ${MAX_PENDING} waiting in all`, async () => {
        const env = envWith();
        for (let i = 0; i < MAX_PENDING; i += 1) {
            await handleWebmention(
                post({ source: `https://site${i}.example/`, target: POST }),
                env
            );
        }
        const refused = await handleWebmention(
            post({ source: 'https://late.example/', target: POST }),
            env
        );
        expect(refused.status).toBe(503);
        expect(env.WEBMENTIONS_DB.rows()).toHaveLength(MAX_PENDING);
    });

    it('never takes again a mention that was removed by hand', async () => {
        const env = envWith();
        await handleWebmention(post({ source: SOURCE, target: POST }), env, {
            now: new Date('2026-12-01T00:00:00Z'),
        });
        env.WEBMENTIONS_DB.exec(removalSql(SOURCE, new Date('2026-12-01T01:00:00Z')));
        await handleWebmention(post({ source: SOURCE, target: POST }), env, {
            now: new Date('2026-12-05T00:00:00Z'),
        });
        expect(env.WEBMENTIONS_DB.rows()).toMatchObject([
            { status: 'deleted', reason: REMOVED_REASON },
        ]);
        // And the weekly tidy keeps it, so it stays refused
        await processMentions(env, { fetcher: page(''), now: new Date('2026-12-30T00:00:00Z') });
        expect(env.WEBMENTIONS_DB.rows()).toHaveLength(1);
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
            await handleWebmention(
                post({ source: `https://blog${i}.example/1`, target: POST }),
                env
            );
        }
        expect(await processMentions(env, { fetcher: page(entry) })).toBe(BATCH);
        expect(await processMentions(env, { fetcher: page(entry) })).toBe(2);
    });
});

describe('processMentions, bounded (#475, #477)', () => {
    const linked = `<a href="${POST}">x</a>`;

    it(`gives a mention up after ${MAX_ATTEMPTS} checks that never finished, and checks newer ones first`, async () => {
        const env = envWith();
        await handleWebmention(post({ source: SOURCE, target: POST }), env, {
            now: new Date('2026-12-01T00:00:00Z'),
        });
        for (let run = 0; run < MAX_ATTEMPTS; run += 1) {
            // The invocation is stopped while the check waits, as a CPU limit would stop it
            processMentions(env, { fetcher: hang });
            await tick();
        }
        expect(env.WEBMENTIONS_DB.rows()[0]).toMatchObject({
            attempts: MAX_ATTEMPTS,
            status: 'pending',
        });
        expect(await processMentions(env, { fetcher: page(linked) })).toBe(0);

        await handleWebmention(post({ source: 'https://other.example/a', target: POST }), env);
        const fetcher = vi.fn(page(linked));
        expect(await processMentions(env, { fetcher })).toBe(1);
        expect(fetcher).toHaveBeenCalledWith('https://other.example/a', expect.anything());
    });

    it('deletes rejected and given-up rows after a week', async () => {
        const env = envWith();
        await handleWebmention(post({ source: SOURCE, target: POST }), env, {
            now: new Date('2026-12-01T00:00:00Z'),
        });
        await processMentions(env, {
            fetcher: page('no link'),
            now: new Date('2026-12-01T00:05:00Z'),
        });
        expect(env.WEBMENTIONS_DB.rows()[0].status).toBe('rejected');
        await processMentions(env, { fetcher: page(''), now: new Date('2026-12-09T00:00:00Z') });
        expect(env.WEBMENTIONS_DB.rows()).toEqual([]);
    });

    it('follows a redirect to another site, checking each address', async () => {
        const env = envWith();
        await handleWebmention(post({ source: SOURCE, target: POST }), env);
        const fetcher = vi.fn(async url =>
            url === SOURCE ? redirect('https://www.blog.example/notes/1') : page(linked)()
        );
        await processMentions(env, { fetcher });
        expect(env.WEBMENTIONS_DB.rows()[0].status).toBe('verified');
        expect(fetcher.mock.calls.map(([, init]) => init.redirect)).toEqual(['manual', 'manual']);
    });

    it.each([
        ['an address', 'http://10.0.0.1/admin', 'not an address'],
        ['this site', POST, 'another site'],
        ['a port', 'https://blog.example:8080/', 'default port'],
    ])(
        'rejects a source that redirects to %s, without following it',
        async (_, location, reason) => {
            const env = envWith();
            await handleWebmention(post({ source: SOURCE, target: POST }), env);
            const fetcher = vi.fn(async () => redirect(location));
            await processMentions(env, { fetcher });
            expect(fetcher).toHaveBeenCalledTimes(1);
            expect(env.WEBMENTIONS_DB.rows()[0]).toMatchObject({ status: 'rejected' });
            expect(env.WEBMENTIONS_DB.rows()[0].reason).toContain(reason);
        }
    );

    it('stops after a few redirects', async () => {
        const env = envWith();
        await handleWebmention(post({ source: SOURCE, target: POST }), env);
        let n = 0;
        await processMentions(env, {
            fetcher: async () => redirect(`https://hop${(n += 1)}.example/`),
        });
        expect(env.WEBMENTIONS_DB.rows()[0].reason).toContain('too many times');
    });

    it('reads only an HTML page', async () => {
        const env = envWith();
        await handleWebmention(post({ source: SOURCE, target: POST }), env);
        await processMentions(env, {
            fetcher: async () =>
                new Response(linked, { headers: { 'Content-Type': 'application/octet-stream' } }),
        });
        expect(env.WEBMENTIONS_DB.rows()[0]).toMatchObject({
            status: 'rejected',
            reason: 'The source is not an HTML page.',
        });
    });
});

describe('the blocklist, after the fact (#476)', () => {
    it("takes a blocked host's verified mentions down at once in the list and at the next run", async () => {
        const env = envWith();
        await handleWebmention(post({ source: SOURCE, target: POST }), env);
        await processMentions(env, { fetcher: page(`<a href="${POST}">x</a>`) });
        approve(env, SOURCE);
        const list = async blocklist =>
            (
                await (
                    await handleWebmentions(
                        new Request('https://andernet.dev/api/webmentions'),
                        env,
                        {
                            blocklist,
                        }
                    )
                ).json()
            ).mentions;
        expect(await list([])).toHaveLength(1);
        expect(await list(['blog.example'])).toEqual([]);
        await processMentions(env, { fetcher: page(''), blocklist: ['blog.example'] });
        expect(env.WEBMENTIONS_DB.rows()[0]).toMatchObject({
            status: 'deleted',
            reason: 'The source is blocked.',
        });
    });
});

describe('removing one by hand (scripts/webmention-remove.mjs)', () => {
    it('writes the reason the receiver respects, quoted safely', () => {
        expect(SCRIPT_REASON).toBe(REMOVED_REASON);
        const sql = removalSql("https://blog.example/it's#frag", new Date('2026-12-01T00:00:00Z'));
        expect(sql).toBe(
            "UPDATE mentions SET status = 'deleted', reason = 'Removed by hand.', checked_at = '2026-12-01T00:00:00.000Z' WHERE source = 'https://blog.example/it''s';"
        );
        expect(() => removalSql('javascript:alert(1)')).toThrow('http(s)');
    });
});

describe('the cron', () => {
    it('has its own trigger in cloudflare.config.ts, and runs nothing else', async () => {
        const { triggers } = await workerConfig();
        expect(triggers).toContainEqual({ type: 'scheduled', schedule: WEBMENTION_CRON });
        const { default: worker } = await import('../../worker/index.js');
        const fetchSpy = vi.fn(async () => new Response('ok'));
        vi.stubGlobal('fetch', fetchSpy);
        const env = envWith({ METRICS: { writeDataPoint: vi.fn() } });
        await worker.scheduled({ cron: WEBMENTION_CRON }, env, {});
        // The probe did not run: nothing was fetched and nothing recorded
        expect(fetchSpy).not.toHaveBeenCalled();
        expect(env.METRICS.writeDataPoint).not.toHaveBeenCalled();
        vi.unstubAllGlobals();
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
        approve(env, SOURCE);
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

describe('approval (#476)', () => {
    const OTHER = 'https://blog.example/notes/2';
    const links = page(`<a href="${POST}">x</a>`);

    it("holds a site's first mention until it is approved, and counts it as waiting", async () => {
        const env = envWith();
        await handleWebmention(post({ source: SOURCE, target: POST }), env);
        await processMentions(env, { fetcher: links });
        expect(env.WEBMENTIONS_DB.rows()[0]).toMatchObject({
            status: 'verified',
            approved_at: null,
        });
        expect(await listAll(env)).toMatchObject({ mentions: [], awaiting: 1 });
        // The waiting count says how many, never who or what
        expect(JSON.stringify(await listAll(env))).not.toContain('blog.example');

        approve(env, `${SOURCE}#frag`, new Date('2026-12-07T00:00:00Z'));
        const after = await listAll(env);
        expect(after.mentions.map(mention => mention.source)).toEqual([SOURCE]);
        expect(after.awaiting).toBe(0);
    });

    it('approves the later mentions of an approved site as they are verified, and no other site', async () => {
        const env = envWith();
        await handleWebmention(post({ source: SOURCE, target: POST }), env);
        await processMentions(env, { fetcher: links });
        approve(env, SOURCE);
        await handleWebmention(post({ source: OTHER, target: POST }), env);
        await handleWebmention(post({ source: 'https://blog.example.evil/x', target: POST }), env);
        await processMentions(env, { fetcher: links });
        const approved = Object.fromEntries(
            env.WEBMENTIONS_DB.rows().map(row => [row.source, row.approved_at !== null])
        );
        expect(approved).toEqual({
            [SOURCE]: true,
            [OTHER]: true,
            'https://blog.example.evil/x': false,
        });
    });

    it('keeps an approval through a weekly recheck', async () => {
        const env = envWith();
        await handleWebmention(post({ source: SOURCE, target: POST }), env);
        await processMentions(env, { fetcher: links, now: new Date('2026-12-01T00:00:00Z') });
        approve(env, SOURCE, new Date('2026-12-01T01:00:00Z'));
        await processMentions(env, { fetcher: links, now: new Date('2026-12-09T00:00:00Z') });
        expect(env.WEBMENTIONS_DB.rows()[0].approved_at).toBe('2026-12-01T01:00:00.000Z');
    });

    it('does not count a blocked host as waiting', async () => {
        const env = envWith();
        await handleWebmention(post({ source: SOURCE, target: POST }), env);
        await processMentions(env, { fetcher: links });
        expect((await listAll(env, { blocklist: ['blog.example'] })).awaiting).toBe(0);
    });

    it('the script approves only verified rows from that source, quoted safely, and lists the waiting', () => {
        expect(
            approvalSql("https://blog.example/it's#frag", new Date('2026-12-01T00:00:00Z'))
        ).toBe(
            "UPDATE mentions SET approved_at = '2026-12-01T00:00:00.000Z' WHERE source = 'https://blog.example/it''s' AND status = 'verified' AND approved_at IS NULL;"
        );
        expect(() => approvalSql('javascript:alert(1)')).toThrow('http(s)');
        expect(WAITING_SQL).toContain("status = 'verified' AND approved_at IS NULL");
    });

    it('the migration counts the mentions already up as approved', () => {
        const db = new DatabaseSync(':memory:');
        const files = readdirSync('migrations')
            .filter(f => f.endsWith('.sql'))
            .sort();
        for (const file of files.filter(name => name < '0003')) {
            db.exec(readFileSync(`migrations/${file}`, 'utf8'));
        }
        db.exec(`INSERT INTO mentions (source, target, status, received_at, checked_at) VALUES
            ('https://a.example/', '${POST}', 'verified', '2026-12-01', '2026-12-02'),
            ('https://b.example/', '${POST}', 'pending', '2026-12-01', NULL)`);
        for (const file of files.filter(name => name >= '0003')) {
            db.exec(readFileSync(`migrations/${file}`, 'utf8'));
        }
        expect(
            db
                .prepare('SELECT source, approved_at FROM mentions ORDER BY id')
                .all()
                .map(row => ({ ...row }))
        ).toEqual([
            { source: 'https://a.example/', approved_at: '2026-12-02' },
            { source: 'https://b.example/', approved_at: null },
        ]);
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

    it('does not count the page naming itself as canonical', () => {
        expect(parseSource(`<link rel="canonical" href="${POST}">`, SOURCE, POST).links).toBe(
            false
        );
        expect(parseSource(`<link rel="in-reply-to" href="${POST}">`, SOURCE, POST).links).toBe(
            true
        );
    });

    it('drops the text of scripts, styles and comments, closed or not', () => {
        expect(plainText('a<script>x()</script>b<style>p{}</style>c<!-- d -->e')).toBe('a b c e');
        expect(plainText('a<!-- never closed <b>b</b>')).toBe('a');
        expect(plainText('a<script>never closed')).toBe('a');
    });

    // Linear time (#475): each of these took seconds at 200 KB with the old regular expressions
    it.each([
        ['unclosed comments', n => '<!--'.repeat(n / 4)],
        ['unclosed tags', n => '<a '.repeat(n / 3)],
        [
            'nested brackets in content',
            n => `<div class="e-content">${'<'.repeat(n / 2)}${'>'.repeat(n / 2)}`,
        ],
        ['unclosed scripts in content', n => `<div class="e-content">${'<script '.repeat(n / 8)}`],
        [
            'deep nesting',
            n => `<div class="h-entry"><div class="e-content">${'<div>'.repeat(n / 5)}`,
        ],
    ])('reads %s at the size limit quickly', (_, make) => {
        const html = make(MAX_SOURCE_BYTES);
        const started = performance.now();
        parseSource(html, SOURCE, POST);
        expect(performance.now() - started).toBeLessThan(500);
    });

    it('treats a trailing slash and a fragment as the same target', () => {
        expect(sameTarget(`${POST}#comments`, POST.slice(0, -1))).toBe(true);
        expect(sameTarget('https://andernet.dev/posts/other/', POST)).toBe(false);
    });
});
