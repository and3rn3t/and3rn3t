/**
 * The one-time Square authorization for the Worker (#565 step 3, worker/square.js): it asks
 * Square for a refresh token with read-only permissions, checks that reading works, saves it to
 * .dev.vars and, with --put, sets the three Worker secrets.
 *
 * Usage:
 *   node scripts/square-auth.mjs            production: save SQUARE_REFRESH_TOKEN in .dev.vars
 *   node scripts/square-auth.mjs --put      the same, then sets all three on the Worker
 *   node scripts/square-auth.mjs --reuse --put
 *                                           no new authorization: check the refresh token already
 *                                           in .dev.vars, then set the three Worker secrets
 *   node scripts/square-auth.mjs --sandbox  the Sandbox: SQUARE_SANDBOX_REFRESH_TOKEN
 *
 * It needs SQUARE_APP_ID and SQUARE_APP_SECRET (SQUARE_SANDBOX_ for --sandbox), from the
 * environment or .dev.vars. Square's Developer Console must list the redirect URL below for the
 * application (Production and Sandbox each have their own). The Sandbox also needs the test
 * account's Square Dashboard open in the same browser first.
 *
 * Flow: open the printed link, approve, and paste the address Square sends the browser to (a 404
 * page on andernet.dev with `?code=` in it). No secret or token is ever printed.
 */

import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const DEV_VARS = join(ROOT, '.dev.vars');
const WORKER = 'and3rn3t-portfolio';

export const REDIRECT_URL = 'https://andernet.dev/square-connected';
/** Read only: what worker/square.js needs, and nothing that could change Square. */
export const SCOPES = [
  'ITEMS_READ',
  'APPOINTMENTS_READ',
  'APPOINTMENTS_ALL_READ',
  'APPOINTMENTS_BUSINESS_SETTINGS_READ',
  'MERCHANT_PROFILE_READ',
];
const SQUARE_VERSION = '2026-11-18';

