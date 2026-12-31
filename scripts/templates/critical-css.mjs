import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { format } from 'prettier';

/**
 * Copy marked rules from their source stylesheets so the first paint and the full styles cannot
 * drift apart. The stylesheet stays in document order and overrides these rules once loaded.
 */
export async function renderCriticalStyles(files) {
  const chunks = [];
  for (const file of files) {
    const source = readFileSync(join(import.meta.dirname, '../../styles', `${file}.css`), 'utf8');
    const starts = [...source.matchAll(/\/\* critical:begin(?: (\w+))? \*\//g)];
    const ends = [...source.matchAll(/\/\* critical:end \*\//g)];
    if (starts.length === 0 || starts.length !== ends.length) {
      throw new Error(
        `Invalid critical CSS markers in ${file}.css (${starts.length} starts, ${ends.length} ends)`
      );
    }
    for (let i = 0; i < starts.length; i++) {
      const start = starts[i];
      const end = ends[i];
      if (end.index < start.index || (starts[i + 1] && starts[i + 1].index < end.index)) {
        throw new Error(`Invalid critical CSS marker order in ${file}.css`);
      }
      const css = source.slice(start.index + start[0].length, end.index).trim();
      chunks.push(start[1] ? `@layer ${start[1]} {\n${css}\n}` : css);
    }
  }
  const css = chunks.join('\n').replaceAll('../fonts/', '/fonts/');
  if (/<\/style/i.test(css)) throw new Error('Critical CSS contains a closing style tag');
  const formatted = await format(css, { parser: 'css', singleQuote: true, printWidth: 94 });
  return `<style>\n${formatted.trimEnd().replaceAll(/^(?=.)/gm, '      ')}\n    </style>`;
}
