/**
 * The daily copy of Square's services into data/services.json (scripts/sync-services.mjs) and the
 * one-time authorization helper (scripts/square-auth.mjs). Neither reaches Square here.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { checkServices, nextFile } from '../../scripts/sync-services.mjs';
import {
    REDIRECT_URL,
    SCOPES,
    authorizeUrl,
    codeFrom,
    parseVars,
    setVar,
} from '../../scripts/square-auth.mjs';

const root = join(import.meta.dirname, '..', '..');
const current = readFileSync(join(root, 'data', 'services.json'), 'utf8');
const data = JSON.parse(current);

describe('checking the answer', () => {
    it('accepts the file as it is', () => {
        expect(checkServices(data)).toEqual([]);
    });

    it('refuses an answer that holds a place', () => {
        const placed = structuredClone(data);
        placed.location.address = { address_line_1: '1 Example Way' };
        placed.location.coordinates = { latitude: 1, longitude: 2 };
        expect(checkServices(placed).join(' ')).toMatch(/place field \("address"\).*coordinates/);
    });

    it('refuses an answer with no services, or one missing what a page needs', () => {
        expect(checkServices({ ...data, services: [] })).toContain('there are no services');
        const broken = structuredClone(data);
        delete broken.services[0].priceCents;
        expect(checkServices(broken)[0]).toMatch(/incomplete/);
        expect(checkServices({ error: 'unavailable' }).length).toBeGreaterThan(0);
        expect(checkServices(null)).toEqual(['not an object']);
    });
});

describe('the next file', () => {
    it('is not written when only the date moved, so a quiet day makes no commit', () => {
        expect(nextFile(current, { ...data, asOf: '2027-01-01' })).toBeNull();
    });

    it('is written, with the new date, when a price changed in Square', () => {
        const changed = structuredClone(data);
        changed.asOf = '2027-01-01';
        changed.services[0].priceCents += 500;
        const text = nextFile(current, changed);
        expect(JSON.parse(text)).toEqual(changed);
        expect(text.endsWith('}\n')).toBe(true);
    });

    it('keeps only the fields the pages use, whatever else the Worker sends', () => {
        const extra = structuredClone(data);
        extra.location.facebook_url = 'https://example.com/';
        extra.services[0].teamMemberIds = ['TM_SOMEONE'];
        extra.services[0].priceCents += 100;
        const written = nextFile(current, extra);
        expect(written).not.toMatch(/facebook_url|TM_SOMEONE/);
        expect(Object.keys(JSON.parse(written).location)).toEqual(Object.keys(data.location));
    });

    it('keeps only the three fields the file has', () => {
        const extra = { ...structuredClone(data), cached: true, services: data.services.slice(1) };
        expect(Object.keys(JSON.parse(nextFile(current, extra)))).toEqual([
            'asOf',
            'location',
            'services',
        ]);
    });
});

describe('the authorization helper', () => {
    it('asks for read permissions only, and comes back to the registered address', () => {
        expect(SCOPES.every(scope => scope.endsWith('_READ'))).toBe(true);
        const url = new URL(authorizeUrl('https://connect.squareup.com', 'sq0idp-x', 'abc'));
        expect(url.searchParams.get('scope')).toBe(SCOPES.join(' '));
        expect(url.searchParams.get('redirect_uri')).toBe(REDIRECT_URL);
        expect(url.searchParams.get('state')).toBe('abc');
    });

    it('takes the code only from an answer to this request', () => {
        expect(codeFrom(`${REDIRECT_URL}?code=sq0cgp-1&state=abc`, 'abc')).toBe('sq0cgp-1');
        expect(() => codeFrom(`${REDIRECT_URL}?code=sq0cgp-1&state=zzz`, 'abc')).toThrow(
            /another try/
        );
        expect(() =>
            codeFrom(`${REDIRECT_URL}?error=access_denied&error_description=No&state=abc`, 'abc')
        ).toThrow(/Square said: No/);
    });

    it('reads and writes .dev.vars lines the way wrangler reads them', () => {
        const text = 'A=1\nSQUARE_REFRESH_TOKEN="old"\n';
        expect(parseVars(text)).toEqual({ A: '1', SQUARE_REFRESH_TOKEN: 'old' });
        expect(setVar(text, 'SQUARE_REFRESH_TOKEN', 'new')).toBe(
            'A=1\nSQUARE_REFRESH_TOKEN="new"\n'
        );
        expect(setVar('A=1', 'B', '2')).toBe('A=1\nB="2"\n');
        expect(setVar('', 'B', '2')).toBe('B="2"\n');
    });
});
