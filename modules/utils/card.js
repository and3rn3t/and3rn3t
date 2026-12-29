/**
 * /card/, the page the printed business card's QR code opens: what the page, the Worker and the
 * tests share. Which addresses mean "scanned", what is counted, and the words that depend on the
 * moment (the greeting, and whether now is a good time to call).
 *
 * Pure (no DOM or network), so the tests can give it any moment and the Worker can import it.
 */

export const CARD_PATH = '/card/';
/** The contact file "Save my number" opens. */
export const CONTACT_PATH = `${CARD_PATH}matt-anderson.vcf`;

/**
 * The address in the printed QR code. In capitals on purpose: a QR code packs capitals, digits and a
 * few marks into fewer squares than lowercase, so HTTPS://ANDERNET.DEV/CARD fits the size the
 * homepage's address needed, with the same tolerance for scuffs. It also tells a scan of the printed
 * card apart from a visit by a shared link, which is lowercase.
 */
export const PRINTED_PATHS = new Set(['/CARD', '/CARD/']);

/** What the page counts. The Worker ignores any other name. */
export const CARD_EVENTS = new Set([
    'scan', // opened from the printed card
    'open', // opened any other way: a shared link, a typed address
    'save',
    'call',
    'text',
    'email',
    'book',
    'flip',
    'share',
    'topic',
    'quote',
    'surprise',
]);

/** The extra word an event may carry: a first or repeat visit, or which question was opened. */
export const CARD_DETAILS = {
    scan: ['first', 'again'],
    open: ['first', 'again'],
    topic: ['passwords', 'scams', 'phone', 'new-phone', 'ai', 'other', 'build'],
};

/** The fourth Thursday of November. */
const isThanksgiving = date =>
    date.getMonth() === 10 && date.getDay() === 4 && date.getDate() >= 22 && date.getDate() <= 28;

/** A greeting for a few days of the year, or null. */
function holiday(date) {
    const day = `${date.getMonth() + 1}-${date.getDate()}`;
    if (day === '1-1') return 'Happy New Year';
    if (day === '7-4') return 'Happy Fourth of July';
    if (day === '10-31') return 'Happy Halloween';
    if (isThanksgiving(date)) return 'Happy Thanksgiving';
    if (['12-24', '12-25', '12-26'].includes(day)) return 'Happy holidays';
    return null;
}

/**
 * The greeting, by the visitor's own clock.
 * @param {Date} now
 * @param {{ returning?: boolean }} [visitor] - whether this phone has opened the page before
 * @returns {string}
 */
export function greeting(now, { returning = false } = {}) {
    const special = holiday(now);
    if (special) return `${special}, neighbor!`;
    if (returning) return 'Welcome back, neighbor!';
    const hour = now.getHours();
    if (hour < 5 || hour >= 22) return 'Hello there, night owl!';
    if (hour < 12) return 'Good morning, neighbor!';
    if (hour < 17) return 'Good afternoon, neighbor!';
    return 'Good evening, neighbor!';
}

/** The day ("MON") and the minutes since midnight in a time zone. */
function clockIn(now, timeZone) {
    const parts = new Intl.DateTimeFormat('en-US', {
        timeZone,
        weekday: 'short',
        hour: '2-digit',
        minute: '2-digit',
        hourCycle: 'h23',
    }).formatToParts(now);
    const part = type => parts.find(candidate => candidate.type === type)?.value ?? '';
    return {
        day: part('weekday').toUpperCase(),
        minutes: Number(part('hour')) * 60 + Number(part('minute')),
    };
}

const minutesOf = time => {
    const [hour, minute] = time.split(':').map(Number);
    return hour * 60 + minute;
};

/**
 * Whether now is a good time to call, in the business's time zone: the visit is in the Quad Cities
 * wherever the phone is.
 * @param {{ day: string, opens: string, closes: string, range: string, until: string }[]} hours
 *   the week's hours, with their words ("5 to 9 pm", "9 pm") already written by the generator
 * @param {Date} now
 * @param {string} timeZone
 * @returns {string}
 */
export function hoursLine(hours, now, timeZone) {
    const { day, minutes } = clockIn(now, timeZone);
    const today = hours.find(entry => entry.day === day);
    if (today && minutes >= minutesOf(today.opens) && minutes < minutesOf(today.closes)) {
        return `My hours today run until ${today.until}, so now's a great time to call.`;
    }
    if (today && minutes < minutesOf(today.opens)) {
        return `My hours today are ${today.range}. Text or email me any time.`;
    }
    return "I'm done for today, but text or email me any time and I'll get back to you.";
}
