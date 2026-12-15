/**
 * The business pages (/services/): Square's prices and lengths (data/services.json) joined with
 * the copy written here (services-data.json), and the pages drawn from the two.
 */
import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
    formatDuration,
    formatHours,
    formatPrice,
    formatTimeRange,
    servicesView,
    slugify,
} from '../../modules/utils/services.js';
import {
    renderClassPage,
    renderServicePage,
    renderServicesPage,
} from '../../scripts/templates/services-page.mjs';

const read = file => JSON.parse(readFileSync(file, 'utf8'));
const square = read('data/services.json');
const written = read('services-data.json');
const view = servicesView(square, written);

/** The shape of a US street address ("123 Some Street"), and the fields that would hold one. */
const STREET_ADDRESS =
    /\b\d{2,5} (?:[NSEW]\.? )?[A-Z][a-z]+ (?:[A-Z][a-z]+ )?(?:St|Street|Ave|Avenue|Dr|Drive|Rd|Road|Ln|Lane|Ct|Court|Blvd|Boulevard|Way|Pl|Place|Cir|Circle)\b/;
const ADDRESS_FIELDS = /streetAddress|postalCode|address_line|latitude|longitude/i;

/** Every JSON-LD block of a page, parsed. */
const structuredData = html =>
    [...html.matchAll(/<script type="application\/ld\+json">\n([\s\S]*?)\n\s*<\/script>/g)].map(
        match => JSON.parse(match[1])
    );

describe('formatting', () => {
    it('writes a price in whole dollars, with cents only when there are some', () => {
        expect(formatPrice(6000)).toBe('$60');
        expect(formatPrice(1250)).toBe('$12.50');
        expect(formatPrice(0)).toBe('Free');
    });

    it('writes a length the way it is said', () => {
        expect(formatDuration(30)).toBe('30 minutes');
        expect(formatDuration(60)).toBe('1 hour');
        expect(formatDuration(90)).toBe('1½ hours');
        expect(formatDuration(120)).toBe('2 hours');
        expect(formatDuration(105)).toBe('1 hour 45 minutes');
    });

    it('names am or pm once when both ends share it', () => {
        expect(formatTimeRange('17:00', '21:00')).toBe('5 to 9 pm');
        expect(formatTimeRange('10:00', '22:00')).toBe('10 am to 10 pm');
        expect(formatTimeRange('09:30', '12:00')).toBe('9:30 am to 12 pm');
    });

    it('starts the week on Monday and joins days that keep the same hours', () => {
        expect(formatHours(square.location.hours).map(run => `${run.days}: ${run.hours}`)).toEqual([
            'Monday to Thursday: 5 to 9 pm',
            'Friday: 5 to 10 pm',
            'Saturday: 10 am to 10 pm',
            'Sunday: 11 am to 5 pm',
        ]);
    });

    it('does not join equal hours across a gap', () => {
        const hours = [
            { day: 'MON', opens: '17:00', closes: '21:00' },
            { day: 'WED', opens: '17:00', closes: '21:00' },
        ];
        expect(formatHours(hours).map(run => run.days)).toEqual(['Monday', 'Wednesday']);
    });

    it('makes a page address from a name', () => {
        expect(slugify('iPhone made easy')).toBe('iphone-made-easy');
        expect(slugify('Custom app or website: free first chat')).toBe(
            'custom-app-or-website-free-first-chat'
        );
    });
});

describe('the services, joined', () => {
    it('has a write-up for every service Square sells, and none for one it does not', () => {
        expect(view.unwritten).toEqual([]);
        expect(view.unsold).toEqual([]);
        expect(view.services).toHaveLength(square.services.length);
    });

    it('takes the name, price and length from Square and the address from the write-up', () => {
        const service = view.services.find(s => s.slug === 'iphone-made-easy');
        expect(service).toMatchObject({
            name: 'iPhone made easy',
            price: '$90',
            duration: '1½ hours',
            path: '/services/iphone-made-easy/',
            group: { id: 'devices', title: 'Phones and everyday tech' },
        });
        expect(service.blocks.map(block => block.title)).toEqual([
            "What we'll do",
            "You'll leave with",
            'Before I come',
        ]);
    });

    it("links each service to its own step on Square's booking page, by item id", () => {
        for (const service of view.services) {
            expect(service.bookingUrl).toBe(
                `https://book.squareup.com/appointments/ylsuad6bjuj3s8/location/LXC10NRCCM80H/services/${service.id}`
            );
        }
    });

    it('gives every page its own address', () => {
        const paths = [...view.services.map(s => s.path), view.freeClass.path];
        expect(new Set(paths).size).toBe(paths.length);
    });

    it('still shows a service Square added that nobody has written about yet', () => {
        const added = {
            id: 'NEWSERVICE',
            variationId: 'NEWVARIATION',
            name: 'Smart TV setup',
            description: 'Streaming apps, signed in and sorted.',
            priceCents: 6000,
            durationMinutes: 60,
        };
        const withNew = servicesView({ ...square, services: [...square.services, added] }, written);
        expect(withNew.unwritten).toEqual(['Smart TV setup']);
        const group = withNew.groups.at(-1);
        expect(group.title).toBe('More help');
        expect(group.services[0]).toMatchObject({
            slug: 'smart-tv-setup',
            price: '$60',
            blocks: [],
        });
        // And its page falls back to Square's own words
        const html = renderServicePage(withNew, group.services[0]);
        expect(html).toContain(
            '<p class="services-lede">Streaming apps, signed in and sorted.</p>'
        );
    });

    it('leaves out a write-up for a service Square no longer sells', () => {
        const removed = written.services[0];
        expect(square.services.map(s => s.id)).toContain(removed.id);
        const fewer = servicesView(
            { ...square, services: square.services.filter(s => s.id !== removed.id) },
            written
        );
        expect(fewer.unsold).toEqual([removed.slug]);
        expect(fewer.services.map(s => s.id)).not.toContain(removed.id);
    });

    it('states the cancellation rule Matt chose: 24 hours', () => {
        expect(view.visits.map(rule => rule.text).join(' ')).toContain('24 hours ahead');
    });
});

