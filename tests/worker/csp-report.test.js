/**
 * POST /csp-report: reading both report formats, keeping three short strings and nothing else,
 * and giving a hostile sender nothing to learn. The metrics binding is a spy.
 */
import { describe, expect, it, vi } from 'vitest';
import worker from '../../worker/index.js';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
    blockedSource,
    directiveName,
    handleCspReport,
    isExtensionSource,
    isPagePath,
    pageOf,
    parseReports,
    policyName,
    sinkName,
} from '../../worker/csp-report.js';

const legacy = (overrides = {}) =>
    JSON.stringify({
        'csp-report': {
            'document-uri': 'https://andernet.dev/status/?secret=1#frag',
            'blocked-uri': 'https://evil.example/path/x.js?token=abc',
            'effective-directive': 'script-src-elem',
            'violated-directive': 'script-src-elem',
            ...overrides,
        },
    });

const modern = (...bodies) =>
    JSON.stringify(
        bodies.map(body => ({ type: 'csp-violation', url: 'https://andernet.dev/', body }))
    );

const post = (body, headers = {}) =>
    new Request('https://andernet.dev/api/csp-report', {
        method: 'POST',
        headers: { 'Content-Type': 'application/csp-report', ...headers },
        body,
    });

const points = METRICS => METRICS.writeDataPoint.mock.calls.map(([point]) => point);
const envWithMetrics = (extra = {}) => ({ METRICS: { writeDataPoint: vi.fn() }, ...extra });

describe('reading the parts', () => {
    it('directiveName keeps only the directives the policy has', () => {
        expect(directiveName('script-src-elem')).toBe('script-src-elem');
        expect(directiveName("script-src 'self' https://x.dev")).toBe('script-src');
        expect(directiveName('SCRIPT-SRC')).toBe('script-src');
        // A name from the sender would be unbounded
        for (const bad of ['', undefined, 'made-up-directive-' + 'x'.repeat(500), '<script>']) {
            expect(directiveName(bad)).toBe('other');
        }
    });

    it('blockedSource reduces an address to a host or a keyword, never a path or a query', () => {
        expect(blockedSource('https://evil.example/path/x.js?token=abc')).toBe('evil.example');
        expect(blockedSource('HTTPS://CDN.Example.COM')).toBe('cdn.example.com');
        expect(blockedSource('inline')).toBe('inline');
        expect(blockedSource('eval')).toBe('eval');
        expect(blockedSource('data:image/png;base64,AAAA')).toBe('data');
        expect(blockedSource('blob:https://andernet.dev/1234')).toBe('blob');
        expect(blockedSource('')).toBe('unknown');
        expect(blockedSource('not a url at all')).toBe('other');
        expect(blockedSource(`https://${'a'.repeat(300)}.example`).length).toBeLessThanOrEqual(100);
    });

    it('pageOf drops the query and the fragment, and caps the path', () => {
        expect(pageOf('https://andernet.dev/status/?secret=1#frag')).toEqual({
            host: 'andernet.dev',
            path: '/status/',
        });
        expect(pageOf(`https://andernet.dev/${'p'.repeat(400)}`).path.length).toBeLessThanOrEqual(
            100
        );
        expect(pageOf('garbage')).toEqual({ host: '', path: '' });
        expect(pageOf(undefined)).toEqual({ host: '', path: '' });
    });

    it('parseReports reads the legacy report-uri format', () => {
        expect(parseReports(legacy())).toEqual([
            {
                documentUrl: 'https://andernet.dev/status/?secret=1#frag',
                blockedUrl: 'https://evil.example/path/x.js?token=abc',
                directive: 'script-src-elem',
            },
        ]);
    });

    it('parseReports reads the Reporting API format, and skips other report types', () => {
        const raw = JSON.stringify([
            { type: 'deprecation', body: { id: 'x' } },
            {
                type: 'csp-violation',
                url: 'https://andernet.dev/',
                body: { blockedURL: 'inline', effectiveDirective: 'style-src-elem' },
            },
        ]);
        expect(parseReports(raw)).toEqual([
            {
                documentUrl: 'https://andernet.dev/',
                blockedUrl: 'inline',
                directive: 'style-src-elem',
            },
        ]);
    });

    it('parseReports gives nothing for junk, and at most five for a flood', () => {
        for (const junk of ['', 'not json', 'null', '42', '{}', '[]', '{"csp-report":null}']) {
            expect(parseReports(junk), junk).toEqual([]);
        }
        const many = modern(...Array.from({ length: 50 }, () => ({ blockedURL: 'inline' })));
        expect(parseReports(many)).toHaveLength(5);
    });
});

