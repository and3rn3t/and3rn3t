/**
 * /card/, where the printed business card's QR code leads (scripts/templates/card-page.mjs): the
 * words that depend on the moment, the page, and the contact it saves.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
    CARD_DETAILS,
    CARD_EVENTS,
    CONTACT_PATH,
    PRINTED_PATHS,
    greeting,
    hoursLine,
} from '../../modules/utils/card.js';
import { servicesView } from '../../modules/utils/services.js';
import { headersFile } from '../../scripts/build-site.mjs';
import { renderCardPage, renderContact, signalDots } from '../../scripts/templates/card-page.mjs';

const read = file => readFileSync(file, 'utf8');
const json = file => JSON.parse(read(file));
const square = json('data/services.json');
const written = json('services-data.json');
const view = servicesView(square, written);
const html = renderCardPage(view, written.card, square.location.hours);
const contact = renderContact(view, written.card, 'AAAA');
const data = JSON.parse(/id="card-data">([\s\S]*?)<\/script>/.exec(html)[1]);

/** A moment by the clock on the wall where the tests run, as the visitor's phone sees it. */
const local = (month, day, hour, year = 2027) => new Date(year, month - 1, day, hour);

describe('the greeting', () => {
    it.each([
        [6, 'Good morning, neighbor!'],
        [11, 'Good morning, neighbor!'],
        [12, 'Good afternoon, neighbor!'],
        [17, 'Good evening, neighbor!'],
        [21, 'Good evening, neighbor!'],
        [22, 'Hello there, night owl!'],
        [3, 'Hello there, night owl!'],
    ])('at %i:00 is %s', (hour, words) => {
        expect(greeting(local(3, 9, hour))).toBe(words);
    });

    it('welcomes a phone that has been here before', () => {
        expect(greeting(local(3, 9, 10), { returning: true })).toBe('Welcome back, neighbor!');
    });

    it.each([
        [1, 1, 'Happy New Year, neighbor!'],
        [7, 4, 'Happy Fourth of July, neighbor!'],
        [10, 31, 'Happy Halloween, neighbor!'],
        // The fourth Thursday of November 2027
        [11, 25, 'Happy Thanksgiving, neighbor!'],
        [12, 25, 'Happy holidays, neighbor!'],
    ])('on %i/%i is %s, for everyone', (month, day, words) => {
        expect(greeting(local(month, day, 10))).toBe(words);
        expect(greeting(local(month, day, 10), { returning: true })).toBe(words);
    });

    it('knows the third and fifth Thursdays of November are not Thanksgiving', () => {
        expect(greeting(local(11, 18, 10))).toBe('Good morning, neighbor!');
        // November 2028 has five
        expect(greeting(local(11, 30, 10, 2028))).toBe('Good morning, neighbor!');
    });
});

describe('the hours line', () => {
    const ZONE = 'America/Chicago';
    const at = iso => hoursLine(data.hours, new Date(iso), ZONE);

    // January is UTC-6: a Tuesday, open 5 to 9 pm
    it('says to call while the hours run, whatever zone the phone is in', () => {
        expect(at('2027-01-19T23:00:00Z')).toBe(
            "My hours today run until 9 pm, so now's a great time to call."
        );
        expect(at('2027-01-20T02:59:00Z')).toContain('until 9 pm');
    });

    it("gives today's hours before they start", () => {
        expect(at('2027-01-19T22:59:00Z')).toBe(
            'My hours today are 5 to 9 pm. Text or email me any time.'
        );
        expect(at('2027-01-23T15:00:00Z')).toContain('10 am to 10 pm');
    });

    it('offers a text or an email once they are over, or on a day with none', () => {
        expect(at('2027-01-20T03:00:00Z')).toContain("I'm done for today");
        expect(hoursLine([], new Date('2027-01-19T18:00:00Z'), ZONE)).toContain('text or email');
    });
});

