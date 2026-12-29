/**
 * What the e2e suite cannot see, checked on a pull request's preview version (preview.yml): e2e
 * serves the source with the Worker mocked, so the built dist-site/, Static Assets' routing and the
 * Worker itself are only ever exercised here. Read-only: page loads block POSTs, presence and the
 * beacon, and the Worker routes asked are GETs (a preview host's writers are inert anyway,
 * worker/preview.js). Each result goes to PREVIEW_OUT/smoke/ for the comment.
 * `PREVIEW_URL=https://pr-1-… pnpm exec playwright test -c playwright.preview.config.js smoke`
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';

const PREVIEW = process.env.PREVIEW_URL?.replace(/\/$/, '');
const OUT = join(process.env.PREVIEW_OUT ?? 'test-results/preview', 'smoke');

// eslint-disable-next-line no-control-regex -- the colour codes are what is removed
const stripAnsi = text => text.replaceAll(/\u001b\[[0-9;]*m/g, '');

const PAGES = [
    '/',
    '/posts/how-this-site-works/',
    '/projects/health/',
    '/status/',
    '/lab/',
    // The business card's page, and the capital-letter address printed in its QR code
    '/card/',
    '/CARD',
];

test.skip(!PREVIEW, 'PREVIEW_URL is not set');

test.beforeEach(async ({ page }) => {
    await page.route('**/*', route =>
        route.request().method() === 'POST' || route.request().url().includes('cloudflareinsights')
            ? route.abort()
            : route.fallback()
    );
    await page.routeWebSocket(/\/presence/, ws => ws.close());
});

// One file per check, so parallel workers never write the same one
// eslint-disable-next-line no-empty-pattern -- Playwright's way to ask for no fixture
test.afterEach(async ({}, testInfo) => {
    mkdirSync(OUT, { recursive: true });
    const name = testInfo.title.replaceAll(/[^a-z0-9]+/gi, '-').toLowerCase();
    writeFileSync(
        join(OUT, `${name}.json`),
        JSON.stringify({
            check: testInfo.title,
            ok: testInfo.status === testInfo.expectedStatus,
            detail: testInfo.error?.message
                ? stripAnsi(testInfo.error.message).replaceAll(/\s+/g, ' ').slice(0, 300)
                : null,
        })
    );
});

test('every page in the sitemap is published and answers 200', async ({ request }) => {
    const sitemap = await request.get(`${PREVIEW}/sitemap.xml`);
    expect(sitemap.status()).toBe(200);
    const paths = [...(await sitemap.text()).matchAll(/<loc>([^<]+)<\/loc>/g)].map(
        ([, loc]) => new URL(loc).pathname
    );
    expect(paths.length).toBeGreaterThan(10);
    const failing = [];
    for (const path of paths) {
        const response = await request.get(`${PREVIEW}${path}`, { maxRedirects: 0 });
        if (response.status() !== 200) failing.push(`${path} ${response.status()}`);
    }
    expect(failing, 'sitemap pages that do not answer 200').toEqual([]);
});

for (const path of PAGES) {
    // Results are saved under the title in lowercase, where /CARD and /card/ would be one file
    const name = path === '/CARD' ? `${path} (the printed address)` : path;
    test(`${name} loads with no failed request and no script error`, async ({ page }) => {
        const failed = [];
        const errors = [];
        page.on('response', response => {
            const url = new URL(response.url());
            if (url.origin === PREVIEW && response.status() >= 400) {
                failed.push(`${url.pathname} ${response.status()}`);
            }
        });
        // A request that never got an answer (CORS, DNS) to the preview or to the Worker's
        // production address: a preview page must call its own Worker. POSTs, presence and the
        // beacon are aborted on purpose above.
        page.on('requestfailed', request => {
            const url = new URL(request.url());
            if (request.method() !== 'GET' || url.pathname.endsWith('/presence')) return;
            if (
                url.origin === PREVIEW ||
                url.hostname.endsWith('and3rn3t-portfolio.andernet.workers.dev')
            ) {
                failed.push(`${url.origin}${url.pathname} ${request.failure()?.errorText}`);
            }
        });
        page.on('pageerror', error => errors.push(error.message));
        const response = await page.goto(`${PREVIEW}${path}`, { waitUntil: 'networkidle' });
        expect(response?.status()).toBe(200);
        expect(failed, 'requests to the preview that failed').toEqual([]);
        expect(errors, 'uncaught script errors').toEqual([]);
    });
}

test('a missing page is the site 404 page, with a 404 status', async ({ request }) => {
    const response = await request.get(`${PREVIEW}/no-such-page-${Date.now()}/`);
    expect(response.status()).toBe(404);
    expect(await response.text()).toContain('<title>Page not found');
});

test('a page without its trailing slash redirects to it', async ({ request }) => {
    const response = await request.get(`${PREVIEW}/posts/how-this-site-works`, {
        maxRedirects: 0,
    });
    expect([301, 307, 308]).toContain(response.status());
    expect(response.headers().location).toMatch(/\/posts\/how-this-site-works\/$/);
});

test('the business card saves as a contact, not a download of plain text', async ({ request }) => {
    const response = await request.get(`${PREVIEW}/card/matt-anderson.vcf`);
    expect(response.status()).toBe(200);
    expect(response.headers()['content-type']).toMatch(/^text\/(x-)?vcard/);
});

for (const path of ['/api/health', '/api/stats', '/openapi.json']) {
    test(`the Worker answers ${path} with JSON`, async ({ request }) => {
        const response = await request.get(`${PREVIEW}${path}`);
        expect(response.status()).toBe(200);
        // application/json, or a JSON type of its own (OpenAPI: application/vnd.oai.openapi+json)
        expect(response.headers()['content-type']).toMatch(/^application\/([\w.]+\+)?json/);
        await response.json();
    });
}