describe('the pages', () => {
    const index = renderServicesPage(view);
    const pages = [
        index,
        renderClassPage(view),
        ...view.services.map(service => renderServicePage(view, service)),
    ];

    it('lists every service with its price, its page and its booking link', () => {
        for (const service of view.services) {
            expect(index).toContain(`<a href="${service.path}">`);
            expect(index).toContain(`href="${service.bookingUrl}"`);
        }
        expect(index.match(/class="service-row"/g)).toHaveLength(view.services.length);
        expect(index).toContain('<span class="service-row__price">$60</span>');
    });

    it("names each Book button's service for a screen reader", () => {
        expect(index).toContain('Book<span class="sr-only">: iPhone made easy</span>');
    });

    it('shows the phone number, the address to write to and the hours on every page', () => {
        for (const html of pages) {
            expect(html).toContain('href="tel:+15639402624"');
            expect(html).toContain('href="mailto:matt@andernet.dev"');
            expect(html).toContain('<dt>Monday to Thursday</dt><dd>5 to 9 pm</dd>');
        }
    });

    // A visit is at the client's home: the business has a service area, never a street address.
    // The employer belongs to the portfolio, and VitalSense is kept out of the pitch.
    it('never carries a street address, the employer or the health project', () => {
        for (const html of pages) {
            expect(html).not.toMatch(STREET_ADDRESS);
            expect(html).not.toMatch(ADDRESS_FIELDS);
            expect(html).not.toMatch(/Deere|VitalSense/);
        }
        expect(JSON.stringify(square)).not.toMatch(/address|coordinates|latitude/i);
    });

    it('lets search engines index the pages once the business is announced, and not before', () => {
        expect(view.published).toBe(true);
        for (const html of pages) {
            expect(html).toContain(
                '<meta name="robots" content="index, follow, max-image-preview:large" />'
            );
        }
        const unannounced = renderServicesPage(
            servicesView(square, { ...written, published: false })
        );
        expect(unannounced).toContain('<meta name="robots" content="noindex, follow" />');
    });

    it("carries the business's name, not the portfolio's, on its share card", () => {
        for (const html of pages) {
            expect(html).toContain('<meta property="og:site_name" content="Andernet" />');
        }
    });

    it('describes the business and every offer as structured data', () => {
        const [business] = structuredData(index);
        expect(business['@type']).toBe('ProfessionalService');
        expect(business.address).toBeUndefined();
        expect(business.areaServed.map(city => city.name)).toEqual([
            'Bettendorf',
            'Davenport',
            'Moline',
            'Rock Island',
        ]);
        expect(business.openingHoursSpecification[0]).toEqual({
            '@type': 'OpeningHoursSpecification',
            dayOfWeek: ['Monday', 'Tuesday', 'Wednesday', 'Thursday'],
            opens: '17:00',
            closes: '21:00',
        });
        expect(business.hasOfferCatalog.itemListElement).toHaveLength(view.services.length);
        expect(business.potentialAction.target.urlTemplate).toBe(view.business.bookingUrl);
    });

    it("gives a service's page its price and where to reserve it", () => {
        const service = view.services.find(s => s.slug === 'ai-tune-up');
        const [data] = structuredData(renderServicePage(view, service));
        expect(data).toMatchObject({
            '@type': 'Service',
            name: 'AI tune-up',
            offers: { price: '30.00', priceCurrency: 'USD' },
        });
        expect(data.potentialAction.target.urlTemplate).toBe(service.bookingUrl);
    });

    it('shows what a visit includes, and the hourly rule only where a visit is paid for', () => {
        const paid = renderServicePage(
            view,
            view.services.find(s => s.slug === 'iphone-made-easy')
        );
        expect(paid).toContain('<h2 class="service-block__title">What we&#39;ll do</h2>');
        expect(paid).toContain('Book this visit');
        expect(paid).toContain('class="service-rules"');

        const free = renderServicePage(
            view,
            view.services.find(s => s.slug === 'custom-app-or-website')
        );
        expect(free).toContain('Book a free chat');
        expect(free).not.toContain('class="service-rules"');
    });

    it('sends people to the phone, not to Square, for the free class', () => {
        const html = renderClassPage(view);
        // The bar and the footer still offer a visit; the page's own content does not
        const main = html.slice(html.indexOf('<main'), html.indexOf('</main>'));
        expect(main).toContain('For the next date, call');
        expect(main).not.toContain('squareup.com');
    });

    it('escapes what Square sends', () => {
        const odd = {
            ...square,
            services: [
                { ...square.services[0], name: 'Wi-Fi <fix> & "more"', description: '<b>bold</b>' },
                ...square.services.slice(1),
            ],
        };
        const html = renderServicesPage(servicesView(odd, written));
        expect(html).not.toContain('<fix>');
        expect(html).not.toContain('<b>bold</b>');
        expect(html).toContain('Wi-Fi &lt;fix&gt; &amp; &quot;more&quot;');
    });

    it('is what the generator wrote to services/', () => {
        expect(readFileSync('services/index.html', 'utf8')).toBe(index);
        for (const service of view.services) {
            expect(existsSync(`.${service.path}index.html`)).toBe(true);
        }
        expect(existsSync(`.${view.freeClass.path}index.html`)).toBe(true);
    });
});
