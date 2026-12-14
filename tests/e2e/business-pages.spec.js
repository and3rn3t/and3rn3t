/**
 * The business pages that are not a service: the quote form with its ballpark estimate (/quote/),
 * the AI app guide (/ai-apps/) and the client agreement (/agreement/).
 */
import AxeBuilder from '@axe-core/playwright';
import { test, expect, mockWorker } from './fixtures.js';

const FORMSPREE = 'https://formspree.io/f/*';
const PAGES = ['/quote/', '/ai-apps/', '/agreement/'];

const choice = (page, name, value) => page.locator(`input[name="${name}"][value="${value}"]`);
const price = page => page.locator('#estimate-price');

/** Opens /quote/ and waits for its script: the count buttons only show once it has run. */
async function openQuote(page) {
    await page.goto('/quote/');
    await expect(page.locator('.stepper__button').first()).toBeVisible();
}

const axe = page =>
    new AxeBuilder({ page })
        .withTags(['wcag2a', 'wcag2aa', 'wcag21aa'])
        .exclude('iframe[src*="cloudflare"]')
        .analyze();

test.describe('the quote form', () => {
    test('reworks the estimate as choices are made', async ({ page }) => {
        await openQuote(page);
        await expect(price(page)).toHaveText('$900 to $1,500');

        await choice(page, 'feat', 'contact').check();
        await expect(price(page)).toHaveText('$1,050 to $1,750');
        await expect(page.locator('#estimate-rows')).toContainText('Contact form');

        await choice(page, 'when', 'rush').check();
        await expect(page.locator('#estimate-rows')).toContainText('Rush add-on (25%) is included');
        await expect(page.locator('#estimate-weeks')).toHaveText('about 2 weeks');

        await choice(page, 'feat', 'contact').uncheck();
        await choice(page, 'when', 'flex').check();
        await expect(price(page)).toHaveText('$900 to $1,500');
    });

    test('counts by the kind of project, with buttons to step the count', async ({ page }) => {
        await openQuote(page);
        const size = page.locator('#quote-size');
        await expect(page.locator('#quote-size-label')).toHaveText('Number of pages');
        await expect(size).toHaveValue('4');

        await page.locator('[aria-controls="quote-size"][data-step="1"]').click();
        await expect(size).toHaveValue('5');
        await expect(page.locator('#estimate-rows')).toContainText('5 pages');

        // An app is counted in screens, and starts at its own usual size
        await choice(page, 'type', 'app').check();
        await expect(page.locator('#quote-size-label')).toHaveText('Number of screens');
        await expect(size).toHaveValue('4');
        await expect(page.locator('#estimate-rows')).toContainText('4 screens');

        // A count typed past the limit is pulled back in
        await choice(page, 'type', 'site').check();
        await size.fill('40');
        await size.blur();
        await expect(size).toHaveValue('8');
    });

    test('asks for the products, the old address and the date only when a choice calls for them', async ({
        page,
    }) => {
        await openQuote(page);
        const products = page.locator('#quote-products');
        const url = page.locator('#quote-url');
        const date = page.locator('#quote-date');
        await expect(products).toBeHidden();
        await expect(url).toBeHidden();
        await expect(date).toBeHidden();

        await choice(page, 'type', 'store').check();
        await expect(products).toBeVisible();
        await choice(page, 'current', 'replace').check();
        await expect(url).toBeVisible();
        await choice(page, 'when', 'date').check();
        await expect(date).toBeVisible();

        await choice(page, 'type', 'site').check();
        await expect(products).toBeHidden();
    });

    test('says so when the estimate is above the budget that was picked', async ({ page }) => {
        await openQuote(page);
        const warning = page.locator('#estimate-warning');
        await expect(warning).toBeHidden();
        await choice(page, 'type', 'bigsite').check();
        await page.locator('#quote-budget').selectOption('1000');
        await expect(warning).toBeVisible();
    });

    test('needs a name and one way to get back to the person', async ({ page }) => {
        await openQuote(page);
        const requests = [];
        await page.route(FORMSPREE, route => {
            requests.push(route);
            return route.abort();
        });

        await page.locator('#quote-submit').click();
        expect(
            await page.locator('#quote-name').evaluate(field => field.validity.valueMissing)
        ).toBe(true);

        await page.locator('#quote-name').fill('Pat Example');
        await page.locator('#quote-submit').click();
        expect(
            await page.locator('#quote-phone').evaluate(field => field.validationMessage)
        ).toContain('phone number or an email');
        expect(requests).toHaveLength(0);

        // An email alone is enough
        await page.locator('#quote-email').fill('pat@example.com');
        expect(await page.locator('#quote-phone').evaluate(field => field.validity.valid)).toBe(
            true
        );
    });

    test('sends the answers, the choices in plain words and the estimate, and says it was sent', async ({
        page,
    }) => {
        await openQuote(page);
        const requests = [];
        await page.route(FORMSPREE, route => {
            requests.push(route.request());
            return route.fulfill({
                status: 200,
                contentType: 'application/json',
                headers: { 'access-control-allow-origin': '*' },
                body: JSON.stringify({ ok: true }),
            });
        });

        await page.locator('#quote-name').fill('Pat Example');
        await page.locator('#quote-phone').fill('563-555-0100');
        await choice(page, 'feat', 'contact').check();
        await choice(page, 'feat', 'gallery').check();
        await page.locator('#quote-submit').click();

        await expect(page.locator('#quote-status')).toContainText('Your request was sent');
        expect(requests).toHaveLength(1);
        const body = requests[0].postData() ?? '';
        expect(body).toContain('Pat Example');
        expect(body).toContain('Features: Contact form, Photo gallery');
        expect(body).toContain('Ballpark estimate: $1,200 to $2,050');
        expect(body).toContain('Project request from andernet.dev');

        // The form starts over, and so does the estimate
        await expect(page.locator('#quote-name')).toHaveValue('');
        await expect(price(page)).toHaveText('$900 to $1,500');
    });

    test('offers the phone and the email address when it cannot be sent', async ({ page }) => {
        await openQuote(page);
        await page.route(FORMSPREE, route => route.abort());
        await page.locator('#quote-name').fill('Pat Example');
        await page.locator('#quote-email').fill('pat@example.com');
        await page.locator('#quote-submit').click();

        const status = page.locator('#quote-status');
        await expect(status).toContainText("couldn't be sent");
        await expect(status.getByRole('link', { name: '(563) 940-2624' })).toHaveAttribute(
            'href',
            'tel:+15639402624'
        );
        // What was typed is still there to send again
        await expect(page.locator('#quote-name')).toHaveValue('Pat Example');
    });

    test('keeps the price along the bottom of a phone, leading to the estimate', async ({
        page,
    }) => {
        await page.setViewportSize({ width: 360, height: 780 });
        await openQuote(page);
        const bar = page.locator('#quote-bar');
        await expect(bar).toBeInViewport();
        await choice(page, 'feat', 'gallery').check();
        await expect(page.locator('#quote-bar-price')).toHaveText('$1,050 to $1,800');
        await bar.click();
        await expect(page.locator('#estimate-title')).toBeInViewport();
    });

    test('keeps the estimate beside the questions on a wide screen', async ({ page }) => {
        await page.setViewportSize({ width: 1280, height: 800 });
        await openQuote(page);
        await expect(page.locator('#quote-bar')).toBeHidden();
        await page.locator('#quote-care-title').scrollIntoViewIfNeeded();
        await expect(price(page)).toBeInViewport();
    });

    for (const theme of ['light', 'dark']) {
        test(`has no axe violations with choices picked, in the ${theme} theme`, async ({
            page,
        }) => {
            await page.addInitScript(value => localStorage.setItem('theme', value), theme);
            await openQuote(page);
            await choice(page, 'type', 'store').check();
            await choice(page, 'feat', 'pay').check();
            await choice(page, 'when', 'date').check();
            await choice(page, 'current', 'replace').check();
            await page.locator('#quote-budget').selectOption('1000');
            const results = await axe(page);
            expect(results.violations).toEqual([]);
        });
    }
});

