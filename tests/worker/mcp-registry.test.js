/**
 * The MCP Registry listing (#420): server.json stays in step with the server, and MCP sessions
 * are counted by client name so the effect of the listing can be measured.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';

import { serverCard } from '../../worker/discovery.js';
import { initializeClient } from '../../worker/mcp.js';
import { SERVER_ICONS, SERVER_VERSION } from '../../worker/mcp-meta.js';
import { SITE_ORIGIN } from '../../worker/site-data.js';
import { QUERIES, shapeMcpClients } from '../../worker/stats.js';
import { mcpClientName, recordMcpInit } from '../../worker/telemetry.js';

const serverJson = JSON.parse(readFileSync('server.json', 'utf8'));

describe('server.json', () => {
    it('has the server version, so a release cannot drift from the listing', () => {
        expect(serverJson.version).toBe(SERVER_VERSION);
    });

    it('points at this site’s /mcp, with the server card’s title and icons', () => {
        expect(serverJson.remotes).toEqual([
            { type: 'streamable-http', url: `${SITE_ORIGIN}/mcp` },
        ]);
        expect(serverJson.title).toBe(serverCard().serverInfo.title);
        expect(serverJson.icons).toEqual(SERVER_ICONS);
        expect(serverJson.websiteUrl).toBe(`${SITE_ORIGIN}/`);
    });

    it('is named in the domain’s namespace and keeps to the registry’s limits', () => {
        expect(serverJson.name).toBe('dev.andernet/portfolio');
        expect(serverJson.name).toMatch(/^[a-zA-Z0-9.-]+\/[a-zA-Z0-9._-]+$/);
        expect(serverJson.description.length).toBeGreaterThan(0);
        expect(serverJson.description.length).toBeLessThanOrEqual(100);
        expect(serverJson.$schema).toMatch(/server\.schema\.json$/);
    });
});

describe('MCP sessions by client', () => {
    const post = body =>
        new Request(`${SITE_ORIGIN}/mcp`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: typeof body === 'string' ? body : JSON.stringify(body),
        });
    const init = name => ({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: { clientInfo: { name, version: '1' } },
    });

    it('finds the client name in an initialize request, single or batched', async () => {
        expect(await initializeClient(post(init('claude-ai')))).toBe('claude-ai');
        expect(await initializeClient(post([{ method: 'ping' }, init('Goose')]))).toBe('Goose');
    });

    it('is null for other requests and for a body that is not JSON', async () => {
        expect(await initializeClient(post({ jsonrpc: '2.0', method: 'tools/list' }))).toBeNull();
        expect(await initializeClient(post('not json'))).toBeNull();
    });

    it('leaves the body for the handler to read', async () => {
        const request = post(init('x'));
        await initializeClient(request);
        await expect(request.json()).resolves.toMatchObject({ method: 'initialize' });
    });

    it('keeps only a short, plain label from what the client sent', () => {
        expect(mcpClientName('Visual Studio Code')).toBe('Visual Studio Code');
        expect(mcpClientName('<script>x</script>')).toBe('scriptxscript');
        expect(mcpClientName('a'.repeat(80))).toHaveLength(40);
        expect(mcpClientName(undefined)).toBe('unknown');
        expect(mcpClientName('')).toBe('unknown');
    });

    it('writes one data point per session, and never throws', () => {
        const writeDataPoint = vi.fn();
        recordMcpInit({ METRICS: { writeDataPoint } }, { client: 'claude-ai' });
        expect(writeDataPoint).toHaveBeenCalledWith({
            indexes: ['claude-ai'],
            blobs: ['mcp-init'],
        });
        const broken = {
            writeDataPoint: () => {
                throw new Error('down');
            },
        };
        expect(() => recordMcpInit({ METRICS: broken }, { client: 'x' })).not.toThrow();
    });

    it('/api/stats lists the top 5 clients of the last 7 days', () => {
        expect(QUERIES.mcpClients).toContain("blob1 = 'mcp-init'");
        expect(QUERIES.mcpClients).toContain("INTERVAL '7' DAY");
        expect(QUERIES.mcpClients).toContain('LIMIT 5');
        expect(shapeMcpClients([{ client: 'claude-ai', sessions: '3' }])).toEqual([
            { client: 'claude-ai', sessions: 3 },
        ]);
        expect(shapeMcpClients([])).toEqual([]);
        expect(shapeMcpClients(null)).toBeNull();
    });
});
