/**
 * Each page on andernet.dev and on the preview (#421), in both themes and at three widths; the
 * results and the changed images go to PREVIEW_OUT for preview.yml. Run by preview.yml only:
 * `PREVIEW_URL=https://pr-1-… pnpm exec playwright test -c playwright.preview.config.js`.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';

import { comparePngs } from '../../scripts/visual-diff.mjs';

const PRODUCTION = 'https://andernet.dev';
const PREVIEW = process.env.PREVIEW_URL?.replace(/\/$/, '');
const OUT = process.env.PREVIEW_OUT ?? 'test-results/preview';

const PAGES = ['/', '/posts/how-this-site-works/', '/projects/health/', '/status/', '/lab/'];
const SCHEMES = ['light', 'dark'];
const WIDTHS = [375, 768, 1280];
// The parts that differ between two loads of the same page
const MASK = ['canvas', '[data-updated]', '[aria-live]', 'time', '[data-views]', '.presence'];

test.skip(!PREVIEW, 'PREVIEW_URL is not set');

// A screenshot is not a visit: no view count, no presence, no analytics beacon, no reports
test.beforeEach(async ({ page }) => {
    await page.route('**/*', route =>
        route.request().method() === 'POST' || route.request().url().includes('cloudflareinsights')
            ? route.abort()
            : route.fallback()
    );
    await page.routeWebSocket(/\/presence/, ws => ws.close());
});

async function shot(page, url, scheme, width) {
    await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' });
    await page.setViewportSize({ width, height: 900 });
    await page.goto(url, { waitUntil: 'networkidle' });
    await page.evaluate(() => document.fonts.ready);
    return page.screenshot({
        fullPage: true,
        animations: 'disabled',
        mask: MASK.map(selector => page.locator(selector)),
    });
}

for (const path of PAGES) {
    for (const scheme of SCHEMES) {
        for (const width of WIDTHS) {
            test(`${path} ${scheme} ${width}`, async ({ page }) => {
                const before = await shot(page, `${PRODUCTION}${path}`, scheme, width);
                const after = await shot(page, `${PREVIEW}${path}`, scheme, width);
                const result = comparePngs(before, after);
                const name = `${path.replaceAll('/', '_') || '_'}-${scheme}-${width}`;
                mkdirSync(join(OUT, 'results'), { recursive: true });
                if (result.changed) {
                    mkdirSync(join(OUT, 'images'), { recursive: true });
                    writeFileSync(join(OUT, 'images', `${name}-before.png`), before);
                    writeFileSync(join(OUT, 'images', `${name}-after.png`), after);
                    if (result.diff)
                        writeFileSync(join(OUT, 'images', `${name}-diff.png`), result.diff);
                }
                writeFileSync(
                    join(OUT, 'results', `${name}.json`),
                    JSON.stringify({
                        page: path,
                        scheme,
                        width,
                        changed: result.changed,
                        ratio: result.ratio,
                        sizeChanged: result.sizeChanged,
                    })
                );
                // A difference is reported, not failed: the comment is the review
                expect(result.ratio).toBeGreaterThanOrEqual(0);
            });
        }
    }
}
