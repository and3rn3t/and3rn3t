/**
 * The edge firewall rules for andernet.dev (#539): custom rules (phase
 * http_request_firewall_custom) and a rate limiting rule (phase http_ratelimit).
 * scripts/cloudflare-zone.mjs applies them; this file only says what they are, so the tests can
 * check them without an API.
 *
 * The Worker has its own limits (MCP_LIMITER, CSP_LIMITER, VIEWS_LIMITER, WEBMENTION_LIMITER,
 * PRESENCE_LIMITER), but those run after the Worker has started: a flood still costs requests and
 * CPU, and what is turned away appears in no security log. These rules stop it at the edge first,
 * and the Worker's limits stay as the inner layer.
 *
 * Measured before writing them (Analytics Engine `request` points, 30 days to 2026-12-08): the API
 * routes see GET, POST and HEAD (and one DELETE, a scanner on /health); /mcp sees POST, GET and
 * HEAD, and the MCP transport also takes DELETE to end a session. The busiest minute for POSTs was
 * 54, from every client together (the weekly MCP eval, one runner).
 *
 * Scoped to the apex host: the zone carries about twenty other apps. These rules do not reach
 * *.workers.dev, which is outside the zone (#484).
 */

import { HOST, RULE_PREFIX } from './zone-headers.mjs';

const ON_HOST = `http.host eq "${HOST}"`;
const API = 'starts_with(http.request.uri.path, "/api/")';
const MCP = 'http.request.uri.path eq "/mcp"';

/** The methods each part answers; anything else is blocked at the edge. */
export const API_METHODS = ['GET', 'HEAD', 'POST', 'OPTIONS'];
export const MCP_METHODS = ['GET', 'HEAD', 'POST', 'DELETE', 'OPTIONS'];

const methods = list => `{${list.map(method => `"${method}"`).join(' ')}}`;

/** The custom rules, keyed by ref. */
export function wafRules() {
  return {
    [`${RULE_PREFIX}waf-api-methods`]: {
      description: 'Block methods the API never takes',
      expression: `${ON_HOST} and ${API} and not http.request.method in ${methods(API_METHODS)}`,
      action: 'block',
      enabled: true,
    },
    [`${RULE_PREFIX}waf-mcp-methods`]: {
      description: 'Block methods the MCP server never takes',
      expression: `${ON_HOST} and ${MCP} and not http.request.method in ${methods(MCP_METHODS)}`,
      action: 'block',
      enabled: true,
    },
  };
}

/** POSTs a minute from one address, at one Cloudflare location, before it is blocked. */
export const POSTS_PER_MINUTE = 120;
/** How long a blocked address stays blocked, in seconds. */
export const BLOCK_SECONDS = 60;

/**
 * The rate limiting rule, keyed by ref: POSTs to the API and /mcp, counted per address and
 * location. More than twice the busiest minute seen from every client together. Verified bots are
 * not counted (a crawler that signs its requests is not a flood).
 */
export function rateLimitRules() {
  return {
    [`${RULE_PREFIX}ratelimit-posts`]: {
      description: `Block an address sending over ${POSTS_PER_MINUTE} API or MCP POSTs a minute`,
      expression: `${ON_HOST} and (${API} or ${MCP}) and http.request.method eq "POST" and not cf.client.bot`,
      action: 'block',
      enabled: true,
      ratelimit: {
        characteristics: ['cf.colo.id', 'ip.src'],
        period: 60,
        requests_per_period: POSTS_PER_MINUTE,
        mitigation_timeout: BLOCK_SECONDS,
      },
    },
  };
}
