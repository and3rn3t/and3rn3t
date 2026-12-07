/**
 * The command palette's page search (#408), loaded the first time the palette opens: the
 * build-time search-index.json, ranked by modules/utils/search.js, turned into palette items.
 */

import { loadJSON } from './utils/data.js';
import { createSearch } from './utils/search.js';

// Below this many characters, a word search finds too much to be useful
const MIN_LENGTH = 3;
const LIMIT = 8;

/** @typedef {{ id: string, type: string, category: string, icon: string, title: string, subtitle: string, run: () => void }} PaletteItem */

/**
 * @returns {Promise<((query: string, listed: Set<string>, category: string) => PaletteItem[]) | null>}
 *   a matcher, or null if the index could not be loaded
 */
export async function loadPageSearch() {
    const index = await loadJSON('/search-index.json');
    if (!index?.entries) return null;
    const { search } = createSearch(index.entries);

    return (query, listed, category) => {
        if (query.trim().length < MIN_LENGTH) return [];
        return search(query, LIMIT)
            .map(({ entry }) => entry)
            .filter(entry => !listed.has(entry.id))
            .map(entry => ({
                id: entry.id,
                type: entry.kind,
                category: entry.kind === 'post' ? 'content' : 'projects',
                icon: entry.kind === 'post' ? 'file-alt' : 'code',
                title: entry.title,
                subtitle: entry.summary,
                run: () =>
                    entry.url.startsWith('/')
                        ? globalThis.location.assign(entry.url)
                        : globalThis.open(entry.url, '_blank', 'noopener'),
            }))
            .filter(item => category === 'all' || item.category === category);
    };
}
