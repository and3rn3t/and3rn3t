/**
 * Square (worker/square.js): the catalog and the openings, read by the cron and served from
 * snapshots. Square is faked here: no test reaches it, and no fixture holds a real address.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
    LOCATION_ID,
    MAX_STARTS,
    SERVICES_REFRESH_MS,
    SQUARE_VERSION,
    e164,
    fetchCatalog,
    handleOpenings,
    handleServices,
    refreshSquare,
    resetSquareToken,
    squareConfigured,
    toLocation,
    toService,
} from '../../worker/square.js';
import { previewEnv } from '../../worker/preview.js';

const NOW = Date.parse('2026-12-14T03:00:00Z'); // 9 pm on the 13th in Chicago

const SECRETS = {
    SQUARE_APP_ID: 'sq0idp-test',
    SQUARE_APP_SECRET: 'sq0csp-test',
    SQUARE_REFRESH_TOKEN: 'EQAAE-test',
};

/** A Map-backed KV that honours the `'json'` read type. */
function makeKV() {
    const store = new Map();
    return {
        store,
        get: vi.fn(async (key, type) => {
            const raw = store.get(key) ?? null;
            return raw !== null && type === 'json' ? JSON.parse(raw) : raw;
        }),
        put: vi.fn(async (key, value) => {
            store.set(key, value);
        }),
    };
}

const variation = (id, overrides = {}) => ({
    type: 'ITEM_VARIATION',
    id,
    is_deleted: false,
    item_variation_data: {
        ordinal: 0,
        price_money: { amount: 6000, currency: 'USD' },
        service_duration: 3_600_000,
        available_for_booking: true,
        team_member_ids: ['TM_SECRET_PERSON'],
        ...overrides,
    },
});

const item = (id, name, variations, overrides = {}) => ({
    type: 'ITEM',
    id,
    is_deleted: false,
    item_data: {
        name,
        description: `${name}, plainly.`,
        description_plaintext: `${name}, plainly.`,
        is_archived: false,
        variations,
        product_type: 'APPOINTMENTS_SERVICE',
        ...overrides,
    },
});

// A made-up place: the test proves these fields are dropped, so it must not be a real one
const LOCATION = {
    id: LOCATION_ID,
    name: 'Andernet LLC',
    business_name: 'Andernet LLC',
    address: {
        address_line_1: '100 Fixture Lane',
        locality: 'Testville',
        postal_code: '00000',
    },
    coordinates: { latitude: 1.5, longitude: -2.5 },
    timezone: 'America/Chicago',
    phone_number: '+1 555-010-0199',
    business_email: 'hello@example.com',
    description: 'Tech help.',
    business_hours: {
        periods: [
            { day_of_week: 'SUN', start_local_time: '11:00:00', end_local_time: '17:00:00' },
            { day_of_week: 'MON', start_local_time: '17:00:00', end_local_time: '21:00:00' },
        ],
    },
};

const ITEMS = [
    item('ITEM_B', 'Zebra help', [variation('VAR_B')]),
    item('ITEM_A', 'Apple help', [variation('VAR_A', { price_money: { amount: 3000 } })]),
    item('ITEM_GONE', 'Archived help', [variation('VAR_GONE')], { is_archived: true }),
    item('ITEM_SHOP', 'Not bookable', [variation('VAR_SHOP', { available_for_booking: false })]),
];

/** Starts for VAR_A; VAR_B has none. */
const SLOTS = {
    VAR_A: [
        '2026-12-16T00:00:00Z',
        '2026-12-15T23:00:00Z',
        '2026-12-15T23:00:00Z',
        '2026-12-16T01:00:00Z',
        '2026-12-16T23:00:00Z',
        '2026-12-17T00:00:00Z',
        '2026-12-17T23:00:00Z',
    ],
    VAR_B: [],
};

/**
 * A fake Square. `fail` names calls that answer 500: 'token', 'catalog', 'location', or a
 * variation id.
 */
