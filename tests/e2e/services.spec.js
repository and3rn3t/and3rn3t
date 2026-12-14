/**
 * The business pages (/services/): every service with its price and a way to book it, readable on
 * a phone and clean under axe in both themes.
 */
import AxeBuilder from '@axe-core/playwright';
import { test, expect } from './fixtures.js';

const SQUARE =
    /^https:\/\/book\.squareup\.com\/appointments\/[a-z0-9]+\/location\/[A-Z0-9]+\/services\/[A-Z0-9]+$/;
const PAGES = ['/services/', '/services/iphone-made-easy/', '/services/free-class/'];

test('the menu lists each service with its price, its page and a Book link to Square', async ({
    page,
}) => {
    await page.goto('/services/');
    await expect(
        page.getByRole('heading', { level: 1, name: 'Services and prices' })
    ).toBeVisible();
    const rows = page.locator('.service-row');
    expect(await rows.count()).toBeGreaterThan(5);
    for (const row of await rows.all()) {
        await expect(row.locator('.service-row__price')).toHaveText(/^(\$\d+(\.\d\d)?|Free)$/);
        await expect(row.locator('.service-row__book')).toHaveAttribute('href', SQUARE);
    }
    // The phone number is a link that dials, in the first screen
    await expect(
        page.locator('.services-head').getByRole('link', { name: '(563) 940-2624' })
    ).toHaveAttribute('href', 'tel:+15639402624');
});

test("a service's name opens its own page, which says what the visit includes", async ({
    page,
}) => {
    await page.goto('/services/');
    await page.getByRole('link', { name: 'iPhone made easy', exact: true }).click();
    await expect(page).toHaveURL(/\/services\/iphone-made-easy\/$/);
    await expect(page.getByRole('heading', { level: 1, name: 'iPhone made easy' })).toBeVisible();
    await expect(page.getByRole('heading', { level: 2, name: "What we'll do" })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Book this visit' })).toHaveAttribute(
        'href',
        SQUARE
    );
    // And back, by the breadcrumb
    await page.getByRole('navigation', { name: 'Breadcrumb' }).getByRole('link').click();
    await expect(page).toHaveURL(/\/services\/$/);
});

test('the theme button switches the theme', async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem('theme', 'light'));
    await page.goto('/services/');
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
    await page.locator('#theme-toggle').click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
});

test('on a phone nothing scrolls sideways and the Book button stays in the bar', async ({
    page,
}) => {
    await page.setViewportSize({ width: 360, height: 780 });
    for (const path of PAGES) {
        await page.goto(path);
        const overflow = await page.evaluate(
            () => document.documentElement.scrollWidth - document.documentElement.clientWidth
        );
        expect(overflow, path).toBeLessThanOrEqual(0);
        await expect(page.locator('.business-nav__book')).toBeInViewport();
    }
});

test('the text is at least 18 pixels, a step larger than the rest of the site', async ({
    page,
}) => {
    await page.goto('/services/');
    const size = await page
        .locator('.service-row__summary')
        .first()
        .evaluate(element => Number.parseFloat(getComputedStyle(element).fontSize));
    expect(size).toBeGreaterThanOrEqual(18);
});

for (const theme of ['light', 'dark']) {
    for (const path of PAGES) {
        test(`${path} has no axe violations in the ${theme} theme`, async ({ page }) => {
            await page.addInitScript(value => localStorage.setItem('theme', value), theme);
            await page.goto(path);
            const results = await new AxeBuilder({ page })
                .withTags(['wcag2a', 'wcag2aa', 'wcag21aa'])
                .exclude('iframe[src*="cloudflare"]')
                .analyze();
            expect(results.violations).toEqual([]);
        });
    }
}

test.describe('the next opening, from the Worker', () => {
    const IPHONE = 'EJOUANBCK2RQ7LTCJGT3IEI7';
    const PHOTOS = 'UJ4F3WYPHIE72UZL7VZUJM4N';
    // Midnight UTC three days ahead: 6 pm in Chicago (7 in summer) two or three days on, a weekday name
    const soon = () => {
        const day = new Date();
        day.setUTCDate(day.getUTCDate() + 3);
        day.setUTCHours(0, 0, 0, 0);
        return day.toISOString();
    };

    const answer = (page, body, status = 200) =>
        page.route(/\/api\/openings$/, route =>
            route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) })
        );

    test('shows under each service that has one, and nothing for one that is fully booked', async ({
        page,
    }) => {
        await answer(page, {
            timezone: 'America/Chicago',
            services: {
                [IPHONE]: { next: soon(), starts: [soon()] },
                [PHOTOS]: { next: null, starts: [] },
            },
        });
        await page.goto('/services/');
        const iphone = page.locator(`.service-next[data-service="${IPHONE}"]`);
        await expect(iphone).toHaveText(/^Next opening: [A-Z][a-z]+day at [67] pm$/);
        await expect(page.locator(`.service-next[data-service="${PHOTOS}"]`)).toBeHidden();

        // Readable in both themes
        for (const scheme of ['light', 'dark']) {
            await page.emulateMedia({ colorScheme: scheme });
            const results = await new AxeBuilder({ page }).include('.service-list').analyze();
            expect(results.violations, scheme).toEqual([]);
        }

        await page.goto('/services/iphone-made-easy/');
        await expect(page.locator('.services-head .service-next')).toHaveText(/^Next opening: /);
    });

    test('leaves the page as it is when the Worker has no answer', async ({ page }) => {
        await answer(page, { error: 'unavailable' }, 503);
        await page.goto('/services/');
        await expect(page.locator('.service-row').first()).toBeVisible();
        await expect(page.locator('.service-next:visible')).toHaveCount(0);
    });
});

test.describe('a browser with WebMCP', () => {
    test('is offered the three business tools on the services page, and they read the real data', async ({
        page,
    }) => {
        await page.addInitScript(() => {
            globalThis.__tools = new Map();
            Object.defineProperty(document, 'modelContext', {
                configurable: true,
                value: {
                    async registerTool(tool) {
                        globalThis.__tools.set(tool.name, tool);
                    },
                },
            });
        });
        await page.goto('/services/');
        await page.waitForFunction(() => globalThis.__tools.size >= 3, null, { timeout: 10000 });
        expect(await page.evaluate(() => [...globalThis.__tools.keys()])).toEqual([
            'list_services',
            'find_openings',
            'open_booking',
        ]);
        const listed = await page.evaluate(() =>
            globalThis.__tools.get('list_services').execute({})
        );
        expect(listed.services.length).toBe(await page.locator('.service-row').count());
    });

    test('a browser without WebMCP is never sent the module', async ({ page }) => {
        const requested = [];
        page.on('request', request => requested.push(new URL(request.url()).pathname));
        await page.goto('/services/');
        await page.waitForLoadState('networkidle');
        expect(requested).not.toContain('/modules/webmcp-services.js');
    });
});
