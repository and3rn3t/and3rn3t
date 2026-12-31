import { test, expect } from './fixtures.js';

for (const { path, selector, styles } of [
    {
        path: '/status/',
        selector: '.status-lede',
        styles: ['status-year.css'],
    },
    {
        path: '/work/',
        selector: '.intro__headline',
        styles: ['contact.css', 'dialogs.css'],
    },
]) {
    test(`${path} paints before below-the-fold styles arrive`, async ({ page }) => {
        let release;
        const gate = new Promise(resolve => {
            release = resolve;
        });
        let requested = 0;
        await page.route(/\/styles\/(status-year|contact|dialogs)\.css$/, async route => {
            requested++;
            await gate;
            await route.continue();
        });

        try {
            await page.goto(path, { waitUntil: 'commit' });
            await expect(page.locator(selector)).toBeVisible();
            await expect.poll(() => requested).toBe(styles.length);
            await expect
                .poll(() =>
                    page.evaluate(
                        () => performance.getEntriesByName('first-contentful-paint').length
                    )
                )
                .toBeGreaterThan(0);
        } finally {
            release();
        }

        for (const style of styles) {
            await expect(
                page.locator(`link[data-deferred-style][href$="${style}"]`)
            ).toHaveAttribute('media', 'all');
        }
    });
}

test.describe('without JavaScript', () => {
    test.use({ javaScriptEnabled: false });

    test('below-the-fold styles still apply', async ({ page }) => {
        await page.goto('/status/');
        await expect(page.locator('.year')).toHaveCSS('display', 'grid');
        await page.goto('/work/');
        await expect(page.locator('.contact__grid')).toHaveCSS('display', 'grid');
    });
});
