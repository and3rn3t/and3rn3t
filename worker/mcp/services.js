/**
 * The business tools (#565 step 4): Andernet LLC's services, one service in full, and the next
 * open times. The services come from the published files the pages are built from
 * (data/services.json, synced daily from Square, and services-data.json), so a tool says what the
 * pages say. The openings come from the Worker's five-minute snapshot of Square (worker/square.js).
 *
 * Nothing here books or writes: booking always finishes on Square's own page, and every answer
 * carries the link to it. Like the pages, these tools never name the owner's employer.
 *
 * Workers-compatible: no Node built-ins.
 */

import { z } from 'zod';
import { formatOpening } from '../../modules/utils/openings.js';
import { findService, servicesView } from '../../modules/utils/services.js';
import { SITE_ORIGIN, loadJson } from '../site-data.js';
import { asData, asError, asNotFound } from './shared.js';

const DEFAULT_TIMEZONE = 'America/Chicago';

/** Both files, joined the way the pages join them. */
export async function loadServices(env) {
    const [square, written] = await Promise.all([
        loadJson('/data/services.json', env),
        loadJson('/services-data.json', env),
    ]);
    return { view: servicesView(square, written), timezone: square.location.timezone };
}

const serviceSummary = service => ({
    id: service.id,
    name: service.name,
    group: service.group.title,
    summary: service.summary,
    price: service.price,
    price_cents: service.priceCents,
    duration: service.duration,
    duration_minutes: service.durationMinutes,
    url: `${SITE_ORIGIN}${service.path}`,
    booking_url: service.bookingUrl,
});

const visitRules = view => view.visits.map(rule => `${rule.lead} ${rule.text}`);

const businessFacts = view => ({
    name: view.business.legalName,
    owner: view.business.owner,
    about: view.business.greeting,
    phone: view.business.phone,
    phone_display: view.business.phoneDisplay,
    email: view.business.email,
    service_area: view.business.area,
    cities: view.business.cities,
    hours: view.business.hours.map(run => ({ days: run.days, hours: run.hours })),
    booking_url: view.business.bookingUrl,
    services_page: `${SITE_ORIGIN}/services/`,
    quote_page: `${SITE_ORIGIN}/quote/`,
});

/**
 * One service's openings as the tools give them, without any start that has passed.
 * @param {{ starts?: string[] } | undefined} opening
 * @param {number} now
 * @param {string} timezone
 */
function openingsOf(opening, now, timezone) {
    if (!opening) return null;
    return (opening.starts ?? [])
        .filter(start => Date.parse(start) > now)
        .map(start => ({ start, local: formatOpening(start, now, timezone) }));
}

// What each tool returns, as advertised in tools/list
const text = z.string();
const serviceSchema = z.object({
    id: text,
    name: text,
    group: text,
    summary: text,
    price: text,
    price_cents: z.number(),
    duration: text,
    duration_minutes: z.number(),
    url: text,
    booking_url: text,
});
const startSchema = z.object({ start: text, local: text });
const OUTPUT = {
    services: z.object({
        business: z.object({
            name: text,
            owner: text,
            about: text,
            phone: text,
            phone_display: text,
            email: text,
            service_area: text,
            cities: z.array(text),
            hours: z.array(z.object({ days: text, hours: text })),
            booking_url: text,
            services_page: text,
            quote_page: text,
        }),
        visit_rules: z.array(text),
        services: z.array(serviceSchema),
        free_class: z.object({ name: text, summary: text, url: text }),
    }),
    service: serviceSchema.extend({
        intro: text,
        details: z.array(z.object({ title: text, items: z.array(text) })),
        visit_rules: z.array(text),
        more: z.object({ label: text, url: text }).nullable(),
        next_openings: z.array(startSchema).nullable(),
    }),
    openings: z.object({
        as_of: text.nullable(),
        timezone: text,
        services: z.array(
            z.object({
                id: text,
                name: text,
                duration: text,
                next: startSchema.nullable(),
                starts: z.array(startSchema),
                booking_url: text,
            })
        ),
        note: text,
    }),
};

/**
 * @param {{ env: object, deps: { getOpenings?: () => Promise<{ value: object } | null> }, registerTool: Function }} context
 */
