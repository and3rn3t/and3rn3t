/**
 * The hero flow field's engine: the WASM core, the frame-rate watchdog and the drawing, with no DOM.
 *
 * It runs in two places: in a worker on an OffscreenCanvas (hero-worker.js), which keeps the main
 * thread free, or on the page itself where a browser can't do that (hero-sim.js). Either way the
 * page owns the input, visibility, size and theme, and passes them in.
 */

// Resolve the wasm asset relative to this module. Manual instantiation avoids the top-level await
// in AssemblyScript's generated ESM glue, which the es2020 build rejects.
const WASM_URL = new URL('./hero-core.wasm', import.meta.url);

/**
 * Fetch + instantiate the WASM core. The only import the module needs is `env.abort`; everything
 * else is numeric exports over shared linear memory.
 * @returns {Promise<WebAssembly.Exports>}
 */
export async function loadSim() {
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
            // Some static hosts serve .wasm without the application/wasm MIME type, which breaks
            // streaming. Fall back to ArrayBuffer instantiation.
            const bytes = await response.arrayBuffer();
            return WebAssembly.instantiate(bytes, imports);
        }
    );
    return instance.exports;
}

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
 * The frame-rate watchdog: after WARMUP_FRAMES, it judges SAMPLE_FRAMES intervals at a time. The
 * first slow verdict says halve the particles, the second says give up; a fast one settles it for
 * good. `restart` (after a pause) throws away a part-filled sample, since the gap is not a frame.
 * @param {boolean} [settled] - true to never judge (reduced motion draws a single frame)
 * @returns {{ record: (interval: number) => 'pass' | 'halve' | 'give-up' | null,
 *   restart: () => void, readonly settled: boolean }}
 */
export function createWatchdog(settled = false) {
    let done = settled;
    let halved = false;
    let frames = 0;
    let intervals = [];
    return {
        record(interval) {
            if (done) return null;
            frames += 1;
            if (frames <= WARMUP_FRAMES) return null;
            intervals.push(interval);
            if (intervals.length < SAMPLE_FRAMES) return null;
            const slow = isSlow(intervals);
            intervals = [];
            frames = 0;
            if (!slow) {
                done = true;
                return 'pass';
            }
            if (!halved) {
                halved = true;
                return 'halve';
            }
            done = true;
            return 'give-up';
        },
        restart() {
            frames = 0;
            intervals = [];
        },
        get settled() {
            return done;
        },
    };
}

/**
 * @typedef {Object} FieldOptions
 * @property {number} [density] - particles per device pixel
 * @property {number} [speed]
 * @property {boolean} [reducedMotion]
 * @property {number} [trailFade]
 * @property {number} [maxParticles]
 * @property {number} [seed]
 */

/**
 * The field on one 2D context. The caller schedules frames and passes in everything it learns from
 * the page: sizes in CSS pixels, input in -1..1 field coordinates, scroll distance and the theme.
 * @param {{ sim: WebAssembly.Exports, ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D,
 *   surface: { width: number, height: number }, coarse: boolean, dpr: number, opts?: FieldOptions,
 *   rgb: string, dark: boolean, thread: 'main' | 'worker' }} setup
 */
