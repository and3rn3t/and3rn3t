/**
 * /card/, for people who scan the printed business card. Everything that matters (saving the
 * contact, calling, the answers) is plain HTML and works without this file. This adds:
 *
 * - The greeting for the time of day, and whether now is a good time to call.
 * - The card on screen: it tilts, its gloss dots catch the light, and it turns over to show a code
 *   a friend can scan. Tapping its signal dots three times finds the hidden surprise.
 * - "Next opening: Tuesday at 6 pm", from the Worker's /api/openings.
 * - A count of scans and taps. An event's name is all that is sent (worker/card.js).
 */

import { motion } from './capabilities.js';
import { WORKER_BASE } from './config.js';
import { whenActivated } from './utils/activation.js';
import { CARD_PATH, PRINTED_PATHS, greeting, hoursLine } from './utils/card.js';
import { BUSINESS_TIMEZONE, openingLine, soonestOpening } from './utils/openings.js';

const $ = selector => document.querySelector(selector);
const data = JSON.parse($('#card-data').textContent);

// ── Counting ─────────────────────────────────────────────────────────────────────────────────

/** Storage can be blocked (private mode): then nothing is remembered, and nothing breaks. */
function remember(storage, key) {
    try {
        const before = globalThis[storage].getItem(key) !== null;
        globalThis[storage].setItem(key, '1');
        return before;
    } catch {
        return false;
    }
}

const counted = new Set();

/**
 * Count something once a page load. sendBeacon, not fetch: the browser still delivers it when the
 * tap leaves the page (a call, a text, the booking page).
 */
function count(event, detail = '') {
    const key = `${event}:${detail}`;
    if (counted.has(key)) return;
    counted.add(key);
    const query = new URLSearchParams(detail ? { event, detail } : { event });
    navigator.sendBeacon?.(`${WORKER_BASE}/card-event?${query}`);
}

function countVisit() {
    const printed = PRINTED_PATHS.has(location.pathname);
    // From here on the address is the ordinary one, so a bookmark or a shared link is not a scan
    if (printed) history.replaceState(null, '', CARD_PATH);
    const returning = remember('localStorage', 'card:seen');
    // A reload in the same tab is the same visit
    if (!remember('sessionStorage', 'card:counted')) {
        count(printed ? 'scan' : 'open', returning ? 'again' : 'first');
    }
    return returning;
}

// ── The words that depend on the moment ──────────────────────────────────────────────────────

function greet(returning) {
    const now = new Date();
    $('[data-greeting]').textContent = greeting(now, { returning });
    // Nobody says "nice to meet you" twice
    if (returning) $('[data-title]').textContent = data.titleAgain;
    $('[data-hours]').textContent = hoursLine(data.hours, now, BUSINESS_TIMEZONE);
}

async function showNextOpening() {
    try {
        const response = await fetch(`${WORKER_BASE}/openings`, {
            signal: AbortSignal.timeout(5000),
        });
        if (!response.ok) return;
        const { services, timezone = BUSINESS_TIMEZONE } = await response.json();
        const now = Date.now();
        const text = openingLine(soonestOpening(services, now), now, timezone);
        if (!text) return;
        const line = $('[data-next-any]');
        line.textContent = text;
        line.hidden = false;
    } catch {
        // No opening shown: the Book button still works
    }
}

// ── The card ─────────────────────────────────────────────────────────────────────────────────

const card = $('[data-card]');

/** Turn the card over. The side facing away is inert: no focus, no reading aloud. */
function setUpFlip() {
    const button = $('[data-flip]');
    const flip = () => {
        const flipped = card.toggleAttribute('data-flipped');
        card.querySelector('.bizcard__face--front').inert = flipped;
        card.querySelector('.bizcard__face--back').inert = !flipped;
        button.setAttribute('aria-pressed', String(flipped));
        count('flip');
    };
    button.hidden = false;
    button.addEventListener('click', flip);
    card.addEventListener('click', event => {
        if (!event.target.closest('button, a')) flip();
    });
}

/**
 * Lean the card, from -1 to 1 each way. CSS turns the two numbers into the tilt and the place the
 * gloss catches the light, so one write a frame is all the script does.
 */
