/**
 * Hero WASM flow field: the page's side.
 *
 * The field itself (WASM step, watchdog, drawing) is hero-field.js. Where the browser can, it runs
 * in a worker on an OffscreenCanvas (hero-worker.js), so the page's main thread only forwards
 * input; elsewhere it runs here, on the canvas, as before. This module owns everything that needs
 * the page either way: pointer, touch and scroll input, whether the hero is on screen, its size and
 * the theme colour.
 *
 * Loads lazily and only when called, so it never affects first paint.
 */

import { trustedScriptUrl } from '../utils/html.js';
import { whileVisible } from '../utils/while-visible.js';
import { createField, loadSim } from './hero-field.js';

export {
    BASE_FRAME_MS,
    GUST_PER_PIXEL,
    MAX_GUST_STEPS,
    SAMPLE_FRAMES,
    SLOW_FRAME_MS,
    WARMUP_FRAMES,
    createWatchdog,
    frameScale,
    isSlow,
    needsReseed,
    perFrame,
    speedColour,
} from './hero-field.js';

// Used only if the canvas's computed colour can't be read
const FALLBACK_RGB = '21, 128, 61'; // #15803d

/** How long a worker gets to say what it can do before the field runs on the page instead. */
const WORKER_ANSWER_MS = 3000;

/**
 * The canvas's CSS `color` as "r, g, b". The stylesheet sets it from the accent token, so the
 * field follows the theme (getComputedStyle resolves light-dark() for us).
 * @param {HTMLCanvasElement} canvas
 * @returns {string}
 */
function flowRgb(canvas) {
    const match = getComputedStyle(canvas).color.match(/\d+(?:\.\d+)?/g);
    return match && match.length >= 3 ? match.slice(0, 3).join(', ') : FALLBACK_RGB;
}

/** Dark backgrounds take additive strokes. */
function isDark() {
    return document.documentElement.dataset.theme === 'dark';
}

/**
 * @typedef {Object} FieldDriver
 * @property {() => void} start
 * @property {() => void} stop
 * @property {(cssW: number, cssH: number) => void} resize
 * @property {(x: number, y: number, snap: boolean) => void} aim
 * @property {(x: number, y: number, strength: number) => void} nudge
 * @property {(x: number, y: number) => void} splash
 * @property {(pixels: number) => void} scroll
 * @property {(rgb: string, dark: boolean) => void} theme
 * @property {() => object} stats
 * @property {() => void} destroy
 */

/**
 * Wait for one message of a type from a worker, or null after `ms`.
 * @param {Worker} worker
 * @param {string[]} types
 * @param {number} ms
 * @returns {Promise<any | null>}
 */
function nextMessage(worker, types, ms) {
    return new Promise(resolve => {
        const timer = setTimeout(() => {
            worker.removeEventListener('message', onMessage);
            resolve(null);
        }, ms);
        function onMessage(event) {
            if (!types.includes(event.data?.type)) return;
            clearTimeout(timer);
            worker.removeEventListener('message', onMessage);
            resolve(event.data);
        }
        worker.addEventListener('message', onMessage);
    });
}

/**
 * Run the field in a worker, if this browser can: it must transfer a canvas, start a module worker,
 * and the worker must report a frame clock, a 2D OffscreenCanvas and WebAssembly. The canvas is
 * transferred only after that answer, so a browser that can't keeps a canvas the page can draw on.
 * @param {HTMLCanvasElement} canvas
 * @param {object} setup
 * @param {() => void} onGiveUp
 * @returns {Promise<FieldDriver | 'unsupported' | null>} null when the worker took the canvas and failed
 */
