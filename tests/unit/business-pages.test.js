/**
 * The business pages that are not a service: the quote form and its ballpark estimate
 * (modules/utils/quote.js), the AI app guide and the client agreement, all written from
 * business-data.json (scripts/templates/business-pages.mjs).
 */
import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
    estimate,
    estimateLine,
    money,
    optionHint,
    span,
    startAnswers,
    summarize,
} from '../../modules/utils/quote.js';
import { servicesView } from '../../modules/utils/services.js';
import {
    renderAgreementPage,
    renderAiAppsPage,
    renderQuotePage,
} from '../../scripts/templates/business-pages.mjs';
import { renderServicePage, renderServicesPage } from '../../scripts/templates/services-page.mjs';

const read = file => JSON.parse(readFileSync(file, 'utf8'));
const written = read('services-data.json');
const view = servicesView(read('data/services.json'), written);
const { quote, aiApps, agreement } = read('business-data.json');

/** The shape of a US street address ("123 Some Street"), and the fields that would hold one. */
const STREET_ADDRESS =
    /\b\d{2,5} (?:[NSEW]\.? )?[A-Z][a-z]+ (?:[A-Z][a-z]+ )?(?:St|Street|Ave|Avenue|Dr|Drive|Rd|Road|Ln|Lane|Ct|Court|Blvd|Boulevard|Way|Pl|Place|Cir|Circle)\b/;
const ADDRESS_FIELDS = /streetAddress|postalCode|address_line|latitude|longitude/i;

const start = startAnswers(quote);
const option = (group, id) => quote.groups[group].options.find(each => each.id === id);
const main = html => html.slice(html.indexOf('<main'), html.indexOf('</main>'));

const pages = {
    'quote/index.html': renderQuotePage(view, quote),
    'ai-apps/index.html': renderAiAppsPage(view, aiApps),
    'agreement/index.html': renderAgreementPage(view, agreement),
};