function fakeSquare({ fail = [], unauthorizedOnce = false } = {}) {
    let refused = !unauthorizedOnce;
    const calls = [];
    const fetchImpl = vi.fn(async (url, init = {}) => {
        const { pathname } = new URL(url);
        const body = init.body ? JSON.parse(init.body) : null;
        calls.push({ pathname, body, headers: init.headers });
        if (pathname === '/oauth2/token') {
            if (fail.includes('token')) return new Response('{}', { status: 401 });
            return Response.json({
                access_token: 'EAAA-access',
                expires_at: '2026-12-15T03:00:00Z',
            });
        }
        if (!refused) {
            refused = true;
            return new Response('{}', { status: 401 });
        }
        if (pathname === '/v2/catalog/search-catalog-items') {
            if (fail.includes('catalog')) return new Response('{}', { status: 500 });
            return body.cursor
                ? Response.json({ items: ITEMS.slice(2) })
                : Response.json({ items: ITEMS.slice(0, 2), cursor: 'page-2' });
        }
        if (pathname === `/v2/locations/${LOCATION_ID}`) {
            if (fail.includes('location')) return new Response('{}', { status: 500 });
            return Response.json({ location: LOCATION });
        }
        if (pathname === '/v2/bookings/availability/search') {
            const id = body.query.filter.segment_filters[0].service_variation_id;
            if (fail.includes(id)) return new Response('{}', { status: 500 });
            return Response.json({
                availabilities: SLOTS[id].map(start => ({
                    start_at: start,
                    location_id: LOCATION_ID,
                    appointment_segments: [{ team_member_id: 'TM_SECRET_PERSON' }],
                })),
            });
        }
        return new Response('not found', { status: 404 });
    });
    return { fetchImpl, calls };
}

const get = path => new Request(`https://andernet.dev/api${path}`);

