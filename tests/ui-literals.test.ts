import {readdirSync, readFileSync} from 'node:fs';
import {describe, expect, it} from 'vitest';

// FE-9: the card panel and the board filter have no hard-coded UI words, and the Arabic catalog really translates them.
const files = [...readdirSync('src/app/cards').filter(f => f.endsWith('.tsx')).map(f => `src/app/cards/${f}`), 'src/app/boards/filter-bar.tsx'];
const strip = (src: string) => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

describe('no literal UI text (FE-9)', () => {
  for (const file of files) {
    it(file, () => {
      const src = strip(readFileSync(file, 'utf8'));
      // A JSX text node with a word in it: `>Add<`, `> Write a comment… <`.
      expect(src.match(/(?<![=-])>\s*[A-Za-z][A-Za-z ,.'…!?]{2,}\s*</g) ?? [], 'JSX text').toEqual([]);
      // A user-facing attribute with words (an example URL in a placeholder is fine).
      const attrs = [...src.matchAll(/\b(placeholder|title|aria-label|label|alt)="([^"]*)"/g)].filter(([, , v]) => /[A-Za-z]{2,}/.test(v!) && !/^https?:\/\//.test(v!));
      expect(attrs.map(m => m[0]), 'attributes').toEqual([]);
    });
  }

  it('the Arabic catalog translates the comment box, the Add button and the Filter button', () => {
    const en = JSON.parse(readFileSync('src/i18n/messages/en.json', 'utf8')) as Record<string, string>;
    const ar = JSON.parse(readFileSync('src/i18n/messages/ar.json', 'utf8')) as Record<string, string>;
    for (const key of ['cd.commentWrite', 'cd.addButton', 'cd.add', 'filters.title', 'filters.clearAll']) expect(ar[key], key).not.toBe(en[key]);
  });
});