describe('the ballpark estimate', () => {
    it('writes money and a range the way they are said', () => {
        expect(money(1250)).toBe('$1,250');
        expect(span(900, 1500, money)).toBe('$900 to $1,500');
        expect(span(900, 900, money)).toBe('$900');
    });

    it('starts with a simple website of four pages', () => {
        const result = estimate(quote, start);
        // 8 to 12 hours to plan and launch, 1 to 2 a page: 12 to 20 hours at $75
        expect(result.price).toBe('$900 to $1,500');
        expect(result.hours).toBe('12 to 20');
        expect(result.weeks).toBe('about 3 weeks');
        expect(result.rows.map(row => row.label)).toEqual([
            'Simple website: planning, setup, testing and launch',
            '4 pages',
        ]);
        expect(result.overBudget).toBe(false);
    });

    it('adds each extra that was picked, and counts a store by its products', () => {
        const result = estimate(quote, {
            ...start,
            type: 'store',
            size: 3,
            products: 5,
            feat: ['pay'],
        });
        // 16-24 + 3 pages (3-6) + 5 products (1-1.75) + payments (4-8) = 24 to 39.75 hours
        expect(result.price).toBe('$1,800 to $3,000');
        expect(result.hours).toBe('24 to 40');
        expect(result.weeks).toBe('4 to 5 weeks');
        expect(result.rows.map(row => row.label)).toEqual([
            'Small online store: planning, setup, testing and launch',
            '3 pages',
            '5 products',
            'Take payments or donations',
        ]);
    });

    it('counts work done once a page by half as many pages as an app has screens', () => {
        const result = estimate(quote, { ...start, type: 'app', size: 4, feat: ['lang'] });
        // 18-28 + 4 screens (12-20) + a second language on 2 pages (12-24)
        expect(result.price).toBe('$3,150 to $5,400');
        expect(result.rows.at(1).label).toBe('4 screens');
    });

    it('says "page" for one', () => {
        expect(estimate(quote, { ...start, type: 'booking', size: 1 }).rows[1].label).toBe(
            '1 page'
        );
    });

    it('keeps a size inside what its kind of project allows', () => {
        expect(estimate(quote, { ...start, type: 'site', size: 99 }).size).toBe(8);
        expect(estimate(quote, { ...start, type: 'bigsite', size: 1 }).size).toBe(9);
        expect(estimate(quote, { ...start, size: '' }).size).toBe(quote.types[0].size);
        expect(estimate(quote, { ...start, type: 'nothing' }).type.id).toBe(quote.types[0].id);
    });

    it('charges more and takes about half the time for a rush', () => {
        const usual = estimate(quote, start);
        const rush = estimate(quote, { ...start, when: 'rush' });
        expect(rush.rush).toBe(true);
        expect(rush.low).toBeGreaterThan(usual.low);
        expect(rush.high / usual.high).toBeCloseTo(1 + quote.pricing.rushPercent / 100, 1);
        expect(rush.weeks).toBe('about 2 weeks');
        expect(rush.rushNote).toContain(`${quote.pricing.rushPercent}%`);
        expect(usual.rushNote).toBe('');
    });

    it('lists what goes on costing money, each once', () => {
        const usual = estimate(quote, start).ongoing;
        expect(usual).toEqual([
            quote.ongoing[0],
            option('current', 'none').ongoing,
            'Changes later: $75 an hour, in 30-minute blocks',
        ]);

        const store = estimate(quote, {
            ...start,
            type: 'store',
            feat: ['pay', 'book', 'news'],
            current: 'replace',
            domain: 'need',
            care: 'plan',
        }).ongoing;
        expect(store.filter(line => line.startsWith('Card fees'))).toHaveLength(1);
        expect(store.filter(line => line.startsWith('Web address'))).toHaveLength(1);
        expect(store).toContain('Care plan: $40 a month to me');
        expect(store).toContain(option('feat', 'news').ongoing);
        expect(store.join(' ')).not.toMatch(/[{}]/);
    });

    it('says so when the estimate starts above the budget that was picked', () => {
        expect(estimate(quote, { ...start, budget: '1000' }).overBudget).toBe(false);
        expect(estimate(quote, { ...start, type: 'bigsite', budget: '1000' }).overBudget).toBe(
            true
        );
        expect(estimate(quote, { ...start, type: 'bigsite', budget: '' }).overBudget).toBe(false);
    });

    it('shows beside a choice what it adds', () => {
        expect(optionHint(quote, option('feat', 'contact'))).toBe('adds $150 to $225');
        expect(optionHint(quote, option('words', 'polish'))).toBe('adds $25 to $40 a page');
        expect(optionHint(quote, option('look', 'simple'))).toBe('');
        expect(optionHint(quote, quote.types[0])).toBe('');
    });

    it('puts the choices in plain words for the message that is sent', () => {
        const answers = {
            ...start,
            feat: ['contact', 'gallery'],
            when: 'date',
            date: '2027-03-01',
            budget: '2500',
        };
        const lines = summarize(quote, answers).split('\n');
        expect(lines).toEqual(
            expect.arrayContaining([
                'Project: Simple website',
                'Size: 4 pages',
                'Best way to reach me: Phone call',
                'Features: Contact form, Photo gallery',
                'Logo: none picked',
                'Timing: By a certain date (2027-03-01)',
                'Budget: $1,000 to $2,500',
            ])
        );
        // The last line is the estimate for those same choices
        expect(lines.at(-1)).toBe(`Ballpark estimate: ${estimateLine(estimate(quote, answers))}`);
        expect(estimateLine(estimate(quote, start))).toBe(
            '$900 to $1,500 (about 12 to 20 hours, ready in about 3 weeks)'
        );
    });
});