async function workerDriver(canvas, setup, onGiveUp) {
    if (typeof Worker !== 'function' || typeof canvas.transferControlToOffscreen !== 'function') {
        return 'unsupported';
    }
    let worker;
    try {
        // The Worker constructor is a Trusted Types sink: a plain URL is reported on every page view (#526)
        const workerUrl = new URL('./hero-worker.js', import.meta.url).href;
        worker = new Worker(trustedScriptUrl(workerUrl), { type: 'module' });
    } catch {
        return 'unsupported';
    }
    worker.postMessage({ type: 'caps' });
    const caps = await nextMessage(worker, ['caps'], WORKER_ANSWER_MS);
    if (!caps?.ok) {
        worker.terminate();
        return 'unsupported';
    }

    const offscreen = canvas.transferControlToOffscreen();
    worker.postMessage({ type: 'init', canvas: offscreen, ...setup }, [offscreen]);
    const ready = await nextMessage(worker, ['ready', 'error'], 10_000);
    if (ready?.type !== 'ready') {
        worker.terminate();
        return null; // the canvas is the worker's now: the stylesheet's glow stays
    }

    let latest = ready.stats;
    worker.addEventListener('message', event => {
        if (event.data?.type === 'stats') latest = event.data.stats;
        if (event.data?.type === 'give-up') onGiveUp();
    });
    const send = message => worker.postMessage(message);
    return {
        start: () => send({ type: 'start' }),
        stop: () => send({ type: 'stop' }),
        resize: (width, height) => send({ type: 'resize', width, height }),
        aim: (x, y, snap) => send({ type: 'aim', x, y, snap }),
        nudge: (x, y, strength) => send({ type: 'nudge', x, y, strength }),
        splash: (x, y) => send({ type: 'splash', x, y }),
        scroll: pixels => send({ type: 'scroll', pixels }),
        theme: (rgb, dark) => send({ type: 'theme', rgb, dark }),
        stats: () => latest,
        destroy: () => worker.terminate(),
    };
}

/**
 * Run the field here, on the canvas: the browsers that can't hand a canvas to a worker.
 * @param {HTMLCanvasElement} canvas
 * @param {object} setup
 * @param {() => void} onGiveUp
 * @returns {Promise<FieldDriver | null>}
 */
async function mainThreadDriver(canvas, setup, onGiveUp) {
    let sim;
    try {
        sim = await loadSim();
    } catch {
        return null; // WASM unavailable: the stylesheet's glow stays
    }
    const ctx = canvas.getContext('2d', { alpha: true });
    if (!ctx) return null;
    const field = createField({ sim, ctx, surface: canvas, ...setup, thread: 'main' });
    field.resize(setup.width, setup.height);

    let raf = 0;
    let running = false;
    function frame(now) {
        if (!running) return;
        if (field.frame(now) === 'give-up') {
            running = false;
            onGiveUp();
            return;
        }
        if (field.reduced) {
            running = false; // a single still frame
            return;
        }
        raf = requestAnimationFrame(frame);
    }
    return {
        start() {
            if (running) return;
            running = true;
            field.begin(performance.now());
            raf = requestAnimationFrame(frame);
        },
        stop() {
            running = false;
            cancelAnimationFrame(raf);
        },
        resize: (width, height) => field.resize(width, height),
        aim: (x, y, snap) => field.aim(x, y, snap),
        nudge: (x, y, strength) => field.nudge(x, y, strength),
        splash: (x, y) => field.splash(x, y),
        scroll: pixels => field.scroll(pixels),
        theme: (rgb, dark) => field.theme(rgb, dark),
        stats: () => field.stats(),
        destroy() {
            running = false;
            cancelAnimationFrame(raf);
        },
    };
}

/**
 * @typedef {Object} HeroSimHandle
 * @property {number} seed
 * @property {(x: number, y: number, strength?: number) => void} nudge
 * @property {() => object} stats
 * @property {() => void} destroy
 */

/**
 * Mount the WASM particle field onto a canvas. A device that holds under 40 fps gets half the
 * particles; if it is still slow the field stops, clears the canvas and calls `onGiveUp`.
 * @param {HTMLCanvasElement} canvas
 * @param {{ density?: number, speed?: number, reducedMotion?: boolean, trailFade?: number,
 *   maxParticles?: number, seed?: number, onGiveUp?: () => void }} [opts]
 * @returns {Promise<HeroSimHandle | null>}
 */
