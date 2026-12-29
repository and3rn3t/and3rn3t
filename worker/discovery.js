/**
 * The documents that let an agent find what this site offers, served from the Worker because
 * GitHub Pages can't send the right content type for an extensionless file (the API catalog
 * must be application/linkset+json).
 *
 *   /.well-known/api-catalog                       RFC 9727 linkset: the REST API and its OpenAPI document
 *   /.well-known/mcp/server-card.json              the MCP server at /mcp (SEP-1649, still a draft)
 *   /.well-known/agent-skills/index.json           Agent Skills discovery index (v0.2.0)
 *   /.well-known/agent-skills/<name>/SKILL.md      the skill the index lists
 *   /.well-known/ai-catalog.json                   ARD manifest tying the above together (v0.9 draft)
 *   /api/openapi.json                              OpenAPI 3.1 for views, activity, health
 *
 * All are public and read-only, so every response allows any origin.
 *
 * Workers-compatible: standard fetch/Web Crypto only.
 */

import { CARD_EVENTS } from '../modules/utils/card.js';
import { PROMPT_NAMES, SERVER_ICONS, SERVER_VERSION, postUri, projectUri } from './mcp-meta.js';
import { SITE_ORIGIN } from './site-data.js';

const SKILL_NAME = 'andernet-portfolio';
const SKILL_PATH = `/.well-known/agent-skills/${SKILL_NAME}/SKILL.md`;

const OPENAPI_TYPE = 'application/vnd.oai.openapi+json;version=3.1';

// Quoted (as a JSON string, which is valid YAML): the text has ": " in it, which a plain YAML
// scalar cannot contain, and a skill loader that parses the front matter would reject the file
const SKILL_DESCRIPTION =
    "Read Matthew Anderson's portfolio (andernet.dev): projects, writing, work history and recent GitHub activity, and the services, prices and open times of Andernet LLC, Matthew's Quad Cities tech help business. Use when you need facts about Matthew Anderson, a project on the site, or Andernet's services.";

export const SKILL_MD = `---
name: ${SKILL_NAME}
description: ${JSON.stringify(SKILL_DESCRIPTION)}
---

# andernet.dev

Matthew Anderson's portfolio, and the services of Andernet LLC, Matthew's tech help business. Everything on it is public and read-only.

## Easiest: the MCP server

Connect an MCP client to \`${SITE_ORIGIN}/mcp\` (Streamable HTTP, no authentication). Tools:

- \`get_profile\`: who Matthew is, current role, links
- \`list_projects\` (optional \`category\`, \`technology\`) and \`get_project\` (\`name\`): the projects and their write-ups, each with its health (CI on the latest commit, latest release, last push)
- \`show_project\` (\`name\`): one project as a card, in clients that display MCP Apps
- \`show_status\`: the site's health as a panel, in clients that display MCP Apps (same data as \`get_site_stats\`)
- \`list_experience\`: work history and education
- \`list_posts\` (optional \`tag\`) and \`get_post\` (\`slug\`): the technical posts, full text
- \`get_recent_activity\`: the latest public GitHub activity
- \`get_site_stats\`: how the site and API are doing (latency, errors, uptime, Web Vitals, crawler traffic)
- \`recent_changes\` (optional \`limit\`, \`section\`): what changed on the site, one line per merged pull request
- \`get_stack\` (optional \`quadrant\`, \`ring\`): the tech radar: what Matthew builds with, read from the dependency files of the public repositories

Andernet LLC, Matt's in-home tech help business in the Iowa and Illinois Quad Cities (prices from Square; booking always finishes on Square's page, never through these tools):

- \`list_services\` (optional \`group\`): every service with its price, length and booking link, plus the hours, phone, email, visit rules and the free monthly class
- \`get_service\` (\`service\`: a name, a word of it, a slug or an id): one service in full, with its next open times when known
- \`find_openings\` (optional \`service\`): the next open start times over two weeks, refreshed every five minutes, in UTC and in words in Chicago time

Prompts (starting points a person picks in the client; each tells the model which tools to use):

- \`brief-for-role\` (\`role\`): whether Matthew fits a role you describe, with evidence
- \`compare-projects\` (\`first\`, \`second\`): two projects side by side
- \`recent-work\`: the newest post and the latest GitHub activity

Resources (Markdown to attach to a conversation; \`resources/list\` names them all):

- \`portfolio://posts/{slug}\`: one post
- \`portfolio://projects/{name}\`: one project's write-up

Every result is an object, returned as \`structuredContent\` (each tool advertises its \`outputSchema\`) and as the same JSON in a text block. A lookup for a project or post that does not exist is flagged \`isError\` and lists the valid names.

## Without MCP

- \`${SITE_ORIGIN}/llms.txt\`: a one-page guide that links every project and post
- Any page as Markdown: request it with \`Accept: text/markdown\`
- \`${SITE_ORIGIN}/api/openapi.json\`: the small REST API (page views, activity, services, openings)
`;

