import { describe, expect, it } from 'vitest';
import { languageColor } from '../../modules/utils/languages.js';

describe('languageColor', () => {
    it("gives GitHub's colour for a language it knows", () => {
        expect(languageColor('TypeScript')).toBe('#3178c6');
        expect(languageColor('Swift')).toBe('#ffac45');
        expect(languageColor('C++')).toBe('#f34b7d');
        expect(languageColor('C#')).toBe('#178600');
    });

    it('gives null for a language it does not know, or no language', () => {
        expect(languageColor('Brainfuck')).toBeNull();
        expect(languageColor('')).toBeNull();
        expect(languageColor(undefined)).toBeNull();
        expect(languageColor(null)).toBeNull();
    });

    it('matches the name exactly, as GitHub spells it', () => {
        expect(languageColor('typescript')).toBeNull();
        expect(languageColor('JavaScript ')).toBeNull();
    });

    it('never answers with an inherited property', () => {
        expect(languageColor('toString')).toBeNull();
        expect(languageColor('constructor')).toBeNull();
        expect(languageColor('__proto__')).toBeNull();
    });

    it('answers every language the projects use with a hex colour', async () => {
        const { readFileSync } = await import('node:fs');
        const { join } = await import('node:path');
        const { projects } = JSON.parse(
            readFileSync(join(import.meta.dirname, '../../projects-data.json'), 'utf8')
        );
        for (const language of new Set(projects.map(p => p.language).filter(Boolean))) {
            const color = languageColor(language);
            if (color !== null) expect(color, language).toMatch(/^#[0-9a-f]{6}$/);
        }
    });
});
