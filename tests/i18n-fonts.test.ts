import {existsSync, readFileSync} from 'node:fs';
import {join} from 'node:path';
import {describe, expect, it} from 'vitest';

const ROOT = join(__dirname, '..');
const read = (p: string) => readFileSync(join(ROOT, p), 'utf8');

/** Every /fonts/ URL in i18n.css and the CSS it imports. */
function fontUrls(): string[] {
  // i18n-cjk.css is linked on demand (zh/ja/ko only, as a ?url) by src/i18n/index.tsx, so it is listed here.
  const main = read('src/styles/i18n.css');
  const files = ['src/styles/i18n.css', 'src/styles/i18n-cjk.css'];
  for (const m of main.matchAll(/@import\s+'\.\/([^']+)'/g)) if (!files.includes(`src/styles/${m[1]}`)) files.push(`src/styles/${m[1]}`);
  const urls = new Set<string>();
  for (const f of files) for (const m of read(f).matchAll(/url\('(\/fonts\/[^']+)'\)/g)) urls.add(m[1]);
  return [...urls];
}

describe('locale fonts', () => {
  const urls = fontUrls();

  it('references font files', () => {
    expect(urls.length).toBeGreaterThanOrEqual(8);
  });

  it('every /fonts/ URL in i18n.css exists in public/fonts', () => {
    const missing = urls.filter(u => !existsSync(join(ROOT, 'public', u)));
    expect(missing).toEqual([]);
  });

  it('ships the OFL licenses', () => {
    expect(read('public/fonts/LICENSES.txt')).toContain('SIL Open Font License');
  });

  // FE-2: `--font-ar: …, var(--font-sans)` with `html.lang-ar { --font-sans: var(--font-ar) }` on the same element is a
  // custom-property cycle: both became invalid and 9 languages rendered in the browser's default serif.
  it('no language sets --font-sans to a stack that leads back to --font-sans', () => {
    const css = read('src/styles/global.css') + read('src/styles/i18n.css');
    const defs = new Map<string, string>();
    for (const m of css.matchAll(/(--font-[\w-]+):\s*([^;]+);/g)) if (m[1] !== '--font-sans' && !defs.has(m[1])) defs.set(m[1], m[2]);
    const reaches = (name: string, seen = new Set<string>()): boolean => {
      if (name === '--font-sans') return true;
      if (seen.has(name)) return false;
      seen.add(name);
      return [...(defs.get(name) ?? '').matchAll(/var\((--[\w-]+)\)/g)].some(m => reaches(m[1]!, seen));
    };
    const langs = [...css.matchAll(/html\.lang-\w+[^{]*\{\s*--font-sans:\s*var\((--font-[\w-]+)\)/g)].map(m => m[1]!);
    expect(langs.length).toBeGreaterThanOrEqual(8);
    for (const stack of langs) {
      expect(defs.has(stack), stack).toBe(true);
      expect(reaches(stack), `${stack} refers back to --font-sans`).toBe(false);
    }
    // Every script stack still ends with the Latin stack (Inter) for Latin words and digits.
    for (const stack of langs) expect(defs.get(stack), stack).toMatch(/var\(--font-latin\)\s*$/);
    expect(defs.get('--font-latin')).toMatch(/^'Inter Variable'/);
  });

  it('caches /fonts/* as immutable', () => {
    expect(read('public/_headers')).toMatch(/\/fonts\/\*\s+Cache-Control: public, max-age=31536000, immutable/);
  });
});
