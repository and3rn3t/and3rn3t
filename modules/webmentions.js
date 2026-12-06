/**
 * Newer Webmentions under a post (#457): the page was built with the verified mentions it had
 * then (scripts/templates/mentions.mjs); this asks the Worker for the list now and, if it has
 * more, redraws it the same way. Built with DOM nodes and textContent only: a mention is someone
 * else's words.
 */

const KIND_LABEL = {
    reply: 'replied',
    like: 'liked this',
    repost: 'shared this',
    mention: 'mentioned this',
};
const REL = 'nofollow ugc noopener';
const DATE = new Intl.DateTimeFormat('en-GB', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC',
});

const hostOf = url => {
    try {
        return new URL(url).hostname.replace(/^www\./, '');
    } catch {
        return url;
    }
};
const safeHref = url => (/^https?:\/\//i.test(url ?? '') ? url : null);

function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
}

function link(href, text, className = 'link') {
    const anchor = el('a', className, text);
    anchor.href = href;
    anchor.rel = REL;
    return anchor;
}

/** One mention as a list item, the same markup the template writes. */
export function mentionItem(mention) {
    const item = el('li', 'mention');
    const head = el('p', 'mention__head');
    const who = mention.author?.name || hostOf(mention.source);
    const whoHref = safeHref(mention.author?.url) ?? safeHref(mention.source);
    head.append(whoHref ? link(whoHref, who) : who, ' ');
    head.append(el('span', 'mention__kind', KIND_LABEL[mention.kind] ?? KIND_LABEL.mention));
    const date = (mention.published ?? mention.verified ?? '').slice(0, 10);
    if (/^\d{4}-\d{2}-\d{2}$/.test(date)) {
        const time = el('time', '', DATE.format(new Date(`${date}T00:00:00Z`)));
        time.dateTime = date;
        head.append(' · ', time);
    }
    item.append(head);
    if (mention.content) item.append(el('p', 'mention__content', mention.content));
    const source = safeHref(mention.source);
    if (source) item.append(link(source, `Read it on ${hostOf(source)}`, 'link mention__source'));
    return item;
}

/** The section's own stylesheet, which a page built with no mentions has not loaded. */
function ensureStyles() {
    if (document.querySelector('link[href="/styles/mentions.css"]')) return;
    const sheet = document.createElement('link');
    sheet.rel = 'stylesheet';
    sheet.href = '/styles/mentions.css';
    document.head.append(sheet);
}

export async function initWebmentions() {
    const section = document.querySelector('[data-mentions]');
    if (!section) return;
    const target = section.dataset.mentions;
    const response = await fetch(`/api/webmentions?target=${encodeURIComponent(target)}`);
    if (!response.ok) return;
    const { mentions } = await response.json();
    if (!Array.isArray(mentions) || mentions.length <= Number(section.dataset.count)) return;
    ensureStyles();
    section.querySelector('.mentions__list').replaceChildren(...mentions.map(mentionItem));
    section.dataset.count = String(mentions.length);
    section.hidden = false;
}
