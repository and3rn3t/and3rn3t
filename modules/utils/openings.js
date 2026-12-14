/**
 * "Next opening: Tuesday at 6 pm" (#565 step 3): the words for a service's next open start time,
 * from the Worker's /api/openings (worker/square.js). In the business's time zone, since the visit
 * is in the Quad Cities whatever time zone the reader's device is set to.
 *
 * Pure (no DOM or network), so the tests can give it any moment.
 */

export const BUSINESS_TIMEZONE = 'America/Chicago';
const DAY_MS = 24 * 60 * 60 * 1000;

/** The parts of a moment in a time zone. */
function partsIn(date, timeZone) {
    const parts = new Intl.DateTimeFormat('en-US', {
        timeZone,
        weekday: 'long',
        month: 'long',
        day: 'numeric',
        year: 'numeric',
        hour: 'numeric',
        minute: '2-digit',
        hour12: true,
    }).formatToParts(date);
    const part = type => parts.find(candidate => candidate.type === type)?.value ?? '';
    return {
        weekday: part('weekday'),
        month: part('month'),
        day: part('day'),
        year: part('year'),
        hour: part('hour'),
        minute: part('minute'),
        half: part('dayPeriod').toLowerCase(),
    };
}

/** The calendar day of a moment in a time zone, as a number of days, for "today" and "tomorrow". */
function dayNumber(date, timeZone) {
    const { year, month, day } = partsIn(date, timeZone);
    return Math.round(Date.parse(`${month} ${day}, ${year} 12:00 UTC`) / DAY_MS);
}

/**
 * @param {string} start - an RFC 3339 time, e.g. "2026-12-16T00:00:00Z"
 * @param {number} [now]
 * @param {string} [timeZone]
 * @returns {string} "today at 6 pm", "tomorrow at 10:30 am", "Tuesday at 6 pm", or
 *   "Tuesday, December 22 at 6 pm" a week or more away; '' for a time that is not one
 */
export function formatOpening(start, now = Date.now(), timeZone = BUSINESS_TIMEZONE) {
    const date = new Date(start);
    if (Number.isNaN(date.getTime())) return '';
    const parts = partsIn(date, timeZone);
    const time = `${parts.hour}${parts.minute === '00' ? '' : `:${parts.minute}`} ${parts.half}`;
    const days = dayNumber(date, timeZone) - dayNumber(new Date(now), timeZone);
    if (days <= 0) return `today at ${time}`;
    if (days === 1) return `tomorrow at ${time}`;
    if (days < 7) return `${parts.weekday} at ${time}`;
    return `${parts.weekday}, ${parts.month} ${parts.day} at ${time}`;
}

/**
 * The line a service shows, or null when there is nothing worth saying (not checked, or no
 * opening in the next two weeks: the phone number is right there for that).
 * @param {{ next?: string | null } | undefined} opening
 * @param {number} [now]
 * @param {string} [timeZone]
 * @returns {string | null}
 */
export function openingLine(opening, now = Date.now(), timeZone = BUSINESS_TIMEZONE) {
    if (!opening?.next) return null;
    const when = formatOpening(opening.next, now, timeZone);
    return when ? `Next opening: ${when}` : null;
}

/**
 * The soonest opening of any service that has not passed, as an opening of its own.
 * @param {Record<string, { next?: string | null, starts?: string[] }>} services - /api/openings' services
 * @param {number} [now]
 * @returns {{ next: string | null }}
 */
export function soonestOpening(services, now = Date.now()) {
    const times = Object.values(services ?? {})
        .flatMap(opening => opening?.starts ?? (opening?.next ? [opening.next] : []))
        .filter(start => Date.parse(start) > now)
        .sort((a, b) => Date.parse(a) - Date.parse(b));
    return { next: times[0] ?? null };
}
