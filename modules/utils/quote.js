/**
 * The ballpark estimate on /quote/: what a website or a small app is likely to cost, from the
 * choices in the form. Every number comes from the `quote` part of business-data.json (the hourly
 * rate, and a low and a high count of hours for each kind of project and each extra), so a price
 * changes there, never here.
 *
 * Pure (no page or network access): the site generator renders the estimate the page starts with,
 * the page's script (modules/quote-page.js) reworks it as choices change, and the tests check both
 * against the same function.
 */

/** @typedef {[number, number]} Hours - the fewest and the most hours a piece of work takes */
/** @typedef {{ id: string, name: string, note?: string, hours?: Hours, per?: 'page', row?: string, ongoing?: string, asks?: string, rush?: boolean }} Option */
/** @typedef {{ legend?: string, label: string, many?: boolean, start?: string, options: Option[] }} Group */
/** @typedef {{ id: string, name: string, note: string, base: Hours, per: Hours, unit: string, size: number, min: number, max: number, help: string, products?: boolean, asks?: string, ongoing?: string }} ProjectType */
/** @typedef {{ rate: number, hoursPerWeek: number, carePlan: number, rushPercent: number, productHours: Hours }} Pricing */
/** @typedef {{ pricing: Pricing, ongoing: string[], types: ProjectType[], groups: Record<string, Group>, budgets: { value: string, label: string }[] }} Quote */
/** @typedef {{ type?: string, size?: string | number, products?: string | number, budget?: string, date?: string } & Record<string, string | string[] | number | undefined>} Answers */

/** The products a store starts with, and the most the form counts. */
export const START_PRODUCTS = 5;
const MOST_PRODUCTS = 100;
/** A total is rounded to the nearest $50; one line of the breakdown to the nearest $5. */
const TOTAL_STEP = 50;
const ROW_STEP = 5;

const clamp = (value, low, high) => Math.min(high, Math.max(low, value));
const roundTo = (amount, step) => Math.round(amount / step) * step;
const whole = value => Number.parseInt(value, 10);

/** @returns {string} "$1,250" */
export const money = amount => `$${Math.round(amount).toLocaleString('en-US')}`;

/** A low and a high as one phrase: "$900 to $1,500", or "$900" when they meet. */
export const span = (low, high, format = String) =>
    low === high ? format(low) : `${format(low)} to ${format(high)}`;

/** "pages" for 4, "page" for 1. */
const counted = (count, unit) => `${count} ${count === 1 ? unit.replace(/s$/, '') : unit}`;

/** The options picked in one group: one for a group of radio buttons, any number for checkboxes. */
function picked(group, answer) {
    const ids = new Set([answer ?? []].flat());
    return group.options.filter(option => ids.has(option.id));
}

/**
 * What the form starts with: the first kind of project at its usual size, and each group's
 * `start` option.
 * @param {Quote} quote
 * @returns {Answers}
 */
export function startAnswers(quote) {
    const [type] = quote.types;
    const answers = { type: type.id, size: type.size, products: START_PRODUCTS, budget: '' };
    for (const [id, group] of Object.entries(quote.groups)) {
        answers[id] = group.many ? [] : group.start;
    }
    return answers;
}

/**
 * What an extra adds, as the form shows it beside the choice: "adds $150 to $225", or "adds $25
 * to $40 a page". Nothing for a choice that adds no work.
 * @param {Quote} quote
 * @param {Option} option
 * @returns {string}
 */
export function optionHint(quote, option) {
    if (!option.hours || option.hours[1] === 0) return '';
    const [low, high] = option.hours.map(hours => roundTo(hours * quote.pricing.rate, ROW_STEP));
    return `adds ${span(low, high, money)}${option.per === 'page' ? ' a page' : ''}`;
}

/**
 * @param {Quote} quote
 * @param {Answers} answers
 */
