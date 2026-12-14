/**
 * The WASM hero field on a phone (modules/wasm/hero-sim.js, gated by canRunHeroField).
 *
 * Phones report 4 cores or fewer, which the old gate read as a low-end device, so the field never
 * started on one. It must start on a phone now, answer a tap, and give the static glow back on a
 * device too slow to hold the frame rate.
 */
import { test, expect } from './fixtures.js';

// An iPhone's screen in the project's Chromium: touch, and a 3x display
test.use({
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 3,
    isMobile: true,
    hasTouch: true,
    reducedMotion: 'no-preference',
});

test.beforeEach(async ({ page }) => {
    // What Safari on an iPhone reports, and more memory than the gate asks for
    await page.addInitScript(() => {
        Object.defineProperty(navigator, 'hardwareConcurrency', { get: () => 4 });
        Object.defineProperty(navigator, 'deviceMemory', { get: () => 8 });
    });
});

/** @param {import('@playwright/test').Page} page */
const heroStats = page =>
    page.evaluate(() => ({
        active: document.getElementById('hero-canvas').classList.contains('is-active'),
        stats: globalThis.appState?.managers?.heroCanvas?.stats?.() ?? null,
    }));

test("the field starts on a 4-core phone, at a touch screen's pixel ratio", async ({ page }) => {
    await page.goto('/work/');
    await page.waitForFunction(() => globalThis.appState?.managers?.heroCanvas, null, {
        timeout: 15000,
    });
    const { active, stats } = await heroStats(page);
    expect(active).toBe(true);
    expect(stats.kind).toBe('wasm');
    expect(stats.particles).toBeGreaterThanOrEqual(3200); // a touch screen's floor
    // iPhone 14 is 3x; touch screens stop at 1.5. The field's own size: a canvas handed to the
    // worker no longer reports its bitmap's
    const cssWidth = await page.evaluate(() => document.getElementById('hero-canvas').clientWidth);
    expect(stats.width / cssWidth).toBeCloseTo(1.5, 1);
});

test('the field runs in a worker, off the main thread, where the browser can', async ({ page }) => {
    const requested = [];
    page.on('request', request => requested.push(new URL(request.url()).pathname));
    await page.goto('/work/');
    await page.waitForFunction(() => globalThis.appState?.managers?.heroCanvas, null, {
        timeout: 15000,
    });
    const { stats } = await heroStats(page);
    expect(stats.thread).toBe('worker');
    expect(requested.some(path => path.endsWith('/hero-worker.js'))).toBe(true);
});

test('without OffscreenCanvas the field runs on the page, and the canvas stays a 2D canvas', async ({
    page,
}) => {
    await page.addInitScript(() => {
        delete globalThis.HTMLCanvasElement.prototype.transferControlToOffscreen;
    });
    await page.goto('/work/');
    await page.waitForFunction(() => globalThis.appState?.managers?.heroCanvas, null, {
        timeout: 15000,
    });
    const { active, stats } = await heroStats(page);
    expect(active).toBe(true);
    expect(stats.thread).toBe('main');
    expect(
        await page.evaluate(() => Boolean(document.getElementById('hero-canvas').getContext('2d')))
    ).toBe(true);
});

test('a tap on the hero does not throw, and the field keeps running', async ({ page }) => {
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto('/work/');
    await page.waitForFunction(() => globalThis.appState?.managers?.heroCanvas, null, {
        timeout: 15000,
    });
    const box = await page.locator('#hero-canvas').boundingBox();
    await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 3);
    await expect.poll(async () => (await heroStats(page)).active).toBe(true);
    expect(errors).toEqual([]);
});

test('a device too slow for the field halves it, then gives the static glow back', async ({
    page,
}) => {
    // Every frame arrives 50 ms after the last (20 fps), however fast the machine running the test.
    // The clock is the page's, so the field must run on the page: no OffscreenCanvas. (The worker
    // runs the same watchdog, createWatchdog in hero-field.js, which the unit tests cover.)
    await page.addInitScript(() => {
        delete globalThis.HTMLCanvasElement.prototype.transferControlToOffscreen;
        let clock = 0;
        globalThis.requestAnimationFrame = callback =>
            setTimeout(() => {
                clock += 50;
                callback(clock);
            }, 4);
    });
    await page.goto('/work/');
    await page.waitForFunction(() => globalThis.appState?.managers?.heroCanvas, null, {
        timeout: 15000,
    });
    await expect.poll(async () => (await heroStats(page)).active, { timeout: 15000 }).toBe(false);
    expect(await page.evaluate(() => globalThis.appState.managers.heroCanvas)).toBeNull();
});
