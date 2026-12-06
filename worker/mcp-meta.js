/**
 * What the discovery documents say about the MCP server (worker/discovery.js), kept apart from
 * the server itself (worker/mcp.js) so that serving them does not load the MCP SDK and zod. Those
 * build their schemas when loaded, which was most of the Worker's start-up time (#413).
 * tests/worker/mcp.test.js checks these against the server.
 */

import { SITE_ORIGIN } from './site-data.js';

// Bump it (minor) whenever a tool is added, removed or changes its schema: clients can keep a server's
// tool list until its version changes, and a new tool at the same version may never reach them
// (tests/worker/mcp.test.js pins the two together).
export const SERVER_VERSION = '1.5.0';
// The mark a client shows beside the server's name: the green "agent" tile that
// scripts/brand-mark.mjs draws (`pnpm build:brand`). PNG first, since SVG support is optional.
export const SERVER_ICONS = [
    { src: `${SITE_ORIGIN}/icons/agent-512.png`, mimeType: 'image/png', sizes: ['512x512'] },
    { src: `${SITE_ORIGIN}/icons/agent.svg`, mimeType: 'image/svg+xml', sizes: ['any'] },
];

/** The prompts' names, in order (worker/mcp-content.js has the prompts themselves). */
export const PROMPT_NAMES = ['brief-for-role', 'compare-projects', 'recent-work'];

export const RESOURCE_SCHEME = 'portfolio://';

/** The URI of a post or a project as a resource. */
export const postUri = slug => `${RESOURCE_SCHEME}posts/${slug}`;
export const projectUri = name => `${RESOURCE_SCHEME}projects/${name}`;
