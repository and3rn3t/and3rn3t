/**
 * Worker view counter tests (Node environment).
 *
 * Node 18+ provides global Request/Response/URL/fetch, so no polyfills needed.
 * KV namespaces are mocked with a simple Map wrapper.
 */
import { test, expect, vi } from 'vitest';
import { handleViewsRequest } from '../../worker/engagement.js';
import { jsonResponse, corsHeaders } from '../../worker/http.js';

// ── KV mock ──────────────────────────────────────────────────────────────────

function makeKV() {
    const store = new Map();
    return {
        store,
        get: k => Promise.resolve(store.get(k) ?? null),
        put: (k, v) => {
            store.set(k, v);
            return Promise.resolve();
        },
    };
}

function makeRequest(method, url, body) {
    return new Request(url, {
        method,
        body: body ? JSON.stringify(body) : undefined,
        headers: body ? { 'Content-Type': 'application/json' } : {},
    });
}

// ── jsonResponse / corsHeaders ────────────────────────────────────────────────

test('jsonResponse sets Content-Type to application/json', async () => {
    const req = makeRequest('GET', 'https://w.dev/views?page=home');
    const res = jsonResponse({ ok: true }, req, 200);
    expect(res.headers.get('Content-Type')).toMatch(/application\/json/);
    expect(res.status).toBe(200);
});

test('corsHeaders includes Access-Control-Allow-Origin', () => {
    const req = makeRequest('OPTIONS', 'https://w.dev/views');
    const h = corsHeaders(req);
    expect(h['Access-Control-Allow-Origin']).toBeDefined();
});

// ── /views GET ────────────────────────────────────────────────────────────────

test('GET /views returns 0 when no entry in KV', async () => {
    const env = { VIEWS_KV: makeKV() };
    const req = makeRequest('GET', 'https://w.dev/views?page=home');
    const res = await handleViewsRequest(req, env);
    const body = await res.json();
    expect(body.views).toBe(0);
    expect(body.page).toBe('home');
});

test('GET /views returns stored count', async () => {
    const env = { VIEWS_KV: makeKV() };
    await env.VIEWS_KV.put('home', '17');
    const req = makeRequest('GET', 'https://w.dev/views?page=home');
    const res = await handleViewsRequest(req, env);
    const body = await res.json();
    expect(body.views).toBe(17);
});

// ── /views POST ───────────────────────────────────────────────────────────────

test('POST /views increments count from 0 → 1', async () => {
    const env = { VIEWS_KV: makeKV() };
    const req = makeRequest('POST', 'https://w.dev/views?page=home');
    const res = await handleViewsRequest(req, env);
    const body = await res.json();
    expect(body.views).toBe(1);
});

test('POST /views increments existing count', async () => {
    const env = { VIEWS_KV: makeKV() };
    await env.VIEWS_KV.put('home', '5');
    const req = makeRequest('POST', 'https://w.dev/views?page=home');
    const res = await handleViewsRequest(req, env);
    expect((await res.json()).views).toBe(6);
});

test.each(['!!!', '', '../../../etc/passwd', 'blog', 'x'.repeat(200)])(
    'POST /views rejects unknown page %j and writes nothing',
    async page => {
        const env = { VIEWS_KV: makeKV() };
        const url = `https://w.dev/views?page=${encodeURIComponent(page)}`;
        const res = await handleViewsRequest(makeRequest('POST', url), env);
        expect(res.status).toBe(400);
        expect((await res.json()).error).toBe('unknown_page');
        expect(env.VIEWS_KV.store.size).toBe(0);
    }
);

test('GET /views rejects an unknown page too', async () => {
    const env = { VIEWS_KV: makeKV() };
    const res = await handleViewsRequest(makeRequest('GET', 'https://w.dev/views?page=!!!'), env);
    expect(res.status).toBe(400);
});

test('/views defaults to the home page when no page is given', async () => {
    const env = { VIEWS_KV: makeKV() };
    const res = await handleViewsRequest(makeRequest('POST', 'https://w.dev/views'), env);
    expect((await res.json()).page).toBe('home');
});

// ── /views — no KV ────────────────────────────────────────────────────────────

test('GET /views returns 503 when VIEWS_KV is undefined', async () => {
    const req = makeRequest('GET', 'https://w.dev/views?page=home');
    const res = await handleViewsRequest(req, {});
    expect(res.status).toBe(503);
});

// ── CORS allowlist ────────────────────────────────────────────────────────────

function corsFor(origin) {
    const req = new Request('https://w.dev/views', { headers: { Origin: origin } });
    return corsHeaders(req)['Access-Control-Allow-Origin'];
}

test.each([
    'https://andernet.dev',
    'https://and3rn3t.github.io',
    'http://localhost:3000',
    'http://localhost',
    'http://127.0.0.1:5173',
])('CORS reflects the allowed origin %s', origin => {
    expect(corsFor(origin)).toBe(origin);
});

test.each([
    'http://localhost.evil.com',
    'http://localhost:80@evil.com',
    'https://localhost',
    'https://andernet.dev.evil.com',
    'http://evil.com',
    'null',
    '',
])('CORS does not reflect %j', origin => {
    expect(corsFor(origin)).toBe('https://andernet.dev');
});

// ── /views POST: only the site counts, and not too often (#483) ───────────────

const countFrom = (headers = {}) =>
    new Request('https://andernet.dev/api/views?page=home', { method: 'POST', headers });

test('POST /views from another site is refused, and not counted', async () => {
    const env = { VIEWS_KV: makeKV() };
    const res = await handleViewsRequest(countFrom({ Origin: 'https://evil.example' }), env);
    expect(res.status).toBe(403);
    expect(env.VIEWS_KV.store.get('home')).toBeUndefined();
});

test('POST /views from the site, or with no Origin, counts', async () => {
    const env = { VIEWS_KV: makeKV() };
    expect(
        (await handleViewsRequest(countFrom({ Origin: 'https://andernet.dev' }), env)).status
    ).toBe(200);
    expect((await handleViewsRequest(countFrom(), env)).status).toBe(200);
    expect(env.VIEWS_KV.store.get('home')).toBe('2');
});

test('POST /views past the limit is a 429, keyed on the address', async () => {
    const limit = vi.fn(async () => ({ success: false }));
    const env = { VIEWS_KV: makeKV(), VIEWS_LIMITER: { limit } };
    const res = await handleViewsRequest(countFrom({ 'CF-Connecting-IP': '198.51.100.7' }), env);
    expect(res.status).toBe(429);
    expect(res.headers.get('Retry-After')).toBe('60');
    expect(limit).toHaveBeenCalledWith({ key: 'views:198.51.100.7' });
    expect(env.VIEWS_KV.store.get('home')).toBeUndefined();
});

test('GET /views is not limited', async () => {
    const limit = vi.fn(async () => ({ success: false }));
    const env = { VIEWS_KV: makeKV(), VIEWS_LIMITER: { limit } };
    expect(
        (await handleViewsRequest(makeRequest('GET', 'https://w.dev/views?page=home'), env)).status
    ).toBe(200);
    expect(limit).not.toHaveBeenCalled();
});
