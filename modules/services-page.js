/**
 * The business pages (/services/ and the pages under it) need little script: everything else is
 * in the HTML, and booking happens on Square's own page.
 *
 * - The theme toggle.
 * - "Next opening: Tuesday at 6 pm" under each service that has a `[data-service]` line (and, on the
 *   home, the soonest of them all in `[data-next-any]`), from the
 *   Worker's /api/openings (worker/square.js). The lines start hidden, so without the script, or
 *   when the Worker has no answer, the page is simply without them.
 * - WebMCP tools (modules/webmcp-services.js), in browsers that offer them.
 */

import { WORKER_BASE } from './config.js';
import { initThemeManager } from './theme.js';
import { BUSINESS_TIMEZONE, openingLine, soonestOpening } from './utils/openings.js';

initThemeManager();

async function showOpenings() {
    const lines = document.querySelectorAll('[data-service]');
    // The home's one line: the soonest opening of any service
    const soonest = document.querySelector('[data-next-any]');
    if (lines.length === 0 && !soonest) return;
    try {
        const response = await fetch(`${WORKER_BASE}/openings`, {
            signal: AbortSignal.timeout(5000),
        });
        if (!response.ok) return;
        const { services = {}, timezone = BUSINESS_TIMEZONE } = await response.json();
        const now = Date.now();
        const show = (line, text) => {
            if (!text) return;
            line.textContent = text;
            line.hidden = false;
        };
        for (const line of lines) {
            show(line, openingLine(services[line.dataset.service], now, timezone));
        }
        if (soonest) show(soonest, openingLine(soonestOpening(services, now), now, timezone));
    } catch {
        // No openings shown: the Book button and the phone number still work
    }
}

showOpenings();

// WebMCP: the services, their open times and the way to book, offered to an AI agent in the
// visitor's browser. Only a browser that supports it is sent the modules at all.
async function offerWebMcp() {
    if (!document.modelContext && !navigator.modelContext) return;
    try {
        const [{ findModelContext, registerTools }, { createServiceTools, servicePageDeps }] =
            await Promise.all([
                import('./utils/webmcp-register.js'),
                import('./webmcp-services.js'),
            ]);
        await registerTools(findModelContext(), createServiceTools(servicePageDeps()));
    } catch {
        // The page works the same without it
    }
}

offerWebMcp();
