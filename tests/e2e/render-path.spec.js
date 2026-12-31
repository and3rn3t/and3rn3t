import { test, expect } from './fixtures.js';

for (const { path, selector, styles, elements } of [
    {
        path: '/status/',
        selector: '.status-lede',
        styles: ['core.css', 'article.css', 'status.css', 'status-year.css'],
        elements: ['.site-nav', '.site-nav__logo', '.status-head', '.status-title', '.status-lede'],
    },
    {
        path: '/work/',
        selector: '.intro__headline',
        styles: ['core.css', 'home.css', 'contact.css', 'dialogs.css'],
        elements: [
            '.site-nav',
            '.site-nav__logo',
            '.intro',
            '.intro__title',
            '.intro__headline',
            '.intro__lede',
            '.intro__actions',
        ],
    },
]) {
    for (const viewport of [
        { width: 390, height: 844 },
        { width: 1440, height: 900 },
    ]) {
        for (const theme of ['light', 'dark']) {
            test(`${path} paints styled at ${viewport.width}px in ${theme} before external styles arrive`, async ({
                page,
            }) => {
                await page.setViewportSize(viewport);
                await page.addInitScript(value => localStorage.setItem('theme', value), theme);
                let release;
                const gate = new Promise(resolve => {
                    release = resolve;
                });
                let requested = 0;
                await page.route(
                    /\/styles\/(core|article|status|status-year|home|contact|dialogs)\.css$/,
                    async route => {
                        requested++;
                        await gate;
                        await route.continue();
                    }
                );

                const snapshot = () =>
                    page.evaluate(selectors => {
                        const properties = [
                            'display',
                            'position',
                            'fontFamily',
                            'fontSize',
                            'fontWeight',
                            'lineHeight',
                            'color',
                            'backgroundColor',
                        ];
                        return selectors.map(selector => {
                            const element = document.querySelector(selector);
                            const style = getComputedStyle(element);
                            const box = element.getBoundingClientRect();
                            return {
                                properties: properties.map(property => style[property]),
                                box: [box.x, box.y, box.width, box.height].map(
                                    value => Math.round(value * 10) / 10
                                ),
                            };
                        });
                    }, elements);

                let before;
                try {
                    await page.goto(path, { waitUntil: 'commit' });
                    await expect(page.locator(selector)).toBeVisible();
                    if (path === '/work/') {
                        await expect(
                            page.locator(`.lead-card .shot--${theme === 'dark' ? 'light' : 'dark'}`)
                        ).toHaveCSS('display', 'none');
                        await expect(page.locator(`.lead-card .shot--${theme}`)).toHaveCSS(
                            'display',
                            'block'
                        );
                    }
                    await expect(
                        page.locator('head link[rel="stylesheet"]:not([data-deferred-style])')
                    ).toHaveCount(0);
                    await expect.poll(() => requested).toBe(styles.length);
                    await expect
                        .poll(() =>
                            page.evaluate(
                                () => performance.getEntriesByName('first-contentful-paint').length
                            )
                        )
                        .toBeGreaterThan(0);
                    await page.evaluate(() => document.fonts.ready);
                    before = await snapshot();
                } finally {
                    release();
                }

                for (const style of styles) {
                    await expect(
                        page.locator(`link[data-deferred-style][href$="${style}"]`)
                    ).toHaveAttribute('media', 'all');
                }
                expect(await snapshot()).toEqual(before);
            });
        }
    }
}

// The daily real-browser check (worker/browser-check.js) opens the page at Chrome's default 800x600
for (const viewport of [
    { width: 390, height: 844 },
    { width: 800, height: 600 },
    { width: 1440, height: 900 },
]) {
    test(`/status/ does not move at ${viewport.width}px when its stylesheets arrive late`, async ({
        page,
    }) => {
        await page.setViewportSize(viewport);
        await page.addInitScript(() => {
            globalThis.__cls = 0;
            new PerformanceObserver(list => {
                for (const entry of list.getEntries()) {
                    if (!entry.hadRecentInput) globalThis.__cls += entry.value;
                }
            }).observe({ type: 'layout-shift', buffered: true });
        });
        let release;
        const gate = new Promise(resolve => {
            release = resolve;
        });
        await page.route('**/styles/*.css', async route => {
            await gate;
            await route.continue();
        });
        // Never answered, so the numbers cannot move anything: what is measured is the styles alone
        await page.route(/\/stats$/, () => {});

        let before;
        try {
            await page.goto('/status/', { waitUntil: 'commit' });
            await expect
                .poll(() =>
                    page.evaluate(
                        () => performance.getEntriesByName('first-contentful-paint').length
                    )
                )
                .toBeGreaterThan(0);
            await page.evaluate(() => document.fonts.ready);
            before = await page.evaluate(() => globalThis.__cls);
        } finally {
            release();
        }
        await expect(page.locator('link[data-deferred-style]:not([media="all"])')).toHaveCount(0);
        await page.waitForTimeout(500); // a shift is reported after the frame that caused it
        const moved = (await page.evaluate(() => globalThis.__cls)) - before;
        expect(moved).toBeLessThanOrEqual(0.01);
    });
}

for (const { path, pageStyle } of [
    { path: '/status/', pageStyle: 'status.css' },
    { path: '/work/', pageStyle: 'home.css' },
]) {
    test(`${path} waits for page CSS before activating the shared sheet`, async ({ page }) => {
        let release;
        const gate = new Promise(resolve => {
            release = resolve;
        });
        await page.route(`**/styles/${pageStyle}`, async route => {
            await gate;
            await route.continue();
        });
        try {
            await page.goto(path, { waitUntil: 'commit' });
            await expect
                .poll(() =>
                    page.evaluate(
                        () =>
                            performance.getEntriesByName(
                                new URL('/styles/core.css', globalThis.location.href).href
                            ).length
                    )
                )
                .toBeGreaterThan(0);
            await expect(page.locator('link[href="/styles/core.css"]')).toHaveAttribute(
                'media',
                'print'
            );
        } finally {
            release();
        }
        await expect(page.locator('link[href="/styles/core.css"]')).toHaveAttribute('media', 'all');
        await expect(page.locator(`link[href="/styles/${pageStyle}"]`)).toHaveAttribute(
            'media',
            'all'
        );
    });
}

test('a failed critical stylesheet does not prevent the others from applying', async ({ page }) => {
    const errors = [];
    page.on('console', message => {
        if (message.type() === 'error') errors.push(message.text());
    });
    await page.route('**/styles/status.css', route => route.abort());
    await page.goto('/status/');
    await expect(page.locator('link[href="/styles/core.css"]')).toHaveAttribute('media', 'all');
    await expect(page.locator('link[href="/styles/article.css"]')).toHaveAttribute('media', 'all');
    expect(errors.some(message => message.includes('Stylesheet failed to load:'))).toBe(true);
});

test.describe('without JavaScript', () => {
    test.use({ javaScriptEnabled: false });

    test('below-the-fold styles still apply', async ({ page }) => {
        await page.goto('/status/');
        await expect(page.locator('.year')).toHaveCSS('display', 'grid');
        await page.goto('/work/');
        await expect(page.locator('.contact__grid')).toHaveCSS('display', 'grid');
    });
});