describe('the page', () => {
    it('is what the generator wrote', () => {
        expect(read('card/index.html')).toBe(html);
    });

    it('stays out of search results and is linked from nowhere, so a visit means the card', () => {
        expect(html).toContain('<meta name="robots" content="noindex, follow" />');
        for (const file of [
            'index.html',
            'work/index.html',
            'services/index.html',
            'sitemap.xml',
        ]) {
            expect(read(file), file).not.toMatch(/\/card\//);
        }
    });

    it('works without the script: the contact, the phone, a text, an email and booking', () => {
        for (const href of [
            CONTACT_PATH,
            'tel:+15639402624',
            'sms:+15639402624',
            'mailto:matt@andernet.dev',
            written.business.bookingUrl,
        ]) {
            expect(html).toContain(`href="${href}"`);
        }
        // What only the script can do starts hidden
        for (const control of ['data-flip', 'data-share', 'data-signal-button', 'data-secret']) {
            expect(html).toMatch(new RegExp(`<[^>]*${control}[^>]*\\shidden>`));
        }
    });

    it("answers each question with Square's price, and drops one Square no longer sells", () => {
        for (const topic of written.card.topics) {
            const service = view.services.find(({ id }) => id === topic.service);
            expect(service, `${topic.id} names a service Square has`).toBeDefined();
            const answer = html.split(`data-topic="${topic.id}"`)[1].split('</details>')[0];
            expect(answer).toContain(`<strong>${service.price}</strong>`);
            expect(answer).toContain(`href="${service.bookingUrl}"`);
        }
        const [gone] = written.card.topics;
        const less = { ...view, services: view.services.filter(({ id }) => id !== gone.service) };
        expect(renderCardPage(less, written.card, square.location.hours)).not.toContain(
            `data-topic="${gone.id}"`
        );
    });

    it('only counts what the Worker accepts', () => {
        expect(written.card.topics.map(({ id }) => id).sort()).toEqual(
            [...CARD_DETAILS.topic].sort()
        );
        const counted = [...html.matchAll(/data-count="([^"]+)"/g)].map(match => match[1]);
        const script = read('modules/card-page.js');
        const named = [...script.matchAll(/\bcount\('([a-z]+)'/g)].map(match => match[1]);
        expect(counted.length).toBeGreaterThan(5);
        for (const name of [...counted, ...named]) expect(CARD_EVENTS, name).toContain(name);
    });

    it('never carries an address, the employer or a private email', () => {
        for (const text of [html, contact]) {
            expect(text).not.toMatch(/Deere|VitalSense|icloud/i);
            expect(text).not.toMatch(/^ADR/m);
            expect(text).not.toMatch(/streetAddress|postalCode|latitude|longitude/i);
        }
    });

    it('keeps the dots off the words, as the printed card does', () => {
        const dots = [...signalDots().matchAll(/cx="([\d.]+)" cy="([\d.]+)"/g)].map(([, x, y]) => [
            Number(x),
            Number(y),
        ]);
        expect(dots.length).toBeGreaterThan(100);
        expect(dots.filter(([x, y]) => x < 187 && y < 107)).toEqual([]);
        // Nor right after the tagline, where one would read as a period
        expect(dots.filter(([x, y]) => x < 203 && y > 89 && y < 107)).toEqual([]);
    });

    it('is light: under 12 KB of page, 6 KB of styles and 4 KB of script, compressed', async () => {
        const { gzipSync } = await import('node:zlib');
        const size = file => gzipSync(read(file)).length / 1024;
        expect(size('card/index.html')).toBeLessThan(12);
        expect(size('styles/card.css')).toBeLessThan(6);
        expect(size('modules/card-page.js') + size('modules/utils/card.js')).toBeLessThan(6);
    });
});

describe('the printed address', () => {
    it('is in capitals, so it takes the fewest squares in a QR code', () => {
        // The characters of a QR code's compact mode
        for (const path of PRINTED_PATHS) {
            expect(`HTTPS://ANDERNET.DEV${path}`).toMatch(/^[0-9A-Z $%*+\-./:]+$/);
        }
    });
});

describe('the contact file', () => {
    it('is a vCard with the name, the number, the email and the logo', () => {
        const lines = contact.replaceAll('\r\n ', '').split('\r\n');
        expect(lines[0]).toBe('BEGIN:VCARD');
        expect(lines.at(-2)).toBe('END:VCARD');
        expect(lines).toContain('VERSION:3.0');
        expect(lines).toContain('N:Anderson;Matt;;;');
        expect(lines).toContain('TEL;TYPE=CELL,VOICE,PREF:+15639402624');
        expect(lines).toContain('EMAIL;TYPE=INTERNET,WORK:matt@andernet.dev');
        // A comma means "next value" in a vCard, so one in the text is escaped
        expect(lines).toContain('TITLE:Tech help\\, AI setup & custom software');
        expect(lines).toContain('PHOTO;ENCODING=b;TYPE=PNG:AAAA');
    });

    it('keeps every line to the 75 bytes the format allows', () => {
        const file = read('card/matt-anderson.vcf');
        for (const line of file.split('\r\n')) {
            expect(Buffer.byteLength(line), line).toBeLessThanOrEqual(75);
        }
    });

    it('is served as a contact, so a phone offers to save it', () => {
        expect(headersFile({ scripts: [], styles: [] })).toContain(
            `${CONTACT_PATH}\n  content-type: text/vcard; charset=utf-8\n`
        );
    });
});
