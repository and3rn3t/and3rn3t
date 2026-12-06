/**
 * The preview comparison and comment (#421): scripts/visual-diff.mjs.
 */
import { readFileSync } from 'node:fs';
import { PNG } from 'pngjs';
import { describe, expect, it } from 'vitest';

import { MARKER, readResults, renderPreviewComment } from '../../scripts/preview-comment.mjs';
import { comparePngs } from '../../scripts/visual-diff.mjs';

/** A solid PNG, with an optional block of another colour in the top-left corner. */
function png(width, height, block = 0) {
    const image = new PNG({ width, height });
    for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
            const i = (y * width + x) * 4;
            const inBlock = x < block && y < block;
            image.data[i] = inBlock ? 255 : 0;
            image.data[i + 1] = 0;
            image.data[i + 2] = 0;
            image.data[i + 3] = 255;
        }
    }
    return PNG.sync.write(image);
}

describe('comparePngs', () => {
    it('finds no change in two identical shots', () => {
        expect(comparePngs(png(50, 50), png(50, 50))).toMatchObject({
            changed: false,
            ratio: 0,
            diff: null,
        });
    });

    it('measures a changed block and returns the difference image', () => {
        const result = comparePngs(png(50, 50), png(50, 50, 10));
        expect(result.changed).toBe(true);
        expect(result.ratio).toBeCloseTo(100 / 2500);
        expect(PNG.sync.read(result.diff).width).toBe(50);
    });

    it('calls a different height a change, without a pixel comparison', () => {
        expect(comparePngs(png(50, 50), png(50, 60))).toMatchObject({
            changed: true,
            sizeChanged: true,
        });
    });
});

describe('renderPreviewComment', () => {
    const base = {
        url: 'https://pr-1-and3rn3t-portfolio.andernet.workers.dev',
        runUrl: 'https://run',
    };

    it('starts with the marker the workflow finds it by, and links the preview', () => {
        const body = renderPreviewComment({ ...base, results: [], sha: 'abcdef123' });
        expect(body.startsWith(MARKER)).toBe(true);
        expect(body).toContain(`**${base.url}** (\`abcdef1\`)`);
        expect(body).toContain('0 of 0 changed');
    });

    it('lists only the changed shots, each linked on the preview', () => {
        const body = renderPreviewComment({
            ...base,
            results: [
                {
                    page: '/',
                    scheme: 'light',
                    width: 375,
                    changed: false,
                    ratio: 0,
                    sizeChanged: false,
                },
                {
                    page: '/status/',
                    scheme: 'dark',
                    width: 1280,
                    changed: true,
                    ratio: 0.0234,
                    sizeChanged: false,
                },
                {
                    page: '/lab/',
                    scheme: 'light',
                    width: 768,
                    changed: true,
                    ratio: 1,
                    sizeChanged: true,
                },
            ],
        });
        expect(body).toContain('2 of 3 changed');
        expect(body).toContain(`| [/status/](${base.url}/status/) | dark | 1280 | 2.3% |`);
        expect(body).toContain('| light | 768 | height |');
        expect(body).not.toContain('| [/](');
    });

    it('says so when the upload or the comparison did not happen', () => {
        expect(renderPreviewComment({ ...base, url: null, results: null })).toContain('No preview');
        expect(renderPreviewComment({ ...base, results: null })).toContain('did not finish');
    });
});

describe('readResults', () => {
    it('is null for a missing or empty folder', () => {
        expect(readResults('/nonexistent/folder')).toBeNull();
    });
});

describe('the comment job', () => {
    it('can run the renderer without an install: it imports no package', () => {
        const source = readFileSync('scripts/preview-comment.mjs', 'utf8');
        const imports = [...source.matchAll(/from '([^']+)'/g)].map(m => m[1]);
        expect(imports.every(spec => spec.startsWith('node:'))).toBe(true);
    });
});
