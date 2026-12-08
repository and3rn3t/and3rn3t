/**
 * Where the build-time Workers AI calls go (scripts/workers-ai.mjs, #538): AI Gateway when one is
 * named, else the REST API, with the same request either way.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
    aiHeaders,
    aiRoute,
    aiRunUrl,
    aiSettings,
    checkRoute,
    runModel,
} from '../../scripts/workers-ai.mjs';

const MODEL = '@cf/baai/bge-base-en-v1.5';
const base = { CLOUDFLARE_ACCOUNT_ID: 'acc', WORKERS_AI_TOKEN: 'tok' };

afterEach(() => vi.unstubAllGlobals());

describe('aiSettings', () => {
    it('is null without an account or a token, so the scripts skip and say so', () => {
        expect(aiSettings({})).toBeNull();
        expect(aiSettings({ CLOUDFLARE_ACCOUNT_ID: 'acc' })).toBeNull();
        expect(aiSettings({ WORKERS_AI_TOKEN: 'tok', AI_GATEWAY: 'g' })).toBeNull();
    });

    it('has no gateway until AI_GATEWAY names one; empty counts as none', () => {
        expect(aiSettings(base)).toEqual({
            account: 'acc',
            token: 'tok',
            gateway: null,
            gatewayToken: null,
        });
        // An unset repository variable reaches the job as an empty string
        expect(aiSettings({ ...base, AI_GATEWAY: '', AI_GATEWAY_TOKEN: '' })).toMatchObject({
            gateway: null,
            gatewayToken: null,
        });
        expect(
            aiSettings({ ...base, AI_GATEWAY: ' andernet-build ', AI_GATEWAY_TOKEN: 'gt' })
        ).toMatchObject({
            gateway: 'andernet-build',
            gatewayToken: 'gt',
        });
    });

    // The id goes into the URL path
    it('refuses a gateway id that is not one', () => {
        for (const bad of ['../x', 'a/b', 'Gateway', 'a b', 'x?y=1']) {
            expect(() => aiSettings({ ...base, AI_GATEWAY: bad }), bad).toThrow(/AI_GATEWAY/);
        }
    });
});

describe('aiRunUrl', () => {
    it('is the REST API without a gateway, and the gateway Workers AI path with one', () => {
        expect(aiRunUrl(MODEL, { account: 'acc', gateway: null })).toBe(
            `https://api.cloudflare.com/client/v4/accounts/acc/ai/run/${MODEL}`
        );
        expect(aiRunUrl(MODEL, { account: 'acc', gateway: 'andernet-build' })).toBe(
            `https://gateway.ai.cloudflare.com/v1/acc/andernet-build/workers-ai/${MODEL}`
        );
    });
});

describe('aiHeaders', () => {
    it('sends the Workers AI token either way, and gateway headers only to a gateway', () => {
        const direct = aiHeaders(
            { token: 'tok', gateway: null, gatewayToken: 'gt' },
            { script: 'x' }
        );
        expect(direct).toEqual({ Authorization: 'Bearer tok', 'Content-Type': 'application/json' });

        const gateway = aiHeaders(
            { token: 'tok', gateway: 'g', gatewayToken: 'gt' },
            { script: 'audio', slug: 'a-post', part: 2 }
        );
        expect(gateway).toEqual({
            Authorization: 'Bearer tok',
            'Content-Type': 'application/json',
            'cf-aig-authorization': 'Bearer gt',
            'cf-aig-metadata': '{"script":"audio","slug":"a-post","part":2}',
        });
    });

    it('leaves out the gateway token for an open gateway, and caps the metadata at five keys', () => {
        const headers = aiHeaders(
            { token: 'tok', gateway: 'g', gatewayToken: null },
            { a: 1, b: 2, c: 3, d: 4, e: 5, f: 6 }
        );
        expect(headers).not.toHaveProperty('cf-aig-authorization');
        expect(Object.keys(JSON.parse(headers['cf-aig-metadata']))).toEqual([
            'a',
            'b',
            'c',
            'd',
            'e',
        ]);
        expect(aiHeaders({ token: 't', gateway: 'g', gatewayToken: null })).not.toHaveProperty(
            'cf-aig-metadata'
        );
    });
});

describe('runModel', () => {
    it('POSTs the same JSON body to whichever URL applies', async () => {
        const fetchMock = vi.fn(async () => new Response('{}'));
        vi.stubGlobal('fetch', fetchMock);
        const settings = aiSettings({ ...base, AI_GATEWAY: 'g' });
        await runModel(MODEL, { text: ['x'] }, settings, { script: 'related' });
        const [url, init] = fetchMock.mock.calls[0];
        expect(url).toBe(`https://gateway.ai.cloudflare.com/v1/acc/g/workers-ai/${MODEL}`);
        expect(init.method).toBe('POST');
        expect(JSON.parse(init.body)).toEqual({ text: ['x'] });
        expect(init.headers['cf-aig-metadata']).toBe('{"script":"related"}');
    });

    it('names the route for the log line', () => {
        expect(aiRoute({ gateway: null })).toBe('straight to Workers AI');
        expect(aiRoute({ gateway: 'g' })).toBe('through AI Gateway g');
    });
});

describe('checkRoute', () => {
    const settingsEnv = { ...base, AI_GATEWAY: 'andernet-build' };

    it('makes one tiny embedding through the gateway, tagged as a check', async () => {
        vi.spyOn(console, 'log').mockImplementation(() => {});
        const fetchMock = vi.fn(async () => Response.json({ result: { data: [[0.1, 0.2, 0.3]] } }));
        const line = await checkRoute(settingsEnv, fetchMock);
        expect(line).toBe('ok through AI Gateway andernet-build: 200, one vector of 3');
        const [url, init] = fetchMock.mock.calls[0];
        expect(url).toBe(
            `https://gateway.ai.cloudflare.com/v1/acc/andernet-build/workers-ai/${MODEL}`
        );
        expect(JSON.parse(init.headers['cf-aig-metadata'])).toEqual({ script: 'check' });
        expect(JSON.parse(init.body).text).toHaveLength(1);
        vi.restoreAllMocks();
    });

    it('fails with the route and the status on an error, and without credentials', async () => {
        const denied = vi.fn(async () =>
            Response.json({ success: false, errors: [{ message: 'denied' }] }, { status: 401 })
        );
        await expect(checkRoute(settingsEnv, denied)).rejects.toThrow(
            /through AI Gateway andernet-build: 401 .*denied/
        );
        await expect(checkRoute({}, denied)).rejects.toThrow(/WORKERS_AI_TOKEN/);
    });
});
