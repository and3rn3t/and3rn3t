import { cloudflare } from '@cloudflare/vite-plugin';
import { defineConfig } from 'vite';

// How `cf` bundles the Worker and runs it locally. This folder is its own package so that this file
// is apart from ../vite.config.js, the dev server for the site's source, which has no bundling step.
export default defineConfig({
    plugins: [cloudflare()],
    // The site is already built (`pnpm build:site`): its files are copied as they are
    publicDir: '../dist-site',
    // .dev.vars stays in the repository's root, where scripts/square-auth.mjs keeps it
    envDir: '..',
    // Source maps make stack traces in logs, traces and Issues point at worker/*.js lines
    build: { sourcemap: true },
});
