/**
 * Square (#565 step 3): Andernet's services and their next openings, read from Square by the
 * five-minute cron and served from snapshots (snapshot.js), so no visitor request ever waits for
 * Square or reaches it.
 *
 * - `services`: the catalog's bookable services and the location's hours, phone and email, in the
 *   shape of data/services.json. Refreshed hourly; GET /api/services serves it, and the daily sync
 *   (scripts/sync-services.mjs) copies it into the repository, so GitHub holds no Square secret.
 * - `openings`: the next few start times of each service over the next two weeks. Refreshed every
 *   five minutes; GET /api/openings serves it, and the service pages say "Next opening: Tue 6 pm".
 *
 * Read only, by design. The application's grant has read permissions only (ITEMS_READ,
 * APPOINTMENTS_READ, APPOINTMENTS_ALL_READ, APPOINTMENTS_BUSINESS_SETTINGS_READ,
 * MERCHANT_PROFILE_READ), and nothing here calls a method that writes. Booking always finishes on
 * Square's own page.
 *
 * What is published is an allowlist: the location's street address and coordinates, team member
 * ids and anything else Square returns never leave this file (toLocation, toService, toStarts).
 *
 * Secrets (`cf workers secrets update`, never in GitHub): SQUARE_APP_ID, SQUARE_APP_SECRET and
 * SQUARE_REFRESH_TOKEN, from `node scripts/square-auth.mjs`. Without them (local dev, tests, a
 * Preview) every function here does nothing and the routes answer 503.
 *
 * Workers-compatible: no Node built-ins.
 */

import { jsonResponse, guardGet } from './http.js';
import { readSnapshot, writeSnapshot } from './snapshot.js';

const API = 'https://connect.squareup.com';
/** The Square-Version header: the API version this code was written against. */
export const SQUARE_VERSION = '2026-11-18';
/** Andernet LLC's one location (a mobile business: visits are at the client's home). */
export const LOCATION_ID = 'LXC10NRCCM80H';

const TIMEOUT_MS = 10_000;
const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

/** The catalog changes rarely: read it again once an hour. */
export const SERVICES_REFRESH_MS = HOUR_MS;
/** A catalog snapshot is served for a week if Square is down: older prices beat no prices. */
export const SERVICES_MAX_AGE_MS = 7 * DAY_MS;
/** How far ahead openings are looked for (Square allows one day to 32). */
export const OPENINGS_DAYS = 14;
/** How many start times are kept per service. */
export const MAX_STARTS = 5;
/** A new access token is asked for this long before the old one expires. */
const TOKEN_MARGIN_MS = HOUR_MS;
/** The catalog has a dozen services; this stops a cursor that never ends. */
const MAX_PAGES = 10;

/** The access token, per isolate. Never written anywhere: a Preview can read the site's KV. */
let cachedToken = null;

/** For tests: forget the access token. */
export function resetSquareToken() {
    cachedToken = null;
}

/**
 * Whether this Worker may call Square: the three secrets are set and it is not a Preview.
 * @param {Record<string, any>} env
 */
export function squareConfigured(env) {
    if (env?.IS_PREVIEW === true || env?.IS_PREVIEW === 'true') return false;
    return Boolean(env?.SQUARE_APP_ID && env?.SQUARE_APP_SECRET && env?.SQUARE_REFRESH_TOKEN);
}

const squareHeaders = extra => ({
    'Square-Version': SQUARE_VERSION,
    'Content-Type': 'application/json',
    Accept: 'application/json',
    ...extra,
});

/**
 * A 24-hour access token from the refresh token (the refresh token itself does not change).
 * @param {Record<string, any>} env
 * @param {typeof fetch} fetchImpl
 * @param {number} now
 * @returns {Promise<string>}
 */
