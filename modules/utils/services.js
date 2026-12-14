/**
 * The services Andernet sells, as the pages show them. Two files are joined by Square's item id:
 *
 * - data/services.json is what Square holds: each service's name, description, price and length,
 *   and the business's hours, phone and email. Square is where a price changes.
 * - services-data.json is what is written here: the address of each page, the groups, the longer
 *   copy, and the facts Square does not hold.
 *
 * Pure (no file or network access), so the site generator, the tests and the Worker share it.
 */

/** @typedef {{ id: string, variationId: string, name: string, description: string, priceCents: number, durationMinutes: number }} SquareService */
/** @typedef {{ day: string, opens: string, closes: string }} SquareHours */
/** @typedef {{ title: string, items: string[] }} Block */
/** @typedef {{ href: string, label: string }} MoreLink - a page on this site that says more */

export const SERVICES_PATH = '/services/';

const DAYS = ['MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT', 'SUN'];
const DAY_NAMES = {
    MON: 'Monday',
    TUE: 'Tuesday',
    WED: 'Wednesday',
    THU: 'Thursday',
    FRI: 'Friday',
    SAT: 'Saturday',
    SUN: 'Sunday',
};

/** A page address from a name: "iPhone made easy" is "iphone-made-easy". */
export const slugify = name =>
    String(name)
        .toLowerCase()
        .replaceAll(/[^a-z0-9]+/g, '-')
        .replaceAll(/^-|-$/g, '');

/**
 * @param {number} priceCents
 * @returns {string} "$60", "$12.50", or "Free" for nothing
 */
export function formatPrice(priceCents) {
    if (priceCents === 0) return 'Free';
    const dollars = priceCents / 100;
    return `$${Number.isInteger(dollars) ? dollars : dollars.toFixed(2)}`;
}

/**
 * @param {number} minutes
 * @returns {string} "30 minutes", "1 hour", "1½ hours", "1 hour 45 minutes"
 */
export function formatDuration(minutes) {
    const hours = Math.floor(minutes / 60);
    const rest = minutes % 60;
    if (hours === 0) return `${rest} minutes`;
    if (rest === 0) return hours === 1 ? '1 hour' : `${hours} hours`;
    if (rest === 30) return `${hours}½ hours`;
    return `${hours === 1 ? '1 hour' : `${hours} hours`} ${rest} minutes`;
}

/** "17:00" as { text: "5", half: "pm" }; "10:30" as { text: "10:30", half: "am" }. */
function clock(time) {
    const [hour, minute] = time.split(':').map(Number);
    const twelve = hour % 12 === 0 ? 12 : hour % 12;
    return {
        text: minute === 0 ? `${twelve}` : `${twelve}:${time.split(':')[1]}`,
        half: hour < 12 ? 'am' : 'pm',
    };
}

/**
 * @param {string} opens - "17:00"
 * @param {string} closes - "21:00"
 * @returns {string} "5 to 9 pm", or "10 am to 10 pm" across noon
 */
export function formatTimeRange(opens, closes) {
    const from = clock(opens);
    const to = clock(closes);
    return from.half === to.half
        ? `${from.text} to ${to.text} ${to.half}`
        : `${from.text} ${from.half} to ${to.text} ${to.half}`;
}

/**
 * The week from Monday, with neighbouring days that keep the same hours joined.
 * @param {SquareHours[]} hours
 * @returns {{ days: string, hours: string, first: string, last: string, opens: string, closes: string }[]}
 */
export function formatHours(hours) {
    const sorted = [...hours].sort((a, b) => DAYS.indexOf(a.day) - DAYS.indexOf(b.day));
    const runs = [];
    for (const { day, opens, closes } of sorted) {
        const last = runs.at(-1);
        const follows =
            last &&
            last.opens === opens &&
            last.closes === closes &&
            DAYS.indexOf(day) === DAYS.indexOf(last.last) + 1;
        if (follows) last.last = day;
        else runs.push({ first: day, last: day, opens, closes });
    }
    return runs.map(run => ({
        ...run,
        days:
            run.first === run.last
                ? DAY_NAMES[run.first]
                : `${DAY_NAMES[run.first]} to ${DAY_NAMES[run.last]}`,
        hours: formatTimeRange(run.opens, run.closes),
    }));
}

