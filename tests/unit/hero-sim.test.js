import { describe, expect, it } from 'vitest';
import {
    BASE_FRAME_MS,
    SAMPLE_FRAMES,
    WARMUP_FRAMES,
    createWatchdog,
    SLOW_FRAME_MS,
    frameScale,
    isSlow,
    needsReseed,
    perFrame,
    speedColour,
} from '../../modules/wasm/hero-sim.js';

describe('needsReseed', () => {
    const was = { width: 800, height: 600 };

    it('keeps the field when only a phone URL bar changes the height a little', () => {
        expect(needsReseed(was, { width: 800, height: 560 })).toBe(false);
        expect(needsReseed(was, { width: 800.4, height: 640 })).toBe(false);
    });

    it('re-seeds when the width changes (rotation, a resized window)', () => {
        expect(needsReseed(was, { width: 600, height: 600 })).toBe(true);
    });

    it('re-seeds when the height alone changes the area by more than a fifth', () => {
        expect(needsReseed(was, { width: 800, height: 400 })).toBe(true);
    });

    it('re-seeds when there was no area to compare', () => {
        expect(needsReseed({ width: 0, height: 0 }, was)).toBe(true);
    });
});

describe('frameScale', () => {
    it('is 1 at 60 fps and 0.5 at 120 fps, so the field moves at the same speed', () => {
        expect(frameScale(BASE_FRAME_MS)).toBeCloseTo(1);
        expect(frameScale(BASE_FRAME_MS / 2)).toBeCloseTo(0.5);
    });

    it('caps a stall so particles do not jump, and treats a bad interval as one frame', () => {
        expect(frameScale(1000)).toBe(3);
        expect(frameScale(0)).toBe(1);
        expect(frameScale(Number.NaN)).toBe(1);
    });
});

describe('perFrame', () => {
    it('two half frames fade as much as one whole frame', () => {
        const half = perFrame(0.09, 0.5);
        expect(1 - (1 - half) * (1 - half)).toBeCloseTo(0.09);
        expect(perFrame(0.09, 1)).toBeCloseTo(0.09);
    });
});

describe('isSlow', () => {
    it('judges by the median, so one hitch does not count', () => {
        const smooth = Array.from({ length: 60 }, () => BASE_FRAME_MS);
        smooth[10] = 200;
        expect(isSlow(smooth)).toBe(false);
    });

    it('is slow at 30 fps (an iPhone in Low Power Mode) and not with no samples', () => {
        expect(isSlow(Array.from({ length: 60 }, () => 1000 / 30))).toBe(true);
        expect(isSlow([])).toBe(false);
        expect(isSlow([SLOW_FRAME_MS])).toBe(false);
    });
});

describe('speedColour', () => {
    it('leaves the drift in the accent colour', () => {
        expect(speedColour('21, 128, 61', 0, true)).toBe('21, 128, 61');
    });

    it('lightens fast segments on a dark background, more for very fast', () => {
        expect(speedColour('74, 222, 128', 1, true)).toBe('137, 234, 172');
        expect(speedColour('74, 222, 128', 2, true)).toBe('201, 245, 217');
    });

    it('deepens them on a light background, without going grey', () => {
        expect(speedColour('21, 128, 61', 1, false)).toBe('17, 106, 50');
        expect(speedColour('21, 128, 61', 2, false)).toBe('14, 83, 40');
    });
});

describe('createWatchdog', () => {
    /** Feed `frames` intervals of `ms` and return the verdicts that were not null. */
    const feed = (watchdog, frames, ms) =>
        Array.from({ length: frames }, () => watchdog.record(ms)).filter(Boolean);
    const sample = WARMUP_FRAMES + SAMPLE_FRAMES;

    it('passes a fast device once, then stops judging', () => {
        const watchdog = createWatchdog();
        expect(feed(watchdog, sample, BASE_FRAME_MS)).toEqual(['pass']);
        expect(watchdog.settled).toBe(true);
        expect(feed(watchdog, sample, 100)).toEqual([]);
    });

    it('halves a slow device, then gives up if it is still slow', () => {
        const watchdog = createWatchdog();
        expect(feed(watchdog, sample, 50)).toEqual(['halve']);
        expect(feed(watchdog, sample, 50)).toEqual(['give-up']);
        expect(watchdog.settled).toBe(true);
    });

    it('keeps a halved field that is then fast enough', () => {
        const watchdog = createWatchdog();
        feed(watchdog, sample, 50);
        expect(feed(watchdog, sample, BASE_FRAME_MS)).toEqual(['pass']);
    });

    it('never judges a still field, and a restart throws away a part-filled sample', () => {
        expect(feed(createWatchdog(true), sample * 2, 100)).toEqual([]);
        const watchdog = createWatchdog();
        feed(watchdog, sample - 1, 50);
        watchdog.restart();
        expect(feed(watchdog, sample - 1, BASE_FRAME_MS)).toEqual([]);
        expect(feed(watchdog, 1, BASE_FRAME_MS)).toEqual(['pass']);
    });
});
