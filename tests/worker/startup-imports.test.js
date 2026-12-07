/**
 * What every isolate loads at start (#413): the static imports reachable from worker/index.js.
 * The MCP SDK and zod build their schemas when loaded (most of the start-up time before #413),
 * and puppeteer is the largest package, so all three load only where they are used: /mcp
 * (`import('./mcp.js')` in serveMcp) and the Browser Run cron.
 */
import { readFileSync } from 'node:fs';
import { dirname, join, normalize } from 'node:path';
import { describe, expect, it } from 'vitest';

const HEAVY = [/^zod$/, /^@modelcontextprotocol\//, /^@cloudflare\/puppeteer$/, /^agents(\/|$)/];

/** Static `import … from '…'` and `export … from '…'` specifiers; `import('…')` is not one. */
const staticImports = source =>
    [...source.matchAll(/^\s*(?:import|export)\s[^;]*?\sfrom\s+'([^']+)'/gms)].map(m => m[1]);

/** Every module reachable by static imports from a file, as [specifier, importer] pairs. */
function reachable(entry) {
    const seen = new Set();
    const found = [];
    const visit = file => {
        if (seen.has(file)) return;
        seen.add(file);
        for (const spec of staticImports(readFileSync(file, 'utf8'))) {
            found.push([spec, file]);
            if (spec.startsWith('.') && /\.m?js$/.test(spec))
                visit(normalize(join(dirname(file), spec)));
        }
    };
    visit(entry);
    return found;
}

describe('worker start-up imports', () => {
    it('reach neither the MCP SDK, zod, agents nor puppeteer', () => {
        const heavy = reachable('worker/index.js').filter(([spec]) =>
            HEAVY.some(pattern => pattern.test(spec))
        );
        expect(heavy.map(([spec, from]) => `${from} → ${spec}`)).toEqual([]);
    });

    it('still load the MCP server for /mcp, lazily', () => {
        expect(readFileSync('worker/index.js', 'utf8')).toMatch(/await import\('\.\/mcp\.js'\)/);
    });
});
