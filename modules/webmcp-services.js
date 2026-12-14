/**
 * WebMCP on the business pages (#565 step 4): Andernet's services, their open times, and a way to
 * the booking page, offered to an AI agent running in the visitor's browser.
 *
 * Browsers that support WebMCP expose `document.modelContext`; for everyone else this module is
 * never downloaded (modules/services-page.js checks first). The tools only do what a visitor can
 * do by hand. None of them books anything: open_booking takes the visitor to Square's page for
 * the service, where they pick a time and confirm it themselves.
 */

import { WORKER_BASE } from './config.js';
import { loadJSON } from './utils/data.js';
import { BUSINESS_TIMEZONE, formatOpening } from './utils/openings.js';
import { findService, servicesView } from './utils/services.js';

const serviceName = {
    type: 'string',
    description: 'The service name (or a word of it), page slug or id, e.g. "iPhone made easy"',
};

/**
 * The tools. Everything the page offers goes through `deps`, so a test can pass fakes.
 *
 * @param {object} deps
 * @param {(path: string) => Promise<any>} deps.load - reads a published JSON file (null on failure)
 * @param {() => Promise<any>} deps.openings - the Worker's /api/openings answer, or null
 * @param {(url: string) => void} deps.navigate - go to a page
 * @param {() => number} [deps.now]
 * @returns {object[]} WebMCP tool definitions
 */
export function createServiceTools({ load, openings, navigate, now = () => Date.now() }) {
    const view = async () => {
        const [square, written] = await Promise.all([
            load('/data/services.json'),
            load('/services-data.json'),
        ]);
        if (!square?.services || !written?.services) {
            throw new Error('The services could not be loaded; try again.');
        }
        return servicesView(square, written);
    };
    const find = (services, wanted) => {
        const service = findService(services, wanted);
        if (!service) {
            throw new Error(
                `No service matches "${wanted}". Services: ${services.map(s => s.name).join(', ')}.`
            );
        }
        return service;
    };

    return [
        {
            name: 'list_services',
            title: 'List the services',
            description:
                'Andernet\'s in-home tech help services in the Iowa and Illinois Quad Cities: each with its price, length, page and booking link, plus the phone number, hours and visit rules. Optionally only one group, such as "AI" or "Phones".',
            inputSchema: {
                type: 'object',
                properties: {
                    group: { type: 'string', description: 'A group title, or a word of it' },
                },
            },
            annotations: { readOnlyHint: true },
            async execute({ group } = {}) {
                const services = await view();
                const key = String(group ?? '')
                    .trim()
                    .toLowerCase();
                return {
                    phone: services.business.phoneDisplay,
                    email: services.business.email,
                    service_area: services.business.area,
                    hours: services.business.hours.map(run => `${run.days}: ${run.hours}`),
                    visit_rules: services.visits.map(rule => `${rule.lead} ${rule.text}`),
                    services: services.services
                        .filter(service => !key || service.group.title.toLowerCase().includes(key))
                        .map(service => ({
                            name: service.name,
                            group: service.group.title,
                            summary: service.summary,
                            price: service.price,
                            duration: service.duration,
                            url: service.path,
                            booking_url: service.bookingUrl,
                        })),
                };
            },
        },
        {
            name: 'find_openings',
            title: 'Find open times',
            description:
                'The next open start times for the services over the next two weeks, from the booking calendar, in Quad Cities time. This only looks; open_booking takes the visitor to book.',
            inputSchema: {
                type: 'object',
                properties: {
                    service: {
                        ...serviceName,
                        description: `${serviceName.description}; all when left out`,
                    },
                },
            },
            annotations: { readOnlyHint: true },
            async execute({ service: wanted } = {}) {
                const services = await view();
                const chosen = wanted ? find(services.services, wanted) : null;
                const answer = await openings();
                if (!answer?.services) {
                    throw new Error(
                        `Open times are not available right now. The booking page shows them, or call ${services.business.phoneDisplay}.`
                    );
                }
                const zone = answer.timezone ?? BUSINESS_TIMEZONE;
                const moment = now();
                return (chosen ? [chosen] : services.services)
                    .filter(service => answer.services[service.id])
                    .map(service => {
                        const starts = (answer.services[service.id].starts ?? [])
                            .filter(start => Date.parse(start) > moment)
                            .map(start => formatOpening(start, moment, zone));
                        return {
                            name: service.name,
                            next: starts[0] ?? null,
                            starts,
                            booking_url: service.bookingUrl,
                        };
                    });
            },
        },
        {
            name: 'open_booking',
            title: 'Open the booking page',
            description:
                'Take the visitor to the booking page for one service, on Square, where they pick a time and confirm it themselves. Nothing is booked by this tool. Use only when the visitor asked to book.',
            inputSchema: {
                type: 'object',
                properties: { service: serviceName },
                required: ['service'],
            },
            async execute({ service: wanted }) {
                const service = find((await view()).services, wanted);
                navigate(service.bookingUrl);
                return {
                    opened: service.name,
                    url: service.bookingUrl,
                    booked: false,
                    next: 'The visitor picks a time and confirms it on Square; nothing is booked until they do.',
                };
            },
        },
    ];
}

/** The real dependencies: the published data, the Worker, and this window. */
export function servicePageDeps() {
    return {
        load: loadJSON,
        openings: () =>
            fetch(`${WORKER_BASE}/openings`, { signal: AbortSignal.timeout(5000) })
                .then(response => (response.ok ? response.json() : null))
                .catch(() => null),
        navigate: url => globalThis.location.assign(url),
    };
}