beforeEach(() => {
    resetSquareToken();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

describe('reading Square', () => {
    it('keeps only what the site may show of the location: no address, no coordinates', () => {
        const place = toLocation(LOCATION);
        expect(place).toEqual({
            id: LOCATION_ID,
            name: 'Andernet LLC',
            timezone: 'America/Chicago',
            phone: '+15550100199',
            email: 'hello@example.com',
            description: 'Tech help.',
            hours: [
                { day: 'SUN', opens: '11:00', closes: '17:00' },
                { day: 'MON', opens: '17:00', closes: '21:00' },
            ],
        });
        expect(JSON.stringify(place)).not.toMatch(/Fixture|Testville|00000|latitude|address/);
    });

    it('turns a bookable item into a service, and skips one nobody can book', () => {
        expect(toService(ITEMS[1])).toEqual({
            id: 'ITEM_A',
            variationId: 'VAR_A',
            name: 'Apple help',
            description: 'Apple help, plainly.',
            priceCents: 3000,
            durationMinutes: 60,
        });
        expect(toService(ITEMS[2])).toBeNull();
        expect(toService(ITEMS[3])).toBeNull();
        expect(e164('+1 563-555-0100')).toBe('+15635550100');
    });

    it('reads every page of the catalog, sorted by name, in the shape of data/services.json', async () => {
        const { fetchImpl, calls } = fakeSquare();
        const catalog = await fetchCatalog(SECRETS, fetchImpl, NOW);
        expect(catalog.asOf).toBe('2026-12-13'); // the day in Chicago
        expect(catalog.services.map(service => service.id)).toEqual(['ITEM_A', 'ITEM_B']);
        expect(Object.keys(catalog)).toEqual(['asOf', 'location', 'services']);
        expect(JSON.stringify(catalog)).not.toMatch(/TM_SECRET_PERSON|Fixture/);
        // One token for every call, the pinned API version, and only reads
        expect(calls.filter(call => call.pathname === '/oauth2/token')).toHaveLength(1);
        expect(calls[0].body).toMatchObject({ grant_type: 'refresh_token', short_lived: true });
        for (const call of calls) expect(call.headers['Square-Version']).toBe(SQUARE_VERSION);
        expect(calls.map(call => call.pathname)).toEqual([
            '/oauth2/token',
            '/v2/catalog/search-catalog-items',
            '/v2/catalog/search-catalog-items',
            `/v2/locations/${LOCATION_ID}`,
        ]);
    });

    it('asks for a new token once when Square refuses the old one', async () => {
        const { fetchImpl, calls } = fakeSquare({ unauthorizedOnce: true });
        await fetchCatalog(SECRETS, fetchImpl, NOW);
        expect(calls.filter(call => call.pathname === '/oauth2/token')).toHaveLength(2);
    });

    it('fails without logging the secrets when the token is refused', async () => {
        const { fetchImpl } = fakeSquare({ fail: ['token'] });
        await expect(fetchCatalog(SECRETS, fetchImpl, NOW)).rejects.toThrow(/HTTP 401/);
    });
});

describe('the cron step', () => {
    it('does nothing without the secrets, or on a Preview', async () => {
        const { fetchImpl } = fakeSquare();
        const env = { VIEWS_KV: makeKV() };
        expect(await refreshSquare(env, fetchImpl, NOW)).toEqual({ skipped: true });
        expect(squareConfigured({ ...SECRETS, IS_PREVIEW: 'true' })).toBe(false);
        expect(squareConfigured(previewEnv({ ...SECRETS }))).toBe(false);
        expect(fetchImpl).not.toHaveBeenCalled();
    });

    it('stores the catalog and the openings, without who would come', async () => {
        const { fetchImpl } = fakeSquare();
        const env = { ...SECRETS, VIEWS_KV: makeKV() };
        expect(await refreshSquare(env, fetchImpl, NOW)).toEqual({ services: true, openings: 2 });

        const openings = JSON.parse(env.VIEWS_KV.store.get('snapshot:openings')).value;
        expect(openings.services.ITEM_A.starts).toHaveLength(MAX_STARTS);
        expect(openings.services.ITEM_A.next).toBe('2026-12-15T23:00:00Z');
        // Fully booked is an empty list, not a missing service
        expect(openings.services.ITEM_B).toEqual({ next: null, starts: [] });
        expect(JSON.stringify(openings)).not.toMatch(/TM_SECRET_PERSON/);
    });

    it('reads the catalog again only after an hour', async () => {
        const env = { ...SECRETS, VIEWS_KV: makeKV() };
        await refreshSquare(env, fakeSquare().fetchImpl, NOW);
        const soon = fakeSquare();
        await refreshSquare(env, soon.fetchImpl, NOW + 5 * 60_000);
        expect(soon.calls.some(call => call.pathname.startsWith('/v2/catalog'))).toBe(false);
        const later = fakeSquare();
        await refreshSquare(env, later.fetchImpl, NOW + SERVICES_REFRESH_MS + 60_000);
        expect(later.calls.some(call => call.pathname.startsWith('/v2/catalog'))).toBe(true);
    });

    it('keeps the last catalog when Square is down, and still finds openings with it', async () => {
        const env = { ...SECRETS, VIEWS_KV: makeKV() };
        await refreshSquare(env, fakeSquare().fetchImpl, NOW);
        const before = env.VIEWS_KV.store.get('snapshot:services');
        const later = NOW + 2 * SERVICES_REFRESH_MS;
        const result = await refreshSquare(env, fakeSquare({ fail: ['catalog'] }).fetchImpl, later);
        expect(result).toEqual({ services: false, openings: 2 });
        expect(env.VIEWS_KV.store.get('snapshot:services')).toBe(before);
    });

    it('leaves out a service whose search failed, and the last good openings when all did', async () => {
        const env = { ...SECRETS, VIEWS_KV: makeKV() };
        await refreshSquare(env, fakeSquare({ fail: ['VAR_B'] }).fetchImpl, NOW);
        const openings = JSON.parse(env.VIEWS_KV.store.get('snapshot:openings')).value;
        expect(Object.keys(openings.services)).toEqual(['ITEM_A']);

        const before = env.VIEWS_KV.store.get('snapshot:openings');
        await expect(
            refreshSquare(env, fakeSquare({ fail: ['VAR_A', 'VAR_B'] }).fetchImpl, NOW + 60_000)
        ).rejects.toThrow(/every search failed/);
        expect(env.VIEWS_KV.store.get('snapshot:openings')).toBe(before);
    });
});

describe('the routes', () => {
    it('answer 503 before Square has been read', async () => {
        const env = { VIEWS_KV: makeKV() };
        expect((await handleServices(get('/services'), env)).status).toBe(503);
        expect((await handleOpenings(get('/openings'), env, NOW)).status).toBe(503);
    });

    it('serve the catalog and the openings from the snapshots', async () => {
        const env = { ...SECRETS, VIEWS_KV: makeKV() };
        vi.useFakeTimers({ now: NOW, toFake: ['Date'] });
        try {
            await refreshSquare(env, fakeSquare().fetchImpl, NOW);
            const services = await handleServices(get('/services'), env);
            expect(services.status).toBe(200);
            expect(services.headers.get('Cache-Control')).toBe('public, max-age=300');
            expect((await services.json()).services).toHaveLength(2);
        } finally {
            vi.useRealTimers();
        }
        // A start that has passed since the snapshot is not offered
        const before = Date.parse('2026-12-15T22:55:00Z');
        await refreshSquare(env, fakeSquare().fetchImpl, before);
        const response = await handleOpenings(get('/openings'), env, before + 10 * 60_000);
        expect(response.status).toBe(200);
        const body = await response.json();
        expect(body.services.ITEM_A.next).toBe('2026-12-16T00:00:00Z');
    });

    it('take only GET', async () => {
        const env = { VIEWS_KV: makeKV() };
        const post = new Request('https://andernet.dev/api/services', { method: 'POST' });
        expect((await handleServices(post, env)).status).toBe(405);
    });
});