describe('the quote form data', () => {
    it('gives every choice an id of its own within its question, and a starting choice that exists', () => {
        for (const [id, group] of Object.entries(quote.groups)) {
            const ids = group.options.map(each => each.id);
            expect(new Set(ids).size, id).toBe(ids.length);
            if (!group.many) expect(ids, id).toContain(group.start);
            expect(group.label, id).toBeTruthy();
        }
        expect(new Set(quote.types.map(type => type.id)).size).toBe(quote.types.length);
    });

    it('starts every kind of project at a size inside its limits', () => {
        for (const type of quote.types) {
            expect(type.size, type.id).toBeGreaterThanOrEqual(type.min);
            expect(type.size, type.id).toBeLessThanOrEqual(type.max);
            expect(type.base[0], type.id).toBeLessThanOrEqual(type.base[1]);
        }
    });
});

describe('the quote page', () => {
    const html = pages['quote/index.html'];

    it('offers every kind of project and every choice', () => {
        for (const type of quote.types) {
            expect(html).toContain(`name="type" value="${type.id}"`);
        }
        for (const [id, group] of Object.entries(quote.groups)) {
            for (const each of group.options) {
                expect(html).toContain(
                    `type="${group.many ? 'checkbox' : 'radio'}" name="${id}" value="${each.id}"`
                );
            }
        }
    });

    it('starts with exactly one choice picked in every question that takes one', () => {
        for (const id of ['type', ...Object.keys(quote.groups)]) {
            const picked = [
                ...html.matchAll(new RegExp(`<input type="radio" name="${id}"[^>]* checked`, 'g')),
            ];
            const many = quote.groups[id]?.many;
            expect(picked, id).toHaveLength(many ? 0 : 1);
        }
    });

    it('shows the estimate the page starts with, worked out by the same function', () => {
        const result = estimate(quote, start);
        expect(html).toContain(`id="estimate-price" role="status">${result.price}</output>`);
        expect(html).toContain(`<b id="estimate-hours">${result.hours}</b>`);
        expect(html).toContain(`<b id="quote-bar-price">${result.price}</b>`);
    });

    it('hands the script the same numbers it was written from', () => {
        const [, block] = html.match(
            /<script type="application\/json" id="quote-config">(.*?)<\/script>/
        );
        const config = JSON.parse(block);
        expect(config.pricing).toEqual(quote.pricing);
        expect(config.types).toEqual(quote.types);
        expect(config.groups).toEqual(quote.groups);
    });

    it('carries the message for a request that could not be sent, links included', () => {
        const [, failed] = html.match(/<template id="quote-failed">([\s\S]*?)<\/template>/);
        expect(failed).toContain("couldn't be sent");
        expect(failed).toContain(`href="tel:${view.business.phone}"`);
        expect(failed).toContain(`href="mailto:${view.business.email}"`);
    });

    it('is a plain form that works without the script: a POST that comes back to the page', () => {
        expect(html).toContain(`action="${quote.action}" method="POST"`);
        expect(html).toContain('name="_next" value="https://andernet.dev/quote/#request-sent"');
        expect(html).toContain('id="request-sent"');
        expect(html).toContain('name="_gotcha"');
        expect(html).toMatch(/id="quote-name" name="name" class="input" required/);
    });

    it('labels every field', () => {
        const ids = [...main(html).matchAll(/<(?:input|select|textarea)[^>]* id="([^"]+)"/g)]
            .map(match => match[1])
            .filter(id => !id.endsWith('-field'));
        expect(ids.length).toBeGreaterThan(10);
        for (const id of ids) expect(html, id).toContain(`for="${id}"`);
    });
});

