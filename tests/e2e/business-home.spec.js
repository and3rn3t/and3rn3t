/**
 * The business home at the site's root (#565 step 5): a way to book and the phone number first, the
 * services by group, the soonest opening, readable on a phone and clean under axe in both themes,
 * and the portfolio's old anchors sent on to /work/.
 */
import AxeBuilder from '@axe-core/playwright';
import { test, expect } from './fixtures.js';

const BOOKING = 'https://squareup.com/appointments/book/LXC10NRCCM80H';

test('leads with a way to book, the phone number and what I help with', async ({ page }) => {
    await page.goto('/');
    await expect(
        page.getByRole('heading', { level: 1, name: 'Friendly tech help, right at home' })
    ).toBeVisible();
    const hero = page.locator('.home-hero');
    await expect(hero.getByRole('link', { name: 'Book a visit' })).toHaveAttribute('href', BOOKING);
    await expect(hero.getByRole('link', { name: '(563) 940-2624' })).toHaveAttribute(
        'href',
        'tel:+15639402624'
    );
    const groups = page.locator('.home-group');
    expect(await groups.count()).toBeGreaterThanOrEqual(2);
    for (const group of await groups.all()) {
        await expect(group.locator('.home-group__price').first()).toHaveText(/^(\$\d+|Free), /);
    }
    await expect(page.locator('body')).not.toContainText('Deere');
});

test('reaches the full menu, a service and the portfolio', async ({ page }) => {
    await page.goto('/');
    await page.getByRole('link', { name: 'iPhone made easy' }).click();
    await expect(page).toHaveURL(/\/services\/iphone-made-easy\/$/);

    await page.goto('/');
    await page
        .getByRole('link', { name: 'Every service, what it includes and what it costs' })
        .click();
    await expect(page).toHaveURL(/\/services\/$/);

    await page.goto('/');
    await page
        .locator('footer')
        .getByRole('link', { name: /software projects/ })
        .click();
    await expect(page).toHaveURL(/\/work\/$/);
    await expect(page.locator('#projects')).toBeAttached();
});

test.describe("the portfolio's old anchors", () => {
    for (const id of ['projects', 'writing', 'contact']) {
        test(`/#${id} opens the portfolio at that section`, async ({ page }) => {
            await page.goto(`/#${id}`);
            await expect(page).toHaveURL(new RegExp(`/work/#${id}$`));
            await expect(page.locator(`#${id}`)).toBeAttached();
        });
    }

    test("the home's own anchors stay on the home", async ({ page }) => {
        await page.goto('/#where-title');
        await expect(page).toHaveURL(/\/#where-title$/);
        await expect(page.locator('.home-hero')).toBeVisible();
    });
});

test.describe('the soonest opening, from the Worker', () => {
    const answer = (page, body, status = 200) =>
        page.route(/\/api\/openings$/, route =>
            route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) })
        );
    // Midnight UTC some days ahead: 6 pm in Chicago (7 in summer) the evening before
    const daysAhead = days => {
        const day = new Date();
        day.setUTCDate(day.getUTCDate() + days);
        day.setUTCHours(0, 0, 0, 0);
        return day.toISOString();
    };

    test('shows the soonest opening of any service under the Book button', async ({ page }) => {
        await answer(page, {
            timezone: 'America/Chicago',
            services: {
                A: { next: daysAhead(5), starts: [daysAhead(5)] },
                B: { next: daysAhead(3), starts: [daysAhead(3), daysAhead(6)] },
                C: { next: null, starts: [] },
            },
        });
        await page.goto('/');
        const line = page.locator('.home-hero__next');
        await expect(line).toHaveText(/^Next opening: [A-Z][a-z]+day at [67] pm$/);
        const expected = await page.evaluate(
            iso =>
                new Date(iso).toLocaleDateString('en-US', {
                    weekday: 'long',
                    timeZone: 'America/Chicago',
                }),
            daysAhead(3)
        );
        await expect(line).toContainText(expected);
    });

    test('shows nothing when the Worker has no answer', async ({ page }) => {
        await answer(page, { error: 'unavailable' }, 503);
        await page.goto('/');
        await expect(page.locator('.home-group').first()).toBeVisible();
        await expect(page.locator('.home-hero__next')).toBeHidden();
    });
});

test('on a phone nothing scrolls sideways, the Book button stays in the bar and the text is large', async ({
    page,
}) => {
    await page.setViewportSize({ width: 360, height: 780 });
    await page.goto('/');
    const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth
    );
    expect(overflow).toBeLessThanOrEqual(0);
    await expect(page.locator('.business-nav__book')).toBeInViewport();
    const size = await page
        .locator('.home-group__summary')
        .first()
        .evaluate(element => Number.parseFloat(getComputedStyle(element).fontSize));
    expect(size).toBeGreaterThanOrEqual(18);
});

for (const theme of ['light', 'dark']) {
    test(`has no axe violations in the ${theme} theme`, async ({ page }) => {
        await page.addInitScript(value => localStorage.setItem('theme', value), theme);
        await page.goto('/');
        const results = await new AxeBuilder({ page })
            .withTags(['wcag2a', 'wcag2aa', 'wcag21aa'])
            .exclude('iframe[src*="cloudflare"]')
            .analyze();
        expect(results.violations).toEqual([]);
    });
}