const CORS = { 'Access-Control-Allow-Origin': '*' };

const json = (body, contentType = 'application/json') =>
    new Response(JSON.stringify(body, null, 2), {
        headers: { 'Content-Type': contentType, 'Cache-Control': 'public, max-age=300', ...CORS },
    });

/** "sha256:" and the hex SHA-256 of the text's UTF-8 bytes, which is what the server sends. */
export async function sha256Digest(text) {
    const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
    const hex = [...new Uint8Array(bytes)].map(byte => byte.toString(16).padStart(2, '0'));
    return `sha256:${hex.join('')}`;
}

export const apiCatalog = () => ({
    linkset: [
        {
            anchor: `${SITE_ORIGIN}/api`,
            'service-desc': [{ href: `${SITE_ORIGIN}/api/openapi.json`, type: OPENAPI_TYPE }],
            'service-doc': [{ href: `${SITE_ORIGIN}/llms.txt`, type: 'text/plain' }],
            status: [{ href: `${SITE_ORIGIN}/api/health`, type: 'application/json' }],
        },
    ],
});

export const serverCard = () => ({
    serverInfo: {
        name: 'andernet-portfolio',
        title: "Matthew Anderson's portfolio",
        version: SERVER_VERSION,
        icons: SERVER_ICONS,
    },
    description:
        "Read-only tools over Matthew Anderson's portfolio (projects, posts, work history and recent GitHub activity) and Andernet LLC's services, prices and open times.",
    homepage: `${SITE_ORIGIN}/`,
    transport: { type: 'streamable-http', endpoint: `${SITE_ORIGIN}/mcp` },
    authentication: { required: false },
    capabilities: { tools: {}, prompts: {}, resources: {} },
    prompts: PROMPT_NAMES,
    resourceTemplates: [postUri('{slug}'), projectUri('{name}')],
    tools: [
        'get_profile',
        'list_projects',
        'get_project',
        'show_project',
        'show_status',
        'list_experience',
        'list_posts',
        'get_post',
        'get_recent_activity',
        'get_site_stats',
        'recent_changes',
        'get_stack',
        'list_services',
        'get_service',
        'find_openings',
    ],
});

export const skillsIndex = async () => ({
    $schema: 'https://schemas.agentskills.io/discovery/0.2.0/schema.json',
    skills: [
        {
            name: SKILL_NAME,
            type: 'skill-md',
            description:
                "Read Matthew Anderson's portfolio (projects, writing, work history, recent GitHub activity) and Andernet LLC's services and open times.",
            url: `${SITE_ORIGIN}${SKILL_PATH}`,
            digest: await sha256Digest(SKILL_MD),
        },
    ],
});

export const aiCatalog = () => ({
    specVersion: '1.0',
    host: { displayName: 'andernet.dev', identifier: 'did:web:andernet.dev' },
    entries: [
        {
            identifier: 'urn:air:andernet.dev:mcp:portfolio',
            displayName: "Matthew Anderson's portfolio (MCP server)",
            type: 'application/mcp-server-card+json',
            url: `${SITE_ORIGIN}/.well-known/mcp/server-card.json`,
            representativeQueries: [
                'What has Matthew Anderson built?',
                'Which projects use TypeScript?',
                'Where does Matthew Anderson work, and on what?',
            ],
        },
        {
            identifier: 'urn:air:andernet.dev:api:portfolio',
            displayName: 'andernet.dev REST API (page views, GitHub activity)',
            type: OPENAPI_TYPE,
            url: `${SITE_ORIGIN}/api/openapi.json`,
            representativeQueries: [
                'How many times has the portfolio been viewed?',
                "What was Matthew Anderson's latest GitHub commit?",
            ],
        },
        {
            identifier: 'urn:air:andernet.dev:skill:portfolio',
            displayName: 'Read the portfolio (agent skill)',
            type: 'text/markdown',
            url: `${SITE_ORIGIN}${SKILL_PATH}`,
            representativeQueries: [
                "How do I look up Matthew Anderson's projects?",
                'How can an agent read andernet.dev?',
            ],
        },
    ],
});

const errorSchema = { type: 'object', properties: { error: { type: 'string' } } };
const jsonBody = schema => ({ 'application/json': { schema } });

