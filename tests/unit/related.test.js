/**
 * Related posts and projects (#417): scripts/related.mjs (what is embedded, the nearest pages,
 * the Workers AI call) and scripts/templates/related.mjs (the links under a post or project).
 */
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { projectView } from '../../modules/utils/projects.js';
import { MODEL, cosine, embed, inputsSha, nearest, relatedItems } from '../../scripts/related.mjs';
import { renderPostPage } from '../../scripts/templates/post-page.mjs';
import { renderProjectPage } from '../../scripts/templates/project-page.mjs';
import {
    RELATED_STYLESHEET,
    relatedLinks,
    renderRelated,
} from '../../scripts/templates/related.mjs';

const read = file => JSON.parse(readFileSync(file, 'utf8'));

const LINK = {
    href: '/projects/alpha/',
    title: 'Alpha <b>',
    kind: 'Project',
    summary: 'Does "things"',
};

describe('relatedItems', () => {
    const items = relatedItems(
        read('posts-data.json'),
        read('projects-data.json'),
        read('github-data.json')
    );

    it('has every post and every project page, each key once', () => {
        const keys = items.map(item => item.key);
        expect(keys.filter(key => key.startsWith('posts/'))).toHaveLength(
            read('posts-data.json').posts.length
        );
        expect(keys.some(key => key.startsWith('projects/'))).toBe(true);
        expect(new Set(keys).size).toBe(keys.length);
    });

    it('embeds a post by its title, summary and tags', () => {
        const [first] = read('posts-data.json').posts;
        const item = items.find(entry => entry.key === `posts/${first.slug}`);
        expect(item.text).toContain(first.title);
        expect(item.text).toContain(first.summary);
    });
});

describe('inputsSha', () => {
    const items = [{ key: 'posts/a', text: 'A' }];

    it('is stable, so a quiet day makes no diff', () => {
        expect(inputsSha(items)).toBe(inputsSha([{ key: 'posts/a', text: 'A' }]));
    });

    it('changes when a text changes', () => {
        expect(inputsSha(items)).not.toBe(inputsSha([{ key: 'posts/a', text: 'B' }]));
    });
});

describe('nearest', () => {
    it('scores parallel vectors 1 and opposite ones -1', () => {
        expect(cosine([1, 2], [2, 4])).toBeCloseTo(1);
        expect(cosine([1, 0], [-1, 0])).toBeCloseTo(-1);
    });

    it('lists the closest others, never the page itself, ties broken by key', () => {
        const items = ['a', 'b', 'c', 'd'].map(key => ({ key, text: key }));
        const vectors = [
            [1, 0],
            [0.9, 0.1],
            [0, 1],
            [0, 1],
        ];
        expect(nearest(items, vectors, 2)).toEqual({
            a: ['b', 'c'],
            b: ['a', 'c'],
            c: ['d', 'b'],
            d: ['c', 'b'],
        });
    });
});

describe('embed', () => {
    afterEach(() => vi.unstubAllGlobals());

    it('makes one batched call to the model and returns its vectors', async () => {
        const fetch = vi.fn(async () =>
            Response.json({ success: true, result: { shape: [2, 2], data: [[1], [2]] } })
        );
        vi.stubGlobal('fetch', fetch);
        await expect(embed(['x', 'y'], { account: 'acc', token: 'tok' })).resolves.toEqual([
            [1],
            [2],
        ]);
        const [url, init] = fetch.mock.calls[0];
        expect(url).toBe(`https://api.cloudflare.com/client/v4/accounts/acc/ai/run/${MODEL}`);
        expect(init.headers.Authorization).toBe('Bearer tok');
        expect(JSON.parse(init.body)).toEqual({ text: ['x', 'y'] });
    });

    it('goes through AI Gateway when one is named, tagged with the script', async () => {
        const fetchMock = vi.fn(async () => Response.json({ result: { data: [[1], [2]] } }));
        vi.stubGlobal('fetch', fetchMock);
        await embed(['x', 'y'], { account: 'acc', token: 'tok', gateway: 'g', gatewayToken: null });
        const [url, init] = fetchMock.mock.calls[0];
        expect(url).toBe(`https://gateway.ai.cloudflare.com/v1/acc/g/workers-ai/${MODEL}`);
        expect(init.headers.Authorization).toBe('Bearer tok');
        expect(JSON.parse(init.headers['cf-aig-metadata'])).toEqual({
            script: 'related',
            texts: 2,
        });
    });

    it('fails on an error, or on a vector count that does not match', async () => {
        vi.stubGlobal('fetch', async () =>
            Response.json({ success: false, errors: [{ message: 'no' }] }, { status: 403 })
        );
        await expect(embed(['x'], { account: 'a', token: 't' })).rejects.toThrow(/403/);
        vi.stubGlobal('fetch', async () => Response.json({ result: { data: [[1]] } }));
        await expect(embed(['x', 'y'], { account: 'a', token: 't' })).rejects.toThrow(/failed/);
    });
});

describe('renderRelated', () => {
    it('is empty with no links', () => {
        expect(renderRelated([])).toBe('');
    });

    it('lists each link with its kind, escaped', () => {
        const html = renderRelated([LINK]);
        expect(html).toContain('aria-labelledby="related-title"');
        expect(html).toContain('href="/projects/alpha/"');
        expect(html).toContain('Alpha &lt;b&gt;');
        expect(html).toContain('Does &quot;things&quot;');
        expect(html).toContain('<span class="eyebrow">Project</span>');
    });

    it('skips a key that no longer has a page', () => {
        const pages = new Map([['projects/alpha', LINK]]);
        expect(relatedLinks(['projects/gone', 'projects/alpha'], pages)).toEqual([LINK]);
        expect(relatedLinks(undefined, pages)).toEqual([]);
    });
});

describe('the pages', () => {
    const post = {
        slug: 'a-post',
        title: 'A post',
        summary: 'Summary',
        date: '2026-03-04',
        tags: [],
        content: '<p>Body.</p>',
    };
    const view = projectView(
        { name: 'alpha', html_url: 'https://github.com/o/alpha' },
        { name: 'alpha', displayName: 'Alpha', description: 'D', longDescription: 'L' }
    );

    it('a post links the stylesheet and lists the links only when it has some', () => {
        const withLinks = renderPostPage({ post, related: [LINK] });
        expect(withLinks).toContain(RELATED_STYLESHEET);
        expect(withLinks).toContain('class="related"');
        const without = renderPostPage({ post });
        expect(without).not.toContain(RELATED_STYLESHEET);
        expect(without).not.toContain('class="related"');
    });

    it('a project page does the same, above its pager', () => {
        const html = renderProjectPage({
            view,
            prev: null,
            next: null,
            image: '',
            related: [LINK],
        });
        expect(html).toContain(RELATED_STYLESHEET);
        expect(html.indexOf('class="related"')).toBeLessThan(html.indexOf('class="pager"'));
        expect(renderProjectPage({ view, prev: null, next: null, image: '' })).not.toContain(
            RELATED_STYLESHEET
        );
    });
});