/** .dev.vars as it is now, or '' when there is none (read, not checked first: no gap between the two). */
function readDevVars() {
  try {
    return readFileSync(DEV_VARS, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return '';
    throw error;
  }
}

/** KEY=value lines, as cf reads .dev.vars (quotes taken off). */
export function parseVars(text) {
  const vars = {};
  for (const line of text.split('\n')) {
    const match = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (match) vars[match[1]] = match[2].replace(/^(["'])(.*)\1$/, '$2');
  }
  return vars;
}

/** The text with KEY set to value: the line replaced, or added at the end. */
export function setVar(text, key, value) {
  const line = `${key}="${value}"`;
  const pattern = new RegExp(`^\\s*${key}\\s*=.*$`, 'm');
  if (pattern.test(text)) return text.replace(pattern, line);
  return `${text}${text === '' || text.endsWith('\n') ? '' : '\n'}${line}\n`;
}

/** The link that asks the seller to approve the permissions. */
export function authorizeUrl(base, appId, state) {
  const url = new URL('/oauth2/authorize', base);
  url.searchParams.set('client_id', appId);
  url.searchParams.set('scope', SCOPES.join(' '));
  url.searchParams.set('session', 'false');
  url.searchParams.set('state', state);
  url.searchParams.set('redirect_uri', REDIRECT_URL);
  return url.toString();
}

/** The code from the address Square redirected to, after checking it answers this request. */
export function codeFrom(pasted, state) {
  const url = new URL(pasted.trim());
  if (url.searchParams.get('error')) {
    throw new Error(`Square said: ${url.searchParams.get('error_description') ?? 'refused'}`);
  }
  if (url.searchParams.get('state') !== state) throw new Error('That link is from another try');
  const code = url.searchParams.get('code');
  if (!code) throw new Error('No code in that address');
  return code;
}

async function square(base, path, { body, token } = {}) {
  const response = await fetch(new URL(path, base), {
    method: body ? 'POST' : 'GET',
    headers: {
      'Square-Version': SQUARE_VERSION,
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(15_000),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const reason = data.errors?.[0]?.code ?? data.type ?? 'unknown';
    throw new Error(`Square ${path}: HTTP ${response.status} (${reason})`);
  }
  return data;
}

async function main() {
  const sandbox = process.argv.includes('--sandbox');
  const put = process.argv.includes('--put');
  const reuse = process.argv.includes('--reuse');
  if (sandbox && put) throw new Error('--put is for production only: the Worker uses production');
  const prefix = sandbox ? 'SQUARE_SANDBOX_' : 'SQUARE_';
  const base = sandbox ? 'https://connect.squareupsandbox.com' : 'https://connect.squareup.com';

  const vars = { ...parseVars(readDevVars()), ...process.env };
  const appId = vars[`${prefix}APP_ID`];
  const appSecret = vars[`${prefix}APP_SECRET`];
  if (!appId || !appSecret) {
    throw new Error(`Put ${prefix}APP_ID and ${prefix}APP_SECRET in .dev.vars first`);
  }

  const refreshToken = reuse
    ? vars[`${prefix}REFRESH_TOKEN`]
    : await authorize(base, appId, appSecret);
  if (!refreshToken) throw new Error(`No ${prefix}REFRESH_TOKEN in .dev.vars to reuse`);
  // What the Worker does: a 24-hour token from the refresh token, then a read
  const { access_token: access } = await square(base, '/oauth2/token', {
    body: {
      client_id: appId,
      client_secret: appSecret,
      grant_type: 'refresh_token',
      refresh_token: refreshToken,
      short_lived: true,
    },
  });
  const { locations = [] } = await square(base, '/v2/locations', { token: access });
  console.log(`\nReading works: ${locations.length} location(s) visible.`);

  if (!reuse) {
    // Read again: the browser step can take minutes, and the file may have been edited meanwhile
    writeFileSync(DEV_VARS, setVar(readDevVars(), `${prefix}REFRESH_TOKEN`, refreshToken));
    console.log(`Saved ${prefix}REFRESH_TOKEN in .dev.vars.`);
  }

  if (!put) {
    if (!sandbox) console.log('Run with --reuse --put to set the Worker secrets.');
    return;
  }
  const secrets = {
    SQUARE_APP_ID: appId,
    SQUARE_APP_SECRET: appSecret,
    SQUARE_REFRESH_TOKEN: refreshToken,
  };
  for (const [name, value] of Object.entries(secrets)) {
    // The value goes in on stdin, never on the command line where `ps` could see it
    const command = ['workers', 'secrets', 'update', name, '--worker', WORKER];
    const args = ['--dir', 'worker', 'exec', 'cf', ...command, '--type', 'secret_text'];
    const result = spawnSync('pnpm', args, {
      cwd: ROOT,
      input: value,
      stdio: ['pipe', 'inherit', 'inherit'],
    });
    if (result.status !== 0) throw new Error(`Setting the Worker secret ${name} failed`);
  }
  console.log('The Worker has the three Square secrets. The next five-minute cron reads Square.');
}

/** The seller approves in the browser; the code they bring back becomes a refresh token. */
async function authorize(base, appId, appSecret) {
  const state = randomBytes(16).toString('hex');
  console.log(
    `\nOpen this link, sign in to Square and choose Allow:\n\n${authorizeUrl(base, appId, state)}\n`
  );
  console.log(`Square then sends the browser to ${REDIRECT_URL}?code=… (a "not found" page).`);
  const prompt = createInterface({ input: process.stdin, output: process.stdout });
  const pasted = await prompt.question('Paste that whole address here: ');
  prompt.close();

  const tokens = await square(base, '/oauth2/token', {
    body: {
      client_id: appId,
      client_secret: appSecret,
      code: codeFrom(pasted, state),
      grant_type: 'authorization_code',
      redirect_uri: REDIRECT_URL,
    },
  });
  return tokens.refresh_token;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch(error => {
    console.error(`square-auth: ${error.message}`);
    process.exitCode = 1;
  });
}