test('without the script the form is still whole: a plain POST with every question', async ({
    browser,
}) => {
    const context = await browser.newContext({ javaScriptEnabled: false });
    await mockWorker(context);
    const page = await context.newPage();
    await page.goto('/quote/');
    await expect(page.locator('#quote-form')).toHaveAttribute('method', 'POST');
    await expect(price(page)).toHaveText('$900 to $1,500');
    // The buttons and the bar that need the script are not shown
    await expect(page.locator('.stepper__button').first()).toBeHidden();
    await expect(page.locator('#quote-bar')).toBeHidden();
    // The fields a choice calls for still appear: that part is CSS
    await expect(page.locator('#quote-date')).toBeHidden();
    await choice(page, 'when', 'date').check();
    await expect(page.locator('#quote-date')).toBeVisible();
    await context.close();
});

test('the AI app guide lists the apps and leads to the visit that picks one', async ({ page }) => {
    await page.goto('/ai-apps/');
    await expect(
        page.getByRole('heading', { level: 1, name: 'Which AI app is right for me?' })
    ).toBeVisible();
    expect(await page.locator('.app').count()).toBeGreaterThan(4);
    await page
        .locator('.apps-next')
        .getByRole('link', { name: 'Get started with an AI assistant' })
        .click();
    await expect(page).toHaveURL(/\/services\/get-started-with-an-ai-assistant\/$/);
});

