/**
 * Where the build-time Workers AI calls go (#538): through AI Gateway when one is named, else
 * straight to the Workers AI REST API. scripts/related.mjs (embeddings) and
 * scripts/render-post-audio.mjs (the post readings) both call through here.
 *
 * Through the gateway each call is logged (request, response, cost, time), counted in its
 * analytics per model, and held to the gateway's rate limit, so a loop in CI can't run up the
 * bill. The request and the answer are the same as the REST API's.
 *
 * Environment:
 *   CLOUDFLARE_ACCOUNT_ID  the account
 *   WORKERS_AI_TOKEN       a token with Workers AI access (sent either way: the gateway passes it on)
 *   AI_GATEWAY             optional: the gateway's id (a repository variable), e.g. andernet-build
 *   AI_GATEWAY_TOKEN       optional: for an authenticated gateway, its token (cf-aig-authorization)
 *
 * `node scripts/workers-ai.mjs --check` makes one tiny call by the same route (checkRoute).
 */

import { fileURLToPath } from 'node:url';

const API = 'https://api.cloudflare.com/client/v4';
const GATEWAY = 'https://gateway.ai.cloudflare.com/v1';
/** A gateway id: lowercase letters, digits and dashes (it goes into a URL path). */
const GATEWAY_ID = /^[a-z0-9][a-z0-9-]{0,63}$/;

/**
 * The settings for Workers AI calls, from the environment; null without an account or token.
 * @param {Record<string, string | undefined>} env
 * @returns {{ account: string, token: string, gateway: string | null, gatewayToken: string | null } | null}
 */
export function aiSettings(env) {
  const account = env.CLOUDFLARE_ACCOUNT_ID;
  const token = env.WORKERS_AI_TOKEN;
  if (!account || !token) return null;
  const gateway = env.AI_GATEWAY?.trim() || null;
  if (gateway && !GATEWAY_ID.test(gateway)) {
    throw new Error(
      `AI_GATEWAY must be a gateway id (lowercase letters, digits, dashes); got "${gateway}"`
    );
  }
  return { account, token, gateway, gatewayToken: env.AI_GATEWAY_TOKEN?.trim() || null };
}

/**
 * The URL to run a model at.
 * @param {string} model - e.g. "@cf/baai/bge-base-en-v1.5"
 * @param {{ account: string, gateway: string | null }} settings
 */
export function aiRunUrl(model, { account, gateway }) {
  return gateway
    ? `${GATEWAY}/${account}/${gateway}/workers-ai/${model}`
    : `${API}/accounts/${account}/ai/run/${model}`;
}

/**
 * The request headers. `metadata` tags a gateway log entry (at most five keys, strings or numbers),
 * so the logs can be filtered by script and post.
 * @param {{ token: string, gateway: string | null, gatewayToken: string | null }} settings
 * @param {Record<string, string | number>} [metadata]
 */
export function aiHeaders({ token, gateway, gatewayToken }, metadata = {}) {
  const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
  if (!gateway) return headers;
  if (gatewayToken) headers['cf-aig-authorization'] = `Bearer ${gatewayToken}`;
  const entries = Object.entries(metadata).slice(0, 5);
  if (entries.length) headers['cf-aig-metadata'] = JSON.stringify(Object.fromEntries(entries));
  return headers;
}

/**
 * Run a model: a POST with a JSON body, through the gateway when there is one.
 * @param {string} model
 * @param {object} body
 * @param {ReturnType<typeof aiSettings>} settings
 * @param {Record<string, string | number>} [metadata]
 * @returns {Promise<Response>}
 */
export function runModel(model, body, settings, metadata) {
  return fetch(aiRunUrl(model, settings), {
    method: 'POST',
    headers: aiHeaders(settings, metadata),
    body: JSON.stringify(body),
  });
}

/** "through AI Gateway <id>" or "straight to Workers AI", for the scripts' log lines. */
export const aiRoute = settings =>
  settings.gateway ? `through AI Gateway ${settings.gateway}` : 'straight to Workers AI';

/** The model the check runs: the embeddings model, the cheapest call the scripts make. */
export const CHECK_MODEL = '@cf/baai/bge-base-en-v1.5';

/**
 * One tiny embedding through whichever route applies, to see the route works without waiting for
 * a post to change (`node scripts/workers-ai.mjs --check`, ai-gateway-check.yml). Prints the route
 * and the status; fails on anything but one vector back.
 * @returns {Promise<string>} the line it printed
 */
export async function checkRoute(env, fetchImpl = fetch) {
  const settings = aiSettings(env);
  if (!settings) throw new Error('no CLOUDFLARE_ACCOUNT_ID or WORKERS_AI_TOKEN');
  const response = await fetchImpl(aiRunUrl(CHECK_MODEL, settings), {
    method: 'POST',
    headers: aiHeaders(settings, { script: 'check' }),
    body: JSON.stringify({ text: ['andernet.dev gateway check'] }),
  });
  const body = await response.json().catch(() => null);
  const vectors = body?.result?.data;
  if (!response.ok || !Array.isArray(vectors) || vectors.length !== 1) {
    throw new Error(
      `${aiRoute(settings)}: ${response.status} ${JSON.stringify(body?.errors ?? body).slice(0, 300)}`
    );
  }
  const line = `ok ${aiRoute(settings)}: ${response.status}, one vector of ${vectors[0].length}`;
  console.log(line);
  return line;
}

if (process.argv[1] === fileURLToPath(import.meta.url) && process.argv.includes('--check')) {
  checkRoute(process.env).catch(error => {
    console.error(`workers-ai check failed: ${error.message}`);
    process.exitCode = 1;
  });
}
