/**
 * Hero WASM flow-field adapter.
 *
 * Thin JS host around the AssemblyScript `hero-core` module. WASM owns the
 * particle physics in linear memory; JS just reads the shared Float32 buffer
 * each frame and paints motion-trail segments to a 2D canvas. This is the
 * "thin JS shell + WASM compute core" architecture from the plan.
 *
 * Loads lazily and only when called, so it never affects first paint. Honors
 * reduced-motion and exposes a live FPS sample for measurement.
 */

import { whileVisible } from '../utils/while-visible.js';

// Used only if the canvas's computed colour can't be read
const FALLBACK_RGB = '21, 128, 61'; // #15803d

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

// Resolve the wasm asset relative to this module. `new URL(..., import.meta.url)`
// is the Vite-recommended form (emits the wasm as a build asset) and also works
// when GitHub Pages serves raw source. Manual instantiation avoids the top-level
// await in AssemblyScript's generated ESM glue, which the es2020 build rejects.
const WASM_URL = new URL('./hero-core.wasm', import.meta.url);

/**
 * Fetch + instantiate the WASM core. The only import the module needs is
 * `env.abort`; everything else is numeric exports over shared linear memory.
 * @returns {Promise<{ memory: WebAssembly.Memory, init: Function, resize: Function,
 *   setPointer: Function, step: Function, particlePtr: Function,
 *   particleCount: Function, stride: Function }>}
 */
async function loadSim() {
    const imports = {
        env: {
            abort() {
                throw new Error('wasm abort');
            },
        },
    };
    const response = await fetch(WASM_URL);
    const { instance } = await WebAssembly.instantiateStreaming(response.clone(), imports).catch(
        async () => {
            // Some static hosts serve .wasm without the application/wasm MIME type,
            // which breaks streaming. Fall back to ArrayBuffer instantiation.
            const bytes = await response.arrayBuffer();
            return WebAssembly.instantiate(bytes, imports);
        }
    );
    return instance.exports;
}

/**
 * @typedef {Object} HeroSimHandle
 * @property {() => void} destroy
 */

/**
 * Whether a new canvas size needs the particles re-seeded, which also clears the trails. A change
 * of width does (the layout changed); a height change alone, such as a phone's URL bar showing or
 * hiding, does only when it changes the area by more than a fifth.
 * @param {{ width: number, height: number }} from
 * @param {{ width: number, height: number }} to
 * @returns {boolean}
 */
export function needsReseed(from, to) {
    if (Math.floor(from.width) !== Math.floor(to.width)) return true;
    const area = from.width * from.height;
    return area === 0 || Math.abs(to.width * to.height - area) / area > 0.2;
}

/**
 * The colour for segments moving `level` steps above the flow's own speed (0 normal, 1 fast, 2 very
 * fast): toward white on a dark background, toward a deeper shade on a light one, so what a tap, a
 * drag or a gust throws stands out from the drift.
 * @param {string} rgb - "r, g, b"
 * @param {0 | 1 | 2} level
 * @param {boolean} dark
 * @returns {string} "r, g, b"
 */
export function speedColour(rgb, level, dark) {
    if (level === 0) return rgb;
    const amount = level === 1 ? 0.35 : 0.7;
    const target = dark ? 255 : 0;
    // On paper, black at full strength would turn the accent grey: go only part of the way
    const reach = dark ? amount : amount * 0.5;
    return rgb
        .split(',')
        .map(part => Math.round(Number(part) + (target - Number(part)) * reach))
        .join(', ');
}

/** Gust per pixel scrolled, in field pixels per step (before the device pixel ratio). */
export const GUST_PER_PIXEL = 0.12;

/** The strongest gust, in flow steps: a fling down the page tops out here. */
export const MAX_GUST_STEPS = 5;

/** The frame the tuning constants (speed, trail fade, easing) were picked at: 60 fps. */
export const BASE_FRAME_MS = 1000 / 60;

/** Frames skipped after a start before timing begins: compile, layout and the fade-in settle. */
export const WARMUP_FRAMES = 30;

/** Frames timed per verdict. */
export const SAMPLE_FRAMES = 60;

/** A median frame slower than this (under 40 fps) counts as a device that can't keep up. */
export const SLOW_FRAME_MS = 25;

/**
 * How many 60 fps frames `elapsedMs` is worth, clamped so a 120 Hz screen moves the field at the
 * same speed as a 60 Hz one and a stall doesn't make the particles jump.
 * @param {number} elapsedMs
 * @returns {number}
 */
export function frameScale(elapsedMs) {
    if (!Number.isFinite(elapsedMs) || elapsedMs <= 0) return 1;
    return Math.min(3, Math.max(0.25, elapsedMs / BASE_FRAME_MS));
}

