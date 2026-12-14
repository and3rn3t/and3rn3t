/**
 * The business home at the site's root (#565 step 5): what it says, where it links, that it never
 * names the day job or an address, and that the portfolio's old anchors still reach /work/.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { servicesView } from '../../modules/utils/services.js';
import { anchorRedirect, renderBusinessHome } from '../../scripts/templates/business-home.mjs';

const read = file => readFileSync(file, 'utf8');
const json = file => JSON.parse(read(file));
const written = json('services-data.json');
const view = servicesView(json('data/services.json'), written);
const html = renderBusinessHome(view, written.home, ['about', 'projects']);
const committed = read('index.html');
const main = page => page.slice(page.indexOf('<main'), page.indexOf('</main>'));

/** The shape of a US street address ("123 Some Street"), and the fields that would hold one. */
const STREET_ADDRESS =
    /\b\d{2,5} (?:[NSEW]\.? )?[A-Z][a-z]+ (?:[A-Z][a-z]+ )?(?:St|Street|Ave|Avenue|Dr|Drive|Rd|Road|Ln|Lane|Ct|Court|Blvd|Boulevard|Way|Pl|Place|Cir|Circle)\b/;
const ADDRESS_FIELDS = /streetAddress|postalCode|address_line|latitude|longitude/i;

/** The code inside the one `<script>` element the generator wrote, by position, not by a tag regex. */
const scriptBody = element => {
    const open = '<script>';
    const close = '</script>';
    expect(element.startsWith(open) && element.endsWith(close)).toBe(true);
    return element.slice(open.length, -close.length);
};

/** Where a hash on the home sends the visitor, by running the head's script. */
const redirectFor = (script, hash) => {
    let target = null;
    const location = { hash, replace: url => (target = url) };
    new Function('location', scriptBody(script))(location);
    return target;
};

describe('the business home', () => {
    it('is the site root, indexed, under the business name and its own share card', () => {
        expect(committed).toContain('<link rel="canonical" href="https://andernet.dev/" />');
        expect(committed).toContain(
            '<meta name="robots" content="index, follow, max-image-preview:large" />'
        );
        expect(committed).toContain('<meta property="og:site_name" content="Andernet" />');
        expect(committed).toContain(
            '<meta property="og:image" content="https://andernet.dev/og/business.png" />'
        );
        expect(committed).toContain(`<title>Andernet LLC | ${written.home.title}</title>`);
    });

    it('is what the generator writes', () => {
        expect(committed).toContain(main(renderBusinessHome(view, written.home)));
    });

    it('leads with a way to book, the phone number and the email', () => {
        const hero = main(html).slice(0, main(html).indexOf('</header>'));
        expect(hero).toContain(`href="${written.business.bookingUrl}"`);
        expect(hero).toContain('href="tel:+15639402624"');
        expect(hero).toContain('href="mailto:matt@andernet.dev"');
        expect(hero).toContain('data-next-any hidden');
    });

    it('shows every group, and every service in a group or behind its "more" link', () => {
        for (const group of view.groups) {
            expect(html).toContain(`>${group.title}</h3>`);
            const shown = group.services.filter(service => html.includes(`href="${service.path}"`));
            const rest = group.services.length - shown.length;
            if (rest > 0) {
                expect(html).toContain(`href="/services/#group-${group.id}">And ${rest} more</a>`);
            }
        }
    });

    it('links the free class, the visit terms, the quote form and the AI app guide', () => {
        for (const href of [
            view.freeClass.path,
            '/services/',
            '/services/#how-visits-work',
            '/agreement/',
            '/quote/',
            '/ai-apps/',
        ]) {
            expect(html).toContain(`href="${href}"`);
        }
    });

    it('describes the business in structured data, at the root', () => {
        const [data] = [
            ...committed.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g),
        ].map(match => JSON.parse(match[1]));
        expect(data['@id']).toBe('https://andernet.dev/#business');
        expect(data.url).toBe('https://andernet.dev/');
    });

    it('never carries a street address, the employer or the health project', () => {
        for (const page of [html, committed]) {
            expect(page).not.toMatch(STREET_ADDRESS);
            expect(page).not.toMatch(ADDRESS_FIELDS);
            expect(page).not.toMatch(/Deere|VitalSense/);
        }
    });
});

describe("the portfolio's old anchors", () => {
    it('are sent on to /work/: the sections, the contact form, and the legacy post and project links', () => {
        const script = anchorRedirect(['about', 'message-sent', 'projects']);
        expect(redirectFor(script, '#projects')).toBe('/work/#projects');
        expect(redirectFor(script, '#message-sent')).toBe('/work/#message-sent');
        expect(redirectFor(script, '#post/how-this-site-works')).toBe(
            '/work/#post/how-this-site-works'
        );
        expect(redirectFor(script, '#project/health')).toBe('/work/#project/health');
    });

    it("leave the home's own anchors, a longer id and no hash alone", () => {
        const script = anchorRedirect(['about', 'projects']);
        expect(redirectFor(script, '#help-title')).toBeNull();
        expect(redirectFor(script, '#projects-old')).toBeNull();
        expect(redirectFor(script, '')).toBeNull();
    });

    it('cannot be made to run what an id says: only letters, digits and dashes reach the script', () => {
        expect(anchorRedirect(["x');alert(1);//"])).not.toContain('alert(1)');
    });

    it("on the committed home cover every section of /work/ the home doesn't use", () => {
        const portfolio = read('work/index.html');
        const sections = [...portfolio.matchAll(/<section[^>]*\sid="([^"]+)"/g)].map(m => m[1]);
        const homeIds = new Set([...committed.matchAll(/\sid="([^"]+)"/g)].map(m => m[1]));
        const start = committed.indexOf('<script>if(/^#');
        expect(start).toBeGreaterThan(-1);
        const script = committed.slice(start, committed.indexOf('</script>', start) + 9);
        for (const id of sections.filter(each => !homeIds.has(each))) {
            expect(redirectFor(script, `#${id}`), id).toBe(`/work/#${id}`);
        }
        expect(redirectFor(script, '#message-sent')).toBe('/work/#message-sent');
    });
});