test('the agreement can be read on the page and opened as a PDF', async ({ page, request }) => {
    await page.goto('/agreement/');
    await expect(
        page.getByRole('heading', { level: 1, name: 'Client service agreement' })
    ).toBeVisible();
    await expect(page.getByRole('heading', { level: 2 })).toHaveCount(10);
    const href = await page
        .getByRole('link', { name: 'Open the printable copy (PDF)' })
        .getAttribute('href');
    const response = await request.get(href);
    expect(response.status()).toBe(200);
    expect((await response.body()).subarray(0, 5).toString()).toBe('%PDF-');
});

test('the services pages lead to all three', async ({ page }) => {
    await page.goto('/services/');
    await page
        .locator('.service-group')
        .getByRole('link', { name: 'Which AI app is right for me?' })
        .click();
    await expect(page).toHaveURL(/\/ai-apps\/$/);

    await page.goto('/services/custom-app-or-website/');
    await page
        .locator('.services-head')
        .getByRole('link', { name: /Plan your project/ })
        .click();
    await expect(page).toHaveURL(/\/quote\/$/);

    await page.goto('/services/');
    await page.locator('.visits').getByRole('link', { name: 'client agreement' }).click();
    await expect(page).toHaveURL(/\/agreement\/$/);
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

test('the text of a choice is at least 16 pixels and the page text at least 18', async ({
    page,
}) => {
    await page.goto('/quote/');
    const sizeOf = selector =>
        page
            .locator(selector)
            .first()
            .evaluate(element => Number.parseFloat(getComputedStyle(element).fontSize));
    expect(await sizeOf('.choice__name')).toBeGreaterThanOrEqual(18);
    expect(await sizeOf('.choice__note')).toBeGreaterThanOrEqual(16);
    expect(await sizeOf('#quote-name')).toBeGreaterThanOrEqual(18);
});

for (const theme of ['light', 'dark']) {
    for (const path of PAGES) {
        test(`${path} has no axe violations in the ${theme} theme`, async ({ page }) => {
            await page.addInitScript(value => localStorage.setItem('theme', value), theme);
            await page.goto(path);
            const results = await axe(page);
            expect(results.violations).toEqual([]);
        });
    }
}
