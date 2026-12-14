/**
 * Accessibility audit using axe-core (5.4)
 *
 * Scans the main page, the open Cmd-K palette modal, and the key sections
 * for WCAG 2.1 AA violations.
 */
import { test, expect, settled } from './fixtures.js';
import AxeBuilder from '@axe-core/playwright';

/** WCAG contrast ratio of two [r, g, b] colours. */
function contrast(foreground, background) {
    const luminance = ([r, g, b]) => {
        const [lr, lg, lb] = [r, g, b].map(channel => {
            const v = channel / 255;
            return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
        });
        return 0.2126 * lr + 0.7152 * lg + 0.0722 * lb;
    };
    const [lighter, darker] = [luminance(foreground), luminance(background)].sort((a, b) => b - a);
    return (lighter + 0.05) / (darker + 0.05);
}

test.describe('Accessibility — main page', () => {
    test('has no critical axe violations on initial load', async ({ page }) => {
        await page.goto('/work/');
        // The app is up, and nothing is still animating in
        await page.waitForFunction(() => globalThis.appState?.isInitialized === true);
        await settled(page);

        const results = await new AxeBuilder({ page })
            .withTags(['wcag2a', 'wcag2aa', 'wcag21aa'])
            // Skip third-party Cloudflare beacon iframe that we can't control.
            .exclude('iframe[src*="cloudflare"]')
            .analyze();

        expect(results.violations).toEqual([]);
    });

    // The design tokens have a light and a dark value each, so contrast is a per-theme question.
    for (const theme of ['light', 'dark']) {
        test(`has no axe violations in the ${theme} theme, with the mobile menu open and closed`, async ({
            page,
        }) => {
            await page.addInitScript(t => localStorage.setItem('theme', t), theme);
            await page.goto('/work/');
            await page.waitForSelector('#projects .lead-card');
            await settled(page);

            const scan = () =>
                new AxeBuilder({ page })
                    .withTags(['wcag2a', 'wcag2aa', 'wcag21aa'])
                    .exclude('iframe[src*="cloudflare"]')
                    .analyze();
            expect((await scan()).violations).toEqual([]);

            // The sheet only exists on narrow screens
            await page.setViewportSize({ width: 390, height: 844 });
            await page.locator('#mobile-menu').click();
            await expect
                .poll(() =>
                    page.evaluate(() =>
                        document.getElementById('nav-menu').matches(':popover-open')
                    )
                )
                .toBe(true);
            await settled(page); // let the sheet finish fading in
            expect((await scan()).violations).toEqual([]);
        });
    }

    // axe checks a page at rest and cannot hover, so a hover state that drops below AA (a legacy
    // rule filling a button with the same green as its text) needs its own check.
    for (const theme of ['light', 'dark']) {
        test(`buttons stay readable on hover in the ${theme} theme`, async ({ page }) => {
            await page.addInitScript(t => localStorage.setItem('theme', t), theme);
            await page.goto('/work/');
            await page.waitForSelector('#projects .lead-card');

            const buttons = {
                'hero action': '#home .button--primary',
                'lead card action': '#projects .lead-card .button--primary',
                'contact submit': '#contact-form .button--primary',
            };
            for (const [name, selector] of Object.entries(buttons)) {
                const button = page.locator(selector).first();
                await button.scrollIntoViewIfNeeded();
                await button.hover();
                await settled(page); // past the hover transition

                const { color, background } = await button.evaluate(el => {
                    const style = getComputedStyle(el);
                    return { color: style.color, background: style.backgroundColor };
                });
                const [fgChannels, bgChannels] = [color, background].map(c =>
                    c.match(/[\d.]+/g).map(Number)
                );
                expect(bgChannels[3] ?? 1, `${name} has a solid hover background`).toBe(1);
                expect(
                    contrast(fgChannels, bgChannels),
                    `${name}: ${color} on ${background}`
                ).toBeGreaterThanOrEqual(4.5);
            }
        });
    }

    // The error colour is its own token, so check it with errors on screen, in both themes
    for (const theme of ['light', 'dark']) {
        test(`the contact form is accessible with its errors showing, in the ${theme} theme`, async ({
            page,
        }) => {
            await page.addInitScript(t => localStorage.setItem('theme', t), theme);
            await page.goto('/work/');
            await page.locator('#contact').scrollIntoViewIfNeeded(); // starts the form's module
            await page.waitForFunction(() => Boolean(globalThis.appState?.managers?.contactForm));
            await page.locator('#submit-button').click();
            await expect(page.locator('#name-error')).toBeVisible();

            const results = await new AxeBuilder({ page })
                .withTags(['wcag2a', 'wcag2aa', 'wcag21aa'])
                .include('#contact')
                .analyze();
            expect(results.violations).toEqual([]);
        });
    }

    // The contribution chart is drawn after the page, from data, so the scans above can run before
    // it exists: a figure with role=img (not an allowed combination) went unnoticed until Lighthouse
    // found it. Wait for it, then scan the band.
    for (const theme of ['light', 'dark']) {
        test(`the contribution chart has no axe violations in the ${theme} theme`, async ({
            page,
        }) => {
            await page.addInitScript(t => localStorage.setItem('theme', t), theme);
            await page.goto('/work/');
            await page.locator('#github-band').scrollIntoViewIfNeeded();
            await page.waitForSelector('.contrib__grid', { state: 'attached' });
            const results = await new AxeBuilder({ page })
                .withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'best-practice'])
                .include('#github-band')
                .analyze();
            expect(results.violations).toEqual([]);
        });
    }

    test('the chart is an image with a text caption, and the caption stays readable', async ({
        page,
    }) => {
        await page.goto('/work/');
        await page.locator('#github-band').scrollIntoViewIfNeeded();
        await page.waitForSelector('.contrib__grid', { state: 'attached' });
        // role=img is on the grid, not the figure: on the figure it would hide the caption
        await expect(page.locator('.contrib__figure')).not.toHaveAttribute('role');
        await expect(page.locator('.contrib__grid')).toHaveAttribute('role', 'img');
        await expect(page.locator('.contrib__foot')).toBeVisible();
    });

    test('the search button is named "Search the site", and its visible text is in that name', async ({
        page,
    }) => {
        await page.setViewportSize({ width: 1280, height: 800 });
        await page.goto('/work/');
        const button = page.getByRole('button', { name: 'Search the site' });
        await expect(button).toBeVisible();
        // The only text a visitor can read in it is "Search"; the shortcut is generated content
        expect((await button.innerText()).trim()).toBe('Search');
        await expect(button.locator('kbd')).toHaveCount(0);
        const hint = await button.evaluate(el => getComputedStyle(el, '::after').content);
        expect(hint).toMatch(/^"(Ctrl K|⌘K)"$/);
    });

    test('the shortcut hint follows the platform once the palette has started', async ({
        page,
    }) => {
        await page.addInitScript(() => {
            Object.defineProperty(globalThis.navigator, 'platform', { get: () => 'MacIntel' });
        });
        await page.setViewportSize({ width: 1280, height: 800 });
        await page.goto('/work/');
        await page.waitForFunction(() => globalThis.appState?.managers?.palette);
        await expect(page.locator('.site-nav__search')).toHaveAttribute('data-shortcut', '⌘K');
        const hint = await page
            .locator('.site-nav__search')
            .evaluate(el => getComputedStyle(el, '::after').content);
        expect(hint).toBe('"⌘K"');
    });

    test('command palette modal is accessible when open', async ({ page }) => {
        await page.goto('/work/');
        // Ensure the palette manager has attached its global shortcut before pressing.
        await page
            .waitForFunction(() => Boolean(globalThis.appState?.managers?.palette), {
                timeout: 10000,
            })
            .catch(() => {});
        await page.keyboard.press('Control+k');
        await page.waitForSelector('#global-search-modal[open]');
        // Wait out the fade/slide-in: axe blends mid-transition opacity into composited
        // colors and reports false contrast failures. settled() lets two frames pass first,
        // so it also covers a transition that engages a frame after the dialog opens.
        await settled(page);
        await page.waitForFunction(() => {
            const modal = document.querySelector('#global-search-modal');
            return modal && getComputedStyle(modal).opacity === '1';
        });

        const results = await new AxeBuilder({ page })
            .withTags(['wcag2a', 'wcag2aa'])
            .include('#global-search-modal')
            .analyze();

        expect(results.violations).toEqual([]);
    });
});