// A report is JSON from a stranger, and these used to throw ("Cannot convert object to primitive
// value"), turning the promised empty 204 into a 500
describe('hostile field values', () => {
    const hostile = [{ toString: null }, ['img-src'], [], {}, 5, true, null];

    it.each(hostile.map(value => [JSON.stringify(value), value]))(
        'the parts treat %s as no text at all',
        (_label, value) => {
            expect(directiveName(value)).toBe('other');
            expect(blockedSource(value)).toBe('unknown');
            expect(pageOf(value)).toEqual({ host: '', path: '' });
        }
    );

    it.each(hostile.map(value => [JSON.stringify(value), value]))(
        'a report with %s in each field gets a 204',
        async (_label, value) => {
            const env = envWithMetrics();
            for (const field of ['effective-directive', 'blocked-uri', 'document-uri']) {
                const body = JSON.stringify({
                    'csp-report': {
                        'document-uri': 'https://andernet.dev/',
                        'blocked-uri': 'inline',
                        'effective-directive': 'img-src',
                        [field]: value,
                    },
                });
                const response = await handleCspReport(post(body), env);
                expect(response.status, field).toBe(204);
            }
        }
    );

    it('a hostile field still records what can be read of it, as "other" or "unknown"', async () => {
        const env = envWithMetrics();
        await handleCspReport(
            post(
                JSON.stringify({
                    'csp-report': {
                        'document-uri': 'https://andernet.dev/x/',
                        'blocked-uri': { toString: null },
                        'effective-directive': ['img-src'],
                    },
                })
            ),
            env
        );
        expect(points(env.METRICS)).toEqual([
            { indexes: ['other'], blobs: ['csp', 'unknown', '/x/'], doubles: [1] },
        ]);
    });

    it('survives odd shapes of the whole body', async () => {
        const env = envWithMetrics();
        for (const body of [
            '{"csp-report": "text"}',
            '{"csp-report": [1, 2]}',
            '[{"type":"csp-violation","body":"text"}]',
            '[{"type":"csp-violation","body":null},null,5,"x"]',
            '[[[[[[[[[[]]]]]]]]]]',
            '{"a":{"b":{"c":{"d":{}}}}}',
            '"just a string"',
        ]) {
            expect((await handleCspReport(post(body), env)).status, body).toBe(204);
        }
    });
});

