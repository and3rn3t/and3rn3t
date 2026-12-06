/**
 * The palette's full-content search (#408): the ranker, the build-time index, its size budget
 * and its score on the eval:ask questions.
 */
import { readFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';

import { createSearch, tokenize } from '../../modules/utils/search.js';
import { buildSearchIndex, termsOf } from '../../scripts/search-index.mjs';
import { evaluateSearch } from '../../scripts/eval-search.mjs';

const KB = 1024;
const read = file => JSON.parse(readFileSync(file, 'utf8'));

const entry = (id, title, summary = '', terms = '') => ({
    id,
    kind: 'post',
    url: `/posts/${id}/`,
    title,
    summary,
    terms,
});

describe('tokenize', () => {
    it('lower-cases, splits on punctuation, drops stopwords and one-letter words', () => {
        expect(tokenize('How the Worker caches GitHub-activity, a lot.')).toEqual([
            'worker',
            'cache',
            'github',
            'activity',
            'lot',
        ]);
    });

    it('folds plurals and accents the same way on both sides', () => {
        expect(tokenize('Posts résumé glass')).toEqual(['post', 'resume', 'glass']);
    });
});

describe('createSearch', () => {
    const { search } = createSearch([
        entry('a', 'Raspberry Pi kiosk', 'A family organiser', 'chores calendar'),
        entry('b', 'Night sky alerts', 'Celestial events', 'raspberry telescope'),
        entry('c', 'Network monitor', 'UniFi traffic', 'packets durable objects'),
    ]);

    it('ranks a title match above a body match', () => {
        expect(search('raspberry').map(hit => hit.entry.id)).toEqual(['a', 'b']);
    });

    it('finds a page by a word only in its body', () => {
        expect(search('packets')[0].entry.id).toBe('c');
    });

    it('matches the last word as a prefix while it is being typed', () => {
        expect(search('telesc')[0].entry.id).toBe('b');
    });

    it('returns nothing for stopwords, empty input or unknown words', () => {
        expect(search('the and of')).toEqual([]);
        expect(search('')).toEqual([]);
        expect(search('xqzwfbnm')).toEqual([]);
    });

    it('honours the limit', () => {
        expect(search('raspberry', 1)).toHaveLength(1);
    });
});

describe('termsOf', () => {
    it('puts priority words first, then body words by count, without title words', () => {
        expect(termsOf(['Edge AI'], 'cache cache worker title', ['Title'])).toBe(
            'edge ai cache worker'
        );
    });
});

describe('search-index.json', () => {
    const posts = read('posts-data.json').posts;
    const projects = read('projects-data.json').projects;

    it('is what the generator writes from the data files', () => {
        expect(read('search-index.json')).toEqual(buildSearchIndex({ posts, projects }));
    });

    it('has one entry per post and per curated project, with unique ids', () => {
        const { entries } = read('search-index.json');
        expect(entries).toHaveLength(posts.length + projects.length);
        expect(new Set(entries.map(e => e.id)).size).toBe(entries.length);
    });

    it('stays under 15 KB gzipped', () => {
        const gzip = gzipSync(readFileSync('search-index.json'), { level: 9 }).length;
        expect(gzip, `${(gzip / KB).toFixed(1)} KB gzipped`).toBeLessThanOrEqual(15 * KB);
    });

    it('finds a post by a word only in its body', () => {
        const { search } = createSearch(read('search-index.json').entries);
        expect(search('turnstile')[0]?.entry.id).toBe('post:how-this-site-works');
    });

    it('puts the expected page in the top 3 for at least 10 of the eval:ask questions', () => {
        const { hits, total } = evaluateSearch(read('projects-data.json'), read('posts-data.json'));
        expect(total).toBeGreaterThanOrEqual(13);
        expect(hits, `${hits}/${total}`).toBeGreaterThanOrEqual(10);
    });
});