/** Every day of a run of hours, as schema.org names them. */
export const daysOfRun = run =>
    DAYS.slice(DAYS.indexOf(run.first), DAYS.indexOf(run.last) + 1).map(day => DAY_NAMES[day]);

/**
 * One service as a page shows it.
 * @param {SquareService} square
 * @param {{ slug?: string, intro?: string, blocks?: Block[], link?: MoreLink }} written
 * @param {{ id: string, title: string }} group
 * @param {string} bookingServiceBase
 */
function serviceView(square, written, group, bookingServiceBase) {
    const slug = written.slug ?? slugify(square.name);
    return {
        id: square.id,
        variationId: square.variationId,
        slug,
        path: `${SERVICES_PATH}${slug}/`,
        name: square.name,
        summary: square.description,
        priceCents: square.priceCents,
        price: formatPrice(square.priceCents),
        durationMinutes: square.durationMinutes,
        duration: formatDuration(square.durationMinutes),
        bookingUrl: `${bookingServiceBase}${square.id}`,
        intro: written.intro ?? '',
        blocks: written.blocks ?? [],
        link: written.link ?? null,
        group: { id: group.id, title: group.title },
    };
}

/**
 * Joins the two files. A service Square has and this site has not written about yet is still
 * shown (under "More help", with Square's own words), so a new service can be booked from the
 * site the day it is added in Square; one written about here that Square no longer has is left
 * out. `unwritten` and `unsold` name both kinds, for the generator to report.
 *
 * @param {{ location: { phone: string, email: string, description: string, hours: SquareHours[] }, services: SquareService[] }} square - data/services.json
 * @param {object} written - services-data.json
 */
export function servicesView(square, written) {
    const { business } = written;
    const squareById = new Map(square.services.map(service => [service.id, service]));
    const writtenById = new Map(written.services.map(service => [service.id, service]));
    const placed = new Set();

    const groups = written.groups
        .map(group => ({
            id: group.id,
            title: group.title,
            summary: group.summary,
            link: group.link ?? null,
            services: group.services
                .filter(id => squareById.has(id))
                .map(id => {
                    placed.add(id);
                    return serviceView(
                        squareById.get(id),
                        writtenById.get(id) ?? {},
                        group,
                        business.bookingServiceBase
                    );
                }),
        }))
        .filter(group => group.services.length > 0);

    const more = { id: 'more', title: 'More help', summary: '', link: null };
    const unplaced = square.services.filter(service => !placed.has(service.id));
    if (unplaced.length > 0) {
        groups.push({
            ...more,
            services: unplaced.map(service =>
                serviceView(
                    service,
                    writtenById.get(service.id) ?? {},
                    more,
                    business.bookingServiceBase
                )
            ),
        });
    }

    return {
        published: written.published === true,
        business: {
            ...business,
            phone: square.location.phone,
            email: square.location.email,
            description: square.location.description,
            hours: formatHours(square.location.hours),
        },
        visits: written.visits,
        freeClass: { ...written.freeClass, path: `${SERVICES_PATH}${written.freeClass.slug}/` },
        groups,
        services: groups.flatMap(group => group.services),
        unwritten: square.services
            .filter(service => !writtenById.has(service.id))
            .map(service => service.name),
        unsold: written.services
            .filter(service => !squareById.has(service.id))
            .map(service => service.slug),
    };
}

/**
 * The service matching an id, a page slug or a name, ignoring case; else the one service whose name
 * contains it. Null when nothing, or more than one, matches. For the MCP and WebMCP tools.
 * @param {{ id: string, slug: string, name: string }[]} services - from servicesView
 * @param {unknown} wanted
 */
export function findService(services, wanted) {
    const key = String(wanted ?? '')
        .trim()
        .toLowerCase();
    if (!key) return null;
    const exact = services.find(
        service =>
            service.id.toLowerCase() === key ||
            service.slug === key ||
            service.name.toLowerCase() === key
    );
    if (exact) return exact;
    const partial = services.filter(service => service.name.toLowerCase().includes(key));
    return partial.length === 1 ? partial[0] : null;
}
