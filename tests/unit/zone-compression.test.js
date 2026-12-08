import { describe, expect, it } from 'vitest';
import { GROUPS, KINDS, describeRule } from '../../scripts/cloudflare-zone.mjs';
import {
    COMPRESSED_TYPES,
    COMPRESSION_EXPRESSION,
    compressionRules,
} from '../../scripts/zone-compression.mjs';
import { HOST, RULE_PREFIX } from '../../scripts/zone-headers.mjs';

describe('the compression rule (#541)', () => {
    const rules = compressionRules();
    const [ref, rule] = Object.entries(rules)[0];

    it('is ours, and only for the apex host (the zone carries about twenty other apps)', () => {
        expect(Object.keys(rules)).toHaveLength(1);
        expect(ref.startsWith(RULE_PREFIX)).toBe(true);
        expect(rule.expression.startsWith(`http.host eq "${HOST}" and `)).toBe(true);
    });

    // Measured 2026-12-08: at the edge's level, gzip was smallest and zstd largest for every file
    it('offers gzip first, then Brotli, then Zstandard', () => {
        expect(rule.action).toBe('compress_response');
        expect(rule.enabled).toBe(true);
        expect(rule.action_parameters).toEqual({
            algorithms: [{ name: 'gzip' }, { name: 'brotli' }, { name: 'zstd' }],
        });
    });

    // Images and the post readings are compressed already, and the readings are served in ranges
    it('touches text only, never images or audio', () => {
        for (const type of COMPRESSED_TYPES) {
            expect(type).toMatch(/^(text\/|application\/|image\/svg\+xml$)/);
            expect(COMPRESSION_EXPRESSION).toContain(`"${type}"`);
        }
        for (const type of ['image/png', 'image/avif', 'image/webp', 'audio/mpeg', 'font/woff2']) {
            expect(COMPRESSION_EXPRESSION).not.toContain(`"${type}"`);
        }
        // The types the site serves as text today (checked against the live site)
        for (const type of ['text/html', 'text/javascript', 'text/css', 'application/xml']) {
            expect(COMPRESSED_TYPES).toContain(type);
        }
        // The media type has no parameters ("application/vnd.oai.openapi+json;version=3.1")
        expect(COMPRESSION_EXPRESSION).toContain('http.response.content_type.media_type in {');
    });

    it('is a group the zone script knows how to apply, in the compression phase', () => {
        expect(GROUPS.compression.kind).toBe('ruleset');
        expect(GROUPS.compression.phase).toBe('http_response_compression');
        expect(Object.keys(KINDS)).toContain(GROUPS.compression.kind);
        expect(GROUPS.compression.values()).toEqual(rules);
    });

    it('is described on one line, without the list of types', () => {
        expect(describeRule(rule)).toBe(
            `when http.host eq "${HOST}" and text -> compress: gzip, brotli, zstd`
        );
    });
});

describe('Encrypted Client Hello (#541)', () => {
    it('is on, as a zone setting', () => {
        expect(GROUPS.ech).toMatchObject({ kind: 'settings', values: { ech: 'on' } });
    });
});
