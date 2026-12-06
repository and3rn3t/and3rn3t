/**
 * A year of status history (#418): which day a cron run rolls up, the rows it writes from
 * Analytics Engine's answers, and what /api/stats reads back.
 */
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it, vi } from 'vitest';

import {
    BACKFILL_DAYS,
    dayQueries,
    history,
    nextDay,
    rollUp,
    shapeDay,
} from '../../worker/status-history.js';

/** A D1Database over an in-memory SQLite with the status migrations applied. */
function d1() {
    const db = new DatabaseSync(':memory:');
    db.exec(readFileSync('migrations/status/0001_daily.sql', 'utf8'));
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
        batch: async statements => Promise.all(statements.map(s => s.run())),
        db,
    };
}

/** Analytics Engine answering each of the four day queries. */
const analytics = (answers = {}) => ({
    query: vi.fn(async ({ query }) => {
        if (query.includes("blob1 = 'probe'"))
            return {
                data: answers.probes ?? [
                    { outcome: 'ok', n: 287 },
                    { outcome: 'fail', n: 1 },
                ],
            };
        if (query.includes('GROUP BY route'))
            return { data: answers.routes ?? [{ route: '/views', p75: 12, p95: 40.04 }] };
        if (query.includes("blob1 IN ('csp'"))
            return { data: answers.events ?? [{ kind: 'csp', n: 3 }] };
        return { data: answers.api ?? [{ p75: 10, p95: 55.55, n: 900 }] };
    }),
});

const at = iso => new Date(iso);

describe('nextDay', () => {
    it('is yesterday from 00:15 UTC, and not before', () => {
        expect(nextDay(new Set(), at('2026-12-06T00:20:00Z'))).toBe('2026-12-05');
        expect(nextDay(new Set(), at('2026-12-06T00:05:00Z'))).toBe('2026-12-04');
    });

    it('then the newest day without a row, back to the edge of Analytics Engine', () => {
        const done = new Set(['2026-12-05', '2026-12-04']);
        expect(nextDay(done, at('2026-12-06T12:00:00Z'))).toBe('2026-12-03');
        const all = new Set(
            Array.from({ length: BACKFILL_DAYS }, (_, i) =>
                new Date(Date.UTC(2026, 11, 5) - i * 86_400_000).toISOString().slice(0, 10)
            )
        );
        expect(nextDay(all, at('2026-12-06T12:00:00Z'))).toBeNull();
    });
});

describe('dayQueries', () => {
    it('covers exactly one UTC day, and only takes a real date', () => {
        expect(dayQueries('2026-12-31').probes).toContain(
            "timestamp >= toDateTime('2026-12-31 00:00:00') AND timestamp < toDateTime('2027-01-01 00:00:00')"
        );
        expect(() => dayQueries("2026-12-01'; DROP")).toThrow();
    });
});

describe('shapeDay', () => {
    const results = {
        probes: [
            { outcome: 'ok', n: '287' },
            { outcome: 'fail', n: 1 },
        ],
        api: [{ p75: 10.04, p95: 55.55, n: 900 }],
        routes: [{ route: '/views', p75: 12, p95: 40 }],
        events: [
            { kind: 'csp', n: 3 },
            { kind: 'client-error', n: 2 },
        ],
    };

    it('sums the probes and keeps the latency to a tenth of a millisecond', () => {
        expect(shapeDay('2026-12-05', results, at('2026-12-06T00:20:00Z'))).toEqual({
            daily: {
                day: '2026-12-05',
                probes: 288,
                ok: 287,
                p75_ms: 10,
                p95_ms: 55.6,
                csp_reports: 3,
                client_errors: 2,
                rolled_up_at: '2026-12-06T00:20:00.000Z',
            },
            routes: [{ day: '2026-12-05', route: '/views', p75_ms: 12, p95_ms: 40 }],
        });
    });

    it('writes a day with no data as probes 0, and nothing when a query failed', () => {
        const empty = shapeDay('2026-09-01', {
            probes: [],
            api: [{ n: 0 }],
            routes: [],
            events: [],
        });
        expect(empty.daily).toMatchObject({ probes: 0, ok: 0, p75_ms: null, p95_ms: null });
        expect(shapeDay('2026-12-05', { ...results, api: null })).toBeNull();
    });
});

describe('rollUp and history', () => {
    it('writes one day per run, and /api/stats reads the days with probes, oldest first', async () => {
        const env = { STATUS_DB: d1(), ANALYTICS_SQL: analytics() };
        expect(await rollUp(env, at('2026-12-06T00:20:00Z'))).toBe('2026-12-05');
        expect(await rollUp(env, at('2026-12-06T00:25:00Z'))).toBe('2026-12-04');
        expect(env.STATUS_DB.db.prepare('SELECT COUNT(*) AS n FROM daily_route').get().n).toBe(2);

        expect(await history(env)).toEqual([
            { day: '2026-12-04', probes: 288, ok: 287, p95Ms: 55.6 },
            { day: '2026-12-05', probes: 288, ok: 287, p95Ms: 55.6 },
        ]);
    });

    it('leaves days with no probes out of the history, but does not retry them', async () => {
        const env = { STATUS_DB: d1(), ANALYTICS_SQL: analytics({ probes: [], api: [{ n: 0 }] }) };
        expect(await rollUp(env, at('2026-12-06T00:20:00Z'))).toBe('2026-12-05');
        expect(await rollUp(env, at('2026-12-06T00:25:00Z'))).toBe('2026-12-04');
        expect(await history(env)).toEqual([]);
    });

    it('writes nothing when Analytics Engine fails, so the day is tried again', async () => {
        const failing = { query: vi.fn(async () => Promise.reject(new Error('down'))) };
        const env = { STATUS_DB: d1(), ANALYTICS_SQL: failing };
        expect(await rollUp(env, at('2026-12-06T00:20:00Z'))).toBeNull();
        expect(await history(env)).toEqual([]);
    });

    it('does nothing without the bindings, and history is null without a database', async () => {
        expect(await rollUp({}, at('2026-12-06T00:20:00Z'))).toBeNull();
        expect(await history({})).toBeNull();
    });
});

describe('for agents', () => {
    it('replaces the days with a one-line summary', async () => {
        const { statsForAgents, summarizeHistory } = await import('../../worker/status-history.js');
        const days = [
            { day: '2026-12-04', probes: 288, ok: 288, p95Ms: 50 },
            { day: '2026-12-05', probes: 288, ok: 287, p95Ms: 55 },
        ];
        expect(statsForAgents({ generatedAt: 'x', history: days })).toEqual({
            generatedAt: 'x',
            history: { from: '2026-12-04', to: '2026-12-05', days: 2, uptimePercent: 99.82 },
        });
        expect(summarizeHistory([])).toBeNull();
        expect(statsForAgents({ history: null }).history).toBeNull();
    });
});
