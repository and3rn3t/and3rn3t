/**
 * Sending Webmentions (scripts/send-webmentions.mjs, #457): which links a post has, how a page's
 * endpoint is found (the cases webmention.rocks tests), and when a post is looked at again.
 */
import { describe, expect, it } from 'vitest';

import {
    externalLinks,
    findEndpoint,
    planSends,
    postHash,
} from '../../scripts/send-webmentions.mjs';

const page = (extra = {}) => ({
    url: 'https://example.com/post/1',
    linkHeaders: [],
    html: '',
    ...extra,
});

describe('externalLinks', () => {
    it('keeps absolute links off this site, once each, without fragments', () => {
        const html = `<a href='https://mosquitto.org'>a</a> <a href="/lab/">b</a>
            <a class="x" href="https://example.com/a?b=1&amp;c=2#top">c</a> <a href="https://example.com/a?b=1&amp;c=2">d</a>
            <a href="https://andernet.dev/status/">e</a> <a href="mailto:x@example.com">f</a>`;
        expect(externalLinks(html)).toEqual([
            'https://mosquitto.org/',
            'https://example.com/a?b=1&c=2',
        ]);
    });
});

describe('findEndpoint', () => {
    it.each([
        [
            'a relative Link header',
            { linkHeaders: ['</wm>; rel=webmention'] },
            'https://example.com/wm',
        ],
        [
            'an absolute Link header',
            { linkHeaders: ['<https://wm.example/e>; rel="webmention"'] },
            'https://wm.example/e',
        ],
        ['strange casing', { linkHeaders: ['</wm>; REL="WebMention"'] }, 'https://example.com/wm'],
        [
            'several rel values',
            { linkHeaders: ['</wm>; rel="webmention somethingelse"'] },
            'https://example.com/wm',
        ],
        [
            'several values in one header',
            { linkHeaders: ['</a>; rel="other", </wm>; rel="webmention"'] },
            'https://example.com/wm',
        ],
        ['a <link> tag', { html: '<link rel="webmention" href="/wm">' }, 'https://example.com/wm'],
        ['an <a> tag', { html: '<a href="/wm" rel="webmention">x</a>' }, 'https://example.com/wm'],
        [
            'the first of <a> and <link>',
            {
                html: '<a rel="webmention" href="/first">x</a><link rel="webmention" href="/second">',
            },
            'https://example.com/first',
        ],
        [
            'a header over the HTML',
            {
                linkHeaders: ['</header>; rel=webmention'],
                html: '<link rel="webmention" href="/html">',
            },
            'https://example.com/header',
        ],
        [
            'an empty href, the page itself',
            { html: '<link rel="webmention" href="">' },
            'https://example.com/post/1',
        ],
        [
            'a query string kept',
            { html: '<link rel="webmention" href="/wm?query=yes">' },
            'https://example.com/wm?query=yes',
        ],
        [
            'relative to the page path',
            { html: '<link rel="webmention" href="wm">' },
            'https://example.com/post/wm',
        ],
    ])('finds %s', (_label, extra, expected) => {
        expect(findEndpoint(page(extra))).toBe(expected);
    });

    it.each([
        ['rel="not-webmention"', { html: '<link rel="not-webmention" href="/no">' }],
        ['an endpoint in a comment', { html: '<!-- <link rel="webmention" href="/no"> -->' }],
        ['escaped markup', { html: '&lt;link rel="webmention" href="/no"&gt;' }],
        ['a <link> with no href', { html: '<link rel="webmention">' }],
        ['nothing at all', {}],
    ])('ignores %s', (_label, extra) => {
        expect(findEndpoint(page(extra))).toBeNull();
    });

    it('skips a <link> with no href and takes the next one', () => {
        expect(
            findEndpoint(page({ html: '<link rel="webmention"><a rel="webmention" href="/yes">' }))
        ).toBe('https://example.com/yes');
    });
});

describe('planSends', () => {
    const post = (slug, content) => ({ slug, content });

    it('looks again only at posts whose text changed, telling old links too', () => {
        const same = post('same', '<a href="https://a.example/">a</a>');
        const changed = post('changed', '<a href="https://b.example/">b</a>');
        const sent = {
            posts: {
                same: { hash: postHash(same), targets: {} },
                changed: { hash: 'old', targets: { 'https://gone.example/': {} } },
            },
        };
        expect(planSends([same, changed, post('new', 'no links')], sent)).toEqual([
            {
                slug: 'changed',
                hash: postHash(changed),
                source: 'https://andernet.dev/posts/changed/',
                targets: ['https://b.example/', 'https://gone.example/'],
            },
            {
                slug: 'new',
                hash: postHash(post('new', 'no links')),
                source: 'https://andernet.dev/posts/new/',
                targets: [],
            },
        ]);
    });
});

describe('comments', () => {
    it('leaves no endpoint behind from a nested comment', () => {
        expect(
            findEndpoint(page({ html: '<!<!-- x -->-- <link rel="webmention" href="/no"> -->' }))
        ).toBeNull();
    });
});
