/**
 * The business pages' WebMCP tools (modules/webmcp-services.js), with the real published service
 * files and a fake Worker and window: they look things up, and open_booking only goes to Square.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { createServiceTools } from '../../modules/webmcp-services.js';

const root = join(import.meta.dirname, '..', '..');
const FILES = {
    '/data/services.json': JSON.parse(readFileSync(join(root, 'data', 'services.json'), 'utf8')),
    '/services-data.json': JSON.parse(readFileSync(join(root, 'services-data.json'), 'utf8')),
};
const IPHONE = 'EJOUANBCK2RQ7LTCJGT3IEI7';
const NOW = Date.parse('2026-12-14T03:00:00Z'); // Sunday 9 pm in Chicago
const SQUARE =
    /^https:\/\/book\.squareup\.com\/appointments\/[a-z0-9]+\/location\/[A-Z0-9]+\/services\/[A-Z0-9]+$/;

function tools({ openings = null, files = FILES } = {}) {
    const navigate = vi.fn();
    const list = createServiceTools({
        load: async path => files[path] ?? null,
        openings: async () => openings,
        navigate,
        now: () => NOW,
    });
    const byName = Object.fromEntries(list.map(tool => [tool.name, tool]));
    return { list, byName, navigate };
}

describe('the business WebMCP tools', () => {
    it('are three, each described, with an object schema; only open_booking acts', () => {
        const { list } = tools();
        expect(list.map(tool => tool.name)).toEqual([
            'list_services',
            'find_openings',
            'open_booking',
        ]);
        for (const tool of list) {
            expect(tool.description.length).toBeGreaterThan(30);
            expect(tool.inputSchema.type).toBe('object');
        }
        expect(list.filter(tool => !tool.annotations?.readOnlyHint).map(tool => tool.name)).toEqual(
            ['open_booking']
        );
    });

    it('list_services gives each service its price, page and Square link, and can keep to a group', async () => {
        const { byName } = tools();
        const all = await byName.list_services.execute({});
        expect(all.services.length).toBe(FILES['/data/services.json'].services.length);
        expect(all.phone).toBe('(563) 940-2624');
        for (const service of all.services) expect(service.booking_url).toMatch(SQUARE);
        const ai = await byName.list_services.execute({ group: 'AI' });
        expect(ai.services.every(service => service.group === 'AI for everyday life')).toBe(true);
        expect(JSON.stringify(all)).not.toMatch(/Deere|VitalSense|address/i);
    });

    it('find_openings says the times in Chicago words, without any that have passed', async () => {
        const { byName } = tools({
            openings: {
                timezone: 'America/Chicago',
                services: {
                    [IPHONE]: {
                        starts: [
                            '2026-12-14T02:00:00Z',
                            '2026-12-15T00:00:00Z',
                            '2026-12-16T00:00:00Z',
                        ],
                    },
                },
            },
        });
        const [iphone] = await byName.find_openings.execute({ service: 'iphone' });
        expect(iphone).toMatchObject({
            name: 'iPhone made easy',
            next: 'tomorrow at 6 pm',
            starts: ['tomorrow at 6 pm', 'Tuesday at 6 pm'],
        });
        expect(iphone.booking_url).toMatch(SQUARE);
        // All services: only the ones that were checked
        expect(await byName.find_openings.execute({})).toHaveLength(1);
    });

    it('find_openings says where else to look when the Worker has no answer', async () => {
        const { byName } = tools();
        await expect(byName.find_openings.execute({})).rejects.toThrow(/\(563\) 940-2624/);
    });

    it('open_booking goes to Square for that service and books nothing', async () => {
        const { byName, navigate } = tools();
        const result = await byName.open_booking.execute({ service: 'iphone-made-easy' });
        expect(navigate).toHaveBeenCalledWith(
            expect.stringMatching(new RegExp(`/services/${IPHONE}$`))
        );
        expect(result).toMatchObject({ opened: 'iPhone made easy', booked: false });
    });

    it('names the services when nothing matches, and says so when the files cannot be read', async () => {
        const { byName, navigate } = tools();
        await expect(byName.open_booking.execute({ service: 'lawn mowing' })).rejects.toThrow(
            /iPhone made easy/
        );
        expect(navigate).not.toHaveBeenCalled();
        await expect(tools({ files: {} }).byName.list_services.execute({})).rejects.toThrow(
            /could not be loaded/
        );
    });
});
