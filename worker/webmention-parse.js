/**
 * Reading a Webmention's source page (#457): does it link to the post, and what does it say? A
 * small microformats2 reader, enough for the common h-entry: its author (p-author, an h-card or
 * plain text), its words (e-content, else p-content, else p-summary), when (dt-published), and
 * what kind of mention it is (u-like-of, u-repost-of, u-in-reply-to pointing at the post).
 *
 * The page is a stranger's HTML, so nothing from it is kept as markup: only short plain text and
 * http(s) addresses. And it is read in one pass that never backtracks (`tokenize`): a regular
 * expression over the whole page can take time that grows with the square of its length on HTML
 * that opens something and never closes it, and the Worker runs this in a cron with a CPU limit
 * (#475). Pure functions, no Workers APIs, so tests can run them in Node.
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

/** The value of one attribute in a tag's attribute text, or undefined. */
function attribute(attributes, name) {
    const match = new RegExp(
        `(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'>]+))`,
        'i'
    ).exec(attributes);
    return match ? (match[1] ?? match[2] ?? match[3]) : undefined;
}

/** Elements whose text is not text: skipped to their end tag. */
const RAW_TEXT = new Set(['script', 'style']);
const TAG_NAME = /[a-z][a-z0-9-]*/iy;

/**
 * @typedef {{ kind: 'tag', start: number, end: number, name: string, closing: boolean,
 *   attributes: string, classes: string[] } | { kind: 'skip', start: number, end: number }} Token
 */

/**
 * Every tag in the page, start and end, in order, plus the stretches that are not text (comments,
 * and the insides of <script> and <style>). One pass: each search starts where the last one
 * ended, so the time is linear in the length of the page whatever it holds. A comment or a
 * <script> that is never closed runs to the end of the page, as it does in a browser; so does a
 * `<` with no `>` after it.
 * @param {string} html
 * @returns {Token[]}
 */
export function tokenize(html) {
    const tokens = [];
    const lower = html.toLowerCase();
    let at = 0;
    while (at < html.length) {
        const open = html.indexOf('<', at);
        if (open === -1) break;
        if (html.startsWith('<!--', open)) {
            const close = html.indexOf('-->', open + 4);
            const end = close === -1 ? html.length : close + 3;
            tokens.push({ kind: 'skip', start: open, end });
            at = end;
            continue;
        }
        const closing = html[open + 1] === '/';
        TAG_NAME.lastIndex = open + (closing ? 2 : 1);
        const name = TAG_NAME.exec(html)?.[0];
        if (!name) {
            at = open + 1;
            continue;
        }
        const gt = html.indexOf('>', TAG_NAME.lastIndex);
        if (gt === -1) break;
        const attributes = closing ? '' : html.slice(TAG_NAME.lastIndex, gt);
        const tag = name.toLowerCase();
        tokens.push({
            kind: 'tag',
            start: open,
            end: gt + 1,
            name: tag,
            closing,
            attributes,
            classes: (attribute(attributes, 'class') ?? '').split(/\s+/).filter(Boolean),
        });
        at = gt + 1;
        if (!closing && RAW_TEXT.has(tag)) {
            const endTag = lower.indexOf(`</${tag}`, at);
            const end = endTag === -1 ? html.length : endTag;
            tokens.push({ kind: 'skip', start: at, end });
            at = end;
        }
    }
    return tokens;
}

/** The start tags only. */
const startTags = tokens => tokens.filter(token => token.kind === 'tag' && !token.closing);

/** Tags removed, comments and scripts dropped, entities decoded and white space collapsed. */
export function plainText(html) {
    const pieces = [];
    let from = 0;
    for (const token of tokenize(html)) {
        pieces.push(html.slice(from, token.start));
        from = token.end;
    }
    pieces.push(html.slice(from));
    return decodeEntities(pieces.join(' ')).replace(/\s+/g, ' ').trim();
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

const VOID = new Set(['img', 'br', 'hr', 'input', 'meta', 'link', 'source', 'area', 'wbr']);

/**
 * The inner HTML of the element that starts with `tag`, counting nested tags of its name. One walk
 * over the tokens after it.
 * @param {string} html
 * @param {Token[]} tokens - tokenize(html)
 * @param {Token} tag - one of them
 */
function innerHtml(html, tokens, tag) {
    if (VOID.has(tag.name)) return '';
    let depth = 1;
    for (let i = tokens.indexOf(tag) + 1; i < tokens.length; i++) {
        const token = tokens[i];
        if (token.kind !== 'tag' || token.name !== tag.name) continue;
        depth += token.closing ? -1 : 1;
        if (depth === 0) return html.slice(tag.end, token.start);
    }
    return html.slice(tag.end);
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
 * A tag that counts as the page linking somewhere: an <a>, or a <link> that is not the page naming
 * its own address (rel=canonical, which a page that is the target would have).
 */
function isLink(tag) {
    if (tag.name === 'a') return true;
    if (tag.name !== 'link') return false;
    const rel = (attribute(tag.attributes, 'rel') ?? '').toLowerCase().split(/\s+/);
    return !rel.includes('canonical');
}

/**
 * @param {string} html - the source page
 * @param {string} source - its address (for relative links)
 * @param {string} target - the post it should link to
 * @returns {{ links: boolean, kind: 'reply' | 'like' | 'repost' | 'mention', authorName: string | null, authorUrl: string | null, content: string | null, published: string | null }}
 */
export function parseSource(html, source, target) {
    const tokens = tokenize(html);
    const all = startTags(tokens);
    const hrefOf = tag => httpUrl(attribute(tag.attributes, 'href') ?? '', source);

    const links = all.some(tag => {
        if (!isLink(tag)) return false;
        const href = hrefOf(tag);
        return href !== null && sameTarget(href, target);
    });

    // The first h-entry, or the whole page when there is none
    const entryTag = all.find(tag => tag.classes.includes('h-entry'));
    const scope = entryTag ? innerHtml(html, tokens, entryTag) : html;
    const scopeTokens = entryTag ? tokenize(scope) : tokens;
    const inScope = entryTag ? startTags(scopeTokens) : all;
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
        const inner = innerHtml(scope, scopeTokens, authorTag);
        const innerTokens = tokenize(inner);
        const card = startTags(innerTokens);
        const nameTag = card.find(tag => tag.classes.includes('p-name'));
        const urlTag = card.find(tag => tag.classes.includes('u-url'));
        authorName = plainText(nameTag ? innerHtml(inner, innerTokens, nameTag) : inner) || null;
        const ownHref = authorTag.name === 'a' ? hrefOf(authorTag) : null;
        authorUrl = (urlTag && hrefOf(urlTag)) || ownHref;
    }

    const contentTag = first('e-content', 'p-content', 'p-summary');
    const content = contentTag ? plainText(innerHtml(scope, scopeTokens, contentTag)) : '';

    const publishedTag = first('dt-published');
    const published = publishedTag
        ? (attribute(publishedTag.attributes, 'datetime') ??
              plainText(innerHtml(scope, scopeTokens, publishedTag))) ||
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
