/**
 * Preview versions (#421): a request to a pull request's preview URL must not write production
 * data, since a version shares the production bindings.
 */
import { describe, expect, it, vi } from 'vitest';

import worker from '../../worker/index.js';
import { isPreview, isPreviewHost, previewEnv } from '../../worker/preview.js';
import { workerConfig } from './worker-config.js';

const PREVIEW = 'https://pr-421-and3rn3t-portfolio.andernet.workers.dev';
const SITE = 'https://andernet.dev';

describe('isPreview', () => {
    it('is a Preview by its IS_PREVIEW var, whatever its host (a custom Preview domain too)', () => {
        expect(isPreview('preview.andernet.dev', { IS_PREVIEW: 'true' })).toBe(true);
        expect(isPreview('pr-1-and3rn3t-portfolio.andernet.workers.dev', {})).toBe(true);
    });

    it('is the site without the var on a production host', () => {
        expect(isPreview('andernet.dev', {})).toBe(false);
        expect(isPreview('andernet.dev', { IS_PREVIEW: 'false' })).toBe(false);
        expect(isPreview('andernet.dev', undefined)).toBe(false);
    });
});

describe('isPreviewHost', () => {
    it('is a preview alias or a version URL', () => {
        expect(isPreviewHost('pr-421-and3rn3t-portfolio.andernet.workers.dev')).toBe(true);
        expect(isPreviewHost('7f3a9c21-and3rn3t-portfolio.andernet.workers.dev')).toBe(true);
    });

    it('is not production: the site, or the Worker’s own workers.dev address', () => {
        expect(isPreviewHost('andernet.dev')).toBe(false);
        expect(isPreviewHost('and3rn3t-portfolio.andernet.workers.dev')).toBe(false);
        expect(isPreviewHost('pr-1-other-worker.andernet.workers.dev')).toBe(false);
        expect(isPreviewHost('pr-1-and3rn3t-portfolio.evil.example')).toBe(false);
        expect(isPreviewHost('-and3rn3t-portfolio.andernet.workers.dev')).toBe(false);
    });
});

/** Production bindings that record every write. */
function bindings() {
    const counter = { read: vi.fn(async () => 7), increment: vi.fn(async () => 8) };
    return {
        METRICS: { writeDataPoint: vi.fn() },
        COUNTER: { idFromName: vi.fn(() => 'id'), get: vi.fn(() => counter) },
        VIEWS_KV: {
            get: vi.fn(async () => '3'),
            put: vi.fn(async () => {}),
            delete: vi.fn(async () => {}),
            list: vi.fn(),
            getWithMetadata: vi.fn(),
        },
        PRESENCE: { idFromName: vi.fn(), get: vi.fn(() => ({ fetch: vi.fn() })) },
        WEBMENTIONS_RECEIVE: 'on',
        counter,
    };
}

const call = (origin, path, init = {}) =>
    worker.fetch(
        new Request(`${origin}${path}`, {
            ...init,
            headers: { Origin: SITE, ...init.headers },
        }),
        env,
        { waitUntil: () => {} }
    );
let env;

describe('a request to a preview host', () => {
    it('reads the view count but does not add to it', async () => {
        env = bindings();
        const response = await call(PREVIEW, '/api/views?page=home', { method: 'POST' });
        expect(await response.json()).toEqual({ page: 'home', views: 7 });
        expect(env.counter.increment).not.toHaveBeenCalled();
    });

    it('records no data point, for any route', async () => {
        env = bindings();
        await call(PREVIEW, '/api/health');
        await call(PREVIEW, '/api/views?page=home', { method: 'POST' });
        expect(env.METRICS.writeDataPoint).not.toHaveBeenCalled();
    });

    it('does not join the presence room, or take a webmention', async () => {
        env = bindings();
        const presence = await call(PREVIEW, '/api/presence', {
            headers: { Upgrade: 'websocket' },
        });
        expect(presence.status).toBe(404);
        expect(env.PRESENCE.get).not.toHaveBeenCalled();
        const mention = await call(PREVIEW, '/api/webmention', {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            body: 'source=https://a.example/&target=https://andernet.dev/',
        });
        expect(mention.status).toBe(404);
    });

    it('cannot write KV', async () => {
        const kv = previewEnv(bindings()).VIEWS_KV;
        await kv.put('x', '1');
        await kv.delete('x');
        expect(await kv.get('x')).toBe('3');
    });
});

describe('the Durable Objects', () => {
    it('come from what the Worker exports, so a Preview has its own', async () => {
        const { PRESENCE, COUNTER, counter, ...rest } = bindings();
        const ctx = { waitUntil: () => {}, exports: { Presence: PRESENCE, Counter: COUNTER } };
        const request = new Request(`${SITE}/api/views?page=home`, {
            method: 'POST',
            headers: { Origin: SITE },
        });
        expect((await worker.fetch(request, rest, ctx)).status).toBe(200);
        expect(counter.increment).toHaveBeenCalledWith('home');
    });

    // A binding names the live Worker, so a Preview with one would use the site's own objects
    it('are exported, and never bound', async () => {
        for (const isPreview of [false, true]) {
            const { env: settings, exports } = await workerConfig({ isPreview });
            expect(Object.keys(exports)).toEqual(['Presence', 'Counter']);
            expect(Object.values(settings).map(b => b.type)).not.toContain('durable-object');
        }
    });
});

describe("a Preview's settings", () => {
    it('are the site’s, without its address and crons, and with analytics and rate limits of its own', async () => {
        const { env: site, triggers, ...siteRest } = await workerConfig();
        const { env: preview, ...previewRest } = await workerConfig({ isPreview: true });
        expect(triggers.length).toBeGreaterThan(0);
        expect(JSON.stringify(previewRest)).toBe(JSON.stringify(siteRest));
        const different = Object.keys(preview).filter(
            key => JSON.stringify(preview[key]) !== JSON.stringify(site[key])
        );
        expect(different.sort()).toEqual([
            'CSP_LIMITER',
            'IS_PREVIEW',
            'MCP_LIMITER',
            'METRICS',
            'PRESENCE_LIMITER',
            'VIEWS_LIMITER',
            'WEBMENTIONS_RECEIVE',
            'WEBMENTION_LIMITER',
        ]);
        expect(preview.IS_PREVIEW.value).toBe('true');
        expect(preview.WEBMENTIONS_RECEIVE.value).toBe('off');
    });
});

describe('a request to the site itself', () => {
    it('still counts and records', async () => {
        env = bindings();
        await call(SITE, '/api/views?page=home', { method: 'POST' });
        expect(env.counter.increment).toHaveBeenCalledWith('home');
        expect(env.METRICS.writeDataPoint).toHaveBeenCalled();
    });
});
