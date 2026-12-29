/**
 * The inline blocks of the <head> have one source (renderHeadBlocks in scripts/templates/chrome.mjs),
 * so every page carries the same text and the policy one hash each (#403).
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { renderHeadBlocks } from '../../scripts/templates/chrome.mjs';
import { inlineBlocks } from '../../scripts/zone-headers.mjs';

const read = file => readFileSync(file, 'utf8');
const region = (html, name) => {
    const match = new RegExp(
        `<!-- gen:${name} -->\\n\\s*([\\s\\S]*?)\\n\\s*<!-- /gen:${name} -->`
    ).exec(html);
    return match?.[1];
};
const headOf = html => html.slice(0, html.indexOf('</head>'));

describe('the shared head', () => {
    const index = read('work/index.html');

    it('is what work/index.html carries in its gen:head region', () => {
        expect(region(index, 'head')).toBe(renderHeadBlocks());
    });

    it.each([
        'index.html',
        'work/index.html',
        'projects/health/index.html',
        'posts/how-this-site-works/index.html',
        'status/index.html',
        'lab/index.html',
        'services/index.html',
        'services/iphone-made-easy/index.html',
        'quote/index.html',
        'ai-apps/index.html',
        'agreement/index.html',
        'card/index.html',
        '404.html',
    ])('gives %s the same inline blocks as the home page, byte for byte', file => {
        const shared = inlineBlocks(renderHeadBlocks());
        const page = inlineBlocks(headOf(read(file)));
        for (const style of shared.styles) expect(page.styles).toContain(style);
        for (const script of shared.scripts) expect(page.scripts).toContain(script);
    });

    // Cloudflare injects its Web Analytics beacon at the edge, and that script reads the first
    // [data-cf-beacon] on the page: a tag of our own takes its place (.claude/rules/edge-and-zone.md, "Web Analytics")
    it.each([
        'index.html',
        'projects/health/index.html',
        'posts/how-this-site-works/index.html',
        'status/index.html',
        'lab/index.html',
        'changelog/index.html',
        'radar/index.html',
        'services/index.html',
        'services/iphone-made-easy/index.html',
        'quote/index.html',
        'ai-apps/index.html',
        'agreement/index.html',
        'card/index.html',
        'year/2026/index.html',
        '404.html',
        'offline.html',
    ])('leaves the analytics beacon in %s to Cloudflare', file => {
        expect(read(file)).not.toContain('data-cf-beacon');
        expect(read(file)).not.toContain('beacon.min.js');
    });
});
