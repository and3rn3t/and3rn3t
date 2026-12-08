/**
 * The /lab/ switches (#404): whether this browser can run each experiment, the saved switch
 * state, and putting a switch back when the browser refuses to store it. The markup is the real
 * template, so a renamed data attribute fails here.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LAB_STORAGE_KEY } from '../../modules/capabilities.js';
import { renderLabPage } from '../../scripts/templates/lab-page.mjs';

const EXPERIMENTS = [
    {
        flag: 'gpu-thing',
        title: 'GPU',
        status: 'trying',
        summary: 's',
        needs: 'WebGPU',
        measure: 'm',
    },
    {
        flag: 'wasm-thing',
        title: 'Wasm',
        status: 'trying',
        summary: 's',
        needs: 'WebAssembly',
        measure: 'm',
    },
    {
        flag: 'old-thing',
        title: 'Old',
        status: 'dropped',
        summary: 's',
        needs: 'WebAssembly',
        measure: 'm',
    },
];

/** Draw the page and run the module, which wires itself up on import. */
async function load() {
    document.body.innerHTML = renderLabPage(EXPERIMENTS).match(/<body>([\s\S]*)<\/body>/)[1];
    vi.resetModules();
    return import('../../modules/lab-page.js');
}

const item = flag => document.querySelector(`[data-lab-item="${flag}"]`);
const toggle = flag => item(flag).querySelector('[data-lab-toggle]');

describe('the lab page', () => {
    beforeEach(() => {
        localStorage.clear();
    });

    afterEach(() => {
        vi.restoreAllMocks();
        localStorage.clear();
    });

    it('says whether this browser has what each experiment needs', async () => {
        // jsdom has WebAssembly but no navigator.gpu
        await load();
        expect(item('gpu-thing').querySelector('[data-lab-support]').textContent).toBe(
            '(this browser does not)'
        );
        expect(item('wasm-thing').querySelector('[data-lab-support]').textContent).toBe(
            '(this browser has it)'
        );
    });

    it('canRun assumes a need it does not know works', async () => {
        const { canRun } = await load();
        expect(canRun('something new')).toBe(true);
        expect(canRun('WebGPU')).toBe(false);
    });

    it('shows a switch only for live experiments, set from what was saved', async () => {
        localStorage.setItem(LAB_STORAGE_KEY, 'wasm-thing');
        await load();
        expect(item('wasm-thing').querySelector('[data-lab-switch]').hidden).toBe(false);
        expect(toggle('wasm-thing').checked).toBe(true);
        expect(toggle('gpu-thing').checked).toBe(false);
        expect(item('old-thing').querySelector('[data-lab-switch]')).toBeNull();
    });

    it('saves a switch and takes it away again', async () => {
        await load();
        toggle('gpu-thing').click();
        expect(localStorage.getItem(LAB_STORAGE_KEY)).toBe('gpu-thing');
        toggle('gpu-thing').click();
        expect(localStorage.getItem(LAB_STORAGE_KEY)).toBe('');
    });

    it('puts the switch back when the browser refuses to store it', async () => {
        await load();
        vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
            throw new Error('QuotaExceededError');
        });
        toggle('wasm-thing').click();
        expect(toggle('wasm-thing').checked).toBe(false);
    });
});
