/**
 * /card/, where the printed business card's QR code leads: on a phone, since that is what scans it.
 * The capital-letter address is the Worker's (tests/worker/card.test.js) and is checked for real on
 * the pull request's preview (tests/visual/smoke.spec.js); here it is answered with the same page.
 */
import { readFileSync } from 'node:fs';
import AxeBuilder from '@axe-core/playwright';
import { test, expect, settled } from './fixtures.js';

test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

/** What the page counted, as "event" or "event:detail". */
function countedOn(page) {
    const counted = [];
    page.on('request', request => {
        const url = new URL(request.url());
        if (!url.pathname.endsWith('/card-event')) return;
        const [event, detail] = ['event', 'detail'].map(name => url.searchParams.get(name));
        counted.push(detail ? `${event}:${detail}` : event);
    });
    return counted;
}

const servePrintedAddress = page =>
    page.route('**/CARD', route =>
        route.fulfill({ contentType: 'text/html', body: readFileSync('card/index.html', 'utf8') })
    );

test('greets by the time of day, and says whether to call', async ({ page }) => {
    await page.clock.setFixedTime(new Date(2027, 2, 9, 9, 0));
    await page.goto('/card/');
    await expect(page.locator('[data-greeting]')).toHaveText('Good morning, neighbor!');
    await expect(page.locator('[data-hours]')).toContainText(/hours today|done for today/);
});

test('a scan is counted once, as a scan, and leaves the ordinary address behind', async ({
    page,
}) => {
    const counted = countedOn(page);
    await servePrintedAddress(page);
    await page.goto('/CARD');
    await expect(page).toHaveURL(/\/card\/$/);
    await expect.poll(() => counted).toEqual(['scan:first']);
    await page.reload();
    await expect(page.locator('[data-greeting]')).toHaveText(/Welcome back|Happy/);
    await expect(page.getByRole('heading', { level: 1 })).toContainText('Good to see you!');
    await page.waitForTimeout(300);
    expect(counted).toEqual(['scan:first']);
});

test('a shared link is not a scan', async ({ page }) => {
    const counted = countedOn(page);
    await page.goto('/card/');
    await expect.poll(() => counted).toEqual(['open:first']);
});

test('the card turns over, by its button or a tap, and only the side in view can be used', async ({
    page,
}) => {
    await page.goto('/card/');
    const flip = page.getByRole('button', { name: 'Turn it over' });
    const back = page.locator('.bizcard__face--back');
    await expect(back).toHaveAttribute('inert', '');
    await flip.click();
    await expect(flip).toHaveAttribute('aria-pressed', 'true');
    await expect(back).not.toHaveAttribute('inert', '');
    await expect(page.locator('.bizcard__face--front')).toHaveAttribute('inert', '');
    await page.locator('[data-card]').click({ position: { x: 60, y: 60 } });
    await expect(flip).toHaveAttribute('aria-pressed', 'false');
});

test('three taps on the dots find the surprise', async ({ page }) => {
    const counted = countedOn(page);
    await page.goto('/card/');
    const dots = page.getByRole('button', { name: 'Tap the signal dots' });
    const secret = page.locator('[data-secret]');
    await expect(page.locator('[data-signal-line]')).toContainText('try tapping the dots');
    await dots.click();
    await expect(page.locator('[data-signal-line]')).toContainText('Weak signal');
    await dots.click();
    await expect(secret).toBeHidden();
    await dots.click();
    await expect(secret).toBeVisible();
    await expect(secret).toContainText("You're connected!");
    await expect.poll(() => counted).toContain('surprise');
});

test('a question opens to an answer and a price, one at a time', async ({ page }) => {
    const counted = countedOn(page);
    await page.goto('/card/');
    await page.getByText("I can't keep track of my passwords").click();
    const passwords = page.locator('[data-topic="passwords"]');
    await expect(passwords.locator('.topic__price')).toBeVisible();
    await page.getByText("What's all the AI buzz about?").click();
    await expect(passwords).not.toHaveAttribute('open', '');
    await expect.poll(() => counted).toContain('topic:passwords');
});

test('"Save my number" is a contact file', async ({ page, request }) => {
    await page.goto('/card/');
    const href = await page.getByRole('link', { name: 'Save my number' }).getAttribute('href');
    const file = await request.get(href);
    expect(file.status()).toBe(200);
    expect(await file.text()).toMatch(/^BEGIN:VCARD\r\nVERSION:3\.0/);
});

for (const width of [320, 390, 1280]) {
    test(`nothing runs off the side at ${width}px`, async ({ page }) => {
        await page.setViewportSize({ width, height: 844 });
        await page.goto('/card/');
        const over = await page.evaluate(() => {
            const limit = document.documentElement.clientWidth + 1;
            return [...document.querySelectorAll('main *, footer *')]
                .filter(el => !el.closest('.bizcard') && el.getBoundingClientRect().right > limit)
                .map(el => el.className || el.tagName);
        });
        expect(over).toEqual([]);
    });
}

for (const theme of ['light', 'dark']) {
    test(`has no accessibility problems for a visitor who prefers ${theme}`, async ({ page }) => {
        await page.emulateMedia({ colorScheme: theme });
        await page.goto('/card/');
        for (const topic of await page.locator('.topic__question').all()) {
            await topic.click();
            await settled(page);
        }
        const scan = () =>
            new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa']).analyze();
        expect((await scan()).violations).toEqual([]);
        await page.getByRole('button', { name: 'Turn it over' }).click();
        await settled(page);
        expect((await scan()).violations).toEqual([]);
    });
}

test.describe('with motion allowed', () => {
    test.use({ reducedMotion: 'no-preference' });

    test('the rings spread once and are gone, and the card comes to rest', async ({ page }) => {
        await page.goto('/card/');
        const dots = page.getByRole('button', { name: 'Tap the signal dots' });
        // The card is still arriving; the taps land once it has. Each tap leans the card, and the next
        // must still reach the dots on the side that sank
        await settled(page);
        for (let tap = 0; tap < 3; tap++) await dots.click();
        await expect(page.locator('.card-burst')).toHaveCount(1);
        await expect(page.locator('.card-burst')).toHaveCount(0);
        await settled(page);
    });
});

test.describe('JavaScript disabled', () => {
    test.use({ javaScriptEnabled: false });

    test('the page still says hello, saves the number and answers', async ({ page }) => {
        await page.goto('/card/');
        await expect(page.locator('[data-greeting]')).toHaveText('Hello, neighbor!');
        await expect(page.getByRole('link', { name: 'Save my number' })).toBeVisible();
        await expect(page.getByRole('link', { name: 'Call', exact: true })).toBeVisible();
        // No button that would do nothing
        await expect(page.getByRole('button')).toHaveCount(0);
        await page.getByText("It's something else").click();
        await expect(page.locator('[data-topic="other"] .topic__price')).toBeVisible();
    });
});