describe('the AI app guide', () => {
    const html = pages['ai-apps/index.html'];

    it('lists every app with who makes it and what it costs', () => {
        for (const app of aiApps.apps) {
            expect(html).toContain(`${app.name} <span class="app__by">by ${app.by}</span>`);
            expect(html).toContain(app.plan);
        }
        expect(html).toContain('Prices as of December 2026.');
    });

    it('links to no app and no company: the only way out is to book on Square', () => {
        const outside = [...main(html).matchAll(/href="(https?:[^"]+)"/g)].map(match => match[1]);
        expect(outside.length).toBeGreaterThan(0);
        for (const href of outside) expect(href).toMatch(/^https:\/\/book\.squareup\.com\//);
    });

    it('leads to the visit where an app is picked together', () => {
        const service = view.services.find(each => each.id === aiApps.service);
        expect(service).toBeDefined();
        expect(html).toContain(`href="${service.path}"`);
        expect(html).toContain(`href="${service.bookingUrl}"`);
    });

    it('still offers a visit when Square no longer sells that one', () => {
        const without = renderAiAppsPage(view, { ...aiApps, service: 'GONE' });
        expect(main(without)).toContain(`href="${view.business.bookingUrl}"`);
    });
});

describe('the client agreement', () => {
    const html = pages['agreement/index.html'];

    it('numbers every section', () => {
        agreement.sections.forEach((section, index) => {
            expect(html).toContain(`${index + 1}. ${section.title}</h2>`);
        });
        expect(agreement.sections).toHaveLength(9);
    });

    it('offers the printable copy, which is published with the page', () => {
        expect(html).toContain(`href="${agreement.pdf}"`);
        expect(agreement.pdf.startsWith('/agreement/')).toBe(true);
        expect(existsSync(agreement.pdf.slice(1))).toBe(true);
    });

    it('states the same rate, minimum and notice as the visit rules on /services/', () => {
        const fees = agreement.sections
            .find(section => section.title.startsWith('Fees'))
            .items.map(item => item.text)
            .join(' ');
        const rules = written.visits.map(rule => `${rule.lead} ${rule.text}`).join(' ');
        for (const fact of ['$60', '$30', '24 hours']) {
            expect(fees, fact).toContain(fact);
            expect(rules, fact).toContain(fact);
        }
    });
});

describe('all three pages', () => {
    it.each(Object.keys(pages))('%s is what the generator wrote', file => {
        expect(readFileSync(file, 'utf8')).toBe(pages[file]);
    });

    it.each(Object.entries(pages))(
        '%s carries the phone number, and never a street address, the employer or the health project',
        (file, html) => {
            expect(html).toContain('href="tel:+15639402624"');
            expect(html).toContain('mailto:matt@andernet.dev');
            expect(html).not.toMatch(STREET_ADDRESS);
            expect(html).not.toMatch(ADDRESS_FIELDS);
            expect(html).not.toMatch(/Deere|VitalSense/);
        }
    );

    it.each(Object.entries(pages))(
        '%s is indexed now the business is announced, under its own name',
        (file, html) => {
            expect(html).toContain(
                '<meta name="robots" content="index, follow, max-image-preview:large" />'
            );
            expect(html).toContain('<meta property="og:site_name" content="Andernet" />');
        }
    );

    it('are reached from the services pages', () => {
        const menu = renderServicesPage(view);
        for (const path of ['/quote/', '/ai-apps/', '/agreement/']) {
            expect(menu).toContain(`href="${path}"`);
        }
        // The guide from its group, the agreement from the visit rules, the form from its service
        expect(main(menu)).toContain('href="/ai-apps/"');
        expect(main(menu)).toContain('href="/agreement/"');
        const custom = view.services.find(service => service.slug === 'custom-app-or-website');
        expect(main(renderServicePage(view, custom))).toContain('href="/quote/"');
    });

    it('escapes what the data holds', () => {
        const odd = structuredClone(aiApps);
        odd.apps[0].name = '<script>alert(1)</script>';
        expect(renderAiAppsPage(view, odd)).not.toContain('<script>alert(1)</script>');

        const oddQuote = structuredClone(quote);
        oddQuote.types[0].help = '</script><img src=x>';
        const html = renderQuotePage(view, oddQuote);
        expect(html).not.toContain('</script><img');
    });
});