async function accessToken(env, fetchImpl, now) {
    if (cachedToken && cachedToken.expiresAt - TOKEN_MARGIN_MS > now) return cachedToken.value;
    const response = await fetchImpl(`${API}/oauth2/token`, {
        method: 'POST',
        headers: squareHeaders(),
        body: JSON.stringify({
            client_id: env.SQUARE_APP_ID,
            client_secret: env.SQUARE_APP_SECRET,
            grant_type: 'refresh_token',
            refresh_token: env.SQUARE_REFRESH_TOKEN,
            short_lived: true,
        }),
        signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    // The status only: the body of a failed token call is not worth the risk of logging
    if (!response.ok) throw new Error(`Square token refresh: HTTP ${response.status}`);
    const { access_token: value, expires_at: expires } = await response.json();
    if (!value) throw new Error('Square token refresh: no access token');
    cachedToken = { value, expiresAt: Date.parse(expires) || now + DAY_MS };
    return value;
}

/**
 * One call to Square's API. A 401 (a revoked or expired token) gets one retry with a new token.
 * @param {Record<string, any>} env
 * @param {string} path
 * @param {{ body?: object, fetchImpl: typeof fetch, now: number }} options
 */
async function squareCall(env, path, { body, fetchImpl, now }) {
    for (let attempt = 0; attempt < 2; attempt++) {
        const token = await accessToken(env, fetchImpl, now);
        const response = await fetchImpl(`${API}${path}`, {
            method: body ? 'POST' : 'GET',
            headers: squareHeaders({ Authorization: `Bearer ${token}` }),
            body: body ? JSON.stringify(body) : undefined,
            signal: AbortSignal.timeout(TIMEOUT_MS),
        });
        if (response.status === 401 && attempt === 0) {
            cachedToken = null;
            continue;
        }
        if (!response.ok) throw new Error(`Square ${path}: HTTP ${response.status}`);
        return response.json();
    }
    throw new Error(`Square ${path}: not authorized`);
}

/** "+1 563-940-2624" as "+15639402624". */
export const e164 = phone => {
    const digits = String(phone ?? '').replaceAll(/\D/g, '');
    return digits ? `+${digits}` : '';
};

/**
 * The location as the site may show it: no address, no coordinates.
 * @param {Record<string, any>} location - Square's Location
 */
export function toLocation(location) {
    return {
        id: location.id,
        name: location.business_name || location.name,
        timezone: location.timezone,
        phone: e164(location.phone_number),
        email: location.business_email ?? '',
        description: location.description ?? '',
        hours: (location.business_hours?.periods ?? []).map(period => ({
            day: period.day_of_week,
            opens: String(period.start_local_time).slice(0, 5),
            closes: String(period.end_local_time).slice(0, 5),
        })),
    };
}

/**
 * A catalog item as a service, or null when nobody can book it.
 * @param {Record<string, any>} item - Square's CatalogObject of type ITEM
 */
export function toService(item) {
    const data = item?.item_data;
    if (!data || item.is_deleted || data.is_archived) return null;
    const variation = [...(data.variations ?? [])]
        .filter(candidate => !candidate.is_deleted)
        .sort(
            (a, b) => (a.item_variation_data?.ordinal ?? 0) - (b.item_variation_data?.ordinal ?? 0)
        )
        .find(candidate => candidate.item_variation_data?.available_for_booking);
    if (!variation) return null;
    const details = variation.item_variation_data;
    return {
        id: item.id,
        variationId: variation.id,
        name: data.name,
        description: data.description_plaintext ?? data.description ?? '',
        priceCents: details.price_money?.amount ?? 0,
        durationMinutes: Math.round((details.service_duration ?? 0) / 60_000),
    };
}

/** The calendar date at `now` in a time zone, as YYYY-MM-DD. */
export const dateIn = (timezone, now) =>
    new Intl.DateTimeFormat('en-CA', {
        timeZone: timezone,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
    }).format(new Date(now));

/**
 * The bookable services and the location, read from Square now.
 * @param {Record<string, any>} env
 * @param {typeof fetch} [fetchImpl]
 * @param {number} [now]
 */
export async function fetchCatalog(env, fetchImpl = fetch, now = Date.now()) {
    const items = [];
    let cursor;
    for (let page = 0; page < MAX_PAGES; page++) {
        const result = await squareCall(env, '/v2/catalog/search-catalog-items', {
            body: { product_types: ['APPOINTMENTS_SERVICE'], ...(cursor ? { cursor } : {}) },
            fetchImpl,
            now,
        });
        items.push(...(result.items ?? []));
        cursor = result.cursor;
        if (!cursor) break;
    }
    const { location } = await squareCall(env, `/v2/locations/${LOCATION_ID}`, {
        fetchImpl,
        now,
    });
    const place = toLocation(location);
    const services = items
        .map(toService)
        .filter(Boolean)
        .sort((a, b) => a.name.localeCompare(b.name, 'en'));
    if (services.length === 0) throw new Error('Square catalog: no bookable services');
    return { asOf: dateIn(place.timezone, now), location: place, services };
}

/** The start times of Square's availabilities, soonest first, without who would come. */
export const toStarts = availabilities =>
    [...new Set((availabilities ?? []).map(slot => slot.start_at).filter(Boolean))]
        .sort((a, b) => Date.parse(a) - Date.parse(b))
        .slice(0, MAX_STARTS);

/**
 * The next openings of each service. A service whose search failed is left out (unknown), which
 * is not the same as an empty list (fully booked for two weeks).
 * @param {Record<string, any>} env
 * @param {{ id: string, variationId: string }[]} services
 * @param {typeof fetch} [fetchImpl]
 * @param {number} [now]
 * @param {string} [timezone] - the business's, for the pages to say the time in
 */
export async function fetchOpenings(
    env,
    services,
    fetchImpl = fetch,
    now = Date.now(),
    timezone = 'America/Chicago'
) {
    const start = new Date(Math.ceil(now / 60_000) * 60_000);
    const end = new Date(start.getTime() + OPENINGS_DAYS * DAY_MS);
    const results = await Promise.allSettled(
        services.map(service =>
            squareCall(env, '/v2/bookings/availability/search', {
                body: {
                    query: {
                        filter: {
                            start_at_range: {
                                start_at: start.toISOString(),
                                end_at: end.toISOString(),
                            },
                            location_id: LOCATION_ID,
                            segment_filters: [{ service_variation_id: service.variationId }],
                        },
                    },
                },
                fetchImpl,
                now,
            })
        )
    );
    const openings = {};
    results.forEach((result, index) => {
        if (result.status !== 'fulfilled') {
            console.warn('[square] availability search failed:', result.reason?.message);
            return;
        }
        const starts = toStarts(result.value.availabilities);
        openings[services[index].id] = { next: starts[0] ?? null, starts };
    });
    if (Object.keys(openings).length === 0)
        throw new Error('Square availability: every search failed');
    return {
        asOf: new Date(now).toISOString(),
        timezone,
        days: OPENINGS_DAYS,
        services: openings,
    };
}

/**
 * The cron's step: the catalog when its snapshot is an hour old, then the openings. Never throws
 * past the caller's allSettled in a way that touches a good snapshot: a failure leaves it.
 * @param {Record<string, any>} env
 * @param {typeof fetch} [fetchImpl]
 * @param {number} [now]
 * @returns {Promise<{ skipped: true } | { services: boolean, openings: number }>}
 */
export async function refreshSquare(env, fetchImpl = fetch, now = Date.now()) {
    if (!squareConfigured(env)) return { skipped: true };
    let catalog = (await readSnapshot(env, 'services', now, SERVICES_REFRESH_MS))?.value;
    let refreshed = false;
    if (!catalog) {
        try {
            catalog = await fetchCatalog(env, fetchImpl, now);
            refreshed = await writeSnapshot(env, 'services', catalog, now);
        } catch (err) {
            console.warn('[square] catalog refresh failed:', err?.message ?? err);
            // An older catalog still says which services to look up openings for
            catalog = (await readSnapshot(env, 'services', now, SERVICES_MAX_AGE_MS))?.value;
            if (!catalog) throw err;
        }
    }
    const openings = await fetchOpenings(
        env,
        catalog.services,
        fetchImpl,
        now,
        catalog.location?.timezone
    );
    await writeSnapshot(env, 'openings', openings, now);
    return { services: refreshed, openings: Object.keys(openings.services).length };
}

/** GET /services: the catalog, as data/services.json holds it. */
export async function handleServices(request, env) {
    const refused = guardGet(request);
    if (refused) return refused;
    const snapshot = await readSnapshot(env, 'services', Date.now(), SERVICES_MAX_AGE_MS);
    if (!snapshot) return jsonResponse({ error: 'unavailable' }, request, 503);
    const response = jsonResponse(snapshot.value, request);
    response.headers.set('Cache-Control', 'public, max-age=300');
    return response;
}

/** GET /openings: each service's next start times, without any that have passed. */
export async function handleOpenings(request, env, now = Date.now()) {
    const refused = guardGet(request);
    if (refused) return refused;
    const snapshot = await readSnapshot(env, 'openings', now);
    if (!snapshot) return jsonResponse({ error: 'unavailable' }, request, 503);
    const services = {};
    for (const [id, { starts }] of Object.entries(snapshot.value.services ?? {})) {
        const ahead = starts.filter(start => Date.parse(start) > now);
        services[id] = { next: ahead[0] ?? null, starts: ahead };
    }
    const response = jsonResponse({ ...snapshot.value, services }, request);
    response.headers.set('Cache-Control', 'public, max-age=60');
    return response;
}