/**
 * Turn a per-60fps-frame rate (a fade or easing amount between 0 and 1) into the amount for a frame
 * `scale` times as long, so trails last the same time at any refresh rate.
 * @param {number} rate
 * @param {number} scale
 * @returns {number}
 */
export function perFrame(rate, scale) {
    return 1 - Math.pow(1 - rate, scale);
}

/**
 * Whether a run of frame intervals is too slow, judged by the median so one hitch doesn't count.
 * @param {number[]} intervals - milliseconds between frames
 * @param {number} [limitMs]
 * @returns {boolean}
 */
export function isSlow(intervals, limitMs = SLOW_FRAME_MS) {
    if (intervals.length === 0) return false;
    const sorted = [...intervals].sort((a, b) => a - b);
    return sorted[Math.floor(sorted.length / 2)] > limitMs;
}

/**
 * Mount the WASM particle field onto a canvas.
 * @param {HTMLCanvasElement} canvas
 * A device that holds under 40 fps gets half the particles; if it is still slow the field stops,
 * clears the canvas and calls `onGiveUp`.
 * @param {{ density?: number, speed?: number, reducedMotion?: boolean, trailFade?: number,
 *   maxParticles?: number, seed?: number, onGiveUp?: () => void }} [opts]
 * @returns {Promise<HeroSimHandle | null>}
 */
