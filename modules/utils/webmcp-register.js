/**
 * Offering tools through WebMCP (https://webmachinelearning.github.io/webmcp/), shared by the
 * portfolio's tools (modules/webmcp.js) and the business pages' (modules/webmcp-services.js), so
 * each page is sent only its own tools.
 */

import { debug } from '../debug.js';

/**
 * @param {Document} [doc]
 * @param {Navigator} [nav]
 * @returns {object | null} the browser's ModelContext: `document.modelContext`, or
 *   `navigator.modelContext` in builds that still put it there
 */
export function findModelContext(doc = globalThis.document, nav = globalThis.navigator) {
    return doc?.modelContext ?? nav?.modelContext ?? null;
}

/**
 * Register the tools with the browser, and take them back when the page goes.
 *
 * @param {object} modelContext - from findModelContext
 * @param {object[]} tools - WebMCP tool definitions
 * @param {EventTarget} [lifetime] - gets "pagehide"
 * @returns {Promise<string[]>} the names of the tools that registered
 */
export async function registerTools(modelContext, tools, lifetime = globalThis) {
    const controller = new AbortController();
    // pagehide also fires when the page enters the back/forward cache, and Back then restores this
    // same document without running the page's script again: only a page that is really going
    // takes them back
    const onPageHide = event => {
        if (event.persisted) return;
        controller.abort();
        lifetime.removeEventListener('pagehide', onPageHide);
    };
    lifetime.addEventListener('pagehide', onPageHide);
    const registered = [];
    for (const tool of tools) {
        try {
            await modelContext.registerTool(tool, { signal: controller.signal });
            registered.push(tool.name);
        } catch (error) {
            // A name already taken, or a browser that refuses: the rest are still worth offering
            debug.warn(`[WebMCP] ${tool.name} not registered:`, error);
        }
    }
    return registered;
}