export function estimate(quote, answers) {
    const { pricing } = quote;
    const type = quote.types.find(candidate => candidate.id === answers.type) ?? quote.types[0];
    const size = clamp(whole(answers.size) || type.size, type.min, type.max);
    const products = type.products
        ? clamp(whole(answers.products) || START_PRODUCTS, 1, MOST_PRODUCTS)
        : 0;
    // Work that is done once for each page: an app's screens count as half as many pages
    const pages = type.unit === 'pages' ? size : Math.max(1, Math.ceil(size / 2));

    const chosen = Object.entries(quote.groups).flatMap(([id, group]) =>
        picked(group, answers[id])
    );
    const rush = chosen.some(option => option.rush);
    const rate = pricing.rate * (rush ? 1 + pricing.rushPercent / 100 : 1);

    const rows = [];
    const add = (label, hours, times = 1) => {
        if (!hours || hours[1] === 0) return;
        const [lowHours, highHours] = hours.map(count => count * times);
        const [low, high] = [lowHours, highHours].map(count => roundTo(count * rate, ROW_STEP));
        rows.push({ label, lowHours, highHours, low, high, cost: span(low, high, money) });
    };
    add(`${type.name}: planning, setup, testing and launch`, type.base);
    add(counted(size, type.unit), type.per, size);
    if (products > 0) add(counted(products, 'products'), pricing.productHours, products);
    for (const option of chosen) {
        add(option.row ?? option.name, option.hours, option.per === 'page' ? pages : 1);
    }

    const lowHours = rows.reduce((total, row) => total + row.lowHours, 0);
    const highHours = rows.reduce((total, row) => total + row.highHours, 0);
    const low = roundTo(lowHours * rate, TOTAL_STEP);
    const high = roundTo(highHours * rate, TOTAL_STEP);

    // One more week than the work takes, for the client's feedback; a rush about halves the wait
    const weeksFor = hours => Math.max(1, Math.ceil(hours / pricing.hoursPerWeek) + 1);
    let lowWeeks = weeksFor(lowHours);
    let highWeeks = Math.max(lowWeeks, weeksFor(highHours));
    if (rush) {
        lowWeeks = Math.max(1, Math.ceil(lowWeeks / 2));
        highWeeks = Math.max(lowWeeks, Math.ceil(highWeeks / 2));
    }

    const fill = text =>
        text
            .replaceAll('{rate}', money(pricing.rate))
            .replaceAll('{carePlan}', money(pricing.carePlan));
    const ongoing = [
        ...new Set(
            [...quote.ongoing, type.ongoing, ...chosen.map(option => option.ongoing)]
                .filter(Boolean)
                .map(fill)
        ),
    ];

    const budget = whole(answers.budget) || 0;

    return {
        type,
        size,
        products,
        rows,
        rush,
        rushNote: rush ? `Rush add-on (${pricing.rushPercent}%) is included` : '',
        low,
        high,
        price: span(low, high, money),
        hours: span(Math.round(lowHours), Math.round(highHours)),
        weeks:
            lowWeeks === highWeeks
                ? `about ${lowWeeks} week${lowWeeks === 1 ? '' : 's'}`
                : `${lowWeeks} to ${highWeeks} weeks`,
        ongoing,
        overBudget: budget > 0 && budget < low,
        fine: `This is a ballpark, not a quote. It's based on ${money(pricing.rate)} an hour and the choices above. Your written quote after we talk is the real price.`,
    };
}

/** The estimate in one line, as it is sent with the form. */
export const estimateLine = result =>
    `${result.price} (about ${result.hours} hours, ready in ${result.weeks})`;

/**
 * The choices in plain words, as they are sent with the form: one line for each question, by the
 * names the form shows (the fields themselves carry short codes).
 * @param {Quote} quote
 * @param {Answers} answers
 * @returns {string}
 */
export function summarize(quote, answers) {
    const result = estimate(quote, answers);
    const { type } = result;
    const lines = [
        `Project: ${type.name}`,
        `Size: ${counted(result.size, type.unit)}${
            result.products ? `, ${counted(result.products, 'products')}` : ''
        }`,
    ];
    for (const [id, group] of Object.entries(quote.groups)) {
        const options = picked(group, answers[id]);
        const names = options.map(option => option.name).join(', ') || 'none picked';
        const asksDate = options.some(option => option.asks === 'date') && answers.date;
        lines.push(`${group.label}: ${names}${asksDate ? ` (${answers.date})` : ''}`);
    }
    const budget = quote.budgets.find(option => option.value === (answers.budget ?? ''));
    lines.push(
        `Budget: ${budget?.label ?? quote.budgets[0].label}`,
        `Ballpark estimate: ${estimateLine(result)}`
    );
    return lines.join('\n');
}