export const openApi = () => ({
    openapi: '3.1.0',
    info: {
        title: 'andernet.dev API',
        version: '2.0.0',
        description:
            "The small API behind Matthew Anderson's portfolio: page views and recent GitHub activity.",
        license: { name: 'MIT', url: 'https://opensource.org/licenses/MIT' },
    },
    servers: [{ url: `${SITE_ORIGIN}/api` }],
    paths: {
        '/health': {
            get: {
                operationId: 'getHealth',
                summary: 'Is the API up?',
                responses: {
                    200: {
                        description: 'Up',
                        content: jsonBody({
                            type: 'object',
                            properties: { ok: { type: 'boolean', const: true } },
                        }),
                    },
                },
            },
        },
        '/edge': {
            get: {
                operationId: 'getEdge',
                summary:
                    'Where this request was served: the Cloudflare location and the Worker version',
                responses: {
                    200: {
                        description: "Facts about the caller's own connection; nothing is stored",
                        content: jsonBody({
                            type: 'object',
                            properties: {
                                colo: {
                                    type: ['string', 'null'],
                                    description: 'IATA code of the Cloudflare location',
                                },
                                httpProtocol: { type: ['string', 'null'] },
                                tlsVersion: { type: ['string', 'null'] },
                                version: {
                                    type: ['string', 'null'],
                                    description: 'The deployed Worker version',
                                },
                            },
                        }),
                    },
                },
            },
        },
        '/csp-report': {
            post: {
                operationId: 'reportCspViolation',
                summary:
                    "Where browsers report what the site's Content-Security-Policy would have blocked",
                description:
                    "Used by browsers through the policy's report-uri; not for people or agents. Always answers 204 and keeps only a directive, a blocked host and a page path.",
                requestBody: {
                    content: {
                        'application/csp-report': { schema: { type: 'object' } },
                        'application/reports+json': { schema: { type: 'array' } },
                    },
                },
                responses: { 204: { description: 'Received (or ignored)' } },
            },
        },
        '/card-event': {
            post: {
                operationId: 'countCardEvent',
                summary: "Where the business card's page (/card/) counts a scan or a tap",
                description:
                    "Used by that page only; not for people or agents. Always answers 204 and keeps only the event's name and, for some, one word from a fixed list. The counts are not published.",
                parameters: [
                    {
                        name: 'event',
                        in: 'query',
                        required: true,
                        schema: { type: 'string', enum: [...CARD_EVENTS] },
                    },
                    { name: 'detail', in: 'query', schema: { type: 'string' } },
                ],
                responses: { 204: { description: 'Counted (or ignored)' } },
            },
        },
        '/webmention': {
            post: {
                operationId: 'receiveWebmention',
                summary:
                    'Tell this site that a page elsewhere links to one of its posts (W3C Webmention)',
                description:
                    'The Webmention endpoint the posts advertise. The target must be a post (https://andernet.dev/posts/<slug>/) and the source a page on another site. Answers 202 at once; the source is fetched within minutes, and the mention shows under the post only if it links there.',
                requestBody: {
                    required: true,
                    content: {
                        'application/x-www-form-urlencoded': {
                            schema: {
                                type: 'object',
                                required: ['source', 'target'],
                                properties: {
                                    source: { type: 'string', format: 'uri' },
                                    target: { type: 'string', format: 'uri' },
                                },
                            },
                        },
                    },
                },
                responses: {
                    202: { description: 'Accepted; it will be checked' },
                    400: {
                        description: 'The source or target is not acceptable (the body says why)',
                    },
                    429: { description: 'Too many from this address; try again in a minute' },
                },
            },
        },
        '/webmentions': {
            get: {
                operationId: 'listWebmentions',
                summary: 'The verified Webmentions for the posts, newest first',
                parameters: [
                    {
                        name: 'target',
                        in: 'query',
                        required: false,
                        description: "Only one post's, by its URL",
                        schema: { type: 'string', format: 'uri' },
                    },
                ],
                responses: {
                    200: {
                        description:
                            '{ target, mentions: [{ target, source, kind, author: { name, url }, content, published, verified }] }',
                        content: { 'application/json': { schema: { type: 'object' } } },
                    },
                },
            },
        },
        '/services': {
            get: {
                operationId: 'listServices',
                summary:
                    "Andernet LLC's bookable services (in-home tech help in the Quad Cities): name, price, length, and the business hours",
                description:
                    'Read from Square, the source of truth, about once an hour. Prices are in US cents. Book a service on Square: https://book.squareup.com/appointments/ylsuad6bjuj3s8/location/LXC10NRCCM80H/services/<id>. The pages are https://andernet.dev/services/.',
                responses: {
                    200: {
                        description:
                            '{ asOf, location: { id, name, timezone, phone, email, description, hours: [{ day, opens, closes }] }, services: [{ id, variationId, name, description, priceCents, durationMinutes }] }',
                        content: jsonBody({ type: 'object' }),
                    },
                    503: {
                        description: 'Not read from Square yet',
                        content: jsonBody(errorSchema),
                    },
                },
            },
        },
        '/openings': {
            get: {
                operationId: 'listOpenings',
                summary:
                    'The next open start times of each Andernet service, over the next two weeks',
                description:
                    'Read from Square every five minutes. Keyed by the service id from /services; a service missing from the list could not be checked, and an empty list means no opening in that time. Times are UTC (RFC 3339); the business is in America/Chicago. Booking finishes on Square.',
                responses: {
                    200: {
                        description:
                            '{ asOf, timezone, days, services: { <id>: { next, starts: [time] } } }',
                        content: jsonBody({ type: 'object' }),
                    },
                    503: {
                        description: 'Not read from Square yet',
                        content: jsonBody(errorSchema),
                    },
                },
            },
        },
        '/client-error': {
            post: {
                operationId: 'reportClientError',
                summary: "Where the site's own pages report that one of their scripts threw",
                description:
                    "Used by the site's pages only; not for people or agents. Always answers 204 and keeps only an error class, error or rejection, which of the site's scripts and the line, and the page path: never the message.",
                requestBody: {
                    content: {
                        'text/plain': {
                            schema: {
                                type: 'string',
                                description:
                                    'JSON: { kind: "error" | "rejection", name, file, line, page }',
                            },
                        },
                    },
                },
                responses: { 204: { description: 'Received (or ignored)' } },
            },
        },
        '/presence': {
            get: {
                operationId: 'connectPresence',
                summary: 'A WebSocket that reports how many pages of this site are open right now',
                description:
                    'Browsers on this site only (the Origin header is checked). The server sends {"count": n} whenever it changes and answers the text "ping" with "pong". Nothing about the visitors is sent or stored.',
                responses: {
                    101: { description: 'Switching to WebSocket' },
                    403: { description: 'Not a page of this site', content: jsonBody(errorSchema) },
                    426: { description: 'Not a WebSocket upgrade' },
                    429: { description: 'Too many connections from this address' },
                    503: { description: 'Not available, or too many pages open' },
                },
            },
        },
        '/stats': {
            get: {
                operationId: 'getStats',
                summary: 'How the site and API are doing, cached for five minutes',
                description:
                    'Aggregates only. Every section may be null when there is nothing to report; a null is never a zero.',
                responses: {
                    200: {
                        description: 'The numbers behind https://andernet.dev/status/',
                        content: jsonBody({
                            type: 'object',
                            properties: {
                                generatedAt: { type: 'string', format: 'date-time' },
                                api: {
                                    type: 'object',
                                    description:
                                        'last24h and last7d: errorRate, p50Ms, p95Ms (each may be null). No request counts.',
                                },
                                mcp: {
                                    type: ['array', 'null'],
                                    description:
                                        'tool, calls, errors for each MCP tool used in 7 days; empty when none, null when it could not be read',
                                },
                                history: {
                                    type: ['array', 'null'],
                                    description:
                                        'day, probes, ok, p95Ms: up to 365 days with probes, oldest first, from the daily roll-up in D1; null when it could not be read',
                                },
                                mcpClients: {
                                    type: ['array', 'null'],
                                    description:
                                        'client, sessions: MCP sessions started in 7 days by the name the client gave, top 5; empty when none, null when it could not be read',
                                },
                                clients: {
                                    type: ['object', 'null'],
                                    description:
                                        'agentShare: the share of API calls made by agents; signedShare: the share of those with a valid Web Bot Auth signature (null until enough were checked)',
                                },
                                uptime: {
                                    type: ['object', 'null'],
                                    description:
                                        'lastProbe ({ at, ok }) and one entry per day with probes and ok',
                                },
                                vitals: {
                                    type: ['object', 'null'],
                                    description:
                                        'Real visitors only, 7 days, at p75: lcpMs, inpMs, cls, ttfbMs; byPage (page: home, post, project, posts, projects, status, lab, year, changelog or radar; lcpMs, inpMs, cls, and element: the commonest LCP element), listing a kind once a metric has enough visits; lcpParts (ttfbMs, resourceDelayMs, resourceLoadMs, renderDelayMs: where the time to the largest paint goes). Each figure is null until enough visits measured it',
                                },
                                crawlers: {
                                    type: ['array', 'null'],
                                    description:
                                        'Verified crawler requests by category, 7 days; empty when none, null when it could not be read',
                                },
                                answerEngines: {
                                    type: ['object', 'null'],
                                    description:
                                        'Real visitors only: days (30) and engines, one entry per AI answer engine (ChatGPT, Perplexity, Claude, Gemini, Copilot) with visits, the page views that followed a link from it. Every engine is listed, 0 included; no other referrer is ever named. A floor: many such links send no referrer',
                                },
                                csp: {
                                    type: ['object', 'null'],
                                    description:
                                        'last7d: reports that the report-only Content-Security-Policy would have blocked something, byDirective, top (the busiest directive + blocked source + page kind; a host the policy does not name is other-host), and since (the day reporting was switched on, or null while it has not been). 0 is a measured zero; null means it could not be read',
                                },
                                edge: {
                                    type: ['object', 'null'],
                                    description:
                                        'answeredAtEdge: the share of page and file requests answered without asking GitHub',
                                },
                            },
                        }),
                    },
                    503: { description: 'Stats are not available', content: jsonBody(errorSchema) },
                },
            },
        },
        '/views': {
            get: {
                operationId: 'getViews',
                summary: 'The view count of a page',
                parameters: [
                    {
                        name: 'page',
                        in: 'query',
                        schema: { type: 'string', enum: ['home'], default: 'home' },
                    },
                ],
                responses: {
                    200: {
                        description: 'The count',
                        content: jsonBody({
                            type: 'object',
                            properties: {
                                page: { type: 'string' },
                                views: { type: 'integer' },
                            },
                        }),
                    },
                    400: { description: 'Unknown page', content: jsonBody(errorSchema) },
                },
            },
            post: {
                operationId: 'recordView',
                summary: 'Count one view of a page. Browsers call this once per visit.',
                parameters: [
                    {
                        name: 'page',
                        in: 'query',
                        schema: { type: 'string', enum: ['home'], default: 'home' },
                    },
                ],
                responses: {
                    200: { description: 'The new count' },
                    400: { description: 'Unknown page', content: jsonBody(errorSchema) },
                },
            },
        },
        '/activity': {
            get: {
                operationId: 'getRecentActivity',
                summary:
                    "Matthew Anderson's most recent public GitHub activity, cached for five minutes",
                responses: {
                    200: {
                        description: 'The activity',
                        content: jsonBody({
                            type: 'object',
                            properties: {
                                repo: { type: 'string' },
                                repoName: { type: 'string' },
                                repoUrl: { type: 'string', format: 'uri' },
                                type: {
                                    type: 'string',
                                    enum: ['push', 'create', 'pr', 'release', 'star'],
                                },
                                message: { type: ['string', 'null'] },
                                branch: { type: ['string', 'null'] },
                                pushedAt: { type: 'string', format: 'date-time' },
                            },
                        }),
                    },
                    404: { description: 'No recent activity', content: jsonBody(errorSchema) },
                    502: { description: 'GitHub is not answering', content: jsonBody(errorSchema) },
                },
            },
        },
    },
});

