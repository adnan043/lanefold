import {existsSync, readFileSync} from 'node:fs';
import {join} from 'node:path';
import {describe, expect, it} from 'vitest';

import {FOOTER_NAV, NAV} from '../src/content/site';
import {GALLERY, STARTERS, TEMPLATES_PAGE} from '../src/content/templates';

/** The public template gallery (T3, docs/product/features/board-templates.md): prerendered, built-ins only, SEO basics. */

const ROOT = join(__dirname, '..');
const read = (rel: string) => readFileSync(join(ROOT, rel), 'utf8');

describe('template gallery: source', () => {
  it('both pages are prerendered, use Base with a title and description, and read only repo content', () => {
    for (const rel of ['src/pages/templates/index.astro', 'src/pages/templates/[slug].astro']) {
      const src = read(rel);
      expect(src, rel).toContain('export const prerender = true;');
      expect(src, rel).toMatch(/<Base [^>]*isStatic[^>]*title=\{[^}]+\}[^>]*description=\{/);
      expect(src, rel).not.toMatch(/site-api|backend\(|pageContext|cardTemplate|fetch\(/);
    }
    expect(read('src/pages/templates/[slug].astro')).toMatch(/getStaticPaths\(\) \{\s*return GALLERY\.map/);
  });

  it('has a unique slug, a real description and sample content for every gallery starter', () => {
    expect(new Set(GALLERY.map(s => s.slug)).size).toBe(GALLERY.length);
    for (const s of GALLERY) {
      expect(s.slug).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/);
      expect(s.seoDescription.length, s.slug).toBeGreaterThan(80);
      expect(s.seoDescription.length, s.slug).toBeLessThanOrEqual(165);
      expect(s.intro.length).toBeGreaterThan(0);
    }
    expect(TEMPLATES_PAGE.description.length).toBeLessThanOrEqual(170);
    expect(STARTERS.find(s => s.id === 'blank')!.slug).toBeNull();
  });

  it('is linked from the top navigation and the footer, with the trailing slash', () => {
    expect(NAV.map(i => i.href)).toContain('/templates/');
    expect(FOOTER_NAV.map(i => i.href)).toContain('/templates/');
  });

  it('lists every starter page in the sitemap (a [slug] page is not found automatically)', () => {
    const src = read('src/pages/sitemap.xml.ts');
    expect(src).toContain("import {GALLERY} from '../content/templates';");
    expect(src).toContain('...GALLERY.map(s => ({path: `/templates/${s.slug}/`}))');
  });

  it('sends "Use this template" to the app with the slug', () => {
    expect(read('src/pages/templates/[slug].astro')).toContain('`/app/boards?template=${encodeURIComponent(starter.slug)}`');
  });
});

/** After `npm run build`: the prerendered HTML itself. */
const built = (path: string) => [join(ROOT, 'dist/client', path, 'index.html'), join(ROOT, 'dist', path, 'index.html')].find(p => existsSync(p));
describe.skipIf(!built('templates'))('template gallery: built pages', () => {
  it('renders the gallery with every starter and one h1', () => {
    const html = readFileSync(built('templates')!, 'utf8');
    expect(html).toMatch(/<title>Board templates · /);
    expect(html.match(/<h1[\s>]/g)).toHaveLength(1);
    for (const s of GALLERY) {
      expect(html).toContain(`href="/templates/${s.slug}/"`);
      expect(html).toContain(s.name);
    }
    expect(html).toMatch(/<meta name="description" content="Free kanban board templates/);
  });

  it.each(GALLERY.map(s => [s.slug, s] as const))('renders /templates/%s/ with its lists, cards and the Use link', (slug, s) => {
    const html = readFileSync(built(`templates/${slug}`)!, 'utf8');
    expect(html).toContain(`<title>${s.name} template · `);
    expect(html.match(/<h1[\s>]/g)).toHaveLength(1);
    for (const list of s.lists) expect(html).toContain(list.name);
    for (const card of s.cards) expect(html).toContain(card.title.replace(/'/g, '&#39;'));
    expect(html).toContain(`href="/app/boards?template=${slug}"`);
    expect(html).not.toMatch(/style="/);
  });
});
