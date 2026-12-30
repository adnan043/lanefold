import {afterEach, describe, expect, it, vi} from 'vitest';

import {GALLERY} from '../src/content/templates';
import {forgetStarter, GALLERY_SLUGS, peekStarter, rememberStarterFromUrl} from '../src/app/templates/pending-starter';
import {previewColumns} from '../src/app/templates/workspace-templates';
import {TEMPLATES} from '../src/app/templates';
import {STARTERS} from '../src/content/templates';

/** The app side of board templates (docs/product/features/board-templates.md). */

function fakeSession() {
  const store = new Map<string, string>();
  vi.stubGlobal('sessionStorage', {getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k)});
}

describe('gallery hand-off (?template=)', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('knows exactly the gallery slugs of the repo content', () => {
    expect(Object.fromEntries(GALLERY.map(s => [s.slug, s.id]))).toEqual(GALLERY_SLUGS);
  });

  it('remembers a gallery slug once, and nothing else', () => {
    fakeSession();
    rememberStarterFromUrl('?template=nope');
    expect(peekStarter()).toBeNull();
    rememberStarterFromUrl('?template=content-calendar');
    expect(peekStarter()).toBe('content');
    forgetStarter();
    expect(peekStarter()).toBeNull();
  });

  it('works without storage (private mode): nothing remembered, nothing thrown', () => {
    vi.stubGlobal('sessionStorage', {getItem: () => { throw new Error('no'); }, setItem: () => { throw new Error('no'); }, removeItem: () => { throw new Error('no'); }});
    expect(() => rememberStarterFromUrl('?template=team-sprint')).not.toThrow();
    expect(peekStarter()).toBeNull();
    expect(() => forgetStarter()).not.toThrow();
  });
});

describe('starters in the app', () => {
  it('sends one translated name per list of each starter', () => {
    for (const tpl of TEMPLATES) expect(tpl.lanes, tpl.id).toEqual(STARTERS.find(s => s.id === tpl.id)!.lists.map(l => l.key));
  });

  it('draws 1 to 6 columns for a saved template', () => {
    expect([0, 1, 4, 30].map(previewColumns)).toEqual([1, 1, 4, 6]);
  });
});
