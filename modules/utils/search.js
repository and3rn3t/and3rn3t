/**
 * Full-content search for the command palette (#408): a small BM25 over the build-time
 * search-index.json (scripts/search-index.mjs), with no dependency and no model.
 *
 * Each entry's title counts three times, its summary twice and its terms (headings, tags and
 * body words) once. The last word of the query also matches as a prefix, so results show up
 * while the visitor is still typing it.
 */

/** @typedef {{ id: string, kind: 'post' | 'project', url: string, title: string, summary: string, terms: string }} SearchEntry */
/** @typedef {{ entry: SearchEntry, score: number }} SearchHit */

// Words too common to tell two pages apart
const STOPWORDS = new Set(
    (
        'a about after again all also an and any are as at be because been before being but by can ' +
        'could did do does doing done each even every for from get gets got had has have having he her ' +
        'here him his how i if in into is it its just like made make makes many may me more most much ' +
        'my no not now of off on once one only or other our out over own same she should so some such ' +
        'than that the their them then there these they this those through to too under until up us ' +
        'use used uses using very was way we were what when where which while who why will with would ' +
        'you your'
    ).split(' ')
);

const FIELD_WEIGHTS = { title: 3, summary: 2, terms: 1 };
const K1 = 1.2;
const B = 0.75;
// A prefix match on the last word counts a little less than the whole word
const PREFIX_FACTOR = 0.8;
const MIN_PREFIX = 2;

/** A light plural fold, so "posts" finds "post"; applied to the index and the query alike. */
const fold = word =>
    word.length > 4 && word.endsWith('s') && !word.endsWith('ss') ? word.slice(0, -1) : word;

/**
 * Lower-cased words of two or more letters or digits, without stopwords, plurals folded.
 * @param {string} text
 * @returns {string[]}
 */
export function tokenize(text) {
    return String(text ?? '')
        .toLowerCase()
        .normalize('NFKD')
        .replace(/\p{M}/gu, '')
        .split(/[^\p{L}\p{N}]+/u)
        .filter(word => word.length >= 2 && !STOPWORDS.has(word))
        .map(fold);
}

/**
 * @param {SearchEntry[]} entries
 * @returns {{ search: (query: string, limit?: number) => SearchHit[] }}
 */
export function createSearch(entries) {
    const docs = entries.map(entry => {
        /** @type {Map<string, number>} */
        const weights = new Map();
        let length = 0;
        for (const [field, weight] of Object.entries(FIELD_WEIGHTS)) {
            for (const word of tokenize(entry[field])) {
                weights.set(word, (weights.get(word) ?? 0) + weight);
                length += weight;
            }
        }
        return { entry, weights, length };
    });
    const averageLength = docs.reduce((sum, doc) => sum + doc.length, 0) / (docs.length || 1);

    /** @type {Map<string, number>} */
    const documentFrequency = new Map();
    for (const doc of docs) {
        for (const word of doc.weights.keys()) {
            documentFrequency.set(word, (documentFrequency.get(word) ?? 0) + 1);
        }
    }
    const vocabulary = [...documentFrequency.keys()];

    const idf = word => {
        const df = documentFrequency.get(word) ?? 0;
        return Math.log(1 + (docs.length - df + 0.5) / (df + 0.5));
    };

    const termScore = (doc, word) => {
        const tf = doc.weights.get(word);
        if (!tf) return 0;
        const norm = K1 * (1 - B + (B * doc.length) / averageLength);
        return (idf(word) * tf * (K1 + 1)) / (tf + norm);
    };

    /**
     * @param {string} query
     * @param {number} [limit]
     * @returns {SearchHit[]}
     */
    const search = (query, limit = 8) => {
        const words = tokenize(query);
        if (words.length === 0) return [];
        const last = words.at(-1);
        const expansions =
            last.length >= MIN_PREFIX
                ? vocabulary.filter(word => word !== last && word.startsWith(last))
                : [];

        return docs
            .map(doc => {
                let score = 0;
                for (const word of words.slice(0, -1)) score += termScore(doc, word);
                // The last word: the whole word, or the best of the words it begins
                const prefixBest = Math.max(
                    0,
                    ...expansions.map(word => termScore(doc, word) * PREFIX_FACTOR)
                );
                score += Math.max(termScore(doc, last), prefixBest);
                return { entry: doc.entry, score };
            })
            .filter(hit => hit.score > 0)
            .sort((a, b) => b.score - a.score)
            .slice(0, limit);
    };

    return { search };
}