/**
 * The response for a discovery path, or null when the path is not one of them.
 * @param {string} pathname - the request's own pathname, with any /api prefix still on
 * @param {string} method
 * @returns {Promise<Response | null>}
 */
export async function discoveryResponse(pathname, method) {
    const known = {
        '/.well-known/api-catalog': () => json(apiCatalog(), 'application/linkset+json'),
        '/.well-known/mcp/server-card.json': () => json(serverCard()),
        '/.well-known/agent-skills/index.json': async () => json(await skillsIndex()),
        '/.well-known/ai-catalog.json': () => json(aiCatalog()),
        '/api/openapi.json': () => json(openApi(), OPENAPI_TYPE),
        // Without the prefix: the workers.dev address has none
        '/openapi.json': () => json(openApi(), OPENAPI_TYPE),
        [SKILL_PATH]: () =>
            new Response(SKILL_MD, {
                headers: {
                    'Content-Type': 'text/markdown; charset=utf-8',
                    'Cache-Control': 'public, max-age=300',
                    ...CORS,
                },
            }),
    };
    // Own keys only: "/constructor" and "/__proto__" must not find Object's members
    if (!Object.hasOwn(known, pathname)) return null;
    const build = known[pathname];
    if (method === 'OPTIONS')
        return new Response(null, {
            headers: { ...CORS, 'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS' },
        });
    if (method !== 'GET' && method !== 'HEAD')
        return new Response('Method not allowed', {
            status: 405,
            headers: { Allow: 'GET, HEAD, OPTIONS' },
        });
    return build();
}
