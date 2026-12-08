/**
 * The compression rule for andernet.dev (phase http_response_compression, #541).
 * scripts/cloudflare-zone.mjs applies it; this file only says what it is, so the tests can check
 * it without an API.
 *
 * The edge compresses each response for the browser that asked (the Worker and the static assets
 * hand it uncompressed bytes), choosing the first algorithm in this list that the browser accepts.
 *
 * The order is measured, not assumed. With zstd first (applied 2026-12-08) every file grew: at the
 * levels the edge compresses at on the fly, gzip was the smallest for 5 of 6 files and zstd the
 * largest for all 6 (/ 13,289 gzip, 13,475 br, 14,274 zstd bytes; main.js 6,979 / 7,237 / 7,474;
 * core.css 7,480 / 7,894 / 8,267; feed.xml 10,023 / 10,157 / 10,471; search-index.json 8,506 /
 * 8,468 / 8,641). So gzip comes first, then Brotli; zstd stays last, for a client that takes
 * nothing else. Measure again (`curl -H 'Accept-Encoding: …' -w '%{size_download}'`) before
 * reordering. What the rule still adds over the default is the media types: /openapi.json, which
 * went out uncompressed at 17,156 bytes, is now about 3 KB.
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
      description: 'Text in gzip (the smallest at the edge, measured), else Brotli, else Zstandard',
      expression: COMPRESSION_EXPRESSION,
      action: 'compress_response',
      enabled: true,
      action_parameters: { algorithms: [{ name: 'gzip' }, { name: 'brotli' }, { name: 'zstd' }] },
    },
  };
}