describe('the setting that says reporting is on', () => {
    const toml = readFileSync(join(import.meta.dirname, '../../wrangler.toml'), 'utf8');

    /** The lines of one `[table]`, up to the next table header (or null if there is no such table). */
    function tableBody(text, name) {
        const lines = text.split('\n');
        const start = lines.findIndex(line => line.trim() === `[${name}]`);
        if (start === -1) return null;
        const body = [];
        for (const line of lines.slice(start + 1)) {
            if (/^\s*\[/.test(line)) break;
            body.push(line);
        }
        return body.join('\n');
    }

    // Only [vars] reaches the Worker as env.CSP_REPORTING_SINCE: under any other table it is
    // ignored, and /status/ would show "not switched on" however it is set
    it('is in [vars], once, where the Worker can read it', () => {
        const vars = tableBody(toml, 'vars');
        expect(vars, 'wrangler.toml has no [vars] table').not.toBeNull();
        expect(vars).toMatch(/^CSP_REPORTING_SINCE = ".*"$/m);
        expect(vars.match(/^CSP_REPORTING_SINCE\b/gm)).toHaveLength(1);
    });

    // A Preview inherits no var (#421), so [previews.vars] has its own copy: the same date
    it('has the same date in [previews.vars], and nowhere else', () => {
        const line = /^CSP_REPORTING_SINCE = ".*"$/m;
        expect(tableBody(toml, 'previews.vars')?.match(line)?.[0]).toBe(
            tableBody(toml, 'vars').match(line)[0]
        );
        expect(toml.match(/^CSP_REPORTING_SINCE\b/gm)).toHaveLength(2);
    });

    // Set only once someone has seen the live header carry report-uri: empty is the safe default,
    // and a date must be a real one that has come (a future date would claim collection that has
    // not started)
    it('is empty, or the real day reporting was switched on', () => {
        const [, day] = tableBody(toml, 'vars').match(/^CSP_REPORTING_SINCE = "(.*)"$/m);
        if (day === '') return;
        expect(day).toMatch(/^\d{4}-\d{2}-\d{2}$/);
        expect(Number.isNaN(Date.parse(day))).toBe(false);
        expect(Date.parse(`${day}T00:00:00Z`)).toBeLessThanOrEqual(Date.now());
        // The day the policy got report-uri: not before this feature existed
        expect(day >= '2026-11-13').toBe(true);
    });

    it('reads a table up to the next header, not past it', () => {
        const sample = '[a]\nx = 1\n# note\n[b]\ny = 2\n\n[[c]]\nz = 3\n';
        expect(tableBody(sample, 'a')).toBe('x = 1\n# note');
        expect(tableBody(sample, 'b')).toBe('y = 2\n');
        expect(tableBody(sample, 'missing')).toBeNull();
    });
});

describe('Trusted Types reports', () => {
    const trusted = (overrides = {}) =>
        legacy({
            'blocked-uri': 'trusted-types-sink',
            'effective-directive': 'require-trusted-types-for',
            'violated-directive': "require-trusted-types-for 'script'",
            'script-sample': 'Element innerHTML|<img src=x onerror="steal(document.cookie)">',
            ...overrides,
        });

    it('the two directives are known, so they are not folded into "other"', () => {
        expect(directiveName('require-trusted-types-for')).toBe('require-trusted-types-for');
        expect(directiveName("require-trusted-types-for 'script'")).toBe(
            'require-trusted-types-for'
        );
        expect(directiveName('trusted-types')).toBe('trusted-types');
    });

    it('sinkName keeps the sink and never what was put into it', () => {
        expect(sinkName('Element innerHTML|<b>secret page text</b>')).toBe(
            'sink:element-innerhtml'
        );
        expect(sinkName('HTMLScriptElement src|https://x.example/a.js?token=abc')).toBe(
            'sink:htmlscriptelement-src'
        );
        expect(sinkName('Function|alert(1)')).toBe('sink:function');
        expect(sinkName('element innerhtml')).toBe('sink:element-innerhtml');
    });

    it.each([
        ['an unknown sink', 'Brand New Sink|x'],
        ['text that could be anything', '<script>alert(1)</script>'],
        ['nothing', ''],
        ['not text', undefined],
        ['a very long name', `${'x'.repeat(500)}|y`],
    ])('sinkName says "other" for %s', (_name, sample) => {
        expect(sinkName(sample)).toBe('sink:other');
    });

    it('parseReports carries the sample in both formats', () => {
        expect(parseReports(trusted())[0].sample).toContain('Element innerHTML');
        const [modernReport] = parseReports(
            modern({
                blockedURL: 'trusted-types-sink',
                effectiveDirective: 'require-trusted-types-for',
                sample: 'Element outerHTML|x',
            })
        );
        expect(modernReport.sample).toBe('Element outerHTML|x');
    });

    it('is recorded as the directive and the sink, with nothing from the value', async () => {
        const env = envWithMetrics();
        await handleCspReport(post(trusted()), env);
        expect(points(env.METRICS)).toEqual([
            {
                indexes: ['require-trusted-types-for'],
                blobs: ['csp', 'sink:element-innerhtml', '/status/'],
                doubles: [1],
            },
        ]);
        expect(JSON.stringify(points(env.METRICS))).not.toMatch(/steal|cookie|onerror|img/);
    });

    it('a policy with an unknown name is recorded under its directive, as policy:other', async () => {
        const env = envWithMetrics();
        await handleCspReport(
            post(
                legacy({
                    'blocked-uri': 'trusted-types-policy',
                    'effective-directive': 'trusted-types',
                })
            ),
            env
        );
        const [point] = points(env.METRICS);
        expect(point.indexes).toEqual(['trusted-types']);
        expect(point.blobs[1]).toBe('policy:other');
    });

    it("keeps a known policy name, so one of the site's own made twice shows as itself", async () => {
        const env = envWithMetrics();
        await handleCspReport(
            post(
                JSON.stringify([
                    {
                        type: 'csp-violation',
                        body: {
                            documentURL: 'https://andernet.dev/',
                            blockedURL: 'trusted-types-policy',
                            effectiveDirective: 'trusted-types',
                            sample: 'andernet',
                        },
                    },
                ])
            ),
            env
        );
        expect(points(env.METRICS)[0].blobs[1]).toBe('policy:andernet');
    });

    it('never keeps a policy name it does not know: that would be page content', () => {
        expect(sinkName('Worker constructor|https://andernet.dev/x.js')).toBe(
            'sink:worker-constructor'
        );
        expect(policyName('DOMPurify')).toBe('policy:dompurify');
        expect(policyName('goog#html')).toBe('policy:goog#html');
        expect(policyName('steal-cookies')).toBe('policy:other');
        expect(policyName(42)).toBe('policy:other');
    });

    it('ignores a report a browser extension caused, in either format', async () => {
        const env = envWithMetrics();
        await handleCspReport(
            post(
                legacy({
                    'blocked-uri': 'trusted-types-policy',
                    'effective-directive': 'trusted-types',
                    'source-file': 'chrome-extension://abcdefghijklmnop/inject.js',
                })
            ),
            env
        );
        await handleCspReport(
            post(
                JSON.stringify([
                    {
                        type: 'csp-violation',
                        body: {
                            documentURL: 'https://andernet.dev/',
                            blockedURL: 'trusted-types-sink',
                            effectiveDirective: 'require-trusted-types-for',
                            sample: 'Element innerHTML|<div>',
                            sourceFile: 'moz-extension://1234/content.js',
                        },
                    },
                ])
            ),
            env
        );
        expect(points(env.METRICS)).toEqual([]);
    });

    it("tells extension code apart from the site's own", () => {
        for (const file of [
            'chrome-extension://x/a.js',
            'moz-extension://x/a.js',
            'safari-web-extension://x/a.js',
            'safari-extension://x/a.js',
        ]) {
            expect(isExtensionSource(file)).toBe(true);
        }
        for (const file of [
            'https://andernet.dev/main.js',
            '',
            undefined,
            'https://chrome-extension.example/',
        ]) {
            expect(isExtensionSource(file)).toBe(false);
        }
    });
});

describe('which paths are pages', () => {
    it('takes directories and .html files, and nothing under /api/ or /mcp', () => {
        for (const path of ['/', '/posts/x/', '/status/', '/404.html']) {
            expect(isPagePath(path)).toBe(true);
        }
        for (const path of [
            '',
            '/feed.xml',
            '/posts/podcast.xml',
            '/api/webmention',
            '/api/x/',
            '/mcp',
            '/llms.txt',
        ]) {
            expect(isPagePath(path)).toBe(false);
        }
    });
});

describe('POST /api/csp-report', () => {
    it('records one data point per report: a directive, a host and a path, nothing else', async () => {
        const env = envWithMetrics();
        const response = await handleCspReport(post(legacy()), env);
        expect(response.status).toBe(204);
        expect(points(env.METRICS)).toEqual([
            {
                indexes: ['script-src-elem'],
                blobs: ['csp', 'evil.example', '/status/'],
                doubles: [1],
            },
        ]);
        // No query string, token, address or user agent anywhere in what was stored
        expect(JSON.stringify(points(env.METRICS))).not.toMatch(
            /secret|token|frag|203\.0\.113|Mozilla/
        );
    });

    it('records each report in a batch', async () => {
        const env = envWithMetrics();
        const body = modern(
            {
                documentURL: 'https://andernet.dev/',
                blockedURL: 'inline',
                effectiveDirective: 'script-src-elem',
            },
            {
                documentURL: 'https://andernet.dev/posts/x/',
                blockedURL: 'https://a.example/',
                effectiveDirective: 'img-src',
            }
        );
        await handleCspReport(post(body, { 'Content-Type': 'application/reports+json' }), env);
        expect(points(env.METRICS).map(point => point.indexes[0])).toEqual([
            'script-src-elem',
            'img-src',
        ]);
    });

    it("ignores a report about any other site (it cannot inflate this one's numbers)", async () => {
        const env = envWithMetrics();
        await handleCspReport(post(legacy({ 'document-uri': 'https://other.example/' })), env);
        await handleCspReport(
            post(legacy({ 'document-uri': 'https://andernet.dev.evil.example/' })),
            env
        );
        await handleCspReport(post(legacy({ 'document-uri': 'nonsense' })), env);
        expect(env.METRICS.writeDataPoint).not.toHaveBeenCalled();
    });

    it("ignores a report from a feed or an API answer: that is the browser's viewer page (#444)", async () => {
        const env = envWithMetrics();
        for (const path of ['/feed.xml', '/posts/podcast.xml', '/api/webmention', '/llms.txt']) {
            await handleCspReport(
                post(
                    legacy({
                        'document-uri': `https://andernet.dev${path}`,
                        'blocked-uri': 'inline',
                        'effective-directive': 'style-src-elem',
                    })
                ),
                env
            );
        }
        expect(env.METRICS.writeDataPoint).not.toHaveBeenCalled();
    });

    it('answers 204 to everything, so a sender learns nothing from the reply', async () => {
        const env = envWithMetrics();
        for (const body of [legacy(), 'not json', '', '[]', 'x'.repeat(20_000)]) {
            const response = await handleCspReport(post(body), env);
            expect(response.status).toBe(204);
            expect(await response.text()).toBe('');
        }
    });

    it('refuses a body over 8 KB without recording it, by its declared size or by reading it', async () => {
        const env = envWithMetrics();
        const big = legacy({ 'original-policy': 'x'.repeat(9000) });
        await handleCspReport(post(big, { 'Content-Length': String(big.length) }), env);
        // No declared size: the reader stops at the cap
        const undeclared = new Request('https://andernet.dev/api/csp-report', {
            method: 'POST',
            duplex: 'half',
            body: new ReadableStream({
                start(controller) {
                    controller.enqueue(new TextEncoder().encode(big));
                    controller.close();
                },
            }),
        });
        expect((await handleCspReport(undeclared, env)).status).toBe(204);
        expect(env.METRICS.writeDataPoint).not.toHaveBeenCalled();
    });

    it('is limited per address, and a limited sender still gets a 204', async () => {
        const limit = vi.fn(async () => ({ success: false }));
        const env = envWithMetrics({ CSP_LIMITER: { limit } });
        const response = await handleCspReport(
            post(legacy(), { 'CF-Connecting-IP': '198.51.100.7' }),
            env
        );
        expect(response.status).toBe(204);
        expect(limit).toHaveBeenCalledWith({ key: 'csp:198.51.100.7' });
        expect(env.METRICS.writeDataPoint).not.toHaveBeenCalled();
    });

    it('answers a GET with 405 and says what it takes', async () => {
        const response = await handleCspReport(
            new Request('https://andernet.dev/api/csp-report'),
            {}
        );
        expect(response.status).toBe(405);
        expect(response.headers.get('Allow')).toBe('POST');
    });

    it('does not break without the metrics binding (local development)', async () => {
        expect((await handleCspReport(post(legacy()), {})).status).toBe(204);
    });
});

describe('through the Worker', () => {
    it('is routed at /api/csp-report and at the workers.dev address', async () => {
        for (const path of ['/api/csp-report', '/csp-report']) {
            const env = envWithMetrics();
            const response = await worker.fetch(
                new Request(`https://andernet.dev${path}`, { method: 'POST', body: legacy() }),
                env,
                {}
            );
            expect(response.status, path).toBe(204);
        }
    });

    // The report is recorded on its own; the request that carried it would add a location and a
    // browser/agent guess to a data point about nothing
    it('writes only the report, not a data point about the request that carried it', async () => {
        const env = envWithMetrics();
        await worker.fetch(
            new Request('https://andernet.dev/api/csp-report', { method: 'POST', body: legacy() }),
            env,
            {}
        );
        expect(points(env.METRICS)).toHaveLength(1);
        expect(points(env.METRICS)[0].blobs[0]).toBe('csp');
    });
});
