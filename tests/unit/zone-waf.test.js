import { describe, expect, it } from 'vitest';
import {
    GROUPS,
    KINDS,
    describeRule,
    mergeRules,
    ruleShape,
} from '../../scripts/cloudflare-zone.mjs';
import {
    API_METHODS,
    BLOCK_SECONDS,
    MCP_METHODS,
    POSTS_PER_MINUTE,
    rateLimitRules,
    wafRules,
} from '../../scripts/zone-waf.mjs';
import { HOST, RULE_PREFIX } from '../../scripts/zone-headers.mjs';

const all = { ...wafRules(), ...rateLimitRules() };

describe('the edge firewall rules (#539)', () => {
    it('are ours, and only for the apex host (the zone carries about twenty other apps)', () => {
        for (const [ref, rule] of Object.entries(all)) {
            expect(ref.startsWith(RULE_PREFIX), ref).toBe(true);
            expect(rule.expression.startsWith(`http.host eq "${HOST}" and `), ref).toBe(true);
            expect(rule.enabled, ref).toBe(true);
            expect(rule.action, ref).toBe('block');
        }
    });

    // Measured: the API sees GET, POST and HEAD; /mcp sees POST, GET and HEAD, and the transport
    // ends a session with DELETE. Blocking any of these would break a real client.
    it('let through every method the Worker answers', () => {
        for (const method of ['GET', 'HEAD', 'POST', 'OPTIONS']) {
            expect(API_METHODS).toContain(method);
            expect(MCP_METHODS).toContain(method);
        }
        expect(MCP_METHODS).toContain('DELETE');
        expect(API_METHODS).not.toContain('DELETE');
        const [api, mcp] = Object.values(wafRules());
        expect(api.expression).toContain('starts_with(http.request.uri.path, "/api/")');
        expect(api.expression).toContain(
            'not http.request.method in {"GET" "HEAD" "POST" "OPTIONS"}'
        );
        expect(mcp.expression).toContain('http.request.uri.path eq "/mcp"');
        expect(mcp.expression).toContain('"DELETE"');
    });

    it('rate-limit POSTs per address and location, leaving verified bots out', () => {
        const [rule] = Object.values(rateLimitRules());
        expect(rule.expression).toContain('http.request.method eq "POST"');
        expect(rule.expression).toContain('not cf.client.bot');
        expect(rule.ratelimit).toEqual({
            characteristics: ['cf.colo.id', 'ip.src'],
            period: 60,
            requests_per_period: POSTS_PER_MINUTE,
            mitigation_timeout: BLOCK_SECONDS,
        });
        // More than twice the busiest minute measured from every client together (54)
        expect(POSTS_PER_MINUTE).toBeGreaterThanOrEqual(2 * 54);
    });

    it('are groups the zone script knows how to apply, each in its own phase', () => {
        expect(GROUPS.waf).toMatchObject({
            kind: 'ruleset',
            phase: 'http_request_firewall_custom',
        });
        expect(GROUPS.ratelimit).toMatchObject({ kind: 'ruleset', phase: 'http_ratelimit' });
        expect(Object.keys(KINDS)).toContain('ruleset');
        expect(GROUPS.waf.values()).toEqual(wafRules());
        expect(GROUPS.ratelimit.values()).toEqual(rateLimitRules());
    });

    it('send the rate limit with the rule, and keep the rules that are not ours', () => {
        const theirs = { id: 'abc', expression: 'true', action: 'block' };
        const sent = mergeRules([theirs], rateLimitRules());
        expect(sent[0]).toBe(theirs);
        expect(sent[1]).toMatchObject({
            ref: `${RULE_PREFIX}ratelimit-posts`,
            ratelimit: { period: 60 },
        });
    });

    // The read side: what the API returns, without its own fields, compared with what is wanted
    it('read back with their rate limit, so a dry run after an apply says "as it should be"', () => {
        const [[ref, wanted]] = Object.entries(rateLimitRules());
        const live = { id: 'x', ref, version: '2', last_updated: 'now', ...wanted };
        expect(ruleShape(live)).toEqual({ ...wanted, action_parameters: undefined });
        expect(ruleShape({ ...wafRules()[`${RULE_PREFIX}waf-api-methods`] })).not.toHaveProperty(
            'ratelimit'
        );
    });

    it('are each described on one line', () => {
        const [api] = Object.values(wafRules());
        expect(describeRule(api)).toBe(`when ${api.expression} -> block`);
        const [limit] = Object.values(rateLimitRules());
        expect(describeRule(limit)).toBe(
            `when ${limit.expression} -> block over ${POSTS_PER_MINUTE} per 60s for ${BLOCK_SECONDS}s`
        );
    });
});
