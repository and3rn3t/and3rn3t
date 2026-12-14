/**
 * The keyboard help dialog (#404): `?` toggles it, typing and modifier keys never do, another
 * open dialog keeps its keys, and the close button and a backdrop click close it. The markup is
 * the real dialog from work/index.html, so a renamed id fails here.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const INDEX = readFileSync(join(import.meta.dirname, '../../work/index.html'), 'utf8');
const DIALOG = INDEX.match(/<dialog class="help" id="keyboard-help"[\s\S]*?<\/dialog>/)[0];

describe('keyboard help', () => {
    let keyboardHelp;
    let panel;
    const listeners = [];

    beforeAll(() => {
        // jsdom has <dialog> but not always the modal methods; stand in with the open attribute
        const proto = globalThis.HTMLDialogElement.prototype;
        proto.showModal ??= function showModal() {
            this.open = true;
        };
        proto.close ??= function close() {
            this.open = false;
        };
    });

    beforeEach(async () => {
        // init() adds a document keydown listener; keep each one, to take it away after the test
        const real = document.addEventListener.bind(document);
        vi.spyOn(document, 'addEventListener').mockImplementation((type, listener, options) => {
            listeners.push([type, listener, options]);
            real(type, listener, options);
        });
        document.body.innerHTML = `${DIALOG}<input id="field"><dialog id="palette"></dialog>`;
        vi.resetModules();
        ({ keyboardHelp } = await import('../../modules/keyboard-help.js'));
        keyboardHelp.init();
        panel = document.getElementById('keyboard-help');
    });

    afterEach(() => {
        for (const [type, listener, options] of listeners.splice(0)) {
            document.removeEventListener(type, listener, options);
        }
        vi.restoreAllMocks();
    });

    const press = (key, { target = document.body, ...init } = {}) => {
        const event = new KeyboardEvent('keydown', {
            key,
            bubbles: true,
            cancelable: true,
            ...init,
        });
        target.dispatchEvent(event);
        return event;
    };

    it('opens and closes on ?, and takes the key', () => {
        const event = press('?');
        expect(panel.open).toBe(true);
        expect(event.defaultPrevented).toBe(true);
        press('?');
        expect(panel.open).toBe(false);
    });

    it('ignores other keys', () => {
        press('h');
        expect(panel.open).toBe(false);
    });

    it('never takes ? while the visitor is typing', () => {
        const event = press('?', { target: document.getElementById('field') });
        expect(panel.open).toBe(false);
        expect(event.defaultPrevented).toBe(false);
    });

    it('never takes ? with a modifier or during composition', () => {
        for (const init of [
            { ctrlKey: true },
            { metaKey: true },
            { altKey: true },
            { isComposing: true },
        ]) {
            press('?', init);
            expect(panel.open, JSON.stringify(init)).toBe(false);
        }
    });

    it('leaves ? alone while another dialog is open', () => {
        document.getElementById('palette').open = true;
        press('?');
        expect(panel.open).toBe(false);
    });

    it('closes on its button and on a click on the backdrop, not inside', () => {
        press('?');
        panel.firstElementChild.click();
        expect(panel.open).toBe(true);
        panel.click();
        expect(panel.open).toBe(false);
        press('?');
        document.getElementById('keyboard-help-close').click();
        expect(panel.open).toBe(false);
    });

    it('does nothing on a page without the dialog', async () => {
        document.body.innerHTML = '';
        vi.resetModules();
        const { keyboardHelp: fresh } = await import('../../modules/keyboard-help.js');
        fresh.init();
        expect(fresh.panel).toBeNull();
        expect(() => press('?')).not.toThrow();
    });
});