export function createField({ sim, ctx, surface, coarse, dpr, opts = {}, rgb, dark, thread }) {
    const reduced = Boolean(opts.reducedMotion);
    const speed = opts.speed ?? 1.4;
    // Trail persistence: lower = longer-lived trails. Erased via destination-out each frame so the
    // canvas stays transparent over whatever is behind it. A phone's field is small and seen at
    // arm's length, so it keeps its trails longer and draws thicker lines.
    const trailFadeInput = Number(opts.trailFade ?? (coarse ? 0.06 : 0.09));
    const trailFade = Number.isFinite(trailFadeInput)
        ? Math.min(1, Math.max(0, trailFadeInput))
        : 0.09;
    // Dense enough to read as texture: past 2,000 particles the core samples a flow grid, so the
    // count costs little (assembly/hero-sim.ts)
    const density = opts.density ?? 0.00225;
    const maxParticles = opts.maxParticles ?? 30000;
    const minParticles = coarse ? 3200 : 800;
    // The counts the strokes' strength was picked at; more particles draw fainter, so the field gets
    // finer rather than brighter
    const referenceCount = coarse ? 1600 : 4000;
    const lineWidth = dpr * (coarse ? 1.5 : 1);
    const gustLimit = speed * dpr * MAX_GUST_STEPS;

    let width = 0;
    let height = 0;
    let cssWidth = 0;
    let cssHeight = 0;
    let count = 0;
    let stride = 0;
    let view = null; // Float32Array over WASM memory
    let countScale = 1; // 0.5 once the watchdog finds the device slow
    let colour = rgb;
    let darkTheme = dark;
    let startTime = 0;
    let lastFrame = 0;

    // Pointer easing toward the cursor target; a tap's splash; a scroll's gust
    const pointer = { x: 0, y: 0, tx: 0, ty: 0, strength: 0 };
    const burst = { x: 0, y: 0, strength: 0 };
    const wind = { y: 0 };
    const watchdog = createWatchdog(reduced);

    function refreshView() {
        stride = sim.stride();
        count = sim.particleCount();
        view = new Float32Array(sim.memory.buffer, sim.particlePtr(), count * stride);
    }

    function seed() {
        width = Math.max(1, Math.floor(cssWidth * dpr));
        height = Math.max(1, Math.floor(cssHeight * dpr));
        surface.width = width;
        surface.height = height;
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

    function draw(scale) {
        // Fade the previous frame for trails. `destination-out` lowers the alpha of existing pixels
        // instead of painting an opaque veil, so the canvas composites cleanly in any theme.
        ctx.globalCompositeOperation = 'destination-out';
        ctx.fillStyle = `rgba(0, 0, 0, ${perFrame(trailFade, scale)})`;
        ctx.fillRect(0, 0, width, height);

        // Dark backgrounds take additive strokes; on paper they would wash out, so draw normally
        ctx.globalCompositeOperation = darkTheme ? 'lighter' : 'source-over';
        ctx.lineWidth = lineWidth;
        // The field brightens while it is touched, so a tap or a drag is seen to do something
        const base = darkTheme ? 0.7 : 0.55;
        const gust = Math.abs(wind.y) / gustLimit;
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
            const strength = Math.min(1, alpha + level * 0.15);
            ctx.strokeStyle = `rgba(${speedColour(colour, level, darkTheme)}, ${strength})`;
            ctx.stroke(paths[level]);
        }
    }

    return {
        reduced,

        /** Size the field in CSS pixels; re-seeds (and clears) only when the change calls for it. */
        resize(cssW, cssH) {
            const changed = needsReseed(
                { width: cssWidth * dpr, height: cssHeight * dpr },
                { width: cssW * dpr, height: cssH * dpr }
            );
            cssWidth = cssW;
            cssHeight = cssH;
            if (changed || count === 0) seed();
        },

        /** Start timing afresh after a pause: the gap is not a slow frame, and a gust is over. */
        begin(now) {
            startTime = now;
            lastFrame = 0;
            wind.y = 0;
            watchdog.restart();
        },

        /**
         * Draw one frame. 'give-up' means the device can't hold the frame rate: the canvas is clear
         * and the caller should stop. 'resized' means the watchdog halved the particles.
         * @param {number} now
         * @returns {'ok' | 'resized' | 'give-up'}
         */
        frame(now) {
            const interval = lastFrame ? now - lastFrame : BASE_FRAME_MS;
            lastFrame = now;
            const verdict = watchdog.record(interval);
            if (verdict === 'give-up') {
                ctx.clearRect(0, 0, width, height);
                return 'give-up';
            }
            if (verdict === 'halve') {
                countScale = 0.5;
                seed();
            }
            const scale = frameScale(interval);

            // Ease the pointer; its pull, the splash and the gust all die down when left alone
            const ease = perFrame(0.05, scale);
            pointer.x += (pointer.tx - pointer.x) * ease;
            pointer.y += (pointer.ty - pointer.y) * ease;
            pointer.strength *= Math.pow(0.96, scale);
            sim.setPointer(pointer.x, pointer.y, pointer.strength);
            burst.strength = burst.strength > 0.01 ? burst.strength * Math.pow(0.93, scale) : 0;
            sim.setBurst?.(burst.x, burst.y, burst.strength); // an older binary has no splash
            wind.y = Math.max(-gustLimit, Math.min(gustLimit, wind.y)) * Math.pow(0.9, scale);
            if (Math.abs(wind.y) < 0.01) wind.y = 0;
            sim.setWind?.(0, wind.y * scale);

            sim.step((now - startTime) / 1000, speed * dpr * scale);
            if (sim.memory.buffer !== view?.buffer) {
                refreshView(); // memory grew: re-bind the view
            }
            draw(scale);
            return verdict === 'halve' ? 'resized' : 'ok';
        },

        /** Pull toward a point; `snap` puts the pull there at once (a finger has no hover). */
        aim(x, y, snap = false) {
            pointer.tx = x;
            pointer.ty = y;
            if (snap) {
                pointer.x = x;
                pointer.y = y;
            }
            pointer.strength = 1;
        },

        /** Pull as a pointer would, at a given strength: the shared hero uses it. */
        nudge(x, y, strength = 1) {
            pointer.tx = Math.max(-1, Math.min(1, x));
            pointer.ty = Math.max(-1, Math.min(1, y));
            pointer.strength = Math.max(pointer.strength, strength);
        },

        /** Splash outward from a point. */
        splash(x, y) {
            burst.x = x;
            burst.y = y;
            burst.strength = 1;
        },

        /** The page scrolled by `pixels`: the particles lag behind it. */
        scroll(pixels) {
            wind.y += pixels * GUST_PER_PIXEL * dpr;
        },

        theme(nextRgb, nextDark) {
            colour = nextRgb;
            darkTheme = nextDark;
        },

        /** What the field is drawing, for the console and the e2e. */
        stats() {
            return {
                kind: 'wasm',
                thread,
                particles: count,
                // Flow-grid nodes, 0 while each particle samples the noise itself (under 2,000)
                grid: sim.gridNodes?.() ?? 0,
                countScale,
                settled: watchdog.settled,
                width,
                height,
            };
        },
    };
}
