import type {APIRoute} from 'astro';

import {GALLERY} from '../content/templates';
import {postHref, publishedPosts} from '../lib/posts';
import {absoluteUrl, xmlEscape as escape} from '../lib/seo';

/**
 * `/sitemap.xml`, rendered ON REQUEST and cached for an hour: the public pages in `src/pages/` (found
 * automatically, /pricing/ included) and every blog post.
 *
 * Never listed: sign-in pages, the dashboard, the API, the 404 and 500 pages. A new public
 * dynamic route (`[slug].astro`) is not found automatically: add its URLs
 * here, as posts are. A page with `<Base noindex>` goes in EXCLUDE.
 */
export const prerender = false;

const EXCLUDE = new Set(['/404/', '/500/', '/checkout/', '/thanks/']);
const PRIVATE = /^\/(account|portal|site-api|dashboard|app)(\/|$)/;

/** `./about.astro` → `/about/`, `./blog/index.astro` → `/blog/` (every page URL ends with `/`, like the canonical). */
const pagePaths = Object.keys(import.meta.glob('./**/*.astro'))
  .filter(file => !file.includes('['))
  .map(file => `/${file.slice(2).replace(/\.astro$/, '').replace(/(^|\/)index$/, '')}/`.replace(/\/+/g, '/'))
  .filter(path => !PRIVATE.test(path) && !EXCLUDE.has(path))
  .sort();

export const GET: APIRoute = async () => {
  const posts = await publishedPosts();
  const entries: {path: string; lastmod?: string}[] = [
    ...pagePaths.map(path => ({path})),
    // The template gallery's own pages (`templates/[slug].astro`, repo content: docs/product/features/board-templates.md).
    ...GALLERY.map(s => ({path: `/templates/${s.slug}/`})),
    ...posts.map(post => ({path: postHref(post), lastmod: (post.data.updatedAt ?? post.data.publishedAt).toISOString()})),
  ];
  const urls = entries.flatMap(({path, lastmod}) => {
    const loc = absoluteUrl(path);
    return loc ? [`  <url><loc>${escape(loc)}</loc>${lastmod ? `<lastmod>${lastmod.slice(0, 10)}</lastmod>` : ''}</url>`] : [];
  });
  const body = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.join('\n')}${urls.length ? '\n' : ''}</urlset>\n`;
  return new Response(body, {
    headers: {
      'Content-Type': 'application/xml; charset=utf-8',
      'Cache-Control': 'public, max-age=3600',
    },
  });
};
