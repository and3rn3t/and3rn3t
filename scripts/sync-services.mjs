/**
 * What Square holds about Andernet's services (#565 step 3), copied from the Worker
 * (GET /api/services, worker/square.js) into data/services.json, which scripts/generate-site.mjs
 * renders as the business pages. The daily data workflow runs it, so a price changed in Square is
 * on the site within a day, and GitHub never holds a Square secret: only the Worker does.
 *
 * The file is replaced only by an answer that passes `checkServices` (every field a page needs, no
 * street address or coordinates). `asOf` moves only when something else changed, so a quiet day
 * makes no commit. If the Worker cannot answer, the file is left as it is.
 *
 * Usage: node scripts/sync-services.mjs
 */

import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
export const SERVICES_FILE = join(ROOT, 'data', 'services.json');
const API = 'https://andernet.dev/api/services';

/** A key that would hold a place: the file must never carry one (the visits are at the client's). */
const PLACE_KEYS = /address|postal|locality|coordinates|latitude|longitude/i;

const isText = value => typeof value === 'string';
const isCount = value => Number.isInteger(value) && value >= 0;

/**
 * What is wrong with an answer from the Worker, as a list; empty when it can be used.
 * @param {any} data
 * @returns {string[]}
 */
export function checkServices(data) {
  const problems = [];
  if (!data || typeof data !== 'object') return ['not an object'];
  const keys = JSON.stringify(data).match(/"([^"]+)":/g) ?? [];
  for (const key of keys) {
    if (PLACE_KEYS.test(key)) problems.push(`holds a place field (${key.slice(0, -1)})`);
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(data.asOf ?? '')) problems.push('asOf is not a date');
  const { location, services } = data;
  if (!location || !isText(location.id) || !isText(location.timezone)) {
    problems.push('the location has no id or time zone');
  } else {
    if (!/^\+\d{8,15}$/.test(location.phone ?? '')) problems.push('the phone is not +digits');
    if (!Array.isArray(location.hours)) problems.push('the hours are not a list');
  }
  if (!Array.isArray(services) || services.length === 0) {
    problems.push('there are no services');
    return problems;
  }
  for (const service of services) {
    const fine =
      isText(service?.id) &&
      isText(service.variationId) &&
      isText(service.name) &&
      service.name.trim() !== '' &&
      isText(service.description) &&
      isCount(service.priceCents) &&
      isCount(service.durationMinutes) &&
      service.durationMinutes > 0;
    if (!fine) problems.push(`a service is incomplete (${service?.id ?? 'no id'})`);
  }
  return problems;
}

/**
 * The file's next text, or null when nothing but the date would change.
 * @param {string} before - the file as it is ('' if there is none)
 * @param {{ asOf: string, location: object, services: object[] }} data - a checked answer
 * @returns {string | null}
 */
/**
 * The file's contents rebuilt field by field from a checked answer: only what the pages use, in a
 * fixed order, so nothing else the Worker might send (a new Square field, say) reaches the file.
 * @param {any} data - an answer that passed checkServices
 */
export function pickServices(data) {
  const { location } = data;
  return {
    asOf: data.asOf,
    location: {
      id: location.id,
      name: String(location.name ?? ''),
      timezone: location.timezone,
      phone: location.phone,
      email: String(location.email ?? ''),
      description: String(location.description ?? ''),
      hours: location.hours.map(({ day, opens, closes }) => ({
        day: String(day),
        opens: String(opens),
        closes: String(closes),
      })),
    },
    services: data.services.map(service => ({
      id: service.id,
      variationId: service.variationId,
      name: service.name,
      description: service.description,
      priceCents: service.priceCents,
      durationMinutes: service.durationMinutes,
    })),
  };
}

export function nextFile(before, data) {
  const next = pickServices(data);
  let current = null;
  try {
    current = JSON.parse(before);
  } catch {
    // No file, or a broken one: it is written below
  }
  if (current && JSON.stringify({ ...current, asOf: next.asOf }) === JSON.stringify(next)) {
    return null;
  }
  return `${JSON.stringify(next, null, 2)}\n`;
}

async function main() {
  let data;
  try {
    const response = await fetch(API, { signal: AbortSignal.timeout(15_000) });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    data = await response.json();
  } catch (error) {
    console.log(`sync-services: the Worker did not answer (${error.message}); file left as it is`);
    return;
  }
  const problems = checkServices(data);
  if (problems.length > 0) {
    // A warning on the run, not a failure: the rest of the daily refresh still happens
    console.log(`::warning::sync-services: answer not used: ${problems.join('; ')}`);
    return;
  }
  let before = '';
  try {
    before = readFileSync(SERVICES_FILE, 'utf8');
  } catch {
    // No file yet
  }
  const next = nextFile(before, data);
  if (next === null) {
    console.log(`sync-services: ${data.services.length} services, unchanged`);
    return;
  }
  writeFileSync(SERVICES_FILE, next);
  console.log(`sync-services: ${data.services.length} services, updated as of ${data.asOf}`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main();
