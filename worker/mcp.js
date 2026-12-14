/**
 * The portfolio and Andernet LLC's services as an MCP server: read-only tools over the site's own content, at
 * https://andernet.dev/mcp (Streamable HTTP, stateless: every request gets a fresh server).
 *
 * Nothing here writes.
 *
 * Workers-compatible: no Node built-ins.
 */

import { McpServer } from '@modelcontextprotocol/server';
import { createMcpHandler } from 'agents/mcp/server';
import { SERVER_ICONS, SERVER_VERSION } from './mcp-meta.js';
import { SITE_ORIGIN } from './site-data.js';
import { recordMcpInit } from './telemetry.js';
import { registerPromptsAndResources } from './mcp/prompts-resources.js';
import { registerExperience, registerProfile } from './mcp/profile.js';
import { registerPosts } from './mcp/posts.js';
import { registerProjects } from './mcp/projects.js';
import { registerServices } from './mcp/services.js';
import { makeRegisterTool } from './mcp/shared.js';
import { registerSiteChanges } from './mcp/site-changes.js';
import { registerSiteHealth } from './mcp/site-health.js';

const SERVER_NAME = 'andernet-portfolio';
// The version and icons live in worker/mcp-meta.js, which the discovery documents read without
// loading this module (#413); re-exported here for the tests
export { SERVER_ICONS, SERVER_VERSION };

/**
 * @param {object} env - the Worker's bindings (SITE_ORIGIN overrides where content is read)
 * @param {{ getActivity: () => Promise<{ ok: boolean, activity?: object, error?: string }>, getStats: () => Promise<{ ok: boolean, stats?: object, error?: string }>, getOpenings?: () => Promise<{ value: object } | null> }} deps
 */
export function createServer(env, deps) {
    const server = new McpServer({
        name: SERVER_NAME,
        title: "Matthew Anderson's portfolio",
        version: SERVER_VERSION,
        websiteUrl: `${SITE_ORIGIN}/`,
        icons: SERVER_ICONS,
    });

    // Every tool goes through registerTool (mcp/shared.js), so each call is timed and recorded once.
    // The groups register in the order tools/list has always shown them.
    const context = { server, env, deps, registerTool: makeRegisterTool(server, env) };
    registerProfile(context);
    registerProjects(context);
    registerExperience(context);
    registerPosts(context);
    registerSiteHealth(context);
    registerSiteChanges(context);
    // Andernet LLC's services and open times (#565)
    registerServices(context);
    registerPromptsAndResources(server, env);

    return server;
}

/**
 * Answer one MCP request. A new handler per request, because the tools need this request's
 * bindings and the server keeps no state between requests.
 *
 * @param {Request} request
 * @param {object} env
 * @param {ExecutionContext} ctx
 * @param {object} deps - see createServer
 * @returns {Promise<Response>}
 */
export async function handleMcp(request, env, ctx, deps) {
    if (request.method === 'POST') {
        const client = await initializeClient(request);
        if (client !== null) recordMcpInit(env, { client });
    }
    return createMcpHandler(() => createServer(env, deps))(request, env, ctx);
}

/**
 * The `clientInfo.name` of an `initialize` request (a single message or one in a batch), or null
 * when the request is something else. Reads a copy, so the handler still gets the body.
 * @param {Request} request
 * @returns {Promise<unknown | null>}
 */
export async function initializeClient(request) {
    const body = await request
        .clone()
        .json()
        .catch(() => null);
    const messages = Array.isArray(body) ? body : [body];
    const init = messages.find(message => message?.method === 'initialize');
    return init ? (init.params?.clientInfo?.name ?? '') : null;
}
