/**
 * The business pages (/services/ and the pages under it) need little script: everything else is
 * in the HTML, and booking happens on Square's own page.
 *
 * - The theme toggle.
 * - "Next opening: Tuesday at 6 pm" under each service that has a `[data-service]` line, from the
 *   Worker's /api/openings (worker/square.js). The lines start hidden, so without the script, or
 *   when the Worker has no answer, the page is simply without them.
 */

import { WORKER_BASE } from './config.js';
import { initThemeManager } from './theme.js';
import { BUSINESS_TIMEZONE, openingLine } from './utils/openings.js';

initThemeManager();

async function showOpenings() {
    const lines = document.querySelectorAll('[data-service]');
    if (lines.length === 0) return;
    try {
        const response = await fetch(`${WORKER_BASE}/openings`, {
            signal: AbortSignal.timeout(5000),
        });
        if (!response.ok) return;
        const { services = {}, timezone = BUSINESS_TIMEZONE } = await response.json();
        const now = Date.now();
        for (const line of lines) {
            const text = openingLine(services[line.dataset.service], now, timezone);
            if (!text) continue;
            line.textContent = text;
            line.hidden = false;
        }
    } catch {
        // No openings shown: the Book button and the phone number still work
    }
}

showOpenings();
