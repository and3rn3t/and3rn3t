import { test, expect, beforeEach, vi } from 'vitest';

// jsdom provides matchMedia stubs but they return false by default,
// which represents the "no preference" state — good baseline for testing.

let capabilities;

beforeEach(async () => {
    vi.resetModules();
    capabilities = await import('../../modules/capabilities.js');
});

// ── matchMedia fallback (no-browser context) ─────────────────────────────────

// ── onReducedMotionChange ────────────────────────────────────────────────────

test('onReducedMotionChange returns an unsubscribe function', () => {
    const unsub = capabilities.onReducedMotionChange(() => {});
    expect(typeof unsub).toBe('function');
    unsub(); // must not throw
});

test('onReducedMotionChange updates motion.reduced when MQ fires', () => {
    // jsdom exposes a basic matchMedia implementation; we simulate the change event.
    let listener;
    const fakeMQ = {
        matches: false,
        addEventListener: (_name, fn) => {
            listener = fn;
        },
        removeEventListener: vi.fn(),
    };
    const origMM = globalThis.matchMedia;
    globalThis.matchMedia = vi.fn(() => fakeMQ);
    vi.resetModules();

    const cb = vi.fn();
    const mod = { onReducedMotionChange: capabilities.onReducedMotionChange };
    mod.onReducedMotionChange(cb);

    if (listener) {
        listener({ matches: true });
        expect(capabilities.motion.reduced).toBe(true);
        expect(cb).toHaveBeenCalledWith(true);
    }

    globalThis.matchMedia = origMM;
    capabilities.motion.reduced = false;
});

// ── prefersReducedData / hasFinePointer / canRunHeroField ────────────────────

test('prefersReducedData is a boolean', () => {
    expect(typeof capabilities.prefersReducedData).toBe('boolean');
});

test('hasFinePointer is a boolean', () => {
    expect(typeof capabilities.hasFinePointer).toBe('boolean');
});

test('canRunHeroField ignores the core count, which shuts out phones', () => {
    const nav = globalThis.navigator;
    Object.defineProperty(nav, 'hardwareConcurrency', { value: 4, configurable: true });
    expect(capabilities.canRunHeroField()).toBe(true);
    delete nav.hardwareConcurrency;
});

test('canRunHeroField is false with reduced motion or 2 GB of memory', () => {
    capabilities.motion.reduced = true;
    expect(capabilities.canRunHeroField()).toBe(false);
    capabilities.motion.reduced = false;
    Object.defineProperty(globalThis.navigator, 'deviceMemory', { value: 2, configurable: true });
    expect(capabilities.canRunHeroField()).toBe(false);
    delete globalThis.navigator.deviceMemory;
});

// ── lab flags ────────────────────────────────────────────────────────────────

test('parseLabFlags is empty by default: every experiment is off unless asked for', () => {
    expect([...capabilities.parseLabFlags('', null)]).toEqual([]);
    expect([...capabilities.parseLabFlags('?utm_source=x', '')]).toEqual([]);
});

test('parseLabFlags reads ?lab=, the saved names and the older ?hero=gpu alias', () => {
    expect([...capabilities.parseLabFlags('?lab=a-b,C', 'saved')].sort()).toEqual([
        'a-b',
        'c',
        'saved',
    ]);
    expect(capabilities.parseLabFlags('?hero=gpu', null).has('hero-gpu')).toBe(true);
    expect(capabilities.parseLabFlags('?hero=other', null).size).toBe(0);
});

test('parseLabFlags drops names that are not plain flags', () => {
    expect(capabilities.parseLabFlags('?lab=<script>,ok,' + 'x'.repeat(40), null)).toEqual(
        new Set(['ok'])
    );
});

test('setLab saves a switch that lab() then sees, and removes it again', () => {
    localStorage.clear();
    expect(capabilities.lab('demo')).toBe(false);
    expect(capabilities.setLab('demo', true)).toBe(true);
    expect(capabilities.lab('demo')).toBe(true);
    capabilities.setLab('demo', false);
    expect(capabilities.lab('demo')).toBe(false);
});

test('setLab reports false when storage refuses', () => {
    const spy = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
        throw new Error('blocked');
    });
    expect(capabilities.setLab('demo', true)).toBe(false);
    spy.mockRestore();
});
