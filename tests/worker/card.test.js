/**
 * The business card's page in the Worker (worker/card.js): the capital-letter address in the printed
 * QR code, what a scan or a tap records and what it never does, and the daily history.
 */
import { describe, expect, it, vi } from 'vitest';
import worker from '../../worker/index.js';
import {
    HISTORY_KEY,
    HISTORY_QUERY,
    handleCardEvent,
    mergeDays,
    rollUpCard,
} from '../../worker/card.js';

const SITE = 'https://andernet.dev';
const PHONE =
    'Mozilla/5.0 (iPhone; CPU iPhone OS 26_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.1 Mobile/15E148 Safari/604.1';
const ctx = { waitUntil() {} };

const tap = (query, { headers = {}, method = 'POST' } = {}) =>
    new Request(`${SITE}/api/card-event?${query}`, {
        method,
        headers: {
            Origin: SITE,
            'User-Agent': PHONE,
            'CF-Connecting-IP': '203.0.113.7',
            ...headers,
        },
    });
const metrics = () => ({ METRICS: { writeDataPoint: vi.fn() } });

describe('the printed address', () => {
    const assets = () => ({
        fetch: vi.fn(async request => new Response(`page for ${new URL(request.url).pathname}`)),
    });

    it.each(['/CARD', '/CARD/'])('%s answers with the page itself, not a redirect', async path => {
        const env = { ASSETS: assets(), ...metrics() };
        const response = await worker.fetch(new Request(`${SITE}${path}`), env, ctx);
        expect(response.status).toBe(200);
        expect(await response.text()).toBe('page for /card/');
    });

    it('leaves no request record: a location and a time would say more than a count', async () => {
        const env = { ASSETS: assets(), ...metrics() };
        await worker.fetch(new Request(`${SITE}/CARD`), env, ctx);
        expect(env.METRICS.writeDataPoint).not.toHaveBeenCalled();
    });

    it('is not every spelling: another mix of capitals is still a missing page', async () => {
        const env = { ASSETS: assets(), ...metrics() };
        const response = await worker.fetch(new Request(`${SITE}/CaRd`), env, ctx);
        expect(await response.text()).toBe('page for /CaRd');
    });
});

describe('counting', () => {
    it.each([
        ['event=scan&detail=first', 'scan', 'first'],
        ['event=save', 'save', ''],
        ['event=topic&detail=passwords', 'topic', 'passwords'],
    ])('%s keeps only the words', async (query, event, detail) => {
        const env = metrics();
        const response = await worker.fetch(tap(query), env, ctx);
        expect(response.status).toBe(204);
        // The one record: nothing about the visitor, and no request record beside it
        expect(env.METRICS.writeDataPoint.mock.calls).toEqual([
            [{ indexes: [event], blobs: ['card', detail], doubles: [1] }],
        ]);
    });

    it.each([
        ['an unknown event', tap('event=hack')],
        ['no event', tap('')],
        ['a word that is not on the list', tap('event=topic&detail=my-secret')],
        ['a word where none belongs', tap('event=save&detail=first')],
        ['another site', tap('event=scan', { headers: { Origin: 'https://evil.example' } })],
        ['localhost', tap('event=scan', { headers: { Origin: 'http://localhost:4173' } })],
        ['a crawler', tap('event=scan', { headers: { 'User-Agent': 'Googlebot/2.1' } })],
    ])('ignores %s, with the same answer', async (_name, request) => {
        const env = metrics();
        const response = await handleCardEvent(request, env);
        expect(response.status).toBe(204);
        expect(env.METRICS.writeDataPoint).not.toHaveBeenCalled();
    });

    it('ignores a request with no Origin, and refuses a GET', async () => {
        const env = metrics();
        const request = tap('event=scan');
        request.headers.delete('Origin');
        await handleCardEvent(request, env);
        expect(env.METRICS.writeDataPoint).not.toHaveBeenCalled();
        expect((await handleCardEvent(tap('event=scan', { method: 'GET' }), env)).status).toBe(405);
    });

    it('stops counting one address that sends too many', async () => {
        const limit = vi.fn(async () => ({ success: false }));
        const env = { ...metrics(), CSP_LIMITER: { limit } };
        expect((await handleCardEvent(tap('event=save'), env)).status).toBe(204);
        expect(limit).toHaveBeenCalledWith({ key: 'card:203.0.113.7' });
        expect(env.METRICS.writeDataPoint).not.toHaveBeenCalled();
    });
});

describe('the history', () => {
    const now = new Date('2027-03-02T00:15:20Z');
    const row = (day, event, detail, n) => ({ day, event, detail, n });
    const kv = stored => ({ get: vi.fn(async () => stored), put: vi.fn(async () => {}) });
    const sql = data => ({ query: vi.fn(async () => ({ data })) });

    it('adds finished days, leaves out today and the partly covered first day, keeps old ones', () => {
        const stored = { '2026-11-30': { 'scan:first': 9 }, '2027-03-01': { save: 1 } };
        expect(
            mergeDays(
                stored,
                [
                    row('2026-12-12', 'scan', 'first', 5), // 80 days back: only part of it is read
                    row('2027-03-01', 'scan', 'first', '3'),
                    row('2027-03-01', 'save', '', 2),
                    row('2027-03-02', 'scan', 'again', 1),
                ],
                now
            )
        ).toEqual({
            '2026-11-30': { 'scan:first': 9 },
            '2027-03-01': { 'scan:first': 3, save: 2 },
        });
    });

    it('runs in one five-minute slot a day, so it costs one query and one write', async () => {
        const env = { VIEWS_KV: kv(null), ANALYTICS_SQL: sql([row('2027-03-01', 'save', '', 2)]) };
        for (const time of ['00:10:10', '00:20:10', '12:15:10']) {
            expect(await rollUpCard(env, new Date(`2027-03-02T${time}Z`))).toBe(false);
        }
        expect(env.ANALYTICS_SQL.query).not.toHaveBeenCalled();
        expect(await rollUpCard(env, now)).toBe(true);
        expect(env.ANALYTICS_SQL.query).toHaveBeenCalledWith({ query: HISTORY_QUERY });
        expect(env.VIEWS_KV.put).toHaveBeenCalledWith(
            HISTORY_KEY,
            JSON.stringify({ '2027-03-01': { save: 2 } })
        );
    });

    it('writes nothing when nothing changed, or when the numbers cannot be read', async () => {
        const same = {
            VIEWS_KV: kv({ '2027-03-01': { save: 2 } }),
            ANALYTICS_SQL: sql([row('2027-03-01', 'save', '', 2)]),
        };
        expect(await rollUpCard(same, now)).toBe(false);
        const broken = {
            VIEWS_KV: kv({}),
            ANALYTICS_SQL: { query: vi.fn(async () => Promise.reject(new Error('down'))) },
        };
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        expect(await rollUpCard(broken, now)).toBe(false);
        warn.mockRestore();
        for (const env of [same, broken]) expect(env.VIEWS_KV.put).not.toHaveBeenCalled();
    });
});
