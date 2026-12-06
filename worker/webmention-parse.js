/**
 * Reading a Webmention's source page (#457): does it link to the post, and what does it say? A
 * small microformats2 reader, enough for the common h-entry: its author (p-author, an h-card or
 * plain text), its words (e-content, else p-content, else p-summary), when (dt-published), and
 * what kind of mention it is (u-like-of, u-repost-of, u-in-reply-to pointing at the post).
 *
 * The page is a stranger's HTML, so nothing from it is kept as markup: only short plain text and
 * http(s) addresses. Pure functions, no Workers APIs, so tests can run them in Node.
 */

export const MAX_CONTENT = 280;
const MAX_NAME = 80;

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', '#39': "'" };

/** Character references decoded; an unknown named one is left as written. */
export function decodeEntities(text) {
    return text
        .replace(/&#(\d+);/g, (_, n) => safeCodePoint(Number(n)))
        .replace(/&#x([0-9a-f]+);/gi, (_, n) => safeCodePoint(Number.parseInt(n, 16)))
        .replace(/&([a-z]+);/gi, (match, name) => ENTITIES[name.toLowerCase()] ?? match);
}

const safeCodePoint = n => (n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : '');

/** Tags removed until none is left, then entities decoded and white space collapsed. */
export function plainText(html) {
    let text = html.replace(/<(script|style)\b[\s\S]*?<\/\1\s*>/gi, ' ');
    let previous;
    do {
        previous = text;
        text = text.replace(/<[^<>]*>/g, ' ');
    } while (text !== previous);
    return decodeEntities(text).replace(/\s+/g, ' ').trim();
}

const clip = (text, max) => (text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text);

/** An http(s) address, resolved against the page, or null. */
function httpUrl(href, base) {
    try {
        const url = new URL(decodeEntities(href), base);
        return url.protocol === 'https:' || url.protocol === 'http:' ? url.href : null;
    } catch {
        return null;
    }
}

/** The value of one attribute in a tag's attribute text, or undefined. */
function attribute(attributes, name) {
    const match = new RegExp(
        `(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'>]+))`,
        'i'
    ).exec(attributes);
    return match ? (match[1] ?? match[2] ?? match[3]) : undefined;
}

/**
 * Every start tag, with where it starts and ends, its name, attributes and classes.
 * @param {string} html
 */
function tags(html) {
    return [...html.matchAll(/<([a-z][a-z0-9-]*)\b([^>]*)>/gi)].map(match => ({
        start: match.index,
        end: match.index + match[0].length,
        name: match[1].toLowerCase(),
        attributes: match[2],
        classes: (attribute(match[2], 'class') ?? '').split(/\s+/).filter(Boolean),
    }));
}

const VOID = new Set(['img', 'br', 'hr', 'input', 'meta', 'link', 'source', 'area', 'wbr']);

/** The inner HTML of the element whose start tag is `tag`, counting nested tags of its name. */
function innerHtml(html, tag) {
    if (VOID.has(tag.name)) return '';
    const pattern = new RegExp(`<(/?)${tag.name}\\b[^>]*>`, 'gi');
    pattern.lastIndex = tag.end;
    let depth = 1;
    for (let match = pattern.exec(html); match; match = pattern.exec(html)) {
        depth += match[1] ? -1 : 1;
        if (depth === 0) return html.slice(tag.end, match.index);
    }
    return html.slice(tag.end);
}

/** HTML without its comments, removed until none is left (`<!<!-- -->-- -->` leaves no comment). */
function withoutComments(html) {
    let text = html;
    let previous;
    do {
        previous = text;
        text = text.replace(/<!--[\s\S]*?-->/g, '');
    } while (text !== previous);
    return text;
}

/** Two addresses are the same target if they differ only in a trailing slash or a fragment. */
export function sameTarget(a, b) {
    const norm = url => {
        try {
            const parsed = new URL(url);
            parsed.hash = '';
            return parsed.href.replace(/\/$/, '');
        } catch {
            return url;
        }
    };
    return norm(a) === norm(b);
}

/**
 * @param {string} html - the source page
 * @param {string} source - its address (for relative links)
 * @param {string} target - the post it should link to
 * @returns {{ links: boolean, kind: 'reply' | 'like' | 'repost' | 'mention', authorName: string | null, authorUrl: string | null, content: string | null, published: string | null }}
 */
export function parseSource(html, source, target) {
    const markup = withoutComments(html);
    const all = tags(markup);
    const hrefOf = tag => httpUrl(attribute(tag.attributes, 'href') ?? '', source);

    const links = all.some(tag => {
        if (tag.name !== 'a' && tag.name !== 'link') return false;
        const href = hrefOf(tag);
        return href !== null && sameTarget(href, target);
    });

    // The first h-entry, or the whole page when there is none
    const entryTag = all.find(tag => tag.classes.includes('h-entry'));
    const scope = entryTag ? innerHtml(markup, entryTag) : markup;
    const inScope = tags(scope);
    const first = (...names) => inScope.find(tag => names.some(name => tag.classes.includes(name)));

    let kind = 'mention';
    for (const [name, value] of [
        ['u-in-reply-to', 'reply'],
        ['u-like-of', 'like'],
        ['u-repost-of', 'repost'],
    ]) {
        const pointsHere = inScope.some(
            tag => tag.classes.includes(name) && sameTarget(hrefOf(tag) ?? '', target)
        );
        if (pointsHere) {
            kind = value;
            break;
        }
    }

    let authorName = null;
    let authorUrl = null;
    const authorTag = first('p-author', 'u-author');
    if (authorTag) {
        const inner = innerHtml(scope, authorTag);
        const card = tags(inner);
        const nameTag = card.find(tag => tag.classes.includes('p-name'));
        const urlTag = card.find(tag => tag.classes.includes('u-url'));
        authorName = plainText(nameTag ? innerHtml(inner, nameTag) : inner) || null;
        const ownHref = authorTag.name === 'a' ? hrefOf(authorTag) : null;
        authorUrl = (urlTag && hrefOf(urlTag)) || ownHref;
    }

    const contentTag = first('e-content', 'p-content', 'p-summary');
    const content = contentTag ? plainText(innerHtml(scope, contentTag)) : '';

    const publishedTag = first('dt-published');
    const published = publishedTag
        ? (attribute(publishedTag.attributes, 'datetime') ??
              plainText(innerHtml(scope, publishedTag))) ||
          null
        : null;

    return {
        links,
        kind,
        authorName: authorName ? clip(authorName, MAX_NAME) : null,
        authorUrl,
        content: content ? clip(content, MAX_CONTENT) : null,
        published: published ? published.slice(0, 40) : null,
    };
}
