/**
 * The compression rule for andernet.dev (phase http_response_compression, #541).
 * scripts/cloudflare-zone.mjs applies it; this file only says what it is, so the tests can check
 * it without an API.
 *
 * The edge compresses each response for the browser that asked (the Worker and the static assets
 * hand it uncompressed bytes), and by default it offers Brotli and gzip but never Zstandard: a
 * request with `Accept-Encoding: zstd` got the file uncompressed (checked 2026-12-08). This rule
 * puts zstd first, then Brotli, then gzip, and the edge picks the first one the browser accepts.
 *
 * Text only, by media type, so the rule never touches what is already compressed (images, the
 * post readings, which the Worker answers with ranges) and the default list is not widened. Scoped
 * to the apex host: the zone carries about twenty other apps.
 */

import { HOST, RULE_PREFIX } from './zone-headers.mjs';

/** The media types the site serves as text (checked against the live site 2026-12-08). */
export const COMPRESSED_TYPES = [
  'text/html',
  'text/css',
  'text/javascript',
  'application/javascript',
  'application/json',
  'application/manifest+json',
  'application/vnd.oai.openapi+json',
  'application/xml',
  'text/xml',
  'image/svg+xml',
  'text/plain',
  'text/markdown',
  'application/wasm',
];

export const COMPRESSION_EXPRESSION = `http.host eq "${HOST}" and http.response.content_type.media_type in {${COMPRESSED_TYPES.map(
  type => `"${type}"`
).join(' ')}}`;

/** The rules, keyed by ref. */
export function compressionRules() {
  return {
    [`${RULE_PREFIX}compression`]: {
      description: 'Text in Zstandard where the browser takes it, else Brotli, else gzip',
      expression: COMPRESSION_EXPRESSION,
      action: 'compress_response',
      enabled: true,
      action_parameters: { algorithms: [{ name: 'zstd' }, { name: 'brotli' }, { name: 'gzip' }] },
    },
  };
}
