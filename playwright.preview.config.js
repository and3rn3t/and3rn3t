import { defineConfig, devices } from '@playwright/test';

/**
 * The screenshot comparison for preview versions (#421, preview.yml): andernet.dev against a pull
 * request's preview URL (PREVIEW_URL). No local server: both sides are real deployments.
 */
export default defineConfig({
    testDir: './tests/visual',
    fullyParallel: true,
    workers: 4,
    reporter: process.env.CI ? 'github' : 'list',
    timeout: 60_000,
    use: { reducedMotion: 'reduce' },
    projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
});
