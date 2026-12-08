import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { legacyLinks } from '../../modules/legacy-links.js';

describe('legacy links (#post/<slug> and #project/<slug>)', () => {
    let location;
    const added = [];

    /** Start at `hash`, with the posts in `slugs` listed on the page. */
    function visit(hash, slugs = []) {
        document.body.innerHTML = `<ol id="blog-posts">${slugs
            .map(slug => `<li data-slug="${slug}"></li>`)
            .join('')}</ol>`;
        location = { hash, replace: vi.fn() };
        vi.stubGlobal('location', location);
        legacyLinks.init();
    }

    beforeEach(() => {
        // init() adds a hashchange listener; keep each one, to take it away after the test
        const real = globalThis.addEventListener.bind(globalThis);
        vi.spyOn(globalThis, 'addEventListener').mockImplementation((type, listener, options) => {
            added.push([type, listener, options]);
            real(type, listener, options);
        });
    });

    afterEach(() => {
        for (const [type, listener, options] of added.splice(0)) {
            globalThis.removeEventListener(type, listener, options);
        }
        vi.restoreAllMocks();
        vi.unstubAllGlobals();
        document.body.innerHTML = '';
    });

    it("sends #post/<slug> to the post's page, when the post is on the page", () => {
        visit('#post/making-a-portfolio-agent-ready', ['making-a-portfolio-agent-ready']);
        expect(location.replace).toHaveBeenCalledWith('/posts/making-a-portfolio-agent-ready/');
    });

    it('leaves #post/<slug> alone for a post that does not exist', () => {
        visit('#post/no-such-post', ['a-real-post']);
        expect(location.replace).not.toHaveBeenCalled();
    });

    it('decodes the slug from the hash and encodes it again for the address', () => {
        visit('#post/caf%C3%A9-notes', ['café-notes']);
        expect(location.replace).toHaveBeenCalledWith('/posts/caf%C3%A9-notes/');
    });

    it('reads a slug with quotes safely when it looks for the post', () => {
        visit('#post/a"]b', []);
        expect(location.replace).not.toHaveBeenCalled();
    });

    it("sends #project/<slug> to the project's page, in lower case", () => {
        visit('#project/HomeHub');
        expect(location.replace).toHaveBeenCalledWith('/projects/homehub/');
    });

    it('leaves an empty #project/ alone', () => {
        visit('#project/');
        expect(location.replace).not.toHaveBeenCalled();
    });

    it('leaves any other hash alone: a section link is not a legacy link', () => {
        for (const hash of ['#projects', '#contact', '', '#posts/x', '#project']) {
            visit(hash, ['x']);
            expect(location.replace, hash).not.toHaveBeenCalled();
        }
    });

    it('also redirects when the hash changes after the page loaded', () => {
        visit('#about');
        expect(location.replace).not.toHaveBeenCalled();
        location.hash = '#project/sky';
        globalThis.dispatchEvent(new HashChangeEvent('hashchange'));
        expect(location.replace).toHaveBeenCalledWith('/projects/sky/');
    });
});
