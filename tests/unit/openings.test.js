/**
 * "Next opening: Tuesday at 6 pm" (modules/utils/openings.js): said in the business's time zone,
 * whatever the reader's device is set to.
 */
import { describe, expect, it } from 'vitest';
import { formatOpening, openingLine, soonestOpening } from '../../modules/utils/openings.js';

// Sunday, December 13, 2026, 9 pm in Chicago
const NOW = Date.parse('2026-12-14T03:00:00Z');

describe('formatOpening', () => {
    it.each([
        ['2026-12-14T04:30:00Z', 'today at 10:30 pm'],
        ['2026-12-15T00:00:00Z', 'tomorrow at 6 pm'],
        ['2026-12-15T16:30:00Z', 'Tuesday at 10:30 am'],
        ['2026-12-19T23:00:00Z', 'Saturday at 5 pm'],
        ['2026-12-22T00:00:00Z', 'Monday, December 21 at 6 pm'],
    ])('%s is "%s"', (start, words) => {
        expect(formatOpening(start, NOW)).toBe(words);
    });

    it('counts days in Chicago, not in UTC', () => {
        // Already Monday in UTC, still Sunday evening in Chicago
        expect(formatOpening('2026-12-14T04:00:00Z', NOW)).toBe('today at 10 pm');
        expect(formatOpening('2026-12-14T04:00:00Z', NOW, 'UTC')).toBe('today at 4 am');
    });

    it('says nothing for a time that is not one', () => {
        expect(formatOpening('soon', NOW)).toBe('');
    });
});

describe('openingLine', () => {
    it('is the sentence a service shows', () => {
        expect(openingLine({ next: '2026-12-15T00:00:00Z' }, NOW)).toBe(
            'Next opening: tomorrow at 6 pm'
        );
    });

    it('is nothing for a service that is fully booked, not checked, or not a time', () => {
        expect(openingLine({ next: null }, NOW)).toBeNull();
        expect(openingLine(undefined, NOW)).toBeNull();
        expect(openingLine({ next: 'x' }, NOW)).toBeNull();
    });
});

describe('soonestOpening', () => {
    it('is the soonest start of any service that has not passed', () => {
        const services = {
            a: {
                next: '2026-12-14T02:00:00Z',
                starts: ['2026-12-14T02:00:00Z', '2026-12-16T00:00:00Z'],
            },
            b: { next: '2026-12-15T00:00:00Z', starts: ['2026-12-15T00:00:00Z'] },
            c: { next: null, starts: [] },
        };
        expect(soonestOpening(services, NOW)).toEqual({ next: '2026-12-15T00:00:00Z' });
    });

    it('is no opening when there is none', () => {
        expect(soonestOpening({}, NOW)).toEqual({ next: null });
        expect(soonestOpening(undefined, NOW)).toEqual({ next: null });
    });
});
