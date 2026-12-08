import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadJSON } from '../../modules/utils/data.js';

/** A fetch that answers each call with the next of `responses` (a Response, or an Error to throw). */
function fakeFetch(...responses) {
    const fetch = vi.fn(async () => {
        const next = responses.shift();
        if (next instanceof Error) throw next;
        return next;
    });
    vi.stubGlobal('fetch', fetch);
    return fetch;
}

const json = body => new Response(JSON.stringify(body), { status: 200 });

// The cache is per path and lives as long as the module, so every test asks for its own path
describe('loadJSON', () => {
    afterEach(() => vi.unstubAllGlobals());

    it('parses the file, and callers asking for the same path share one request', async () => {
        const fetch = fakeFetch(json({ a: 1 }));
        const [first, second] = await Promise.all([
            loadJSON('/shared.json'),
            loadJSON('/shared.json'),
        ]);
        expect(first).toEqual({ a: 1 });
        expect(second).toBe(first);
        expect(fetch).toHaveBeenCalledTimes(1);
        expect(fetch).toHaveBeenCalledWith('/shared.json');
    });

    it('keeps a file that loaded: a later call makes no request', async () => {
        const fetch = fakeFetch(json([1, 2]));
        await loadJSON('/kept.json');
        expect(await loadJSON('/kept.json')).toEqual([1, 2]);
        expect(fetch).toHaveBeenCalledTimes(1);
    });

    it('gives null for a response that is not OK, even one with a JSON body, and tries again', async () => {
        const notFound = new Response(JSON.stringify({ error: 'not found' }), { status: 404 });
        const fetch = fakeFetch(notFound, json({ ok: true }));
        expect(await loadJSON('/missing.json')).toBeNull();
        expect(await loadJSON('/missing.json')).toEqual({ ok: true });
        expect(fetch).toHaveBeenCalledTimes(2);
    });

    it('gives null when the network fails, and tries again on the next call', async () => {
        const fetch = fakeFetch(new TypeError('Failed to fetch'), json('back'));
        expect(await loadJSON('/offline.json')).toBeNull();
        expect(await loadJSON('/offline.json')).toBe('back');
        expect(fetch).toHaveBeenCalledTimes(2);
    });

    it('gives null for a body that is not JSON, and tries again on the next call', async () => {
        const fetch = fakeFetch(new Response('<html>', { status: 200 }), json({ fixed: 1 }));
        expect(await loadJSON('/broken.json')).toBeNull();
        expect(await loadJSON('/broken.json')).toEqual({ fixed: 1 });
        expect(fetch).toHaveBeenCalledTimes(2);
    });
});
