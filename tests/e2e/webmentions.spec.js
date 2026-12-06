/**
 * Webmentions under a post (#457): every post advertises the endpoint, and a mention newer than
 * the build appears once the Worker returns it (the API is answered here). Clean under axe in
 * both themes with a mention showing.
 */
import AxeBuilder from '@axe-core/playwright';
import { test, expect } from './fixtures.js';

const POST = '/posts/how-this-site-works/';
const mention = {
    target: `https://andernet.dev${POST}`,
    source: 'https://blog.example/notes/1',
    kind: 'reply',
    author: { name: 'Sam <b>Example</b>', url: 'https://blog.example/' },
    content: 'A good read <img src=x onerror=alert(1)> on the Worker.',
    published: '2026-12-05T10:00:00Z',
    verified: '2026-12-06',
};

const withMention = page =>
    page.route('**/api/webmentions?*', route =>
        route.fulfill({ json: { target: mention.target, mentions: [mention] } })
    );

test('every post advertises the Webmention endpoint', async ({ page }) => {
    await page.goto(POST);
    await expect(page.locator('link[rel="webmention"]')).toHaveAttribute(
        'href',
        'https://andernet.dev/api/webmention'
    );
    await expect(page.locator('[data-mentions]')).toBeHidden();
});

test('a mention newer than the build appears, as text', async ({ page }) => {
    await withMention(page);
    await page.goto(POST);
    const section = page.getByRole('region', { name: 'Mentioned elsewhere' });
    await expect(section).toBeVisible();
    await expect(section.locator('.mention__head a')).toHaveText('Sam <b>Example</b>');
    await expect(section.locator('.mention__head a')).toHaveAttribute(
        'rel',
        'nofollow ugc noopener'
    );
    await expect(section.locator('.mention__content')).toContainText(
        '<img src=x onerror=alert(1)>'
    );
    await expect(section.locator('img')).toHaveCount(0);
});

for (const theme of ['light', 'dark']) {
    test(`a post with a mention has no axe violations in the ${theme} theme`, async ({ page }) => {
        await withMention(page);
        await page.addInitScript(value => localStorage.setItem('theme', value), theme);
        await page.goto(POST);
        await expect(page.locator('.mention')).toHaveCount(1);
        const results = await new AxeBuilder({ page })
            .withTags(['wcag2a', 'wcag2aa', 'wcag21aa'])
            .exclude('iframe[src*="cloudflare"]')
            .analyze();
        expect(results.violations).toEqual([]);
    });
}