export function registerServices({ env, deps, registerTool }) {
    const readOpenings = async () => (deps.getOpenings ? deps.getOpenings() : null);

    registerTool(
        'list_services',
        {
            title: 'List Andernet services',
            description:
                "The services of Andernet LLC, Matt Anderson's in-home tech help business in the Iowa and Illinois Quad Cities (phones, computers, AI apps, custom software): each with its price, length and booking link, plus the hours, phone, email, visit rules and the free monthly class. Prices come from Square, the source of truth. Booking finishes on Square's page; use get_service for one in full and find_openings for open times.",
            outputSchema: OUTPUT.services,
            inputSchema: {
                group: z
                    .string()
                    .optional()
                    .describe(
                        'Only one group, by its title or a word of it, e.g. "AI" or "Phones"'
                    ),
            },
        },
        async ({ group }) => {
            const { view } = await loadServices(env);
            const key = group?.trim().toLowerCase();
            const services = key
                ? view.services.filter(service => service.group.title.toLowerCase().includes(key))
                : view.services;
            return asData({
                business: businessFacts(view),
                visit_rules: visitRules(view),
                services: services.map(serviceSummary),
                free_class: {
                    name: view.freeClass.name,
                    summary: view.freeClass.summary,
                    url: `${SITE_ORIGIN}${view.freeClass.path}`,
                },
            });
        }
    );

    registerTool(
        'get_service',
        {
            title: 'Read an Andernet service',
            description:
                "One Andernet service in full: what the visit covers, what to have ready, the visit rules, the next open times when known, and the link that books it on Square. Accepts the service's name (or a word of it), page slug or id from list_services.",
            outputSchema: OUTPUT.service,
            inputSchema: {
                service: z
                    .string()
                    .describe('The service name, slug or id, e.g. "iPhone made easy"'),
            },
        },
        async ({ service: wanted }) => {
            const [{ view, timezone }, snapshot] = await Promise.all([
                loadServices(env),
                readOpenings(),
            ]);
            const service = findService(view.services, wanted);
            if (!service) {
                return asNotFound(
                    `No service matches "${wanted}". Services: ${view.services.map(s => s.name).join(', ')}.`
                );
            }
            const zone = snapshot?.value?.timezone ?? timezone ?? DEFAULT_TIMEZONE;
            return asData({
                ...serviceSummary(service),
                intro: service.intro || service.summary,
                details: service.blocks.map(block => ({ title: block.title, items: block.items })),
                visit_rules: service.priceCents === 0 ? [] : visitRules(view),
                more: service.link
                    ? { label: service.link.label, url: `${SITE_ORIGIN}${service.link.href}` }
                    : null,
                next_openings: openingsOf(
                    snapshot?.value?.services?.[service.id],
                    Date.now(),
                    zone
                ),
            });
        }
    );

    registerTool(
        'find_openings',
        {
            title: 'Find open appointment times',
            description:
                "The next open start times for Andernet services over the next two weeks, read from Square every five minutes, with each time in UTC and in words in the business's time zone (Chicago). This only looks: to book, open the service's booking_url, where the person picks the time on Square.",
            outputSchema: OUTPUT.openings,
            inputSchema: {
                service: z
                    .string()
                    .optional()
                    .describe('Only one service, by name, slug or id; all of them when left out'),
            },
        },
        async ({ service: wanted }) => {
            const [{ view, timezone }, snapshot] = await Promise.all([
                loadServices(env),
                readOpenings(),
            ]);
            const chosen = wanted ? findService(view.services, wanted) : null;
            if (wanted && !chosen) {
                return asNotFound(
                    `No service matches "${wanted}". Services: ${view.services.map(s => s.name).join(', ')}.`
                );
            }
            if (!snapshot?.value?.services) {
                return asError(
                    `Open times are not available right now. Book on Square to see them (${chosen?.bookingUrl ?? view.business.bookingUrl}), or call ${view.business.phoneDisplay}.`
                );
            }
            const zone = snapshot.value.timezone ?? timezone ?? DEFAULT_TIMEZONE;
            const now = Date.now();
            const services = (chosen ? [chosen] : view.services)
                .map(service => {
                    const starts = openingsOf(snapshot.value.services[service.id], now, zone);
                    if (starts === null) return null;
                    return {
                        id: service.id,
                        name: service.name,
                        duration: service.duration,
                        next: starts[0] ?? null,
                        starts,
                        booking_url: service.bookingUrl,
                    };
                })
                .filter(Boolean);
            return asData({
                as_of: snapshot.value.asOf ?? null,
                timezone: zone,
                services,
                note: 'A service with no starts has no opening in the next two weeks; one missing from the list could not be checked. Times can be taken by someone else before booking.',
            });
        }
    );
}
