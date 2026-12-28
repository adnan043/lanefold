import {readFileSync} from 'node:fs';
import {describe, expect, it} from 'vitest';

// The Lanefold mark (docs/product/features/brand.md): three folded teal lanes, no tile, nothing of the old blue square.
const root = new URL('../', import.meta.url);
const read = (path: string) => readFileSync(new URL(path, root), 'utf8');
const png = (path: string) => {
  const b = readFileSync(new URL(path, root));
  return {w: b.readUInt32BE(16), h: b.readUInt32BE(20)};
};

describe('the Lanefold mark', () => {
  it('logo and favicon are the three folded lanes, with no tile and none of the old blue', () => {
    for (const file of ['public/logo.svg', 'public/favicon.svg']) {
      const svg = read(file);
      expect(svg.match(/<path /g)?.length, file).toBe(3);
      expect(svg, file).not.toContain('<rect');
      expect(svg, file).not.toMatch(/1868db|0c3f8c|85b8ff/i);
      expect(svg, file).toContain('aria-label="Lanefold"');
    }
  });

  it('app icons sit the same mark on a dark tile, at the sizes the manifest names', () => {
    for (const file of ['public/icons/icon.svg', 'public/icons/icon-maskable.svg']) {
      const svg = read(file);
      expect(svg.match(/<path /g)?.length, file).toBe(3);
      expect(svg, file).not.toMatch(/1868db/i);
    }
    expect(png('public/icons/icon-192.png')).toEqual({w: 192, h: 192});
    expect(png('public/icons/icon-512.png')).toEqual({w: 512, h: 512});
    expect(png('public/icons/icon-maskable-512.png')).toEqual({w: 512, h: 512});
    expect(png('public/icons/apple-touch-icon.png')).toEqual({w: 180, h: 180});
  });

  it('the install text no longer promises chat', () => {
    expect(read('public/manifest.webmanifest').toLowerCase()).not.toContain('chat');
  });

  it('the sidebar name is the wordmark: bigger, heavier, tight; the tileless mark gets no box', () => {
    const css = read('src/app/sidebar.css');
    expect(css).toMatch(/\.lf-sidebar-brand \.app-brand-name \{[^}]*font-size: 1\.375rem;[^}]*font-weight: 750;[^}]*letter-spacing: -0\.035em;/);
    expect(css).toMatch(/\.lf-sidebar-brand \.app-brand-mark \{\s*inline-size: 36px;\s*block-size: 36px;/);
    // No screen title in the top bar: hidden for the eye only, still the focus target after a page change.
    expect(css).toMatch(/\.app-shell\.lf-shell \.app-title \{[^}]*clip-path: inset\(50%\);/);
    expect(read('src/app/shell.tsx')).toContain('<h1 className="app-title" ref={heading} tabIndex={-1}>');
    expect(read('src/styles/app.css')).toMatch(/\.app-brand-mark:has\(\.app-brand-default\) \{[^}]*box-shadow: none;/);
  });
});