function setUpTilt() {
    let frame = 0;
    let next = { x: 0, y: 0 };
    const clamp = value => Math.max(-1, Math.min(1, value));
    const lean = (x, y) => {
        next = { x: clamp(x), y: clamp(y) };
        frame ||= requestAnimationFrame(() => {
            frame = 0;
            card.style.setProperty('--lean-x', motion.reduced ? 0 : next.x.toFixed(3));
            card.style.setProperty('--lean-y', motion.reduced ? 0 : next.y.toFixed(3));
        });
    };

    // A mouse or a finger on the card
    card.addEventListener('pointermove', event => {
        const box = card.getBoundingClientRect();
        lean(
            ((event.clientX - box.left) / box.width) * 2 - 1,
            ((event.clientY - box.top) / box.height) * 2 - 1
        );
    });
    card.addEventListener('pointerleave', () => lean(0, 0));

    // Scrolling moves the light too: it is the one kind of motion every phone gives without asking
    addEventListener(
        'scroll',
        () => {
            const box = card.getBoundingClientRect();
            if (box.bottom > 0) lean(scrollY / 400, scrollY / 600);
        },
        { passive: true }
    );

    // Tilting the phone, where the browser gives it freely. iPhones ask permission first, and a
    // permission question is the wrong way to say hello, so they keep the finger and the scroll.
    const Orientation = globalThis.DeviceOrientationEvent;
    if (Orientation && !Orientation.requestPermission) {
        let level = null;
        addEventListener('deviceorientation', ({ beta, gamma }) => {
            if (beta === null || gamma === null) return;
            // However the phone was held at first is "flat"
            level ??= { beta, gamma };
            lean((gamma - level.gamma) / 25, (beta - level.beta) / 25);
        });
    }
}

/** Rings spreading over the whole screen, once. */
function burst() {
    if (motion.reduced) return;
    const box = card.getBoundingClientRect();
    const rings = document.createElement('div');
    rings.className = 'card-burst';
    rings.style.left = `${box.right}px`;
    rings.style.top = `${box.bottom}px`;
    rings.append(...Array.from({ length: 4 }, () => document.createElement('span')));
    document.body.append(rings);
    rings.lastElementChild.addEventListener('animationend', () => rings.remove());
}

/** The hidden surprise: each tap on the dots brings in more signal, and the third connects. */
function setUpSignal() {
    const button = $('[data-signal-button]');
    const line = $('[data-signal-line]');
    const secret = $('[data-secret]');
    let signal = 0;
    button.hidden = false;
    line.textContent = data.signalHint;
    button.addEventListener('click', () => {
        signal = Math.min(signal + 1, 3);
        card.dataset.signal = signal;
        // Not every phone buzzes; one that does buzzes a little more each time
        if (!motion.reduced) navigator.vibrate?.(signal === 3 ? [30, 50, 30, 50, 90] : 20 * signal);
        if (signal < 3) {
            line.textContent = data.signal[signal - 1];
            return;
        }
        line.textContent = '';
        burst();
        if (secret.hidden) {
            secret.hidden = false;
            count('surprise');
        }
    });
}

// ── The buttons ──────────────────────────────────────────────────────────────────────────────

function setUpButtons() {
    document.addEventListener('click', event => {
        const name = event.target.closest('[data-count]')?.dataset.count;
        if (!name) return;
        count(name);
        // The phone takes over from here, and what it shows next can be unfamiliar
        if (name === 'save') $('[data-save-hint]').textContent = data.saveHint;
    });
    for (const topic of document.querySelectorAll('[data-topic]')) {
        topic.addEventListener('toggle', () => {
            if (topic.open) count('topic', topic.dataset.topic);
        });
    }
    const share = $('[data-share]');
    if (navigator.share) {
        share.hidden = false;
        share.addEventListener('click', () => {
            count('share');
            // Closing the share sheet rejects: nothing went wrong
            navigator.share(data.share).catch(() => {});
        });
    }
}

setUpFlip();
setUpTilt();
setUpSignal();
setUpButtons();
// The browser can load a page before it is opened; only an opened one is a visit
await whenActivated();
greet(countVisit());
showNextOpening();
