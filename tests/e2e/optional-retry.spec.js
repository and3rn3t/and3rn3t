/**
 * A feature whose module failed to load once (a request dropped on a bad connection) is tried
 * again on the next key press, instead of staying dead until a reload (#530, main.js
 * forgetIfEmpty). The project runs Chromium, which fetches a failed module again; WebKit does that
 * for the module itself but keeps a failed dependency's error for the life of the page.
 */
import { test, expect } from './fixtures.js';

/** Drop the first request for `path`, as a flaky connection would, and count the ones after. */
async function dropFirst(page, path) {
    const seen = { dropped: 0, served: 0 };
    await page.route(`**${path}`, route => {
        if (seen.dropped === 0) {
            seen.dropped++;
            return route.abort('connectionreset');
        }
        seen.served++;
        return route.fallback();
    });
    return seen;
}

/** Wait for the idle preload to have tried, and failed, to load `manager`. */
async function afterFailedPreload(page, seen, manager) {
    await page.goto('/work/');
    await expect.poll(() => seen.dropped).toBe(1);
    await page.waitForTimeout(300); // the failed import settles and is forgotten
    expect(
        await page.evaluate(name => Boolean(globalThis.appState?.managers?.[name]), manager)
    ).toBe(false);
}

for (const path of ['/modules/command-palette.js', '/modules/utils/languages.js']) {
    test(`the palette opens on the next Ctrl+K after ${path} failed to load`, async ({ page }) => {
        const seen = await dropFirst(page, path);
        await afterFailedPreload(page, seen, 'palette');

        await page.keyboard.press('Control+k');
        await expect(page.locator('#global-search-modal')).toHaveAttribute('open', '');
        expect(seen.served).toBe(1);
    });
}

test('keyboard help opens on the next "?" after its module failed to load', async ({ page }) => {
    const seen = await dropFirst(page, '/modules/keyboard-help.js');
    await afterFailedPreload(page, seen, 'keyboardHelp');

    await page.evaluate(() => document.activeElement?.blur());
    await page.keyboard.press('?');
    await expect(page.locator('#keyboard-help')).toHaveAttribute('open', '');
    expect(seen.served).toBe(1);
});