export async function mountHeroSim(canvas, opts = {}) {
    if (!canvas) {
        return null;
    }

    let sim;
    try {
        sim = await loadSim();
    } catch {
        return null; // WASM unavailable → caller keeps its existing fallback.
    }

    const ctx = canvas.getContext('2d', { alpha: true });
    if (!ctx) {
        return null;
    }

    // A phone at 3x would fill four times the pixels of 1.5x for strokes a pixel wide: touch
    // screens stop at 1.5
    const coarse = globalThis.matchMedia?.('(pointer: coarse)').matches ?? false;
    const dpr = Math.min(globalThis.devicePixelRatio || 1, coarse ? 1.5 : 2);
    const reduced = Boolean(opts.reducedMotion);
    const speed = opts.speed ?? 1.4;
    // Trail persistence: lower = longer-lived trails. Erased via destination-out
    // each frame so the canvas stays transparent over whatever is behind it. A phone's field is
    // small and seen at arm's length, so it keeps its trails longer and draws thicker lines.
    const trailFadeInput = Number(opts.trailFade ?? (coarse ? 0.06 : 0.09));
    const trailFade = Number.isFinite(trailFadeInput)
        ? Math.min(1, Math.max(0, trailFadeInput))
        : 0.09;
    // Particles scale with area but stay capped so low-power devices stay smooth.
    // Dense enough to read as texture: past 2,000 particles the core samples a flow grid, so the
    // count costs little (assembly/hero-sim.ts)
    const density = opts.density ?? 0.00225;
    const maxParticles = opts.maxParticles ?? 30000;
    const minParticles = coarse ? 3200 : 800;
    // The counts the strokes' strength was picked at; more particles draw fainter, so the field gets
    // finer rather than brighter
    const referenceCount = coarse ? 1600 : 4000;
    const lineWidth = dpr * (coarse ? 1.5 : 1);

    let width = 0;
    let height = 0;
    let count = 0;
    let stride = 0;
    let view = null; // Float32Array over WASM memory.
    // 1 until the watchdog finds the device slow, then 0.5
    let countScale = 1;

    function refreshView() {
        const ptr = sim.particlePtr();
        stride = sim.stride();
        count = sim.particleCount();
        view = new Float32Array(sim.memory.buffer, ptr, count * stride);
    }

    function measure() {
        return {
            cssW: canvas.clientWidth || canvas.parentElement?.clientWidth || 800,
            cssH: canvas.clientHeight || canvas.parentElement?.clientHeight || 400,
        };
    }

    function sizeAndSeed() {
        const { cssW, cssH } = measure();
        width = Math.max(1, Math.floor(cssW * dpr));
        height = Math.max(1, Math.floor(cssH * dpr));
        canvas.width = width;
        canvas.height = height;

        const target = Math.round(width * height * density);
        const n = Math.round(Math.max(minParticles, Math.min(maxParticles, target)) * countScale);
        sim.setSeed?.(opts.seed ?? 0); // an older cached binary has no seed: the default field
        sim.init(n, width, height);
        // On a phone, about 1 particle in 250 restarts each frame (a life of ~4 s at 60 fps), so
        // the small field stays filled instead of draining into a few strands
        sim.setRespawn?.(coarse ? 0.004 : 0);
        refreshView();
        ctx.clearRect(0, 0, width, height);
    }

    sizeAndSeed();

    // Pointer easing toward the cursor target (matches hero-canvas feel).
    const pointer = { x: 0, y: 0, tx: 0, ty: 0, strength: 0 };
    // A tap or click splashes the field outward from where it lands, then fades
    const burst = { x: 0, y: 0, strength: 0 };
    // Scrolling throws a gust: the page moves and the particles lag behind it, as water would
    const wind = { y: 0, lastScroll: globalThis.scrollY ?? 0 };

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
        if (!at) return;
        pointer.tx = at.x;
        pointer.ty = at.y;
        pointer.strength = 1;
    }

    // iOS cancels pointer events once a drag becomes a scroll, but touch events keep coming, so
    // the pull follows the finger while the page scrolls. No easing: it sits under the finger.
    function onTouchMove(event) {
        const touch = event.touches[0];
        const at = touch && toField(touch.clientX, touch.clientY);
        if (!at) return;
        pointer.x = pointer.tx = at.x;
        pointer.y = pointer.ty = at.y;
        pointer.strength = 1;
    }

    // A press on the hero splashes, unless it lands on a link or a button
    function onPointerDown(event) {
        if (event.target?.closest?.('a, button, input, textarea, select, summary, label')) return;
        const at = toField(event.clientX, event.clientY);
        if (!at) return;
        burst.x = at.x;
        burst.y = at.y;
        burst.strength = 1;
    }
    globalThis.addEventListener('pointermove', onPointerMove, { passive: true });
    globalThis.addEventListener('pointerdown', onPointerDown, { passive: true });
    globalThis.addEventListener('touchmove', onTouchMove, { passive: true });

    function onScroll() {
        const scrolled = (globalThis.scrollY ?? 0) - wind.lastScroll;
        wind.lastScroll = globalThis.scrollY ?? 0;
        wind.y += scrolled * GUST_PER_PIXEL * dpr;
    }
    globalThis.addEventListener('scroll', onScroll, { passive: true });

    let raf = 0;
    let running = false;
    let startTime = performance.now();
    let lastFrame = 0;

    // Frame-rate watchdog: after a warm-up, time SAMPLE_FRAMES frames. Slow halves the particles
    // and times again; slow a second time gives up. A pass ends the checks for this page.
    const watchdog = { frames: 0, intervals: [], settled: reduced };

    // Dark backgrounds take additive strokes; on paper they would wash out, so draw normally.
    function isDark() {
        return document.documentElement.dataset.theme === 'dark';
    }

    let rgb = flowRgb(canvas);
    const onThemeChange = () => {
        rgb = flowRgb(canvas);
    };
    document.addEventListener('themeChanged', onThemeChange);

    /**
     * Record one frame interval; true when the field gave up and the frame must not draw.
     * @param {number} interval
     * @returns {boolean}
     */
    function watch(interval) {
        if (watchdog.settled) return false;
        watchdog.frames += 1;
        if (watchdog.frames <= WARMUP_FRAMES) return false;
        watchdog.intervals.push(interval);
        if (watchdog.intervals.length < SAMPLE_FRAMES) return false;

        const slow = isSlow(watchdog.intervals);
        watchdog.intervals = [];
        watchdog.frames = 0;
        if (!slow) {
            watchdog.settled = true;
            return false;
        }
        if (countScale === 1) {
            countScale = 0.5;
            sizeAndSeed();
            return false;
        }
        teardown();
        ctx.clearRect(0, 0, width, height);
        opts.onGiveUp?.();
        return true;
    }

    function frame(now) {
        const elapsed = (now - startTime) / 1000;
        const interval = lastFrame ? now - lastFrame : BASE_FRAME_MS;
        lastFrame = now;
        if (watch(interval)) {
            return;
        }
        const scale = frameScale(interval);

        // Ease pointer; decay strength when idle.
        const ease = perFrame(0.05, scale);
        pointer.x += (pointer.tx - pointer.x) * ease;
        pointer.y += (pointer.ty - pointer.y) * ease;
        pointer.strength *= Math.pow(0.96, scale);
        sim.setPointer(pointer.x, pointer.y, pointer.strength);
        burst.strength = burst.strength > 0.01 ? burst.strength * Math.pow(0.93, scale) : 0;
        sim.setBurst?.(burst.x, burst.y, burst.strength); // an older cached binary has no splash
        const gustLimit = speed * dpr * MAX_GUST_STEPS;
        wind.y = Math.max(-gustLimit, Math.min(gustLimit, wind.y)) * Math.pow(0.9, scale);
        if (Math.abs(wind.y) < 0.01) wind.y = 0;
        sim.setWind?.(0, wind.y * scale);

        sim.step(elapsed, speed * dpr * scale);
        if (sim.memory.buffer !== view?.buffer) {
            refreshView(); // memory grew → re-bind the view.
        }

        // Fade previous frame for trails. `destination-out` lowers the alpha of
        // existing pixels (erasing old trails toward transparent) instead of
        // painting an opaque veil, so the canvas composites cleanly over whatever
        // sits behind it (e.g. the hero's animated gradient) in any theme.
        ctx.globalCompositeOperation = 'destination-out';
        ctx.fillStyle = `rgba(0, 0, 0, ${perFrame(trailFade, scale)})`;
        ctx.fillRect(0, 0, width, height);

        const dark = isDark();
        ctx.globalCompositeOperation = dark ? 'lighter' : 'source-over';
        ctx.lineWidth = lineWidth;
        // The field brightens while it is touched, so a tap or a drag is seen to do something
        const base = dark ? 0.7 : 0.55;
        const gust = Math.abs(wind.y) / (speed * dpr * MAX_GUST_STEPS);
        const energy = Math.max(burst.strength, pointer.strength * 0.5, gust * 0.6);
        const fineness = Math.min(1, Math.sqrt(referenceCount / Math.max(1, count)));
        const alpha = (base + (1 - base) * energy) * fineness;

        // Bucket each segment by how far it moved against a flow step: the drift moves exactly one
        // step a frame, so only what is thrown lands in the faster paths
        const step = speed * dpr * scale;
        const fast2 = (step * 1.5) ** 2;
        const veryFast2 = (step * 3) ** 2;
        const paths = [new Path2D(), new Path2D(), new Path2D()];
        for (let i = 0; i < count; i++) {
            const b = i * stride;
            const x = view[b];
            const y = view[b + 1];
            const px = view[b + 2];
            const py = view[b + 3];
            const moved2 = (x - px) ** 2 + (y - py) ** 2;
            let level = 0;
            if (moved2 > veryFast2) level = 2;
            else if (moved2 > fast2) level = 1;
            paths[level].moveTo(px, py);
            paths[level].lineTo(x, y);
        }
        for (let level = 0; level < 3; level++) {
            ctx.strokeStyle = `rgba(${speedColour(rgb, level, dark)}, ${Math.min(1, alpha + level * 0.15)})`;
            ctx.stroke(paths[level]);
        }

        if (running && !reduced) {
            raf = requestAnimationFrame(frame);
        }
    }

    function start() {
        if (running) {
            return;
        }
        running = true;
        startTime = performance.now();
        // A start after a pause times fresh: the gap is not a slow frame
        lastFrame = 0;
        wind.y = 0;
        wind.lastScroll = globalThis.scrollY ?? 0;
        watchdog.frames = 0;
        watchdog.intervals = [];
        raf = requestAnimationFrame(frame);
        if (reduced) {
            running = false; // single static frame only
        }
    }

    function stop() {
        running = false;
        cancelAnimationFrame(raf);
    }

    // Pause when scrolled away / tab hidden.
    const unobserve = whileVisible(canvas, start, stop);

    let resizeTimer = 0;
    function onResize() {
        clearTimeout(resizeTimer);
        resizeTimer = setTimeout(() => {
            const { cssW, cssH } = measure();
            // A phone's URL bar showing or hiding changes only the height: keep the field.
            if (needsReseed({ width, height }, { width: cssW * dpr, height: cssH * dpr })) {
                sizeAndSeed();
            }
        }, 150);
    }
    globalThis.addEventListener('resize', onResize, { passive: true });

    function teardown() {
        stop();
        unobserve();
        globalThis.removeEventListener('pointermove', onPointerMove);
        globalThis.removeEventListener('pointerdown', onPointerDown);
        globalThis.removeEventListener('touchmove', onTouchMove);
        globalThis.removeEventListener('scroll', onScroll);
        globalThis.removeEventListener('resize', onResize);
        document.removeEventListener('themeChanged', onThemeChange);
        clearTimeout(resizeTimer);
    }

    start();

    return {
        seed: opts.seed ?? 0,
        /** Pull the field toward a point (-1..1 on each axis) as a pointer would: the shared hero uses it. */
        nudge(x, y, strength = 1) {
            pointer.tx = Math.max(-1, Math.min(1, x));
            pointer.ty = Math.max(-1, Math.min(1, y));
            pointer.strength = Math.max(pointer.strength, strength);
        },
        /** What the field is drawing, for the console and the e2e. */
        stats() {
            return {
                kind: 'wasm',
                particles: count,
                // Flow-grid nodes, 0 while each particle samples the noise itself (under 2,000)
                grid: sim.gridNodes?.() ?? 0,
                countScale,
                settled: watchdog.settled,
            };
        },
        destroy: teardown,
    };
}
