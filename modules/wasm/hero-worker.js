/**
 * The hero flow field off the main thread: the WASM step and the drawing run here, on an
 * OffscreenCanvas the page hands over (hero-sim.js). The page sends input, size, theme and
 * visibility; this sends back what it draws and whether it gave up.
 *
 * Messages in: `caps` (answer what this worker can do), `init` (the canvas and setup), `start`,
 * `stop`, `resize`, `aim`, `nudge`, `splash`, `scroll`, `theme`.
 * Messages out: `caps`, `ready` and `stats` (with the field's stats), `give-up`, `error`.
 */

import { createField, loadSim } from './hero-field.js';

let field = null;
let raf = 0;
let running = false;
let framesSinceStats = 0;

/** @param {Record<string, unknown>} message */
const post = message => globalThis.postMessage(message);

function frame(now) {
    if (!running) return;
    const result = field.frame(now);
    if (result === 'give-up') {
        running = false;
        post({ type: 'give-up' });
        return;
    }
    // The page reads stats synchronously, so keep its copy fresh: at once after the watchdog halves
    // the field, otherwise about once a second
    framesSinceStats += 1;
    if (result === 'resized' || framesSinceStats >= 60) {
        framesSinceStats = 0;
        post({ type: 'stats', stats: field.stats() });
    }
    if (field.reduced) {
        running = false; // a single still frame
        return;
    }
    raf = globalThis.requestAnimationFrame(frame);
}

function start() {
    if (running || !field) return;
    running = true;
    field.begin(performance.now());
    raf = globalThis.requestAnimationFrame(frame);
}

function stop() {
    running = false;
    globalThis.cancelAnimationFrame?.(raf);
}

/** Whether this worker can run the field: a frame clock, a 2D OffscreenCanvas and WebAssembly. */
function capabilities() {
    try {
        return (
            typeof globalThis.requestAnimationFrame === 'function' &&
            typeof WebAssembly === 'object' &&
            typeof OffscreenCanvas === 'function' &&
            Boolean(new OffscreenCanvas(1, 1).getContext('2d'))
        );
    } catch {
        return false;
    }
}

async function init(data) {
    const ctx = data.canvas.getContext('2d', { alpha: true });
    if (!ctx) throw new Error('no 2D context on the OffscreenCanvas');
    const sim = await loadSim();
    field = createField({
        sim,
        ctx,
        surface: data.canvas,
        coarse: data.coarse,
        dpr: data.dpr,
        opts: data.opts,
        rgb: data.rgb,
        dark: data.dark,
        thread: 'worker',
    });
    field.resize(data.width, data.height);
    post({ type: 'ready', stats: field.stats() });
}

globalThis.addEventListener('message', event => {
    // Only the page that created this dedicated worker can post to it, and its
    // messages arrive with an empty origin; refuse anything claiming another one.
    if (event.origin !== '' && event.origin !== globalThis.location.origin) return;
    const data = event.data ?? {};
    switch (data.type) {
        case 'caps':
            post({ type: 'caps', ok: capabilities() });
            break;
        case 'init':
            init(data).catch(error =>
                post({ type: 'error', message: String(error?.message ?? error) })
            );
            break;
        case 'start':
            start();
            break;
        case 'stop':
            stop();
            break;
        case 'resize':
            field?.resize(data.width, data.height);
            if (field) post({ type: 'stats', stats: field.stats() });
            break;
        case 'aim':
            field?.aim(data.x, data.y, data.snap);
            break;
        case 'nudge':
            field?.nudge(data.x, data.y, data.strength);
            break;
        case 'splash':
            field?.splash(data.x, data.y);
            break;
        case 'scroll':
            field?.scroll(data.pixels);
            break;
        case 'theme':
            field?.theme(data.rgb, data.dark);
            break;
        default:
            break;
    }
});
