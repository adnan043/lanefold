// Bundle analysis for the built site (audit PERF). Read-only.
// Usage: node bundle.mjs <dist/client dir> <label=html-file>... > bundle-report.json
// For each page: entry scripts + stylesheets from the HTML, then the static import graph
// (import ... from "./x.js", import "./x.js"); dynamic import() targets listed separately.
import {readFileSync, readdirSync, statSync} from 'node:fs';
import {gzipSync} from 'node:zlib';
import {join, basename} from 'node:path';

const [dist, ...pages] = process.argv.slice(2);
const astro = join(dist, '_astro');
const sizeCache = new Map();
function sizes(file) {
  if (!sizeCache.has(file)) {
    const buf = readFileSync(join(astro, file));
    sizeCache.set(file, {raw: buf.length, gz: gzipSync(buf, {level: 9}).length});
  }
  return sizeCache.get(file);
}
const STATIC_RE = /(?:import|export)\s*(?:[\w$*{}\s,]*?\s*from\s*)?["']\.\/([^"']+\.js)["']/g;
const DYN_RE = /import\(\s*["']\.\/([^"']+\.js)["']\s*\)/g;
const MAPDEPS_RE = /m\.f=\[([^\]]*)\]/;
function deps(file) {
  const src = readFileSync(join(astro, file), 'utf8');
  const stat = new Set(), dyn = new Set();
  for (const m of src.matchAll(STATIC_RE)) stat.add(m[1]);
  for (const m of src.matchAll(DYN_RE)) dyn.add(m[1]);
  const md = src.match(MAPDEPS_RE);
  if (md) for (const m of md[1].matchAll(/"_astro\/([^"]+\.js)"/g)) dyn.add(m[1]);
  for (const s of stat) dyn.delete(s);
  return {stat: [...stat], dyn: [...dyn]};
}
function closure(entries) {
  const seen = new Set(), dynamic = new Set();
  const stack = [...entries];
  while (stack.length) {
    const f = stack.pop();
    if (seen.has(f)) continue;
    seen.add(f);
    const d = deps(f);
    d.stat.forEach((x) => stack.push(x));
    d.dyn.forEach((x) => dynamic.add(x));
  }
  for (const s of seen) dynamic.delete(s);
  return {files: [...seen], dynamic: [...dynamic]};
}
const sum = (files) => files.reduce((a, f) => ({raw: a.raw + sizes(f).raw, gz: a.gz + sizes(f).gz}), {raw: 0, gz: 0});

const out = {pages: {}, allAssets: []};
for (const spec of pages) {
  const [label, file] = spec.split('=');
  const html = readFileSync(file, 'utf8');
  const js = [...html.matchAll(/<script[^>]*type="module"[^>]*src="\/_astro\/([^"]+)"/g)].map((m) => m[1]);
  const islands = [...html.matchAll(/(?:component|renderer|before-hydration)-url="\/_astro\/([^"]+)"/g)].map((m) => m[1]);
  const preloads = [...html.matchAll(/<link[^>]*rel="modulepreload"[^>]*href="\/_astro\/([^"]+)"/g)].map((m) => m[1]);
  const css = [...html.matchAll(/<link[^>]*rel="stylesheet"[^>]*href="\/_astro\/([^"]+)"/g)].map((m) => m[1]);
  const fonts = [...html.matchAll(/<link[^>]*rel="preload"[^>]*href="\/_astro\/([^"]+\.woff2)"/g)].map((m) => m[1]);
  const inlineStyle = [...html.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g)].reduce((a, m) => a + m[1].length, 0);
  const inlineScript = [...html.matchAll(/<script(?![^>]*src=)(?![^>]*ld\+json)[^>]*>([\s\S]*?)<\/script>/g)].reduce((a, m) => a + m[1].length, 0);
  const entries = [...new Set([...js, ...islands, ...preloads])];
  const g = closure(entries);
  out.pages[label] = {
    html: {raw: Buffer.byteLength(html), gz: gzipSync(html, {level: 9}).length, inlineStyle, inlineScript},
    entries, css, fonts,
    js: {files: g.files.length, ...sum(g.files)},
    cssTotal: sum(css),
    fontsPreloaded: sum(fonts),
    lazyChunksReachable: g.dynamic.length,
    jsFiles: g.files.map((f) => ({f, ...sizes(f)})).sort((a, b) => b.gz - a.gz),
  };
}
for (const f of readdirSync(astro)) {
  if (!statSync(join(astro, f)).isFile()) continue;
  out.allAssets.push({f, ...sizes(f)});
}
out.allAssets.sort((a, b) => b.gz - a.gz);
// Per lazy chunk: what it adds on top of a given base (the screen chunk cost when first opened).
out.closureOf = (f) => closure([f]);
const base = process.env.BASE_PAGE;
if (base && out.pages[base]) {
  const have = new Set(out.pages[base].jsFiles.map((x) => x.f));
  const seen = new Set();
  const lazy = [];
  const frontier = closure(out.pages[base].entries).dynamic;
  for (const d of frontier) {
    if (seen.has(d)) continue;
    seen.add(d);
    const c = closure([d]).files.filter((x) => !have.has(x));
    lazy.push({chunk: d, own: sizes(d), addsFiles: c.length, adds: sum(c)});
  }
  out.lazyFromBase = lazy.sort((a, b) => b.adds.gz - a.adds.gz);
}
delete out.closureOf;
console.log(JSON.stringify(out, null, 1));
