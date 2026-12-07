import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

/** A fresh instance of the compiled core, instantiated the way modules/wasm/hero-sim.js does. */
async function loadCore() {
    const bytes = readFileSync(join(import.meta.dirname, '../../modules/wasm/hero-core.wasm'));
    const { instance } = await WebAssembly.instantiate(bytes, {
        env: {
            abort() {
                throw new Error('wasm abort');
            },
        },
    });
    return instance.exports;
}

const particles = (core, n) =>
    Array.from(new Float32Array(core.memory.buffer, core.particlePtr(), n * 4));

/** Run `steps` frames of a field and return its particles. */
async function run(n, width, height, steps) {
    const core = await loadCore();
    core.setSeed(0);
    core.init(n, width, height);
    for (let frame = 0; frame < steps; frame++) core.step(frame / 60, 2);
    return { core, values: particles(core, n) };
}

describe('the flow grid', () => {
    it('is off at the default density, so the default field is sampled exactly', async () => {
        const { core } = await run(1000, 585, 1266, 1);
        expect(core.gridNodes()).toBe(0);
    });

    it('is on for a dense field, sized about 64 cells across the short side', async () => {
        const { core } = await run(20000, 585, 1266, 1);
        const across = Math.ceil(585 / (585 / 64)) + 1;
        const down = Math.ceil(1266 / (585 / 64)) + 1;
        expect(core.gridNodes()).toBe(across * down);
    });

    it('keeps every particle on the canvas and finite, frame after frame', async () => {
        const width = 585;
        const height = 1266;
        const { values } = await run(20000, width, height, 200);
        for (let i = 0; i < values.length; i += 4) {
            expect(values[i]).toBeGreaterThanOrEqual(0);
            expect(values[i]).toBeLessThan(width);
            expect(values[i + 1]).toBeGreaterThanOrEqual(0);
            expect(values[i + 1]).toBeLessThan(height);
        }
    });

    it('moves particles at full speed: blending the grid does not slow them', async () => {
        const { values } = await run(20000, 585, 1266, 30);
        const steps = [];
        for (let i = 0; i < values.length; i += 4) {
            const length = Math.hypot(values[i] - values[i + 2], values[i + 1] - values[i + 3]);
            // A particle that wrapped this frame has its trail re-anchored: no segment to measure
            if (length > 0.01 && length < 10) steps.push(length);
        }
        expect(steps.length).toBeGreaterThan(18000);
        expect(Math.min(...steps)).toBeCloseTo(2, 3);
        expect(Math.max(...steps)).toBeCloseTo(2, 3);
    });

    it('follows the exact field closely: a dense run matches a sparse one where they overlap', async () => {
        // The first 1,999 particles start in the same places either way (same seed, same order)
        const exact = (await run(1999, 800, 600, 1)).values;
        const grid = (await run(20000, 800, 600, 1)).values;
        let worst = 0;
        for (let i = 0; i < exact.length; i += 4) {
            const a = Math.atan2(exact[i + 1] - exact[i + 3], exact[i] - exact[i + 2]);
            const b = Math.atan2(grid[i + 1] - grid[i + 3], grid[i] - grid[i + 2]);
            const moved = Math.hypot(exact[i] - exact[i + 2], exact[i + 1] - exact[i + 3]);
            const movedOnGrid = Math.hypot(grid[i] - grid[i + 2], grid[i + 1] - grid[i + 3]);
            if (moved < 0.01 || movedOnGrid < 0.01) continue; // wrapped: re-anchored, no direction
            let diff = Math.abs(a - b);
            if (diff > Math.PI) diff = 2 * Math.PI - diff;
            worst = Math.max(worst, diff);
        }
        expect((worst * 180) / Math.PI).toBeLessThan(20);
    });
});
