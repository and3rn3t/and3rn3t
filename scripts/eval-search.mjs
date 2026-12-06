#!/usr/bin/env node
/**
 * How good is the palette's plain search (#408)? Runs the same questions as `pnpm eval:ask`
 * (scripts/eval-ask.mjs, built from the data files) through the build-time index and BM25
 * (modules/utils/search.js), and counts how often the expected page is in the top 3. No browser
 * and no model, so tests/unit/search.test.js runs it with a floor.
 *
 * Compare with the on-device ask's 12/13 (lab-data.json, `ask`).
 *
 * Usage: pnpm eval:search
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { buildQuestions } from './eval-ask.mjs';
import { buildSearchIndex } from './search-index.mjs';
import { createSearch } from '../modules/utils/search.js';

const ROOT = join(import.meta.dirname, '..');
const TOP = 3;

/**
 * @param {{ projects: object[] }} projectsData
 * @param {{ posts: object[] }} postsData
 * @returns {{ rows: { id: string, question: string, expect: string[], got: string[], hit: boolean }[], hits: number, total: number }}
 */
export function evaluateSearch(projectsData, postsData) {
  const { search } = createSearch(
    buildSearchIndex({ posts: postsData.posts, projects: projectsData.projects }).entries
  );
  // The "none" questions test whether a model declines; keyword search has nothing to decline
  const questions = buildQuestions(projectsData, postsData).filter(question => !question.none);
  const rows = questions.map(question => {
    const got = search(question.question, TOP).map(hit => hit.entry.id);
    return { ...question, got, hit: question.expect.some(id => got.includes(id)) };
  });
  return { rows, hits: rows.filter(row => row.hit).length, total: rows.length };
}

function main() {
  const read = file => JSON.parse(readFileSync(join(ROOT, file), 'utf8'));
  const { rows, hits, total } = evaluateSearch(read('projects-data.json'), read('posts-data.json'));
  for (const row of rows) {
    console.log(`${row.hit ? 'ok  ' : 'MISS'} ${row.question}`);
    if (!row.hit)
      console.log(
        `       expected ${row.expect.join(' or ')}, got ${row.got.join(', ') || 'nothing'}`
      );
  }
  console.log(
    `\neval-search: expected page in the top ${TOP} for ${hits}/${total} (on-device ask: 12/13)`
  );
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) main();
