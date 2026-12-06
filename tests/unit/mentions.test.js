/**
 * Webmentions under a post (scripts/templates/mentions.mjs, modules/webmentions.js, #457): a
 * stranger's words are escaped, a stranger's javascript: link is no link, and the live module
 * redraws the list only when the Worker has more than the build.
 *
 * @vitest-environment jsdom
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

import { renderMentions } from '../../scripts/templates/mentions.mjs';
import { renderPostPage } from '../../scripts/templates/post-page.mjs';
import { initWebmentions, mentionItem } from '../../modules/webmentions.js';

const post = {
    slug: 'a-post',
    title: 'A post',
    summary: 'S.',
    date: '2026-12-06',
    tags: [],
    content: '<p>x</p>',
};
const mention = (extra = {}) => ({
    target: 'https://andernet.dev/posts/a-post/',
    source: 'https://blog.example/notes/1',
    kind: 'reply',
    author: { name: 'Sam <b>Example</b>', url: 'https://blog.example/' },
    content: 'Nice <script>alert(1)</script> post',
    published: '2026-12-05T10:00:00Z',
    verified: '2026-12-06',
    ...extra,
});

describe('renderMentions', () => {
    it('is there but hidden with no mentions, so the module has a place for the first', () => {
        const html = renderMentions(post, []);
        expect(html).toContain('data-mentions="https://andernet.dev/posts/a-post/"');
        expect(html).toContain('data-count="0" hidden');
        expect(html).toContain('https://andernet.dev/api/webmention');
    });

    it('escapes what a mention says and marks every link nofollow ugc', () => {
        const html = renderMentions(post, [mention()]);
        expect(html).not.toContain('hidden');
        expect(html).toContain('Sam &lt;b&gt;Example&lt;/b&gt;');
        expect(html).toContain('Nice &lt;script&gt;alert(1)&lt;/script&gt; post');
        expect(html).not.toContain('<script>');
        expect(html).toContain('rel="nofollow ugc noopener"');
        expect(html).toContain('replied');
        expect(html).toContain('<time datetime="2026-12-05">');
        expect(html).toContain('Read it on blog.example');
    });

    it('drops a link that is not http(s), and names the host when there is no author', () => {
        const html = renderMentions(post, [
            mention({ author: { name: null, url: 'javascript:alert(1)' }, content: null }),
        ]);
        expect(html).not.toContain('javascript:');
        expect(html).toContain('>blog.example</a>');
    });

    it('is on every post page, with the endpoint in the head and its styles only when needed', () => {
        const empty = renderPostPage({ post });
        expect(empty).toContain(
            '<link rel="webmention" href="https://andernet.dev/api/webmention" />'
        );
        expect(empty).not.toContain('mentions.css');
        expect(renderPostPage({ post, mentions: [mention()] })).toContain('/styles/mentions.css');
    });
});

describe('modules/webmentions.js', () => {
    afterEach(() => {
        vi.unstubAllGlobals();
        document.head.innerHTML = '';
        document.body.innerHTML = '';
    });

    it('builds an item with text only', () => {
        const item = mentionItem(mention());
        expect(item.querySelector('a').textContent).toBe('Sam <b>Example</b>');
        expect(item.querySelector('b')).toBeNull();
        expect(item.querySelector('script')).toBeNull();
        expect(item.querySelector('.mention__content').textContent).toBe(
            'Nice <script>alert(1)</script> post'
        );
        expect(item.querySelector('time').dateTime).toBe('2026-12-05');
        expect(mentionItem(mention({ author: { url: 'javascript:x' } })).innerHTML).not.toContain(
            'javascript:'
        );
    });

    const mount = count => {
        document.body.innerHTML = renderMentions(post, count ? [mention()] : []);
    };

    it('shows the section and loads its styles when the Worker has more than the build', async () => {
        mount(0);
        vi.stubGlobal(
            'fetch',
            vi.fn(async () => Response.json({ mentions: [mention()] }))
        );
        await initWebmentions();
        const section = document.querySelector('[data-mentions]');
        expect(section.hidden).toBe(false);
        expect(section.querySelectorAll('.mention')).toHaveLength(1);
        expect(document.querySelector('link[href="/styles/mentions.css"]')).not.toBeNull();
        expect(fetch).toHaveBeenCalledWith(
            '/api/webmentions?target=https%3A%2F%2Fandernet.dev%2Fposts%2Fa-post%2F'
        );
    });

    it('leaves the page alone when there is nothing new, or the Worker fails', async () => {
        mount(1);
        vi.stubGlobal(
            'fetch',
            vi.fn(async () => Response.json({ mentions: [mention()] }))
        );
        await initWebmentions();
        expect(document.querySelector('link[href="/styles/mentions.css"]')).toBeNull();
        vi.stubGlobal(
            'fetch',
            vi.fn(async () => new Response('down', { status: 503 }))
        );
        await initWebmentions();
        expect(document.querySelectorAll('.mention')).toHaveLength(1);
    });
});