export async function mountHeroSim(canvas, opts = {}) {
    if (!canvas) {
        return null;
    }

    // A phone at 3x would fill four times the pixels of 1.5x for strokes a pixel wide: touch
    // screens stop at 1.5
    const coarse = globalThis.matchMedia?.('(pointer: coarse)').matches ?? false;
    const dpr = Math.min(globalThis.devicePixelRatio || 1, coarse ? 1.5 : 2);

    function measure() {
        return {
            width: canvas.clientWidth || canvas.parentElement?.clientWidth || 800,
            height: canvas.clientHeight || canvas.parentElement?.clientHeight || 400,
        };
    }

    const { onGiveUp: notifyGiveUp, ...fieldOpts } = opts;
    const setup = {
        coarse,
        dpr,
        opts: fieldOpts, // plain numbers and booleans: it can be posted to the worker
        rgb: flowRgb(canvas),
        dark: isDark(),
        ...measure(),
    };

    // teardown is defined below; a give-up can only arrive after the driver has started
    const onGiveUp = () => {
        teardown();
        notifyGiveUp?.();
    };
    let driver = await workerDriver(canvas, setup, onGiveUp);
    if (driver === 'unsupported') {
        driver = await mainThreadDriver(canvas, setup, onGiveUp);
    }
    if (!driver) {
        return null;
    }

    /**
     * Where a point falls on the canvas, -1..1 on each axis, or null when it is outside it.
     * @param {number} clientX
     * @param {number} clientY
     * @returns {{ x: number, y: number } | null}
     */
    function toField(clientX, clientY) {
        const rect = canvas.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) return null;
        const x = ((clientX - rect.left) / rect.width) * 2 - 1;
        const y = ((clientY - rect.top) / rect.height) * 2 - 1;
        return Math.abs(x) <= 1 && Math.abs(y) <= 1 ? { x, y } : null;
    }

    function onPointerMove(event) {
        if (event.pointerType !== 'mouse') return; // touch is followed by onTouchMove
        const at = toField(event.clientX, event.clientY);
        if (at) driver.aim(at.x, at.y, false);
    }

    // iOS cancels pointer events once a drag becomes a scroll, but touch events keep coming, so
    // the pull follows the finger while the page scrolls. No easing: it sits under the finger.
    function onTouchMove(event) {
        const touch = event.touches[0];
        const at = touch && toField(touch.clientX, touch.clientY);
        if (at) driver.aim(at.x, at.y, true);
    }

    // A press on the hero splashes, unless it lands on a link or a button
    function onPointerDown(event) {
        if (event.target?.closest?.('a, button, input, textarea, select, summary, label')) return;
        const at = toField(event.clientX, event.clientY);
        if (at) driver.splash(at.x, at.y);
    }

    // Scrolling throws a gust: the page moves and the particles lag behind it, as water would
    let lastScroll = globalThis.scrollY ?? 0;
    function onScroll() {
        const now = globalThis.scrollY ?? 0;
        driver.scroll(now - lastScroll);
        lastScroll = now;
    }

    const onThemeChange = () => driver.theme(flowRgb(canvas), isDark());

    let resizeTimer = 0;
    function onResize() {
        clearTimeout(resizeTimer);
        resizeTimer = setTimeout(() => {
            const { width, height } = measure();
            driver.resize(width, height); // the field keeps itself when only the URL bar moved
        }, 150);
    }

    globalThis.addEventListener('pointermove', onPointerMove, { passive: true });
    globalThis.addEventListener('pointerdown', onPointerDown, { passive: true });
    globalThis.addEventListener('touchmove', onTouchMove, { passive: true });
    globalThis.addEventListener('scroll', onScroll, { passive: true });
    globalThis.addEventListener('resize', onResize, { passive: true });
    document.addEventListener('themeChanged', onThemeChange);

    // Run only while the hero is on screen and the tab is visible
    const unobserve = whileVisible(
        canvas,
        () => {
            lastScroll = globalThis.scrollY ?? 0;
            driver.start();
        },
        () => driver.stop()
    );

    let tornDown = false;
    function teardown() {
        if (tornDown) return;
        tornDown = true;
        driver.stop();
        unobserve();
        globalThis.removeEventListener('pointermove', onPointerMove);
        globalThis.removeEventListener('pointerdown', onPointerDown);
        globalThis.removeEventListener('touchmove', onTouchMove);
        globalThis.removeEventListener('scroll', onScroll);
        globalThis.removeEventListener('resize', onResize);
        document.removeEventListener('themeChanged', onThemeChange);
        clearTimeout(resizeTimer);
        driver.destroy();
    }

    driver.start();

    return {
        seed: opts.seed ?? 0,
        /** Pull the field toward a point (-1..1 on each axis) as a pointer would: the shared hero uses it. */
        nudge(x, y, strength = 1) {
            driver.nudge(x, y, strength);
        },
        /** What the field is drawing, for the console and the e2e: `thread` says where it runs. */
        stats: () => driver.stats(),
        destroy: teardown,
    };
}
